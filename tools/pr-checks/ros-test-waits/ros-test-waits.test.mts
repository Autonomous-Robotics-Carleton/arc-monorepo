import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addedSleeps, isRosTest } from './ros-test-waits.mts';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'ros-test-waits.mts');

const diff = (path: string, start: number, added: string[], removed: string[] = []) => [
  `diff --git ${path} ${path}`,
  `--- ${path}`,
  `+++ ${path}`,
  `@@ -${start},${removed.length} +${start},${added.length} @@`,
  ...removed.map(l => `-${l}`),
  ...added.map(l => `+${l}`),
].join('\n');

test('ROS tests are the test folders under ros/src/', () => {
  assert.ok(isRosTest('ros/src/arc_logging/test/test_process.py'));
  assert.ok(isRosTest('ros/src/arc_control/test/test_control_node.cpp'));
  assert.ok(!isRosTest('ros/src/arc_testing/arc_testing/__init__.py'));
  assert.ok(!isRosTest('ros/src/arc_logging/arc_logging/node.py'));
  assert.ok(!isRosTest('simulator/tests/test_bridge.py'));
});

test('flags each sleep a change adds, at its line in the new file', () => {
  const findings = addedSleeps(diff('ros/src/arc_logging/test/test_process.py', 40, [
    "        wait_for(node, 'recording to')", // 40
    '        time.sleep(1.0)', // 41
    '        await asyncio.sleep(0.5)', // 42
    '        sleep(2)', // 43
  ]));
  assert.deepEqual(findings.map(f => f.line), [41, 42, 43]);
  assert.equal(findings[0].path, 'ros/src/arc_logging/test/test_process.py');
  assert.equal(findings[0].text, 'time.sleep(1.0)');
});

test('C++ sleeps in ROS tests too', () => {
  const findings = addedSleeps(diff('ros/src/arc_control/test/test_control_node.cpp', 10, [
    '  std::this_thread::sleep_for(100ms);',
    '  usleep(1000);',
    '  executor_.spin_some(5ms);',
  ]));
  assert.deepEqual(findings.map(f => f.line), [10, 11]);
});

test('passes removed lines, comments, meant sleeps and code outside the tests', () => {
  const findings = [
    addedSleeps(diff('ros/src/arc_logging/test/test_process.py', 5,
      ['        wait_for(node, "recording to")'], ['        time.sleep(1.0)'])),
    addedSleeps(diff('ros/src/arc_logging/test/test_process.py', 5, [
      '        # not time.sleep(1.0): wait for the line',
      '        time.sleep(1.0)  # sleep-ok: watching for what mustn\'t happen',
    ])),
    addedSleeps(diff('ros/src/arc_control/test/a.cpp', 5, ['  // no sleep_for(1s) here'])),
    addedSleeps(diff('ros/src/arc_testing/arc_testing/__init__.py', 5, ['        time.sleep(PERIOD_S)'])),
    addedSleeps(diff('ros/src/arc_logging/test/README.md', 5, ['time.sleep(1) is never the answer'])),
  ];
  assert.deepEqual(findings.flat(), []);
});

test('reads every file and hunk of a diff', () => {
  const findings = addedSleeps([
    diff('ros/src/a/test/one.py', 3, ['time.sleep(1)']),
    '@@ -20,0 +21,2 @@',
    '+x = 1',
    '+time.sleep(2)',
    diff('ros/src/b/test/two.py', 7, ['time.sleep(3)']),
  ].join('\n'));
  assert.deepEqual(findings.map(f => `${f.path}:${f.line}`),
    ['ros/src/a/test/one.py:3', 'ros/src/a/test/one.py:22', 'ros/src/b/test/two.py:7']);
});

test('on a repository: fails on a commit that adds a sleep, passes on one that removes it', () => {
  const repo = mkdtempSync(join(tmpdir(), 'ros-test-waits-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const file = join(repo, 'ros/src/arc_x/test/test_x.py');
  mkdirSync(dirname(file), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  writeFileSync(file, 'def test_x():\n    pass\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  writeFileSync(file, 'import time\n\ndef test_x():\n    time.sleep(1.0)\n');
  git('commit', '-q', '-am', 'sleep');
  const run = (base: string) => spawnSync(process.execPath, [SCRIPT, base, 'HEAD'], { cwd: repo, encoding: 'utf8' });

  const bad = run('HEAD~1');
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, /ros\/src\/arc_x\/test\/test_x\.py:4: waits a fixed time/);

  writeFileSync(file, 'def test_x():\n    pass\n');
  git('commit', '-q', '-am', 'no sleep');
  const good = run('HEAD~1');
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /no fixed sleep added/);
});
