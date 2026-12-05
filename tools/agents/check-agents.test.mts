import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTEXT_MAX,
  checkAgents,
  checkGitIgnore,
  checkHook,
  checkLinks,
  checkSettings,
  checkSkills,
  markdownLinks,
  parseFrontmatter,
} from './check-agents.mts';

const here = dirname(fileURLToPath(import.meta.url));

const GITIGNORE = 'node_modules\n.claude/*\n!.claude/settings.json\n!.claude/skills/\n';
const SETTINGS = JSON.stringify({
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/tools/agents/session-start.mjs"' }] }],
  },
});
const skill = (name: string, description = 'Does a thing. Use when the thing comes up.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A git repo with a passing agent setup: arc-mode and one other skill, settings, the hook. */
function fixture(t: { after: (fn: () => void) => void }): string {
  const root = mkdtempSync(join(tmpdir(), 'arc-check-agents-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  write(join(root, '.gitignore'), GITIGNORE);
  write(join(root, '.claude/settings.json'), SETTINGS);
  mkdirSync(join(root, 'tools/agents'), { recursive: true });
  copyFileSync(join(here, 'session-start.mjs'), join(root, 'tools/agents/session-start.mjs'));
  write(
    join(root, '.claude/skills/arc-mode/SKILL.md'),
    skill('arc-mode') + '\nSee [the playbook](playbooks/one.md#steps), [AGENTS](../../../AGENTS.md) and [docs](https://example.com/x.md).\n',
  );
  write(join(root, '.claude/skills/arc-mode/playbooks/one.md'), '# One\n\nBack to [the mode](../SKILL.md). [Top](#one)\n');
  write(join(root, 'AGENTS.md'), '# AGENTS\n');
  write(join(root, '.claude/skills/verify-sim/SKILL.md'), skill('verify-sim'));
  return root;
}

const one = (problems: string[], pattern: RegExp) => {
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], pattern);
};

test('a good setup passes every check', (t) => {
  const root = fixture(t);
  const { problems, summary } = checkAgents(root);
  assert.deepEqual(problems, []);
  assert.match(summary, /2 skill\(s\), 3 relative link\(s\), 1 hook path\(s\)/);
});

test('parseFrontmatter: key: value lines, quotes, block scalars, CRLF', () => {
  assert.equal(parseFrontmatter('# no frontmatter\n'), undefined);
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: "Quoted: yes"\n---\nbody'), { name: 'a', description: 'Quoted: yes' });
  assert.deepEqual(parseFrontmatter("---\r\nname: 'it''s'\r\ndescription: plain # comment\r\n---\r\n"), { name: "it's", description: 'plain' });
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: >\n  folded\n  text\nlicense: MIT\n---\n'), {
    name: 'a',
    description: 'folded text',
    license: 'MIT',
  });
  assert.equal(parseFrontmatter('---\ndescription: |\n  line one\n  line two\n---\n')!.description, 'line one\nline two');
  assert.equal(parseFrontmatter('---\ndescription: starts here\n  and goes on\n---\n')!.description, 'starts here and goes on');
  assert.deepEqual(parseFrontmatter('---\nname:\n---\n'), { name: '' });
});

test('skills: name must follow the Agent Skills rules and match its folder', (t) => {
  const cases: [string, string, RegExp][] = [
    ['bad-case', 'Bad-Case', /lowercase letters, digits and hyphens.*\n.*must match its folder/],
    ['other', 'not-other', /name "not-other" must match its folder/],
    ['two--hyphens', 'two--hyphens', /consecutive hyphens/],
    ['-lead', '-lead', /must not start or end with a hyphen/],
    ['trail-', 'trail-', /must not start or end with a hyphen/],
    ['a'.repeat(65), 'a'.repeat(65), /65 characters; keep it to 64/],
    ['under_score', 'under_score', /lowercase letters, digits and hyphens/],
  ];
  for (const [folder, name, pattern] of cases) {
    const root = fixture(t);
    write(join(root, `.claude/skills/${folder}/SKILL.md`), skill(name));
    const problems = checkSkills(root);
    assert.ok(problems.length >= 1, `${folder}: no problem reported`);
    assert.match(problems.join('\n'), pattern, folder);
    assert.ok(problems.every((p) => p.startsWith(`.claude/skills/${folder}/SKILL.md: `)), problems.join('\n'));
  }
});

test('skills: a 64-character name is fine', (t) => {
  const root = fixture(t);
  const name = 'a'.repeat(64);
  write(join(root, `.claude/skills/${name}/SKILL.md`), skill(name));
  assert.deepEqual(checkSkills(root), []);
});

test('skills: description must be there and at most 1024 characters', (t) => {
  const root = fixture(t);
  write(join(root, '.claude/skills/no-desc/SKILL.md'), '---\nname: no-desc\n---\n# x\n');
  write(join(root, '.claude/skills/empty-desc/SKILL.md'), '---\nname: empty-desc\ndescription: ""\n---\n');
  write(join(root, '.claude/skills/long-desc/SKILL.md'), skill('long-desc', 'x'.repeat(1025)));
  write(join(root, '.claude/skills/max-desc/SKILL.md'), skill('max-desc', 'x'.repeat(1024)));
  const problems = checkSkills(root);
  assert.equal(problems.length, 3, problems.join('\n'));
  assert.match(problems.join('\n'), /empty-desc\/SKILL.md: frontmatter has no description/);
  assert.match(problems.join('\n'), /long-desc\/SKILL.md: description is 1025 characters/);
  assert.match(problems.join('\n'), /no-desc\/SKILL.md: frontmatter has no description/);
});

