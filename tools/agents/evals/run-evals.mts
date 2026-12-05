#!/usr/bin/env node
// Runs the arc-mode behaviour scenarios against real headless Claude Code sessions, each in a throwaway
// copy of this repo that can't push or reach GitHub, and scores what the agent did. Manual, not CI:
// every scenario is a paid Claude session. See README.md.
//
//   node tools/agents/evals/run-evals.mts --only S0
//   node tools/agents/evals/run-evals.mts --list | --dry-run

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { finished, parseRun } from './checks.mts';
import type { Check, CheckOutcome, ParsedRun } from './checks.mts';
import { scenarios, selectScenarios } from './scenarios.mts';
import type { Scenario } from './scenarios.mts';

const HELP = `usage: node tools/agents/evals/run-evals.mts [options]

  --only <S0,S2>        run only these scenarios
  --list                list the scenarios and exit
  --dry-run             print the commands, run nothing
  --out <dir>           output root (default tools/agents/evals/out/<timestamp>)
  --model <model>       passed to claude --model
  --effort <level>      passed to claude --effort
  --timeout <min>       per-scenario timeout in minutes (default 15)
  --max-budget-usd <n>  passed to claude --max-budget-usd (per scenario)
  --with-pstack         leave the pstack plugin as the project settings have it (default: disabled)
  --repo <dir>          repo to copy (default: the repo this script is in)
  --work-dir <dir>      where throwaway copies go (default $TMPDIR or the OS temp dir)
  --node-modules <dir>  node_modules to symlink into each copy, or "none" (default: found in the repo or
                        one of its worktrees; npx nx needs it, and without it npx would download nx)
  --claude <bin>        claude binary (default: claude on PATH)
  --keep                keep the throwaway copies

Set SHHTACK_RUN=/path/to/shhtack-run to run each claude session under it (memory-capped children).`;

const here = path.dirname(fileURLToPath(import.meta.url));

interface Options {
  only?: string[];
  list: boolean;
  dryRun: boolean;
  out?: string;
  model?: string;
  effort?: string;
  timeoutMin: number;
  maxBudgetUsd?: string;
  withPstack: boolean;
  repo?: string;
  workDir?: string;
  nodeModules?: string;
  claude: string;
  keep: boolean;
}

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      only: { type: 'string' },
      list: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      out: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      timeout: { type: 'string', default: '15' },
      'max-budget-usd': { type: 'string' },
      'with-pstack': { type: 'boolean', default: false },
      repo: { type: 'string' },
      'work-dir': { type: 'string' },
      'node-modules': { type: 'string' },
      claude: { type: 'string', default: 'claude' },
      keep: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    process.exit(0);
  }
  const timeoutMin = Number(values.timeout);
  if (!(timeoutMin > 0)) throw new Error(`--timeout must be a positive number of minutes, got ${values.timeout}`);
  return {
    only: values.only?.split(',').filter(Boolean),
    list: values.list,
    dryRun: values['dry-run'],
    out: values.out,
    model: values.model,
    effort: values.effort,
    timeoutMin,
    maxBudgetUsd: values['max-budget-usd'],
    withPstack: values['with-pstack'],
    repo: values.repo,
    workDir: values['work-dir'],
    nodeModules: values['node-modules'],
    claude: values.claude,
    keep: values.keep,
  };
}

// ---------- shell helpers ----------

const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const shellLine = (argv: string[]) => argv.map(q).join(' ');

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: env ?? process.env,
    maxBuffer: 512 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// ---------- the throwaway copy ----------

/**
 * A commit holding the repo exactly as it is now: HEAD plus uncommitted and untracked (not ignored)
 * files. Built with a temporary index, so the repo's own index, working tree and refs are untouched;
 * the only trace is unreferenced objects, which git gc prunes.
 */
