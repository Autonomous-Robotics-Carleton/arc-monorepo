#!/usr/bin/env node
// The Nx coverage check: fails if a test file is outside every Nx project.
// CI runs tests with `nx affected -t test`, which only runs projects' test
// targets, so a test file outside every project never runs. A project is a
// folder with a project.json (the workspace has no Nx plugins); a test file
// is one in a test/ or tests/ folder, or named test_*.py, *_test.*, *.test.*
// or *.spec.*. Exits 1 on an uncovered test file, 2 on a usage error.
//
//   node tools/nx-coverage/nx-coverage.mts [--root <dir>]
//   npx nx check nx-coverage

import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { escapeData, escapeProperty } from '../split-check/split-check.mts';

export function isTest(path: string): boolean {
  const segments = path.split('/');
  const name = segments.pop()!;
  return segments.some(s => s === 'test' || s === 'tests')
    || /^test_.*\.py$/.test(name)
    || /_test\.[^.]+$/.test(name)
    || /\.(test|spec)\.[^.]+$/.test(name);
}

// Paths relative to the repo root; '' is the root itself.
export function projectRoots(paths: string[]): string[] {
  return paths.filter(p => basename(p) === 'project.json').map(p => (dirname(p) === '.' ? '' : dirname(p)));
}

export function uncovered(paths: string[]): string[] {
  const roots = projectRoots(paths);
  return paths.filter(p => isTest(p) && !roots.some(r => r === '' || p.startsWith(`${r}/`)));
}

function main(argv: string[]) {
  let root = '.';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') root = argv[++i];
    else {
      console.error(`unknown argument ${argv[i]}\nusage: nx-coverage.mts [--root <dir>]`);
      return 2;
    }
  }
  // tracked and new files, not ignored ones
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const missing = uncovered(paths);
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  const message = 'test file outside every Nx project: `nx affected -t test` and CI never run it';
  for (const path of missing) {
    console.error(`${path}: ${message}`);
    if (annotate) console.log(`::error file=${escapeProperty(path)},title=Nx coverage::${escapeData(message)}`);
  }
  const summary = `${paths.filter(isTest).length} test files, ${projectRoots(paths).length} projects`;
  if (missing.length) {
    console.error(`\n${missing.length} test file(s) outside every Nx project; ${summary}. Add a project.json with a test target to the folder that holds them (tools/README.md).`);
    return 1;
  }
  console.log(`Nx coverage: every test file is in an Nx project; ${summary}`);
  return 0;
}

if (import.meta.main ?? process.argv[1]?.endsWith('nx-coverage.mts')) process.exit(main(process.argv.slice(2)));