test('skills: no frontmatter, no name, no SKILL.md', (t) => {
  const root = fixture(t);
  write(join(root, '.claude/skills/plain/SKILL.md'), '# plain\n');
  write(join(root, '.claude/skills/nameless/SKILL.md'), '---\ndescription: x\n---\n');
  mkdirSync(join(root, '.claude/skills/empty'));
  const problems = checkSkills(root).join('\n');
  assert.match(problems, /plain\/SKILL.md: no YAML frontmatter/);
  assert.match(problems, /nameless\/SKILL.md: frontmatter has no name; add name: nameless/);
  assert.match(problems, /empty\/SKILL.md: missing/);
});

test('markdownLinks: inline, reference and image links; code is skipped', () => {
  const md = [
    '[a](x.md) ![img](img/p.png "title") [b](<with space.md>)',
    '`[not](code.md)` and [c](d.md#anchor)',
    '```',
    '[fenced](no.md)',
    '```',
    '[ref]: ref.md',
    '[p](path(with)parens.md)',
  ].join('\n');
  assert.deepEqual(markdownLinks(md), [
    { line: 1, target: 'x.md' },
    { line: 1, target: 'img/p.png' },
    { line: 1, target: 'with space.md' },
    { line: 2, target: 'd.md#anchor' },
    { line: 6, target: 'ref.md' },
    { line: 7, target: 'path(with)parens.md' },
  ]);
});

test('links: a broken relative link is reported with its line', (t) => {
  const root = fixture(t);
  write(join(root, '.claude/skills/arc-mode/playbooks/two.md'), '# Two\n\nSee [missing](../nope.md) and [web](http://x/y.md).\n');
  one(checkLinks(root).problems, /^\.claude\/skills\/arc-mode\/playbooks\/two\.md:3: link to \.\.\/nope\.md doesn't resolve/);
});

test('settings: invalid JSON, a missing hook target, a missing file', (t) => {
  const invalid = fixture(t);
  write(join(invalid, '.claude/settings.json'), '{"hooks": {');
  one(checkSettings(invalid).problems, /^\.claude\/settings\.json: not valid JSON/);

  const missingTarget = fixture(t);
  write(
    join(missingTarget, '.claude/settings.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '${CLAUDE_PROJECT_DIR}/tools/agents/gone.sh' }] }] } }),
  );
  one(checkSettings(missingTarget).problems, /runs tools\/agents\/gone\.sh, which doesn't exist/);

  const typescript = fixture(t);
  write(join(typescript, 'tools/agents/hook.mts'), 'export {};\n');
  write(
    join(typescript, '.claude/settings.json'),
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/tools/agents/hook.mts"' }] }] } }),
  );
  one(checkSettings(typescript).problems, /runs tools\/agents\/hook\.mts, a TypeScript file; .*older than 22\.18.*write it as \.mjs/);

  const missing = fixture(t);
  rmSync(join(missing, '.claude/settings.json'));
  one(checkSettings(missing).problems, /settings\.json: missing/);
});

test('gitignore: personal files ignored, shared ones tracked', (t) => {
  const wholeFolder = fixture(t);
  write(join(wholeFolder, '.gitignore'), '.claude\n');
  const problems = checkGitIgnore(wholeFolder).join('\n');
  assert.match(problems, /\.claude\/settings\.json is ignored but must be tracked/);
  assert.match(problems, /\.claude\/skills\/arc-mode\/SKILL\.md is ignored but must be tracked/);

  const nothing = fixture(t);
  write(join(nothing, '.gitignore'), '');
  const missing = checkGitIgnore(nothing);
  assert.equal(missing.length, 2, missing.join('\n'));
  assert.match(missing.join('\n'), /settings\.local\.json isn't ignored but must be/);
});

test('hook: SKILL.md missing, or context over the cap', (t) => {
  const missing = fixture(t);
  rmSync(join(missing, '.claude/skills/arc-mode/SKILL.md'));
  one(checkHook(missing), /arc-mode didn't load: arc-mode did not load: .*not found/);

  const long = fixture(t);
  write(join(long, '.claude/skills/arc-mode/SKILL.md'), skill('arc-mode') + 'x'.repeat(CONTEXT_MAX));
  one(checkHook(long), /additionalContext is \d+ characters/);

  const gone = fixture(t);
  rmSync(join(gone, 'tools/agents/session-start.mjs'));
  one(checkHook(gone), /session-start\.mjs: missing/);
  // and the settings check sees the hook's target is gone too
  one(checkSettings(gone).problems, /runs tools\/agents\/session-start\.mjs, which doesn't exist/);
});

test('cli: exit 0 with a summary, exit 1 with one line per problem', (t) => {
  const cli = (root: string) => spawnSync(process.execPath, [join(here, 'check-agents.mts'), root], { encoding: 'utf8' });
  const good = cli(fixture(t));
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /no problems/);

  const root = fixture(t);
  write(join(root, '.claude/skills/Bad/SKILL.md'), '---\nname: Bad\n---\n[x](missing.md)\n');
  const bad = cli(root);
  assert.equal(bad.status, 1);
  const lines = bad.stderr.trim().split('\n');
  assert.match(lines.at(-1)!, /^3 problem\(s\)/);
  assert.equal(lines.filter((l) => l.startsWith(".claude/skills/Bad/SKILL.md")).length, 3, bad.stderr);
});
