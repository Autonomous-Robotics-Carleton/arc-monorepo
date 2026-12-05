#!/usr/bin/env node
// Checks the repo's Claude Code setup: the skills in .claude/skills/ (Agent
// Skills frontmatter, relative links), .claude/settings.json and the files its
// hooks run, the .gitignore rules that keep personal settings out of git, and
// the SessionStart hook's output. Prints one line per problem and exits 1.
//
//   npx nx check agents
//   node tools/agents/check-agents.mts [repo root]
//
// Runs under nx with Node 22 (.nvmrc). The hook it checks is plain .mjs.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { devNull } from 'node:os';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Agent Skills spec, https://agentskills.io/specification
const NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
const COMPATIBILITY_MAX = 500;
// Claude Code saves a hook's additionalContext over this many characters to a
// file and shows Claude only a 2,000-character preview (code.claude.com/docs/en/hooks)
export const CONTEXT_MAX = 10_000;

/** What to tell git check-ignore about, and whether it must be ignored. */
export const IGNORE_RULES: { path: string; ignored: boolean; why: string }[] = [
  { path: '.claude/settings.local.json', ignored: true, why: 'personal Claude Code settings' },
  { path: '.claude/worktrees/x', ignored: true, why: "Claude Code's worktrees" },
  { path: '.claude/settings.json', ignored: false, why: 'the shared project settings' },
  { path: '.claude/skills/arc-mode/SKILL.md', ignored: false, why: 'the shared skills' },
];

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value.replace(/\s+#.*$/, ''); // a plain scalar's trailing comment
}

/**
 * The top-level `key: value` pairs of a leading YAML frontmatter block, or
 * undefined when there isn't one. Minimal: quoted values, `|`/`>` block
 * scalars and indented continuation lines; nested maps come back as raw text.
 */
export function parseFrontmatter(text: string): Record<string, string> | undefined {
  const m = text.replace(/^﻿/, '').match(/^---[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n|$)/);
  if (!m) return undefined;
  const lines = m[1].split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/);
    if (!kv) continue;
    const head = (kv[2] ?? '').trim();
    const more: string[] = [];
    while (i + 1 < lines.length && (/^[ \t]/.test(lines[i + 1]) || lines[i + 1].trim() === '')) more.push(lines[++i]);
    while (more.length && more[more.length - 1].trim() === '') more.pop();
    const block = head.match(/^([|>])[-+]?\d*$/);
    if (block) {
      const indent = Math.min(...more.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)![0].length));
      const body = more.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
      fields[kv[1]] = block[1] === '|' ? body.join('\n') : body.map((l) => l.trim()).join(' ').trim();
    } else {
      fields[kv[1]] = unquote([head, ...more.map((l) => l.trim())].filter(Boolean).join(' '));
    }
  }
  return fields;
}

const rel = (root: string, path: string) => relative(root, path) || '.';

function skillDirs(root: string): string[] {
  const dir = join(root, '.claude/skills');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(dir, e.name))
    .sort();
}

/** Every SKILL.md has Agent Skills frontmatter whose name matches its folder. */
export function checkSkills(root: string): string[] {
  const problems: string[] = [];
  for (const dir of skillDirs(root)) {
    const file = join(dir, 'SKILL.md');
    const shown = rel(root, file);
    const folder = dir.split(/[\\/]/).pop()!;
    if (!existsSync(file)) {
      problems.push(`${shown}: missing; every folder in .claude/skills/ is a skill and needs a SKILL.md (or remove the folder)`);
      continue;
    }
    const fm = parseFrontmatter(readFileSync(file, 'utf8'));
    if (!fm) {
      problems.push(`${shown}: no YAML frontmatter; start the file with ---, name: ${folder}, description: ..., ---`);
      continue;
    }
    const name = fm.name ?? '';
    if (!name) problems.push(`${shown}: frontmatter has no name; add name: ${folder}`);
    else {
      if (name.length > NAME_MAX) problems.push(`${shown}: name is ${name.length} characters; keep it to ${NAME_MAX}`);
      if (!/^[a-z0-9-]+$/.test(name)) problems.push(`${shown}: name "${name}" may only use lowercase letters, digits and hyphens`);
      if (name.startsWith('-') || name.endsWith('-')) problems.push(`${shown}: name "${name}" must not start or end with a hyphen`);
      if (name.includes('--')) problems.push(`${shown}: name "${name}" must not contain consecutive hyphens (--)`);
      if (name !== folder) problems.push(`${shown}: name "${name}" must match its folder; rename one so both are "${folder}" or the name`);
    }
    const description = (fm.description ?? '').trim();
    if (!description) problems.push(`${shown}: frontmatter has no description; add one saying what the skill does and when to use it`);
    else if (description.length > DESCRIPTION_MAX)
      problems.push(`${shown}: description is ${description.length} characters; shorten it to ${DESCRIPTION_MAX}`);
    if (fm.compatibility !== undefined && (!fm.compatibility.trim() || fm.compatibility.length > COMPATIBILITY_MAX))
      problems.push(`${shown}: compatibility must be 1-${COMPATIBILITY_MAX} characters`);
  }
  return problems;
}

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : markdownFiles(path);
      return e.name.endsWith('.md') ? [path] : [];
    })
    .sort();
}

