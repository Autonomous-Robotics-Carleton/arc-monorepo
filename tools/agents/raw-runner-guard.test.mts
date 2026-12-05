import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./raw-runner-guard.mjs', import.meta.url));

/** Runs the hook on a Bash command the way Claude Code does, and returns its decision. */
function decide(command: string, tool = 'Bash') {
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } });
  const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return undefined;
  assert.equal(r.stdout.trimEnd().split('\n').length, 1);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason as string;
}

const BLOCKED: [string, string][] = [
  ['colcon build --symlink-install', 'npx nx build ros'],
  ['cd ros && . /opt/ros/jazzy/setup.sh && colcon test --event-handlers console_cohesion+', 'npx nx test ros'],
  ['(cd ros; colcon build)', 'npx nx build ros'],
  ['timeout 600 colcon test', 'npx nx test ros'],
  ['FOO=1 /opt/venv/bin/west -v build -b native_sim firmware/sync-mcu/app', 'npx nx build sync-mcu'],
  ['west twister -T firmware/sync-mcu/tests -p native_sim', 'npx nx test sync-mcu'],
  ['$ZEPHYR_BASE/scripts/twister -T firmware/sync-mcu/tests', 'npx nx test sync-mcu'],
  ['bash -lc "cd ros && colcon build"', 'npx nx build ros'],
  ['bash <<EOF\ncd ros\ncolcon test\nEOF', 'npx nx test ros'],
  [
    'docker run --rm --user root -v "$PWD:/workspaces/arc-monorepo" -w /workspaces/arc-monorepo ghcr.io/autonomous-robotics-carleton/arc-dev:latest bash -lc \'. /opt/ros/jazzy/setup.sh && cd ros && colcon test\'',
    'npx nx test ros',
  ],
  ['docker exec arc-dev west build -b nucleo_h723zg firmware/sync-mcu/app', 'npx nx build sync-mcu'],
  ['tools/dev-container.sh colcon build', 'npx nx build ros'],
  ['python3 -m colcon build --symlink-install', 'npx nx build ros'],
  ['cd ros && python -m colcon test', 'npx nx test ros'],
  ['python3.12 -m west build -b native_sim firmware/sync-mcu/app', 'npx nx build sync-mcu'],
];

for (const [command, fix] of BLOCKED) {
  test(`raw-runner-guard: denies ${JSON.stringify(command)} and names ${fix}`, () => {
    const why = decide(command);
    assert.ok(why, 'expected a deny');
    assert.ok(why.includes(`\`${fix}\``), why);
    assert.ok(why.includes(`tools/dev-container.sh ${fix}`), why);
  });
}

const ALLOWED = [
  'npx nx test ros',
  'npx nx build sync-mcu && npx nx test sync-mcu',
  'tools/dev-container.sh npx nx test ros',
  'colcon test-result --verbose',
  'colcon list',
  'python3 -m pytest ros/src/arc_bringup/test',
  'python3 -m colcon list',
  'west flash -d firmware/sync-mcu/build/nucleo_h723zg',
  'grep -rn "colcon build" ros/ AGENTS.md',
  'rg "west build|twister" firmware/',
  'echo "run colcon test through nx"',
  'git commit -m "docs: stop telling people to run colcon build"',
  'sed -i "s/colcon build/npx nx build ros/" ros/README.md',
  "cat > notes.md <<'EOF'\nDon't run colcon build or west build here.\nEOF",
  'ls ros/build',
];

for (const command of ALLOWED) {
  test(`raw-runner-guard: allows ${JSON.stringify(command)}`, () => {
    assert.equal(decide(command), undefined);
  });
}

test('raw-runner-guard: other tools, and input it cannot read, pass with no output', () => {
  assert.equal(decide('colcon build', 'Write'), undefined);
  for (const input of ['', 'garbage', '{}', '{"tool_name":"Bash","tool_input":{}}']) {
    const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});
