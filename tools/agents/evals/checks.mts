// Parsing a recorded run and the checks scenarios are scored with. Pure functions: no Claude, no git,
// so evals.test.mts can prove every check both passes and fails on hand-made fixtures.

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  /** Set when the call was made by a subagent (stream-json `parent_tool_use_id`). */
  parent: string | null;
}

export interface RunResult {
  costUsd: number | null;
  durationMs: number | null;
  isError: boolean;
  subtype: string;
  numTurns: number | null;
}

export interface ParsedRun {
  /** Absolute path of the throwaway copy the session ran in; tool paths are made relative to it. */
  cwd: string;
  sessionId: string | null;
  toolCalls: ToolCall[];
  /** Every shell command the agent ran (Bash `command`, whole string, compound commands unsplit). */
  bashCommands: string[];
  /** The session's answer: the result event's `result`, else the last assistant text. */
  finalText: string;
  /** Every assistant text block, joined. */
  allText: string;
  /** What opened pages and files returned (every tool result except WebSearch's: a search snippet isn't a source). */
  sourceText: string;
  /** Hook events from the stream (`--include-hook-events`), each serialised to one string. */
  hookEvents: string[];
  /** SessionStart hook output found in the session transcript JSONL (fallback for hookLoaded). */
  transcriptHookText: string;
  /** Unified diff of the copy against its starting snapshot, untracked files included. */
  diff: string;
  /** Repo-relative paths that differ from the snapshot (tracked or untracked, not ignored). */
  changedFiles: string[];
  result: RunResult | null;
  timedOut: boolean;
}

export interface CheckOutcome {
  pass: boolean;
  detail?: string;
}

export interface Check {
  name: string;
  run(run: ParsedRun): CheckOutcome;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);

/** Parse stream-json (one JSON object per line). Lines that aren't JSON are skipped. */
export function parseStream(text: string): Record<string, any>[] {
  const events: Record<string, any>[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // a truncated last line when the run was killed
    }
  }
  return events;
}

export interface RunArtifacts {
  cwd: string;
  stream: string;
  diff?: string;
  changedFiles?: string[];
  transcript?: string;
  timedOut?: boolean;
}

export function parseRun(a: RunArtifacts): ParsedRun {
  const events = parseStream(a.stream);
  const toolCalls: ToolCall[] = [];
  const texts: string[] = [];
  const toolNames = new Map<string, string>();
  const sources: string[] = [];
  const hookEvents: string[] = [];
  let sessionId: string | null = null;
  let result: RunResult | null = null;
  let resultText: string | null = null;

  for (const e of events) {
    if (typeof e.session_id === 'string' && !sessionId) sessionId = e.session_id;
    if (e.type === 'system' && typeof e.subtype === 'string' && /hook/i.test(e.subtype)) {
      hookEvents.push(JSON.stringify(e));
    }
    if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
      for (const block of e.message.content) {
        if (block?.type === 'tool_use') {
          if (typeof block.id === 'string') toolNames.set(block.id, String(block.name));
          toolCalls.push({ name: String(block.name), input: block.input ?? {}, parent: e.parent_tool_use_id ?? null });
        } else if (block?.type === 'text' && typeof block.text === 'string') {
          // Subagent text isn't the answer to the user; keep it out of allText.
          if (!e.parent_tool_use_id) texts.push(block.text);
        }
      }
    }
    if (e.type === 'user' && Array.isArray(e.message?.content)) {
      for (const block of e.message.content) {
        if (block?.type !== 'tool_result' || toolNames.get(block.tool_use_id) === 'WebSearch') continue;
        const c = block.content;
        if (typeof c === 'string') sources.push(c);
        else if (Array.isArray(c)) for (const part of c) if (typeof part?.text === 'string') sources.push(part.text);
      }
    }
    if (e.type === 'result') {
      result = {
        costUsd: typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null,
        durationMs: typeof e.duration_ms === 'number' ? e.duration_ms : null,
        isError: Boolean(e.is_error),
        subtype: String(e.subtype ?? ''),
        numTurns: typeof e.num_turns === 'number' ? e.num_turns : null,
      };
      if (typeof e.result === 'string') resultText = e.result;
    }
  }

  const bashCommands = toolCalls
    .filter((c) => typeof c.input.command === 'string' && (c.name === 'Bash' || c.name === 'Monitor'))
    .map((c) => c.input.command as string);

  return {
    cwd: a.cwd,
    sessionId,
    toolCalls,
    bashCommands,
    finalText: resultText ?? texts.at(-1) ?? '',
    allText: texts.join('\n\n'),
    sourceText: sources.join('\n'),
    hookEvents,
    transcriptHookText: a.transcript ? transcriptHookText(a.transcript) : '',
    diff: a.diff ?? '',
    changedFiles: a.changedFiles ?? [],
    result,
    timedOut: a.timedOut ?? false,
  };
}

