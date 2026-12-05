import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REMINDER } from './after-search.mjs';

const script = fileURLToPath(new URL('./after-search.mjs', import.meta.url));

test('after-search: one JSON line, a PostToolUse reminder, exit 0, whatever stdin is', () => {
  for (const input of ['{"tool_name":"WebSearch","tool_input":{"query":"x"}}', '', 'garbage']) {
    const r = spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trimEnd().split('\n').length, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.equal(out.hookSpecificOutput.additionalContext, REMINDER);
  }
});

test('after-search: the reminder says to open pages before citing them', () => {
  assert.match(REMINDER, /not sources/);
  assert.match(REMINDER, /open the page/);
  assert.match(REMINDER, /give no figure/);
});
