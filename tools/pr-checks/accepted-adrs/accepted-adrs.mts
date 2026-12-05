#!/usr/bin/env node
// The accepted-ADR check (systems/adr/README.md): an accepted ADR's decision is
// never rewritten. A change may edit an ADR that is Accepted at its base only
// if it also records "Amended (YYYY-MM-DD, why)" on that ADR's Status line; a
// change to its pointer fields alone (Status, Amends, Supersedes, Superseded by,
// Traces to: links to other records, not the decision) needs no note. Exits 1
// on a violation.
//
//   node tools/pr-checks/accepted-adrs/accepted-adrs.mts [<base> [<head>]]
//   npx nx run accepted-adrs:pr-check
//
// <base> defaults to $PR_BASE or origin/main, <head> to $PR_HEAD or HEAD; the
// change is everything on <head> since its merge base with <base>.

import { execFileSync } from 'node:child_process';

export type Finding = { file: string; line: number; message: string };

const STATUS = /^\s*[-*]\s+\*\*Status:\*\*(.*)$/;
const POINTER = /^\s*[-*]\s+\*\*(?:Status|Amends|Supersedes|Superseded by|Traces to):\*\*/;
const NOTE = /\bAmended \(\d{4}-\d{2}-\d{2}, \S/g;

const statusOf = (text: string) => text.split('\n').map(l => l.match(STATUS)?.[1].trim()).find(s => s !== undefined) ?? '';
const notes = (status: string) => status.match(NOTE)?.length ?? 0;

export function check(repo: string, base: string, head: string): Finding[] {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const from = git('merge-base', base, head).trim();
  const files = git('diff', '--no-renames', '--diff-filter=M', '--name-only', from, head, '--', 'systems/adr/')
    .split('\n')
    .filter(f => /^systems\/adr\/\d{4}-[^/]*\.md$/.test(f) && !/\/0000-/.test(f));
  return files.flatMap((file): Finding[] => {
    const before = statusOf(git('show', `${from}:${file}`));
    if (!/^Accepted\b/.test(before)) return [];
    const after = statusOf(git('show', `${head}:${file}`));
    if (notes(after) > notes(before)) return [];
    // the first changed line other than a pointer field, in <head>'s numbering
    let line: number | undefined;
    let first: number | undefined;
    for (const d of git('diff', '-U0', from, head, '--', file).split('\n')) {
      const hunk = d.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (hunk) line = Number(hunk[1]);
      else if (line === undefined) continue; // the file header
      else if (/^[-+]/.test(d) && !POINTER.test(d.slice(1))) first ??= Math.max(line, 1);
      if (line !== undefined && d.startsWith('+')) line++;
    }
    if (first === undefined) return [];
    const id = `ADR-${file.match(/\/(\d{4})-/)![1]}`;
    return [{
      file,
      line: first,
      message: `${id} is Accepted and this change edits it beyond its pointer fields (Status, Amends, Supersedes, Superseded by, Traces to) without recording "Amended (YYYY-MM-DD, why)" on that line. An accepted decision is never rewritten: to change it, write a new ADR that amends or supersedes ${id}; for any other edit, add the note (systems/adr/README.md).`,
    }];
  });
}

// GitHub workflow commands: a property value escapes % \r \n : and , ; the message escapes % \r \n
const escapeData = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s: string) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function main(argv: string[]) {
  if (argv.length > 2 || argv.some(a => a.startsWith('-'))) {
    console.error('usage: accepted-adrs.mts [<base> [<head>]]');
    return 2;
  }
  const [base = process.env.PR_BASE || 'origin/main', head = process.env.PR_HEAD || 'HEAD'] = argv;
  const findings = check('.', base, head);
  for (const f of findings) {
    console.error(`${f.file}:${f.line}: ${f.message}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${escapeProperty(f.file)},line=${f.line},title=Accepted ADR edited::${escapeData(f.message)}`);
  }
  if (findings.length) return 1;
  console.log(`Accepted ADRs: none edited without an "Amended" note between ${base} and ${head}`);
  return 0;
}

if (import.meta.main ?? process.argv[1]?.endsWith('accepted-adrs.mts')) process.exit(main(process.argv.slice(2)));
