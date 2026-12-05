#!/usr/bin/env node
// Flags a fixed sleep that a change adds to a ROS test: a test waits for the
// condition it needs (arc_testing's wait_until, launch_testing's
// assertWaitFor), never for a guessed time. Only the lines the change adds are
// read, in test folders under ros/src/ (Python and C++). A sleep that is meant
// (watching for something that mustn't happen) says why on its own line:
// `# sleep-ok: <reason>` or `// sleep-ok: <reason>`. Exits 1 on a finding,
// 2 on a usage error.
//
//   node tools/ros-test-waits/ros-test-waits.mts [<base>]  # added since the merge base with <base> (origin/main)
//   npx nx run ros-test-waits:check-added

import { execFileSync } from 'node:child_process';

export type Finding = { path: string; line: number; text: string };

const SLEEPS: { lang: RegExp; comment: string; sleep: RegExp }[] = [
  { lang: /\.py$/, comment: '#', sleep: /\bsleep\s*\(/ }, // time.sleep, asyncio.sleep
  { lang: /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/, comment: '//', sleep: /\b(sleep_for|sleep_until|u?sleep|nanosleep)\s*\(/ },
];

export function isRosTest(path: string): boolean {
  return /^ros\/src\/[^/]+\/(.+\/)?test\//.test(path);
}

// The sleeps among the lines a `git diff -U0 --no-prefix` adds
export function addedSleeps(diff: string): Finding[] {
  const findings: Finding[] = [];
  let path = '';
  let line = 0;
  let previous = '';
  for (const d of diff.split('\n')) {
    const header = previous.startsWith('--- ') && d.startsWith('+++ ');
    previous = d;
    if (header) {
      path = d.slice(4);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(d);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!d.startsWith('+')) continue;
    const text = d.slice(1);
    const rule = SLEEPS.find(r => r.lang.test(path));
    if (rule && isRosTest(path) && !text.includes('sleep-ok:')) {
      const code = text.split(rule.comment)[0];
      if (rule.sleep.test(code)) findings.push({ path, line, text: text.trim() });
    }
    line++;
  }
  return findings;
}

// GitHub workflow commands: a property value escapes % \r \n : and , ;
// the message escapes % \r \n
const escapeData = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s: string) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function main(argv: string[]) {
  if (argv.length > 1 || argv[0]?.startsWith('-')) {
    console.error('usage: ros-test-waits.mts [<base>]');
    return 2;
  }
  const base = argv[0] ?? 'origin/main';
  const diff = execFileSync('git', ['diff', '-U0', '--no-prefix', '--no-color', '--no-ext-diff', `${base}...HEAD`, '--', 'ros/src'],
    { encoding: 'utf8', maxBuffer: 1 << 28 });
  const findings = addedSleeps(diff);
  const message = 'waits a fixed time: wait for the condition instead (wait_until from arc_testing, or proc_output.assertWaitFor), '
    + 'or say why the sleep is meant with "sleep-ok: <reason>" on its line';
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const f of findings) {
    console.error(`${f.path}:${f.line}: ${message}\n    ${f.text}`);
    if (annotate) console.log(`::error file=${escapeProperty(f.path)},line=${f.line},title=Fixed sleep in a ROS test::${escapeData(message)}`);
  }
  if (findings.length) {
    console.error(`\n${findings.length} fixed sleep(s) added to ROS tests since ${base} (tools/README.md, ROS test waits)`);
    return 1;
  }
  console.log(`ROS test waits: no fixed sleep added to a ROS test since ${base}`);
  return 0;
}

if (import.meta.main ?? process.argv[1]?.endsWith('ros-test-waits.mts')) process.exit(main(process.argv.slice(2)));
