import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeConfigDir, findPstack, parseSource, sessionContext, stripFrontmatter } from './session-start.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'session-start.mjs');
const SKILL = '---\nname: arc-mode\ndescription: Team mode.\n---\n\n# arc-mode\n\nBody text.\n';

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'arc-session-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A repo with arc-mode's SKILL.md (unless skill is null) and a copy of the hook in tools/agents/. */
function fixtureRepo(dir: string, skill: string | null = SKILL): string {
  const root = join(dir, 'repo');
  mkdirSync(join(root, 'tools/agents'), { recursive: true });
  copyFileSync(script, join(root, 'tools/agents/session-start.mjs'));
  if (skill !== null) write(join(root, '.claude/skills/arc-mode/SKILL.md'), skill);
  return root;
}

/** A ~/.claude with pstack installed at the given install paths (whose poteto-mode is created when exists). */
function fixtureConfig(dir: string, installs: { exists: boolean }[]): string {
  const config = join(dir, 'home/.claude');
  const entries = installs.map(({ exists }, i) => {
    const installPath = join(dir, `cache/pstack/${i}`);
    if (exists) write(join(installPath, 'skills/poteto-mode/SKILL.md'), '# poteto-mode\n');
    return { scope: 'user', installPath };
  });
  write(join(config, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'pstack@cursor-plugins': entries } }));
  return config;
}

function runHook(root: string, home: string, input: string | null, env: Record<string, string> = {}) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, ...env };
  if (!('CLAUDE_CONFIG_DIR' in env)) delete childEnv.CLAUDE_CONFIG_DIR;
  return spawnSync(process.execPath, [join(root, 'tools/agents/session-start.mjs')], {
    input: input ?? undefined,
    stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: childEnv,
    cwd: tmpdir(), // not the repo: the hook finds the repo from its own path
  });
}

