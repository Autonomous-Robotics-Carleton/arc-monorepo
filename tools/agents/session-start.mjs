#!/usr/bin/env node
// Claude Code SessionStart hook (.claude/settings.json): loads arc-mode
// (.claude/skills/arc-mode/SKILL.md) into the session as additionalContext,
// with where pstack's poteto-mode is installed, if it is.
//
// Plain JavaScript, not TypeScript: Claude Code runs it with whatever `node`
// the teammate has, and Node before 22.18 can't run .mts files.
//
// Reads the event JSON on stdin and prints exactly one JSON object on stdout.
// It never fails: whatever goes wrong, it exits 0 and says so in the context,
// so the session starts and Claude can tell the user.
//
//   echo '{"source":"startup"}' | node tools/agents/session-start.mjs

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PSTACK_PLUGIN = 'pstack@cursor-plugins';

/** The repo root: two folders up from this script, wherever the hook is run from. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * The markdown after a leading YAML frontmatter block (`---` ... `---`), if there is one.
 * @param {string} text
 * @returns {string}
 */
export function stripFrontmatter(text) {
  const body = text.replace(/^﻿/, '').replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '');
  return body.replace(/^(?:[ \t]*\r?\n)+/, '');
}

/**
 * The event's `source` (startup, resume, clear, compact...), from stdin text that may be empty or not JSON.
 * @param {string} stdin
 * @returns {string}
 */
export function parseSource(stdin) {
  let event;
  try {
    event = JSON.parse(stdin);
  } catch {
    return 'startup';
  }
  const source = event && typeof event === 'object' ? event.source : undefined;
  return typeof source === 'string' && source ? source : 'startup';
}

/**
 * Claude Code's config folder: $CLAUDE_CONFIG_DIR, else ~/.claude.
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function claudeConfigDir(env) {
  return env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude');
}

/**
 * Path of pstack's poteto-mode SKILL.md, or undefined when pstack isn't installed for this user.
 * @param {string} configDir
 * @returns {string | undefined}
 */
export function findPstack(configDir) {
  try {
    const installed = JSON.parse(readFileSync(join(configDir, 'plugins/installed_plugins.json'), 'utf8'));
    const entries = installed?.plugins?.[PSTACK_PLUGIN];
    if (!Array.isArray(entries)) return undefined;
    // One entry per scope it's installed at; take the first whose files are there
    for (const entry of entries) {
      const installPath = entry?.installPath;
      if (typeof installPath !== 'string') continue;
      const skill = join(installPath, 'skills/poteto-mode/SKILL.md');
      if (existsSync(skill)) return skill;
    }
  } catch {
    // no file, or not JSON: not installed
  }
  return undefined;
}

/**
 * @param {string} additionalContext
 * @returns {string} the hook's whole stdout: one JSON object on one line
 */
function hookOutput(additionalContext) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }) + '\n';
}

/**
 * The hook's whole stdout.
 * @param {{ root: string, configDir: string, stdin: string, pstackOff?: boolean }} opts
 * @returns {string}
 */
export function sessionContext(opts) {
  const source = parseSource(opts.stdin);
  const skillDir = join(opts.root, '.claude/skills/arc-mode');
  const skillFile = join(skillDir, 'SKILL.md');
  // ARC_MODE_PSTACK=off: act as if pstack isn't installed (it may be installed but disabled for this session).
  const pstack = opts.pstackOff ? undefined : findPstack(opts.configDir);
  const pstackLine = pstack
    ? `pstack poteto-mode: ${pstack}\n`
    : `pstack: not installed. arc-mode works without it; to add it: claude plugin install ${PSTACK_PLUGIN} --scope project\n`;

  try {
    const body = stripFrontmatter(readFileSync(skillFile, 'utf8'));
    if (!body.trim()) throw new Error(`${skillFile} has no content after its frontmatter`);
    return hookOutput(
      `arc-mode is loaded (arc-monorepo SessionStart hook, source: ${source}). This repo's sessions work in arc-mode, described below.\n` +
        pstackLine +
        `arc-mode playbooks: ${join(skillDir, 'playbooks')}\n\n` +
        body,
    );
  } catch (err) {
    const reason = err?.code === 'ENOENT' ? `${skillFile} not found` : String(err?.message ?? err);
    return hookOutput(`arc-mode did not load: ${reason}. Tell the user.\n` + pstackLine);
  }
}

/** @returns {string} */
function readStdin() {
  if (process.stdin.isTTY) return '';
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** @returns {boolean} */
function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  let out;
  try {
    out = sessionContext({ root: repoRoot, configDir: claudeConfigDir(process.env), stdin: readStdin(), pstackOff: process.env.ARC_MODE_PSTACK === 'off' });
  } catch (err) {
    out = hookOutput(`arc-mode did not load: ${String(err?.message ?? err)}. Tell the user.\n`);
  }
  process.stdout.write(out);
  process.exitCode = 0;
}
