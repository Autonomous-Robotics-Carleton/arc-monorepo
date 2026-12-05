import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, vagueValues } from './vague-values.mts';

const script = join(dirname(fileURLToPath(import.meta.url)), 'vague-values.mts');
const REQ = 'systems/requirements/system.md';

test('~N, about, around, approximately, approx. and roughly are vague', () => {
  const found = (text: string) => vagueValues('systems/icd/x.md', text);
  assert.deepEqual(found('The watchdog trips after ~150 ms.'), ['~150 ms.']);
  assert.deepEqual(found('It stops in about 4 s'), ['about 4 s']);
  assert.deepEqual(found('Around 12 frames'), ['Around 12 frames']);
  assert.deepEqual(found('approximately 5 A, approx. 3 V and roughly 2 W'), ['approximately 5 A,', 'approx. 3 V', 'roughly 2 W']);
  assert.deepEqual(found('a pulse at ~ 100 Hz'), ['~ 100 Hz']);
});

test('not vague: exact values, words without a number, strikethrough and code', () => {
  const found = (text: string) => vagueValues('systems/icd/x.md', text);
  assert.deepEqual(found('The watchdog trips after 150 ms.'), []);
  assert.deepEqual(found('We talked about it around the bench.'), []);
  assert.deepEqual(found('~~150 ms~~ 200 ms'), []);
  assert.deepEqual(found('run `git diff HEAD~1` first'), []);
});

test('TBC or TBD in the same table cell, CSV field or sentence marks the value unknown', () => {
  assert.deepEqual(vagueValues(REQ, '| SYS-04 | ≤ 150 ms, TBC per RSK-09: ~1.35 m at 9 m/s | T |'), []);
  assert.deepEqual(vagueValues(REQ, '| SYS-04 | ~150 ms | TBC |'), ['~150 ms']);
  assert.deepEqual(vagueValues(REQ, 'The ramp takes ~150 ms (TBC). The stop takes ~2 s.'), ['~2 s.']);
  assert.deepEqual(vagueValues('systems/icd/a.csv', 'link,~500 Hz,TBD'), ['~500 Hz']);
  assert.deepEqual(vagueValues('systems/icd/a.csv', 'link,~500 Hz (TBD),x'), []);
});

test('shares and unit conversions are not values of their own', () => {
  assert.deepEqual(vagueValues(REQ, 'Top speed 9 m/s (~32 km/h).'), []);
  assert.deepEqual(vagueValues(REQ, 'The link runs at ~30% of its capacity.'), []);
  assert.deepEqual(vagueValues(REQ, 'The link runs at ~30 frames.'), ['~30 frames.']);
});

// A repo with one commit holding `files`; commit() adds a commit and returns its sha
function repo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'vague-values-'));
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

test('only values the change adds fail, at their line', () => {
  const r = repo({ [REQ]: 'old: about 3 s\nkeep\n' });
  const head = r.commit({ [REQ]: 'old: about 3 s\nkeep\nnew: ~150 ms\n' });
  assert.deepEqual(check(r.dir, r.base, head).map(f => [f.file, f.line]), [[REQ, 3]]);
});

test('a changed line that only carries a value over does not fail', () => {
  const r = repo({ [REQ]: '| SYS-04 | rolls ≤ 2 m (~150 ms watchdog) | T |\n' });
  const head = r.commit({ [REQ]: '| SYS-04 | rolls at most 2 m (~150 ms watchdog) | T |\n' });
  assert.deepEqual(check(r.dir, r.base, head), []);
});

test('files outside requirements, verification and the ICDs are not checked', () => {
  const r = repo({ 'systems/budgets/power-scenarios.md': 'a\n', 'systems/adr/0057-x.md': 'a\n' });
  const head = r.commit({ 'systems/budgets/power-scenarios.md': 'a\n~1.9 s\n', 'systems/adr/0057-x.md': 'a\nabout 10.9 m/s\n' });
  assert.deepEqual(check(r.dir, r.base, head), []);
});

test('the CLI exits 1 and annotates the line on GitHub Actions; 0 when clean', () => {
  const r = repo({ 'systems/icd/carrier-sync.md': 'pulse\n' });
  const head = r.commit({ 'systems/icd/carrier-sync.md': 'pulse\nPeriodic pulse (~100 Hz)\n' });
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', PR_BASE: '', PR_HEAD: '' } });
  const bad = run(r.base, head);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^::error file=systems\/icd\/carrier-sync.md,line=2,title=Vague value::"~100 Hz\)" is a vague value/m);
  assert.equal(run(r.base, r.base).status, 0);
  assert.equal(run('--base', r.base).status, 2);
});