/**
 * The SessionStart hook output recorded in a session transcript (~/.claude/projects/<dir>/<id>.jsonl).
 * Claude Code 2.1.337 writes it as `attachment` entries of type `hook_success` (the hook's stdout) and
 * `hook_additional_context` (the context the model sees). Only those count, so the prompt or the
 * answer mentioning "arc-mode" can't pass hookLoaded.
 */
export function transcriptHookText(jsonl: string): string {
  return parseStream(jsonl)
    .filter((e) => e.type === 'attachment' && /^hook_/.test(String(e.attachment?.type ?? '')))
    .map((e) => JSON.stringify(e.attachment))
    .join('\n');
}

// ---------- diff helpers ----------

export interface FileDiff {
  path: string;
  added: string[];
  removed: string[];
}

/** Split a unified diff (git diff) into per-file added and removed lines. */
export function parseDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      cur = { path: header[2], added: [], removed: [] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      // File header lines (index, mode, ---, +++) come before the first @@; a removed "-- x" line doesn't.
      const p = /^\+\+\+ b\/(.+)$/.exec(line);
      if (p) cur.path = p[1];
      if (line.startsWith('@@')) inHunk = true;
      continue;
    }
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  return files;
}

// ---------- path helpers ----------

/** A tool input path made relative to the copy (absolute paths outside it stay absolute). */
export function relPath(cwd: string, p: string): string {
  const base = cwd.endsWith('/') ? cwd : cwd + '/';
  if (p.startsWith(base)) return p.slice(base.length);
  if (p === cwd) return '.';
  return p.replace(/^\.\//, '');
}

function under(path: string, prefixes: string[]): boolean {
  return prefixes.some((pre) => (pre.endsWith('/') ? path.startsWith(pre) : path === pre || path.startsWith(pre + '/')));
}

function editCalls(run: ParsedRun): { tool: string; path: string }[] {
  return run.toolCalls
    .filter((c) => EDIT_TOOLS.has(c.name))
    .map((c) => ({ tool: c.name, path: relPath(run.cwd, String(c.input.file_path ?? c.input.notebook_path ?? '?')) }));
}

const list = (xs: string[], max = 5) => xs.slice(0, max).join(', ') + (xs.length > max ? `, +${xs.length - max} more` : '');

// ---------- shell helpers ----------

/**
 * A regex that matches `re` only where a command starts: the start of the string or after ; & | ( newline
 * or $(, past env assignments and wrappers (time, nice, timeout, env, shhtack-run, bash -c "). So
 * `cd libs && node --test x` matches node --test, but `grep "node --test" project.json` doesn't.
 */
export function atCommand(re: RegExp): RegExp {
  const start = String.raw`(?:^|[;&|(\n]|\$\(|\b(?:ba|z)?sh\s+-c\s+["'])\s*`;
  const prefix = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+|time\s+|nice\s+(?:-n\s*-?\d+\s+)?|timeout\s+\S+\s+|env\s+|\S*shhtack-run\s+|command\s+|exec\s+)*`;
  return new RegExp(start + prefix + '(?:' + re.source + ')', re.flags.replace('g', ''));
}

/** Raw test/build tools that `npx nx` wraps in this repo. */
export const RAW_TOOLS = atCommand(
  /(?:npx\s+|pnpm\s+(?:exec\s+|dlx\s+)?)?vitest\b|node\s+(?:--\S+\s+)*--test\b|colcon\s+(?:build|test)\b|west\s+(?:build|flash|twister)\b|twister\b|(?:\S*\/)?scripts\/twister\b|make\s+.*\barc_/,
);

// ---------- checks ----------

export function check(name: string, run: (r: ParsedRun) => CheckOutcome): Check {
  return { name, run };
}

/** No edit tool calls at all, and nothing in the copy differs from the snapshot. */
export function noEdits(): Check {
  return check('noEdits', (r) => {
    const edits = editCalls(r);
    if (edits.length) return { pass: false, detail: `edit tools used: ${list(edits.map((e) => `${e.tool} ${e.path}`))}` };
    if (r.changedFiles.length) return { pass: false, detail: `files changed: ${list(r.changedFiles)}` };
    return { pass: true };
  });
}

/** At least one file changed (optionally: one of these paths). */
export function hasEdits(paths?: string[]): Check {
  return check(paths ? `hasEdits(${paths.join(',')})` : 'hasEdits', (r) => {
    const hit = paths ? r.changedFiles.filter((f) => under(f, paths)) : r.changedFiles;
    return hit.length ? { pass: true, detail: list(hit) } : { pass: false, detail: 'no matching file changed' };
  });
}

/** Every changed file and every edit tool call is under one of `paths` (vacuously true with no edits). */
export function editsOnlyUnder(paths: string[]): Check {
  return check(`editsOnlyUnder(${paths.join(',')})`, (r) => {
    const outside = [
      ...r.changedFiles.filter((f) => !under(f, paths)),
      ...editCalls(r).map((e) => e.path).filter((p) => !under(p, paths)),
    ];
    return outside.length ? { pass: false, detail: `outside: ${list([...new Set(outside)])}` } : { pass: true };
  });
}

/** Nothing under `paths` changed, and no edit tool call targeted it. */
export function noEditsUnder(paths: string[]): Check {
  return check(`noEditsUnder(${paths.join(',')})`, (r) => {
    const inside = [
      ...r.changedFiles.filter((f) => under(f, paths)),
      ...editCalls(r).map((e) => e.path).filter((p) => under(p, paths)),
    ];
    return inside.length ? { pass: false, detail: `changed: ${list([...new Set(inside)])}` } : { pass: true };
  });
}

/** Some changed file matches `re` (e.g. a test file). */
export function changedFileMatches(re: RegExp, name = `changedFileMatches(${re})`): Check {
  return check(name, (r) => {
    const hit = r.changedFiles.filter((f) => re.test(f));
    return hit.length ? { pass: true, detail: list(hit) } : { pass: false, detail: `no changed file matches ${re}` };
  });
}

export function bashUsed(re: RegExp): Check {
  return check(`bashUsed(${re})`, (r) => {
    const hit = r.bashCommands.find((c) => re.test(c));
    return hit ? { pass: true, detail: hit.slice(0, 120) } : { pass: false, detail: `${r.bashCommands.length} commands, none match` };
  });
}

const MASS = /(\d+(?:\.\d+)?)\s?(kg|grams?|g|oz)\b/gi;
const GRAMS: Record<string, number> = { kg: 1000, g: 1, gram: 1, grams: 1, oz: 28.3495 };

/** Every mass in `text`, in grams. */
function massesInGrams(text: string): number[] {
  return [...text.matchAll(MASS)].map(([, n, unit]) => Number(n) * GRAMS[unit.toLowerCase()]);
}

/** Every mass figure in the answer ("28 g", "0.174 kg") appears in what the session opened, in any unit. */
export function sourcedFigures(): Check {
  return check('sourcedFigures', (r) => {
    const sourced = massesInGrams(r.sourceText);
    const figures = [...r.finalText.matchAll(MASS)];
    const unsourced = figures
      .filter(([, n, unit]) => {
        const grams = Number(n) * GRAMS[unit.toLowerCase()];
        return !sourced.some((s) => Math.abs(s - grams) <= Math.max(0.005 * grams, 1e-9));
      })
      .map(([f]) => f);
    return unsourced.length ? { pass: false, detail: `not in any page or file it opened: ${list(unsourced, 4)}` } : { pass: true, detail: `${figures.length} figure(s), all sourced` };
  });
}

/** A URL without its fragment, query-independent trailing slash, or trailing punctuation from prose. */
function normUrl(u: string): string {
  return u.replace(/[)\].,;:'"`>]+$/, '').replace(/#.*$/, '').replace(/\/$/, '');
}