/** The link targets in markdown, with their line numbers; code blocks and code spans are skipped. */
export function markdownLinks(text: string): { line: number; target: string }[] {
  const links: { line: number; target: string }[] = [];
  let fence: string | undefined;
  text.split(/\r?\n/).forEach((raw, i) => {
    const marker = raw.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = undefined;
      return;
    }
    if (marker) {
      fence = marker[1];
      return;
    }
    const line = raw.replace(/(`+)[\s\S]*?\1/g, (s) => ' '.repeat(s.length));
    for (const m of line.matchAll(/\]\(\s*(<[^>]*>|[^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g))
      links.push({ line: i + 1, target: m[1].replace(/^<|>$/g, '') });
    const def = line.match(/^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/);
    if (def) links.push({ line: i + 1, target: def[1].replace(/^<|>$/g, '') });
  });
  return links;
}

/** Every relative link in .claude/skills/**.md points at a file or folder that exists. */
export function checkLinks(root: string): { problems: string[]; count: number } {
  const problems: string[] = [];
  let count = 0;
  for (const file of markdownFiles(join(root, '.claude/skills'))) {
    for (const { line, target } of markdownLinks(readFileSync(file, 'utf8'))) {
      if (!target || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // anchors, http(s), mailto...
      count++;
      let path = target.replace(/[?#].*$/, '');
      try {
        path = decodeURIComponent(path);
      } catch {
        // keep it as written
      }
      const resolved = path.startsWith('/') ? join(root, path) : resolve(dirname(file), path);
      if (!existsSync(resolved))
        problems.push(`${rel(root, file)}:${line}: link to ${target} doesn't resolve (${rel(root, resolved)}); fix the path or add the file`);
    }
  }
  return { problems, count };
}

function commandsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) =>
    key === 'command' && typeof v === 'string' ? [v] : commandsIn(v),
  );
}

/**
 * .claude/settings.json parses, and every $CLAUDE_PROJECT_DIR/<path> a command
 * runs exists and isn't TypeScript (Claude Code runs it with the user's node).
 */
