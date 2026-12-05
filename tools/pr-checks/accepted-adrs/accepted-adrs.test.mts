import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from './accepted-adrs.mts';

const script = join(dirname(fileURLToPath(import.meta.url)), 'accepted-adrs.mts');
const ADR = 'systems/adr/0017-sync-mcu-rtos.md';

const adr = (status: string, decision = 'Zephyr.', deciders = 'Shri') => `# ADR-0017: Sync MCU firmware on Zephyr

- **Status:** ${status}
- **Date:** 2026-10-03
- **Deciders:** ${deciders}
- **Traces to:** SYS-01

## Decision

${decision}

## Consequences

The sync MCU builds with west.
`;

// A repo with one commit holding `files`; commit() adds a commit and returns its sha
function repo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'accepted-adrs-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  const commit = (changes: Record<string, string>) => {
    for (const [path, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit, base: commit(files) };
}

test('an edit to an accepted ADR without a note fails, at the first changed line', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted', 'FreeRTOS.') });
  const findings = check(r.dir, r.base, head);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, ADR);
  assert.equal(findings[0].line, 10);
  assert.match(findings[0].message, /ADR-0017 is Accepted/);
});

test('the same edit passes when its Status line records an Amended note', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted. Amended (2026-12-05, names the west manifest)', 'Zephyr, pinned in west.yml.') });
  assert.deepEqual(check(r.dir, r.base, head), []);
});

test('a change to the Status line alone passes: amended-by and superseded-by pointers', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const amended = r.commit({ [ADR]: adr('Accepted, amended by ADR-0058 (west manifest pinned)') });
  assert.deepEqual(check(r.dir, r.base, amended), []);
  const superseded = r.commit({ [ADR]: adr('Superseded by ADR-0059 (FreeRTOS)') });
  assert.deepEqual(check(r.dir, r.base, superseded), []);
});

test('changes to pointer fields alone pass: Amends, Supersedes, Superseded by, Traces to', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({
    [ADR]: adr('Accepted').replace('- **Traces to:** SYS-01', '- **Traces to:** SYS-01, SYS-04\n- **Amends:** ADR-0012 (names the watchdog)\n- **Supersedes:** ADR-0003'),
  });
  assert.deepEqual(check(r.dir, r.base, head), []);
});

test('a change to Deciders is not a pointer and needs a note', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted', 'Zephyr.', 'Shri, Yufeng') });
  assert.equal(check(r.dir, r.base, head).length, 1);
});

test('an earlier note does not cover a new edit', () => {
  const r = repo({ [ADR]: adr('Accepted. Amended (2026-11-01, fixes a link)') });
  const head = r.commit({ [ADR]: adr('Accepted. Amended (2026-11-01, fixes a link)', 'FreeRTOS.') });
  assert.equal(check(r.dir, r.base, head).length, 1);
});

test('a note without a reason does not count', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted. Amended (2026-12-05)', 'FreeRTOS.') });
  assert.equal(check(r.dir, r.base, head).length, 1);
});

test('other header lines are part of the record: changing the deciders needs a note', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted', 'Zephyr.', 'Shri, Yufeng') });
  assert.equal(check(r.dir, r.base, head)[0]?.line, 5);
});

test('proposed ADRs, the template, the index and new ADRs are not checked', () => {
  const proposed = 'systems/adr/0022-power-board.md';
  const r = repo({
    [proposed]: adr('Proposed'),
    'systems/adr/0000-template.md': adr('Accepted'),
    'systems/adr/README.md': '| ADR | Decision | Status |\n',
  });
  const head = r.commit({
    [proposed]: adr('Proposed', 'Something else.'),
    'systems/adr/0000-template.md': adr('Accepted', 'Template text.'),
    'systems/adr/README.md': '| ADR | Decision | Status |\n| 0058 | x | Accepted |\n',
    'systems/adr/0058-new.md': adr('Accepted'),
  });
  assert.deepEqual(check(r.dir, r.base, head), []);
});

test('only the change since the merge base counts, not edits that reached main after it', () => {
  const r = repo({ [ADR]: adr('Accepted'), 'notes.md': 'a\n' });
  r.git('checkout', '-q', '-b', 'topic');
  const head = r.commit({ 'notes.md': 'b\n' });
  r.git('checkout', '-q', 'main');
  const main = r.commit({ [ADR]: adr('Accepted', 'Edited on main.') });
  assert.deepEqual(check(r.dir, main, head), []);
});

test('the CLI exits 1 and annotates the line on GitHub Actions; 0 when clean', () => {
  const r = repo({ [ADR]: adr('Accepted') });
  const head = r.commit({ [ADR]: adr('Accepted', 'FreeRTOS.') });
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', PR_BASE: '', PR_HEAD: '' } });
  const bad = run(r.base, head);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^::error file=systems\/adr\/0017-sync-mcu-rtos.md,line=10,title=Accepted ADR edited::/m);
  assert.equal(run(r.base, r.base).status, 0);
  assert.equal(run('--base', r.base).status, 2);
});
