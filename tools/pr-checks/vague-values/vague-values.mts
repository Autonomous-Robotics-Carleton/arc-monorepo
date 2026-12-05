#!/usr/bin/env node
// The vague-values check (systems/README.md, rule 4): a value is exact, or keeps
// its number marked TBD (not settled yet) or TBC (proposed, waiting for
// confirmation), as in "5 ms (TBC)", never "about". It fails a change that adds a value written as "~150 ms",
// "about 4 s", "around 12", "approximately 5 A", "approx. 3" or "roughly 2" to
// the files that state what the car must meet (SCOPE), unless the same table
// cell, CSV field or sentence says TBD or TBC. A share ("~30% of the link") and
// a unit conversion ("9 m/s (~32 km/h)") aren't values of their own. Only
// values the change adds are checked: the ones already on main, and ones a
// changed line only carries over, don't fail it. Exits 1 on a violation.
//
//   node tools/pr-checks/vague-values/vague-values.mts [<base> [<head>]]
//   npx nx run vague-values:pr-check
//
// <base> defaults to $PR_BASE or origin/main, <head> to $PR_HEAD or HEAD; the
// change is everything on <head> since its merge base with <base>.

import { execFileSync } from 'node:child_process';

export type Finding = { file: string; line: number; message: string };

export const SCOPE = ['systems/requirements/', 'systems/verification/', 'systems/icd/'];

const VAGUE = /(?:(?<!~)~(?!~)\s?|\b(?:about|around|approx(?:\.|imately)?|roughly)\s+)(?=[-+]?\.?\d)/gi;
const MARKED = /\bTB[CD]\b/;
const CONVERSION = /\d\s*[a-zA-Zµ°/²³%]+\s*\(\s*$/; // the text before the value
const SHARE = /^[-+]?[\d.,–-]+\s?%/; // the text from the number on

// The vague values in one line of a file, each with the text that names it
export function vagueValues(file: string, text: string): string[] {
  const code = text.replace(/`[^`]*`/g, m => ' '.repeat(m.length));
  const parts = file.endsWith('.csv') ? code.split(',') : code.trimStart().startsWith('|') ? code.split('|') : code.split(/(?<=[.;])\s+(?![a-z\d~(])/);
  return parts.flatMap(part => {
    if (MARKED.test(part)) return [];
    return [...part.matchAll(VAGUE)]
      .filter(m => !CONVERSION.test(part.slice(0, m.index)) && !SHARE.test(part.slice(m.index + m[0].length)))
      .map(m => part.slice(m.index).match(/^\S+(?:\s+\S+){0,2}/)![0]);
  });
}

export function check(repo: string, base: string, head: string): Finding[] {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const from = git('merge-base', base, head).trim();
  const findings: Finding[] = [];
  let file = '';
  let line: number | undefined;
  let removed: string[] = []; // the file's vague values on removed lines, which an added line may carry over
  const added: { line: number; value: string }[] = [];
  const flush = () => {
    for (const a of added) {
      const i = removed.indexOf(a.value);
      if (i >= 0) removed.splice(i, 1);
      else findings.push({
        file,
        line: a.line,
        message: `"${a.value}" is a vague value. Keep the number, drop the "~" or "about", and mark it in the same cell or sentence: "5 ms (TBC)" for a proposed value, "5 ms (TBD)" for one not settled yet, with who settles it (systems/README.md, rule 4).`,
      });
    }
    removed = [];
    added.length = 0;
  };
  for (const d of git('diff', '-U0', '--no-renames', from, head, '--', ...SCOPE).split('\n')) {
    if (d.startsWith('diff --git ')) { flush(); line = undefined; continue; }
    if (d.startsWith('+++ ')) { file = d.replace(/^\+\+\+ b\//, ''); continue; }
    const hunk = d.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (line === undefined) continue; // the file header
    if (d.startsWith('-')) removed.push(...vagueValues(file, d.slice(1)));
    else if (d.startsWith('+')) {
      for (const value of vagueValues(file, d.slice(1))) added.push({ line, value });
      line++;
    }
  }
  flush();
  return findings;
}

// GitHub workflow commands: a property value escapes % \r \n : and , ; the message escapes % \r \n
const escapeData = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s: string) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function main(argv: string[]) {
  if (argv.length > 2 || argv.some(a => a.startsWith('-'))) {
    console.error('usage: vague-values.mts [<base> [<head>]]');
    return 2;
  }
  const [base = process.env.PR_BASE || 'origin/main', head = process.env.PR_HEAD || 'HEAD'] = argv;
  const findings = check('.', base, head);
  for (const f of findings) {
    console.error(`${f.file}:${f.line}: ${f.message}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${escapeProperty(f.file)},line=${f.line},title=Vague value::${escapeData(f.message)}`);
  }
  if (findings.length) {
    console.error(`\n${findings.length} vague value(s) added to ${SCOPE.join(', ')}`);
    return 1;
  }
  console.log(`Vague values: none added to ${SCOPE.join(', ')} between ${base} and ${head}`);
  return 0;
}

if (import.meta.main ?? process.argv[1]?.endsWith('vague-values.mts')) process.exit(main(process.argv.slice(2)));