function contextOf(stdout: string): string {
  const out = JSON.parse(stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  return out.hookSpecificOutput.additionalContext;
}

test('stripFrontmatter: removes a leading frontmatter block', () => {
  assert.equal(stripFrontmatter('---\nname: a\ndescription: b\n---\n# Title\n'), '# Title\n');
  assert.equal(stripFrontmatter('---\nname: a\n---\n\n\n# Title\n'), '# Title\n');
  assert.equal(stripFrontmatter('---\n---\n# Title\n'), '# Title\n');
  assert.equal(stripFrontmatter('﻿---\nname: a\n---\n# Title\n'), '# Title\n');
  assert.equal(stripFrontmatter('---\nname: a\n---'), '');
});

test('stripFrontmatter: CRLF line endings', () => {
  assert.equal(stripFrontmatter('---\r\nname: a\r\ndescription: b\r\n---\r\n# Title\r\nline\r\n'), '# Title\r\nline\r\n');
});

test('stripFrontmatter: leaves text without frontmatter alone', () => {
  assert.equal(stripFrontmatter('# Title\n\nBody\n'), '# Title\n\nBody\n');
  // a thematic break later on, or a --- not on the first line, isn't frontmatter
  assert.equal(stripFrontmatter('# Title\n---\nmore\n---\n'), '# Title\n---\nmore\n---\n');
  assert.equal(stripFrontmatter('text\n---\nname: a\n---\n'), 'text\n---\nname: a\n---\n');
  // an unclosed block isn't stripped
  assert.equal(stripFrontmatter('---\nname: a\n# Title\n'), '---\nname: a\n# Title\n');
});

test('parseSource: passes source through, defaults to startup', () => {
  assert.equal(parseSource('{"source":"resume","session_id":"x"}'), 'resume');
  assert.equal(parseSource('{"source":"compact"}'), 'compact');
  assert.equal(parseSource('{}'), 'startup');
  assert.equal(parseSource(''), 'startup');
  assert.equal(parseSource('not json {'), 'startup');
  assert.equal(parseSource('null'), 'startup');
  assert.equal(parseSource('[1,2]'), 'startup');
  assert.equal(parseSource('"resume"'), 'startup');
  assert.equal(parseSource('{"source":42}'), 'startup');
  assert.equal(parseSource('{"source":""}'), 'startup');
});

test('findPstack: found, poteto-mode missing, json missing, json malformed', (t) => {
  const dir = tempDir(t);
  const found = fixtureConfig(join(dir, 'a'), [{ exists: true }]);
  assert.equal(findPstack(found), join(dir, 'a/cache/pstack/0/skills/poteto-mode/SKILL.md'));

  assert.equal(findPstack(fixtureConfig(join(dir, 'b'), [{ exists: false }])), undefined);
  assert.equal(findPstack(join(dir, 'nowhere/.claude')), undefined);

  const malformed = join(dir, 'c/.claude');
  write(join(malformed, 'plugins/installed_plugins.json'), '{"plugins": {');
  assert.equal(findPstack(malformed), undefined);

  const otherShape = join(dir, 'd/.claude');
  write(join(otherShape, 'plugins/installed_plugins.json'), '{"plugins": {"pstack@cursor-plugins": {"installPath": "/x"}}}');
  assert.equal(findPstack(otherShape), undefined);

  const noPstack = join(dir, 'e/.claude');
  write(join(noPstack, 'plugins/installed_plugins.json'), '{"version": 2, "plugins": {}}');
  assert.equal(findPstack(noPstack), undefined);
});

test('findPstack: takes the first install whose files are there', (t) => {
  const dir = tempDir(t);
  const config = fixtureConfig(dir, [{ exists: false }, { exists: true }]);
  assert.equal(findPstack(config), join(dir, 'cache/pstack/1/skills/poteto-mode/SKILL.md'));
});

test('claudeConfigDir: CLAUDE_CONFIG_DIR, else HOME/.claude', () => {
  assert.equal(claudeConfigDir({ HOME: '/h' }), '/h/.claude');
  assert.equal(claudeConfigDir({ HOME: '/h', CLAUDE_CONFIG_DIR: '/c' }), '/c');
});

test('sessionContext: header, then the skill body without frontmatter', (t) => {
  const dir = tempDir(t);
  const root = fixtureRepo(dir);
  const config = fixtureConfig(dir, [{ exists: true }]);
  const context = contextOf(sessionContext({ root, configDir: config, stdin: '{"source":"clear"}' }));
  assert.equal(
    context,
    'arc-mode is loaded (arc-monorepo SessionStart hook, source: clear). This repo\'s sessions work in arc-mode, described below.\n' +
      `pstack poteto-mode: ${join(dir, 'cache/pstack/0/skills/poteto-mode/SKILL.md')}\n` +
      `arc-mode playbooks: ${join(root, '.claude/skills/arc-mode/playbooks')}\n\n` +
      '# arc-mode\n\nBody text.\n',
  );
});

test('sessionContext: pstack not installed', (t) => {
  const dir = tempDir(t);
  const root = fixtureRepo(dir);
  const context = contextOf(sessionContext({ root, configDir: join(dir, 'none'), stdin: '' }));
  assert.match(context, /^arc-mode is loaded \(arc-monorepo SessionStart hook, source: startup\)/);
  assert.ok(
    context.includes(
      'pstack: not installed. arc-mode works without it; to add it: claude plugin install pstack@cursor-plugins --scope project\n',
    ),
  );
});

test('sessionContext: SKILL.md missing or empty says it did not load', (t) => {
  const dir = tempDir(t);
  const missing = contextOf(sessionContext({ root: fixtureRepo(join(dir, 'a'), null), configDir: join(dir, 'none'), stdin: '{}' }));
  assert.match(missing, /^arc-mode did not load: .*\.claude\/skills\/arc-mode\/SKILL\.md not found\. Tell the user\.\n/);
  assert.ok(!missing.includes('arc-mode is loaded'));

  const empty = contextOf(sessionContext({ root: fixtureRepo(join(dir, 'b'), '---\nname: arc-mode\n---\n\n'), configDir: join(dir, 'none'), stdin: '{}' }));
  assert.match(empty, /^arc-mode did not load: .*no content after its frontmatter\. Tell the user\./);
});

test('hook: stdout is exactly one JSON line, exit 0, whatever stdin is', (t) => {
  const dir = tempDir(t);
  const root = fixtureRepo(dir);
  const home = join(dir, 'home');
  for (const input of ['{"source":"resume"}', '', 'garbage', '{"source":', null]) {
    const r = runHook(root, home, input);
    assert.equal(r.status, 0, `stdin ${JSON.stringify(input)}: ${r.stderr}`);
    assert.equal(r.stderr, '');
    assert.ok(r.stdout.endsWith('\n'));
    assert.equal(r.stdout.trimEnd().split('\n').length, 1);
    const context = contextOf(r.stdout);
    assert.match(context, new RegExp(`source: ${input === '{"source":"resume"}' ? 'resume' : 'startup'}\\)`));
    assert.ok(context.includes('pstack: not installed'));
  }
});

test('hook: finds pstack through HOME and CLAUDE_CONFIG_DIR', (t) => {
  const dir = tempDir(t);
  const root = fixtureRepo(dir);
  fixtureConfig(dir, [{ exists: true }]); // dir/home/.claude
  const poteto = join(dir, 'cache/pstack/0/skills/poteto-mode/SKILL.md');
  assert.ok(contextOf(runHook(root, join(dir, 'home'), '{}').stdout).includes(`pstack poteto-mode: ${poteto}\n`));
  const viaConfigDir = runHook(root, join(dir, 'elsewhere'), '{}', { CLAUDE_CONFIG_DIR: join(dir, 'home/.claude') });
  assert.ok(contextOf(viaConfigDir.stdout).includes(`pstack poteto-mode: ${poteto}\n`));
});

test('hook: ARC_MODE_PSTACK=off hides an installed pstack', (t) => {
  const dir = tempDir(t);
  const root = fixtureRepo(dir);
  fixtureConfig(dir, [{ exists: true }]);
  const context = contextOf(runHook(root, join(dir, 'home'), '{}', { ARC_MODE_PSTACK: 'off' }).stdout);
  assert.ok(context.includes('pstack: not installed.'));
  assert.ok(!context.includes('pstack poteto-mode:'));
});

test('hook: SKILL.md missing still exits 0 with one JSON line', (t) => {
  const dir = tempDir(t);
  const r = runHook(fixtureRepo(dir, null), join(dir, 'home'), '{"source":"startup"}');
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trimEnd().split('\n').length, 1);
  assert.match(contextOf(r.stdout), /^arc-mode did not load: .*Tell the user\./);
});