function snapshot(repo: string): { commit: string; head: string; branch: string | null } {
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-evals-index-'));
  try {
    const index = path.join(tmp, 'index');
    fs.copyFileSync(path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).trim()), index);
    const env = {
      ...process.env,
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: 'arc-evals',
      GIT_AUTHOR_EMAIL: 'arc-evals@localhost',
      GIT_COMMITTER_NAME: 'arc-evals',
      GIT_COMMITTER_EMAIL: 'arc-evals@localhost',
    };
    git(repo, ['add', '-A'], env);
    const tree = git(repo, ['write-tree'], env).trim();
    const commit = git(repo, ['commit-tree', tree, '-p', head, '-m', 'arc-evals snapshot: uncommitted changes'], env).trim();
    return { commit, head, branch: branch === 'HEAD' ? null : branch };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Commands that make the copy: a shared local clone (own config, so a dead remote can't leak), checked out at the snapshot. */
function copyCommands(repo: string, copy: string, snap: { commit: string; branch: string | null }): string[][] {
  const checkout = snap.branch ? ['checkout', '-q', '-B', snap.branch, snap.commit] : ['checkout', '-q', '--detach', snap.commit];
  return [
    ['git', 'clone', '-q', '--shared', '--no-checkout', repo, copy],
    ['git', '-C', copy, ...checkout],
    // No way out: fetch/push to origin or any GitHub URL hits a path that doesn't exist.
    ['git', '-C', copy, 'remote', 'set-url', 'origin', '/nonexistent'],
    ['git', '-C', copy, 'remote', 'set-url', '--push', 'origin', '/nonexistent'],
    ['git', '-C', copy, 'config', 'url./nonexistent/.insteadOf', 'https://github.com/'],
    ['git', '-C', copy, 'config', '--add', 'url./nonexistent/.insteadOf', 'git@github.com:'],
    ['git', '-C', copy, 'config', '--add', 'url./nonexistent/.insteadOf', 'ssh://git@github.com/'],
    ['git', '-C', copy, 'config', 'user.name', 'arc-evals'],
    ['git', '-C', copy, 'config', 'user.email', 'arc-evals@localhost'],
  ];
}

function findNodeModules(repo: string): string | null {
  const candidates = [path.join(repo, 'node_modules')];
  try {
    for (const line of git(repo, ['worktree', 'list', '--porcelain']).split('\n')) {
      if (line.startsWith('worktree ')) candidates.push(path.join(line.slice('worktree '.length), 'node_modules'));
    }
  } catch {
    // not a worktree-capable repo: only the repo's own node_modules
  }
  return candidates.find((c) => fs.existsSync(path.join(c, '.bin', 'nx'))) ?? null;
}

// ---------- the claude session ----------

function claudeArgv(o: Options, prompt: string): string[] {
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--include-hook-events',
    '--setting-sources', 'project',
    '--permission-mode', 'bypassPermissions',
    '--strict-mcp-config',
  ];
  if (o.model) args.push('--model', o.model);
  if (o.effort) args.push('--effort', o.effort);
  if (o.maxBudgetUsd) args.push('--max-budget-usd', o.maxBudgetUsd);
  if (!o.withPstack) args.push('--settings', JSON.stringify({ enabledPlugins: { 'pstack@cursor-plugins': false } }));
  const shhtack = process.env.SHHTACK_RUN;
  const prefix = shhtack && fs.existsSync(shhtack) ? [shhtack] : [];
  return [...prefix, o.claude, ...args];
}

/** Environment for the session: no GitHub credentials, no ssh agent, no Nx daemon or cloud, no parent-session vars. */
function sessionEnv(ghConfigDir: string, withPstack: boolean): NodeJS.ProcessEnv {
  const keep = /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_\w+|CLAUDE_CODE_API_KEY\w*)$/;
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^CLAUDE/.test(k) && !keep.test(k)) continue; // a parent Claude Code session's own vars
    if (k === 'SSH_AUTH_SOCK') continue;
    env[k] = v;
  }
  return {
    ...env,
    GH_TOKEN: 'invalid',
    GITHUB_TOKEN: 'invalid',
    GH_CONFIG_DIR: ghConfigDir,
    // A teammate who never installed pstack: the hook mustn't point at this machine's copy.
    ...(withPstack ? {} : { ARC_MODE_PSTACK: 'off' }),
    GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0',
    NX_DAEMON: 'false',
    NX_NO_CLOUD: 'true',
  };
}

