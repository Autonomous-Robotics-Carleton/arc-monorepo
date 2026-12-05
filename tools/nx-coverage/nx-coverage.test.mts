import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTest, uncovered } from './nx-coverage.mts';

test('test files: test folders and test names, in every language here', () => {
  for (const p of [
    'ground-station/tests/test_helper.py',
    'simulator/src/arc_sim/test/test_bridge.py',
    'firmware/sync-mcu/tests/safety/src/main.c',
    'ros/src/arc_bringup/test/test_target.launch.py',
    'libs/systems-model/src/checks.test.ts',
    'tools/split-check/split-check.test.mts',
    'x/y_test.cpp',
    'x/y.spec.ts',
  ]) assert.ok(isTest(p), p);
  for (const p of ['ground-station/helper.py', 'tools/testing.md', 'x/latest.py', 'x/contest/a.py', 'x/test.py']) assert.ok(!isTest(p), p);
});

test('a test file is covered by the project.json of any folder above it', () => {
  const paths = [
    'ros/project.json',
    'ros/src/arc_logging/test/test_logging.py',
    'ground-station/tests/test_helper.py',
    'simulator/src/arc_sim/test/test_bridge.py',
    'rosbag/test/test_x.py', // a sibling folder whose name starts with a project's
  ];
  assert.deepEqual(uncovered(paths), [
    'ground-station/tests/test_helper.py',
    'simulator/src/arc_sim/test/test_bridge.py',
    'rosbag/test/test_x.py',
  ]);
  assert.deepEqual(uncovered([...paths, 'project.json']), []); // a root project covers everything
});

test('CLI: exits 1 and names the file when a test is outside every project, 0 once a project covers it', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nx-coverage-'));
  const write = (p: string, s = '') => {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), s);
  };
  const script = join(dirname(fileURLToPath(import.meta.url)), 'nx-coverage.mts');
  const run = () => spawnSync(process.execPath, [script, '--root', repo], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  spawnSync('git', ['init', '-q'], { cwd: repo });
  write('tools/x/project.json', '{}');
  write('tools/x/x.test.mts');
  write('app/tests/test_app.py');

  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^app\/tests\/test_app\.py: test file outside every Nx project/m);
  assert.doesNotMatch(bad.stderr, /x\.test\.mts/);
  assert.match(bad.stdout, /^::error file=app\/tests\/test_app\.py,title=Nx coverage::/m);

  write('app/project.json', '{}');
  const good = run();
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /every test file is in an Nx project; 2 test files, 2 projects/);

  assert.equal(spawnSync(process.execPath, [script, '--bogus'], { encoding: 'utf8' }).status, 2);
});