export function checkSettings(root: string): { problems: string[]; count: number } {
  const file = join(root, '.claude/settings.json');
  const shown = rel(root, file);
  if (!existsSync(file)) return { problems: [`${shown}: missing; restore it from git`], count: 0 };
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { problems: [`${shown}: not valid JSON (${(err as Error).message}); fix the syntax`], count: 0 };
  }
  const problems: string[] = [];
  let count = 0;
  for (const command of commandsIn(settings)) {
    for (const m of command.matchAll(/\$\{?CLAUDE_PROJECT_DIR\}?\/([^"'\s]+)/g)) {
      count++;
      if (!existsSync(join(root, m[1])))
        problems.push(`${shown}: command \`${command}\` runs ${m[1]}, which doesn't exist; add the file or fix the path`);
      if (/\.[cm]?tsx?$/.test(m[1]))
        problems.push(
          `${shown}: command \`${command}\` runs ${m[1]}, a TypeScript file; a teammate's node may be older than 22.18 (package.json allows >=20), which can't run TypeScript, so write it as .mjs`,
        );
    }
  }
  return { problems, count };
}

/** .gitignore keeps personal Claude Code files out of git and the shared ones in. */
export function checkGitIgnore(root: string): string[] {
  const problems: string[] = [];
  for (const rule of IGNORE_RULES) {
    // --no-index: test the rules themselves, even for files git already tracks;
    // no excludesFile: only the repo's rules, not the user's global ignore file
    const r = spawnSync('git', ['-c', `core.excludesFile=${devNull}`, 'check-ignore', '--no-index', '-q', rule.path], {
      cwd: root,
      encoding: 'utf8',
    });
    if (r.status !== 0 && r.status !== 1) {
      problems.push(`.gitignore: git check-ignore ${rule.path} failed (${(r.stderr || r.error?.message || '').trim()}); run it from a git checkout`);
      continue;
    }
    const ignored = r.status === 0;
    if (ignored !== rule.ignored)
      problems.push(
        rule.ignored
          ? `.gitignore: ${rule.path} isn't ignored but must be (${rule.why}); keep .claude/* in .gitignore`
          : `.gitignore: ${rule.path} is ignored but must be tracked (${rule.why}); keep !.claude/settings.json and !.claude/skills/ after .claude/*`,
      );
  }
  return problems;
}

/** The SessionStart hook prints one JSON object that loads arc-mode, within Claude Code's context cap. */
export function checkHook(root: string): string[] {
  const script = join(root, 'tools/agents/session-start.mjs');
  const shown = rel(root, script);
  if (!existsSync(script)) return [`${shown}: missing; the SessionStart hook in .claude/settings.json runs it`];
  const r = spawnSync(process.execPath, [script], { input: '{"source":"startup"}', encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) return [`${shown}: exited ${r.status ?? r.signal} (${(r.stderr || '').trim()}); the hook must always exit 0`];
  const lines = r.stdout.split('\n').filter((l) => l.trim());
  if (lines.length !== 1) return [`${shown}: printed ${lines.length} lines; it must print exactly one JSON object`];
  let out: { hookSpecificOutput?: { hookEventName?: unknown; additionalContext?: unknown } };
  try {
    out = JSON.parse(lines[0]);
  } catch {
    return [`${shown}: output isn't JSON: ${lines[0].slice(0, 200)}`];
  }
  const problems: string[] = [];
  const hso = out?.hookSpecificOutput;
  if (hso?.hookEventName !== 'SessionStart') problems.push(`${shown}: hookSpecificOutput.hookEventName must be "SessionStart"`);
  const context = typeof hso?.additionalContext === 'string' ? hso.additionalContext : '';
  if (!context.includes('arc-mode is loaded'))
    problems.push(`${shown}: arc-mode didn't load: ${context.split('\n')[0] || 'no additionalContext'}`);
  else if (context.length > CONTEXT_MAX)
    problems.push(
      `${shown}: additionalContext is ${context.length} characters; Claude Code shows only a preview over ${CONTEXT_MAX}, so shorten .claude/skills/arc-mode/SKILL.md (move detail into playbooks/)`,
    );
  return problems;
}

export function checkAgents(root: string): { problems: string[]; summary: string } {
  const skills = skillDirs(root).length;
  const links = checkLinks(root);
  const settings = checkSettings(root);
  const problems = [
    ...checkSkills(root),
    ...links.problems,
    ...settings.problems,
    ...checkGitIgnore(root),
    ...checkHook(root),
  ];
  const summary = `${skills} skill(s), ${links.count} relative link(s), ${settings.count} hook path(s), ${IGNORE_RULES.length} ignore rules, SessionStart hook: no problems`;
  return { problems, summary };
}

function isMain(): boolean {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const root = resolve(process.argv[2] ?? repoRoot);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`${root}: not a folder`);
    process.exit(2);
  }
  const { problems, summary } = checkAgents(root);
  if (problems.length) {
    for (const p of problems) console.error(p);
    console.error(`\n${problems.length} problem(s) in the agent setup (.claude/, tools/agents/)`);
    process.exit(1);
  }
  console.log(summary);
}