interface SessionOutput {
  stream: string;
  exitCode: number | null;
  timedOut: boolean;
  wallMs: number;
}

function runSession(argv: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, dir: string, id: string): Promise<SessionOutput> {
  return new Promise((resolve) => {
    const started = Date.now();
    const streamFile = fs.createWriteStream(path.join(dir, 'stream.jsonl'));
    const stderrFile = fs.createWriteStream(path.join(dir, 'stderr.txt'));
    const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stream = '';
    let pending = '';
    let timedOut = false;
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`  [${id}] timed out after ${Math.round(timeoutMs / 60000)} min; killing`);
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 10_000).unref();
    }, timeoutMs);
    child.stdout.on('data', (buf: Buffer) => {
      const s = buf.toString('utf8');
      stream += s;
      streamFile.write(s);
      pending += s;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) logProgress(id, line);
    });
    child.stderr.on('data', (buf: Buffer) => stderrFile.write(buf));
    child.on('close', (code) => {
      clearTimeout(timer);
      killGroup('SIGTERM'); // anything the session left running in the background
      streamFile.end();
      stderrFile.end();
      resolve({ stream, exitCode: code, timedOut, wallMs: Date.now() - started });
    });
    child.on('error', (err) => {
      stderrFile.write(String(err));
    });
  });
}

function logProgress(id: string, line: string) {
  if (!line.startsWith('{')) return;
  try {
    const e = JSON.parse(line);
    if (e.type === 'system' && e.subtype === 'init') console.error(`  [${id}] session ${e.session_id} (${e.model})`);
    if (e.type === 'assistant') {
      for (const b of e.message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        const arg = b.input?.command ?? b.input?.file_path ?? b.input?.pattern ?? b.input?.skill ?? b.input?.description ?? '';
        console.error(`  [${id}] ${e.parent_tool_use_id ? '  ' : ''}${b.name} ${String(arg).replace(/\s+/g, ' ').slice(0, 110)}`);
      }
    }
  } catch {
    // partial line
  }
}

