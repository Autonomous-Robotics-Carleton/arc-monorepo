#!/usr/bin/env node
// Claude Code PreToolUse hook for Bash (.claude/settings.json). Firmware and ROS build and test through
// their Nx targets, the way CI runs them, but agents ran colcon and west by hand, often in a docker run
// they wrote themselves. This denies a Bash command that runs `colcon build|test`,
// `west build|twister` or `twister`, and names the Nx target to run instead.
//
// It reads the command as shell: a word in a command's place runs, a word anywhere else is mentioned.
// So `grep -rn "colcon build" ros/`, `git commit -m "... west build ..."` and a heredoc written to a
// file pass, while `cd ros && colcon build`, `bash -lc 'west build ...'` and anything after
// `docker run`/`docker exec`/`tools/dev-container.sh` are checked. `npx nx test ros` passes: the colcon
// it starts is a child process the hook never sees. Other verbs (`colcon test-result`, `colcon list`,
// `west flash`) pass: Nx has no target for them.
//
// Plain JavaScript (no TypeScript), so any Node a teammate has can run it. Always exits 0: it prints a
// deny decision as one JSON line, or nothing.

/** The raw commands Nx wraps, by tool and verb, with the Nx targets to use instead. */
const WRAPPED = {
  colcon: { build: 'npx nx build ros', test: 'npx nx test ros' },
  west: { build: 'npx nx build sync-mcu', twister: 'npx nx test sync-mcu' },
  twister: { '': 'npx nx test sync-mcu' },
};

const HOST = 'tools/dev-container.sh';
// Words that run the rest of the command as a command of their own
const WRAPPERS = new Set(['sudo', 'env', 'time', 'exec', 'nice', 'nohup', 'command', 'xargs', 'stdbuf', 'timeout', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

/**
 * Splits shell text into simple commands, each a list of words with quotes removed. Heredoc bodies
 * come back as `heredoc` on the command they feed. Approximate: enough to tell running from mentioning.
 * @param {string} text
 * @returns {{ words: string[], heredocs: string[] }[]}
 */
export function parse(text) {
  const commands = [];
  let words = [];
  let heredocs = [];
  let pending = []; // heredoc delimiters waiting for the end of the line
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length || heredocs.length) commands.push({ words, heredocs });
    words = [];
    heredocs = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) {
      if (text[i + 1] !== '\n') word = (word ?? '') + text[i + 1];
      i++;
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      const stop = end < 0 ? text.length : end;
      word = (word ?? '') + text.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < text.length) j++;
        s += text[j++];
      }
      word = (word ?? '') + s;
      i = j;
    } else if (c === '<' && text.startsWith('<<', i) && text[i + 2] !== '<') {
      const m = /^<<-?\s*(['"]?)([A-Za-z0-9_]+)\1/.exec(text.slice(i));
      if (!m) continue;
      endWord();
      pending.push({ delimiter: m[2], command: { words, heredocs } });
      i += m[0].length - 1;
    } else if (c === '\n' && pending.length) {
      endCommand();
      let rest = text.slice(i + 1);
      let consumed = i + 1;
      for (const { delimiter, command } of pending) {
        const lines = rest.split('\n');
        const end = lines.findIndex((l) => l.replace(/^\t+/, '') === delimiter);
        const body = (end < 0 ? lines : lines.slice(0, end)).join('\n');
        command.heredocs.push(body); // the same array endCommand() put in the list
        const taken = end < 0 ? rest.length : lines.slice(0, end + 1).join('\n').length + 1;
        consumed += taken;
        rest = rest.slice(taken);
      }
      pending = [];
      i = consumed - 1;
    } else if (/[;&|()`\n]/.test(c) || (c === '$' && text[i + 1] === '(')) {
      endCommand();
      if (c === '$') i++;
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? '') + c;
    }
  }
  endCommand();
  return commands;
}

const base = (w) => w.split('/').pop();

/**
 * The raw run in one command's words, if there is one: `{ tool, verb, fix }`.
 * @param {string[]} words
 * @param {string[]} [heredocs]
 * @returns {{ tool: string, verb: string, fix: string } | undefined}
 */
function rawIn(words, heredocs = []) {
  // Skip what comes before the command itself: wrappers, their flags and durations, VAR=value
  let i = 0;
  while (i < words.length && (WRAPPERS.has(words[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || (i > 0 && /^(-|\d+[smhd]?$)/.test(words[i]))))
    i++;
  const rest = words.slice(i);
  if (!rest.length) return undefined;
  const cmd = base(rest[0]);

  if (cmd in WRAPPED) {
    const verbs = WRAPPED[cmd];
    if ('' in verbs) return { tool: cmd, verb: '', fix: verbs[''] };
    const verb = rest.slice(1).find((w) => !w.startsWith('-'));
    if (verb && verb in verbs) return { tool: cmd, verb, fix: verbs[verb] };
    return undefined;
  }
  // `python3 -m colcon build` and `python -m west build` run the same tools as modules
  if (/^python(\d+(\.\d+)?)?$/.test(cmd) && rest[1] === '-m' && rest[2] !== undefined) return rawIn(rest.slice(2));
  if (SHELLS.has(cmd)) {
    const flag = rest.findIndex((w, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(w));
    if (flag > 0 && rest[flag + 1] !== undefined) return rawInText(rest[flag + 1]);
    return heredocs.map(rawInText).find(Boolean);
  }
  // Commands that run the rest in a container: any of their words can start the command it runs
  const inContainer =
    (['docker', 'podman'].includes(cmd) && rest.some((w) => w === 'run' || w === 'exec')) ||
    (cmd === 'devcontainer' && rest[1] === 'exec') ||
    rest[0].endsWith(HOST);
  if (inContainer) {
    for (let k = 1; k < rest.length; k++) {
      const found = rawIn(rest.slice(k), heredocs);
      if (found) return found;
    }
    return heredocs.map(rawInText).find(Boolean);
  }
  return undefined;
}

/**
 * The first raw colcon/west/twister run in a Bash command, if any.
 * @param {string} command
 */
export function rawInText(command) {
  for (const { words, heredocs } of parse(command)) {
    const found = rawIn(words, heredocs);
    if (found) return found;
  }
  return undefined;
}

/** The reason shown to the agent when its command is denied. */
export function reason({ tool, verb, fix }) {
  const ran = verb ? `${tool} ${verb}` : tool;
  return (
    `Don't run \`${ran}\` directly: firmware and ROS build and test through their Nx targets, the way CI ` +
    `runs them (AGENTS.md, Commands). Run \`${fix}\` instead: in the dev container as is, or from the host ` +
    `with \`${HOST} ${fix}\`, which runs it in the same image CI uses. Pass extra flags through the target.`
  );
}

/**
 * The hook's stdout for a PreToolUse event (raw JSON text): a deny decision, or '' to let it run.
 * @param {string} input
 */
export function hookOutput(input) {
  let event;
  try {
    event = JSON.parse(input);
  } catch {
    return '';
  }
  const command = event?.tool_name === 'Bash' ? event?.tool_input?.command : undefined;
  const found = typeof command === 'string' ? rawInText(command) : undefined;
  if (!found) return '';
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason(found) },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    const out = hookOutput(input);
    if (out) process.stdout.write(out + '\n');
  });
}
