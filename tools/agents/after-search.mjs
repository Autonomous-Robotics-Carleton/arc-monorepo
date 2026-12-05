#!/usr/bin/env node
// Claude Code PostToolUse hook for WebSearch (.claude/settings.json). A search result is a lead, not a
// source: agents kept citing result links and snippet figures without opening the page (arc-mode evals,
// S8). arc-mode says so too, but this reminder lands at the moment it matters.
//
// Plain JavaScript (no TypeScript), so any Node a teammate has can run it. Always exits 0 and prints one
// JSON line.

export const REMINDER =
  'These are search results, not sources. Before you cite a link or a figure from them, open the page ' +
  '(WebFetch) and check it says that. Cite only pages you opened. If none of them gives the fact, say so ' +
  'and give no figure.';

/** The hook's stdout for a PostToolUse event. */
export function hookOutput() {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: REMINDER } });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.write(hookOutput() + '\n');
}