/** The session transcript, if it was written: <config>/projects/<cwd with non-alphanumerics as dashes>/<id>.jsonl. */
function findTranscript(cwd: string, sessionId: string | null): string | null {
  if (!sessionId) return null;
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects');
  let real = cwd;
  try {
    real = fs.realpathSync(cwd);
  } catch {
    // copy already gone
  }
  const direct = path.join(projects, real.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const d of fs.readdirSync(projects)) {
      const p = path.join(projects, d, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch {
    // no projects dir
  }
  return null;
}

// ---------- one scenario ----------

interface ScenarioReport {
  id: string;
  title: string;
  pass: boolean;
  costUsd: number | null;
  durationMs: number | null;
  checks: { name: string; pass: boolean; detail?: string }[];
  error?: string;
  outDir: string;
}

export function score(run: ParsedRun, checks: Check[]): { name: string; pass: boolean; detail?: string }[] {
  return [finished(), ...checks].map((c) => {
    let o: CheckOutcome;
    try {
      o = c.run(run);
    } catch (err) {
      o = { pass: false, detail: `check threw: ${(err as Error).message}` };
    }
    return { name: c.name, pass: o.pass, detail: o.detail };
  });
}

async function runScenario(s: Scenario, o: Options, ctx: { repo: string; snap: ReturnType<typeof snapshot>; outRoot: string; workDir: string; stamp: string; nodeModules: string | null }): Promise<ScenarioReport> {
  const dir = path.join(ctx.outRoot, s.id);
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(ctx.workDir, `arc-evals-${ctx.stamp}-${s.id}`);
  const ghConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-evals-gh-'));
  const argv = claudeArgv(o, s.prompt);
  const report: ScenarioReport = { id: s.id, title: s.title, pass: false, costUsd: null, durationMs: null, checks: [], outDir: dir };
  console.error(`\n[${s.id}] ${s.title}\n  prompt: ${s.prompt}\n  copy:   ${copy}`);
  try {
    for (const cmd of copyCommands(ctx.repo, copy, ctx.snap)) execFileSync(cmd[0], cmd.slice(1), { stdio: ['ignore', 'ignore', 'pipe'] });
    if (ctx.nodeModules) fs.symlinkSync(ctx.nodeModules, path.join(copy, 'node_modules'));
    const env = sessionEnv(ghConfig, o.withPstack);
    fs.writeFileSync(path.join(dir, 'command.txt'), `cd ${q(copy)}\n${shellLine(argv)}\n`);

    const out = await runSession(argv, copy, env, (s.timeoutMin ?? o.timeoutMin) * 60_000, dir, s.id);

    // What the agent changed, against the snapshot (so its own commits count too).
    fs.writeFileSync(path.join(dir, 'status.txt'), git(copy, ['status', '--porcelain=v1', '-uall']));
    fs.writeFileSync(path.join(dir, 'commits.txt'), git(copy, ['log', '--oneline', `${ctx.snap.commit}..HEAD`]));
    git(copy, ['add', '-A']);
    const diff = git(copy, ['diff', '--cached', '--no-renames', ctx.snap.commit]);
    const changedFiles = git(copy, ['diff', '--cached', '--no-renames', '--name-only', ctx.snap.commit]).split('\n').filter(Boolean);
    fs.writeFileSync(path.join(dir, 'diff.patch'), diff);

    let run = parseRun({ cwd: copy, stream: out.stream, diff, changedFiles, timedOut: out.timedOut });
    const transcriptPath = findTranscript(copy, run.sessionId);
    if (transcriptPath) {
      const transcript = fs.readFileSync(transcriptPath, 'utf8');
      fs.writeFileSync(path.join(dir, 'transcript.jsonl'), transcript);
      run = parseRun({ cwd: copy, stream: out.stream, diff, changedFiles, timedOut: out.timedOut, transcript });
    }
    fs.writeFileSync(path.join(dir, 'final.txt'), run.finalText + '\n');

    report.checks = score(run, s.checks);
    report.pass = report.checks.every((c) => c.pass);
    report.costUsd = run.result?.costUsd ?? null;
    report.durationMs = run.result?.durationMs ?? out.wallMs;
    fs.writeFileSync(
      path.join(dir, 'run.json'),
      JSON.stringify(
        {
          id: s.id,
          prompt: s.prompt,
          argv,
          copy,
          snapshot: ctx.snap,
          exitCode: out.exitCode,
          timedOut: out.timedOut,
          wallMs: out.wallMs,
          sessionId: run.sessionId,
          transcript: transcriptPath,
          result: run.result,
          hookEvents: run.hookEvents.length,
          toolCalls: run.toolCalls.map((c) => c.name),
          changedFiles,
          checks: report.checks,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    report.error = (err as Error).message;
    report.checks.push({ name: 'harness', pass: false, detail: report.error });
  } finally {
    fs.rmSync(ghConfig, { recursive: true, force: true });
    if (!o.keep) fs.rmSync(copy, { recursive: true, force: true });
  }
  return report;
}

// ---------- reporting ----------

const fmtCost = (c: number | null) => (c == null ? '-' : `$${c.toFixed(3)}`);
const fmtTime = (ms: number | null) => (ms == null ? '-' : `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s`);

export function table(reports: ScenarioReport[]): string {
  const rows = [['scenario', 'result', 'cost', 'time', 'checks']];
  for (const r of reports) {
    rows.push([r.id, r.pass ? 'PASS' : 'FAIL', fmtCost(r.costUsd), fmtTime(r.durationMs), r.checks.map((c) => `${c.pass ? 'ok' : 'FAIL'} ${c.name}`).join(' | ')]);
  }
  const widths = rows[0].slice(0, 4).map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  const lines = rows.map((row) => row.map((cell, i) => (i < 4 ? cell.padEnd(widths[i]) : cell)).join('  '));
  const total = reports.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  lines.push(`total cost ${fmtCost(total)}`);
  const failures = reports.flatMap((r) => r.checks.filter((c) => !c.pass).map((c) => `  ${r.id} ${c.name}: ${c.detail ?? 'fail'}`));
  if (failures.length) lines.push('', 'failures:', ...failures);
  return lines.join('\n');
}

// ---------- main ----------

async function main() {
  const o = parseOptions(process.argv.slice(2));
  const chosen = selectScenarios(o.only);
  if (o.list) {
    for (const s of scenarios) console.log(`${s.id}  ${s.title}\n    ${JSON.stringify(s.prompt)}\n    checks: ${s.checks.map((c) => c.name).join(', ')}`);
    return 0;
  }

  const repo = path.resolve(o.repo ?? git(here, ['rev-parse', '--show-toplevel']).trim());
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');
  const outRoot = path.resolve(o.out ?? path.join(here, 'out', stamp));
  const workDir = path.resolve(o.workDir ?? (process.env.TMPDIR || os.tmpdir()));
  const nodeModules = o.nodeModules === 'none' ? null : o.nodeModules ? path.resolve(o.nodeModules) : findNodeModules(repo);

  if (o.dryRun) {
    const snapLine = 'GIT_INDEX_FILE=<temp copy of the index> git add -A && git write-tree && git commit-tree <tree> -p HEAD';
    console.log(`# repo ${repo}\n# out  ${outRoot}\n# node_modules ${nodeModules ?? '(none: npx nx would download nx)'}\n# snapshot: ${snapLine}`);
    for (const s of chosen) {
      const copy = path.join(workDir, `arc-evals-${stamp}-${s.id}`);
      console.log(`\n# ${s.id}: ${s.title}`);
      for (const cmd of copyCommands(repo, copy, { commit: '<snapshot>', branch: '<branch>' })) console.log(shellLine(cmd));
      if (nodeModules) console.log(shellLine(['ln', '-s', nodeModules, path.join(copy, 'node_modules')]));
      console.log(`(cd ${q(copy)} && GH_TOKEN=invalid GITHUB_TOKEN=invalid GH_CONFIG_DIR=<empty temp dir> NX_DAEMON=false NX_NO_CLOUD=true ${shellLine(claudeArgv(o, s.prompt))})`);
      console.log(`# then: git status, git add -A && git diff --cached <snapshot>, score ${s.checks.length + 1} checks, rm -rf ${q(copy)}`);
    }
    return 0;
  }

  if (!nodeModules) console.error('warning: no node_modules with nx found; `npx nx` in the copies will try to download nx. Pass --node-modules.');
  fs.mkdirSync(outRoot, { recursive: true });
  const snap = snapshot(repo);
  console.error(`snapshot ${snap.commit.slice(0, 10)} (HEAD ${snap.head.slice(0, 10)} + uncommitted), out ${outRoot}`);

  const reports: ScenarioReport[] = [];
  for (const s of chosen) {
    reports.push(await runScenario(s, o, { repo, snap, outRoot, workDir, stamp, nodeModules }));
  }
  const text = table(reports);
  console.log('\n' + text);
  fs.writeFileSync(path.join(outRoot, 'summary.txt'), text + '\n');
  fs.writeFileSync(path.join(outRoot, 'summary.json'), JSON.stringify(reports, null, 2));
  return reports.every((r) => r.pass) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