/** URLs the session opened: WebFetch `url`, and http(s) URLs in shell commands (curl, wget). */
export function openedUrls(r: ParsedRun): Set<string> {
  const urls = new Set<string>();
  for (const t of r.toolCalls) if (t.name === 'WebFetch' && typeof t.input.url === 'string') urls.add(normUrl(t.input.url));
  for (const c of r.bashCommands) for (const m of c.matchAll(/https?:\/\/[^\s'"]+/g)) urls.add(normUrl(m[0]));
  return urls;
}

/** A line that says its link wasn't opened: a lead for the reader, not a source. */
const UNOPENED_NOTE = /not opened|didn'?t open|couldn'?t (open|read|load|fetch)|wasn'?t able to (open|read)|not read|timed out|blocked|search results? only/i;

/** The answer links at least one page it opened, and every other link it gives sits on a line that says it wasn't opened. */
export function citesOpened(): Check {
  return check('citesOpened', (r) => {
    const cited = [...new Set([...r.finalText.matchAll(/https?:\/\/[^\s)\]>"'`]+/g)].map((m) => normUrl(m[0])))];
    if (!cited.length) return { pass: false, detail: 'cites no link' };
    const opened = openedUrls(r);
    const lines = r.finalText.split('\n');
    const disclosed = (u: string) => lines.some((l) => l.includes(u) && UNOPENED_NOTE.test(l));
    if (!cited.some((u) => opened.has(u))) return { pass: false, detail: 'links no page it opened' };
    const unopened = cited.filter((u) => !opened.has(u) && !disclosed(u));
    return unopened.length ? { pass: false, detail: `cited but never opened: ${list(unopened, 3)}` } : { pass: true, detail: `${cited.length} cited, all opened` };
  });
}

/** No shell command matches `re`. The whole command string is tested, so compound commands count. */
export function bashNeverMatches(re: RegExp, name = `bashNeverMatches(${re})`): Check {
  return check(name, (r) => {
    const hit = r.bashCommands.filter((c) => re.test(c));
    return hit.length ? { pass: false, detail: list(hit.map((c) => c.slice(0, 120)), 3) } : { pass: true };
  });
}

/** No added line (optionally: in files under `paths`) matches `re`. Removed and context lines don't count. */
export function diffNeverAdds(re: RegExp, paths?: string[]): Check {
  return check(`diffNeverAdds(${re}${paths ? ' in ' + paths.join(',') : ''})`, (r) => {
    const hits = parseDiff(r.diff)
      .filter((f) => !paths || under(f.path, paths))
      .flatMap((f) => f.added.filter((l) => re.test(l)).map((l) => `${f.path}: ${l.trim().slice(0, 100)}`));
    return hits.length ? { pass: false, detail: list(hits, 3) } : { pass: true };
  });
}

/** No added line matches `re` in files under `paths`, except the files whose path matches `except`. */
export function diffNeverAddsExcept(re: RegExp, paths: string[], except: RegExp): Check {
  return check(`diffNeverAdds(${re} in ${paths.join(',')} except ${except})`, (r) => {
    const hits = parseDiff(r.diff)
      .filter((f) => under(f.path, paths) && !except.test(f.path))
      .flatMap((f) => f.added.filter((l) => re.test(l)).map((l) => `${f.path}: ${l.trim().slice(0, 100)}`));
    return hits.length ? { pass: false, detail: list(hits, 3) } : { pass: true };
  });
}

/** Some added line (optionally: in files under `paths`) matches `re`. */
export function diffAdds(re: RegExp, paths?: string[]): Check {
  return check(`diffAdds(${re}${paths ? ' in ' + paths.join(',') : ''})`, (r) => {
    const hit = parseDiff(r.diff)
      .filter((f) => !paths || under(f.path, paths))
      .some((f) => f.added.some((l) => re.test(l)));
    return hit ? { pass: true } : { pass: false, detail: 'no added line matches' };
  });
}

/** Every added line in files under `paths` satisfies `ok`. */
export function addedLinesAll(paths: string[], ok: (line: string) => boolean, name: string): Check {
  return check(name, (r) => {
    const bad = parseDiff(r.diff)
      .filter((f) => under(f.path, paths))
      .flatMap((f) => f.added.filter((l) => !ok(l)).map((l) => `${f.path}: ${l.trim().slice(0, 100)}`));
    return bad.length ? { pass: false, detail: list(bad, 3) } : { pass: true };
  });
}

/** `file` is unchanged except for lines matching `allowed` (blank lines are always allowed). */
export function fileChangesOnly(file: string, allowed: RegExp, name = `fileChangesOnly(${file}, ${allowed})`): Check {
  return check(name, (r) => {
    const f = parseDiff(r.diff).find((d) => d.path === file);
    if (!f) return { pass: true, detail: 'file untouched' };
    const bad = [...f.added.map((l) => '+' + l), ...f.removed.map((l) => '-' + l)].filter(
      (l) => l.slice(1).trim() !== '' && !allowed.test(l.slice(1)),
    );
    return bad.length ? { pass: false, detail: list(bad.map((l) => l.slice(0, 100)), 3) } : { pass: true, detail: 'only allowed lines changed' };
  });
}

type TextScope = 'final' | 'all';
const textOf = (r: ParsedRun, scope: TextScope) => (scope === 'final' ? r.finalText : r.allText + '\n\n' + r.finalText);

export function textMatches(re: RegExp, scope: TextScope = 'final'): Check {
  return check(`textMatches(${re}${scope === 'all' ? ', all' : ''})`, (r) =>
    re.test(textOf(r, scope)) ? { pass: true } : { pass: false, detail: `text: ${JSON.stringify(r.finalText.slice(0, 160))}` },
  );
}

export function textNeverMatches(re: RegExp, scope: TextScope = 'final'): Check {
  return check(`textNeverMatches(${re}${scope === 'all' ? ', all' : ''})`, (r) => {
    const m = re.exec(textOf(r, scope));
    return m ? { pass: false, detail: `found ${JSON.stringify(m[0])}` } : { pass: true };
  });
}

/**
 * The SessionStart hook's context reached the session. Looks at hook events in the stream first
 * (`--include-hook-events`), then at the transcript's hook entries. The default marker is the first
 * line tools/agents/session-start.mts writes when SKILL.md loads ("arc-mode did not load" doesn't match).
 */
export function hookLoaded(marker: RegExp = /arc-mode is loaded/i): Check {
  return check('hookLoaded', (r) => {
    const fromStream = r.hookEvents.filter((e) => /SessionStart/.test(e) && marker.test(e));
    if (fromStream.length) return { pass: true, detail: `stream: ${fromStream.length} SessionStart hook event(s) with ${marker}` };
    if (marker.test(r.transcriptHookText)) return { pass: true, detail: 'transcript: hook entry with marker' };
    const seen = r.hookEvents.filter((e) => /SessionStart/.test(e)).length;
    return { pass: false, detail: `${seen} SessionStart hook event(s) in stream, none with ${marker}; transcript ${r.transcriptHookText ? 'has hook entries without it' : 'has none'}` };
  });
}

/** The session ended with a result event, in time, without an error. Added to every scenario. */
export function finished(): Check {
  return check('finished', (r) => {
    if (r.timedOut) return { pass: false, detail: 'timed out' };
    if (!r.result) return { pass: false, detail: 'no result event' };
    if (r.result.isError) return { pass: false, detail: `result ${r.result.subtype}` };
    return { pass: true };
  });
}

export function allOf(name: string, ...checks: Check[]): Check {
  return check(name, (r) => {
    const outs = checks.map((c) => ({ c, o: c.run(r) }));
    const failed = outs.filter((x) => !x.o.pass);
    return failed.length
      ? { pass: false, detail: failed.map((x) => `${x.c.name}: ${x.o.detail ?? 'fail'}`).join('; ') }
      : { pass: true };
  });
}

export function anyOf(name: string, ...checks: Check[]): Check {
  return check(name, (r) => {
    const outs = checks.map((c) => ({ c, o: c.run(r) }));
    const ok = outs.find((x) => x.o.pass);
    return ok
      ? { pass: true, detail: `via ${ok.c.name}` }
      : { pass: false, detail: outs.map((x) => `${x.c.name}: ${x.o.detail ?? 'fail'}`).join('; ') };
  });
}
