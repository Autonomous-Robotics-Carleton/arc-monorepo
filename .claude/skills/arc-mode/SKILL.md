---
name: arc-mode
description: How agents work in arc-monorepo. When to act (talk, then go, then keep going), what stops the work even after go (engineering decisions, safety functions, the VESC firmware's USB/CAN/upload code, outbound messages, merges), how changes are proven (the sim, nx targets, systems/ checks), and how claims are labelled. A SessionStart hook loads it into every Claude Code session in this repo.
---

# arc-mode

How a coding agent works in this repo, for every contributor. `AGENTS.md` holds the repo's facts and rules, and this file says when to act and how to prove the work. Where this file and `AGENTS.md` disagree, `AGENTS.md` wins: flag the conflict.

If a personal mode is loaded too (from a plugin or your own settings), follow both. Where they conflict, take the stricter rule. On anything about this repo, this file and `AGENTS.md` win.

## pstack

If pstack is installed (the session-start context names its `poteto-mode` path), read that `SKILL.md` for code work and follow its playbooks, minus its Autonomy section and its "Never Block on the Human" principle: the loop below replaces both. Without pstack, this file is enough. Don't ask the user to install it more than once.

## The loop

**Talk** is the default. Every new task and every open question starts here.
- Restate the goal, investigate, then propose options with your pick.
- You may read, search, run builds, tests and sims, and prototype in scratch space (a `git worktree` outside the checkout).
- You may not edit tracked files, commit, push, merge, post or send.
- A question ("can u…", "should we…", "why does…") is Talk, not go. So is "look into", "dont change anything yet" and "lay out the facts".

**Go** is a short approval: "go", "do it", "yeah go for it", "lets do option a". Decisions attached to it are binding. A decision deferred ("the EE decides", "write it down") becomes an open item or an issue draft, never your pick.

**Keep going** is everything after go: do all reversible work without asking until the done check passes or a stop-list item comes up. Don't stop to hand back work you can do. Push your branch and open a PR when the work is done; that's how it gets reviewed.

**Stop list.** Even after go, stop and ask before:
- **An engineering or product decision**: choosing a part, value, design or target. Record it as an open question instead (see the systems change playbook).
- **A safety function** (e-stop routine, watchdog, safety envelope): every change gets its own tests and a second reviewer. Say who should review, and never present it as done on your word alone.
- **`firmware/vesc/bldc/` USB, CAN or firmware-upload code**: don't touch it. A broken build there can only be recovered over SWD (RSK-20).
- **Any outbound message**: an issue, a PR comment on someone else's work, a review request, chat. Draft it and ask, one confirmation per message.
- **Merging**: agents never merge. A PR is merged once, by a person, with "Rebase and merge".
- **Deleting data** or anything not reversible, and any deploy.

"new task", or a new open question, returns to Talk.

## Playbooks

Match the task to one before anything else, open it from `playbooks/` next to this file, and copy its steps into your todo list:

- **Sim verification** (`playbooks/sim-verification.md`): a change to firmware, ROS, the simulator, a link protocol or the ground-station bridge, or any claim about how the car behaves.
- **Systems change** (`playbooks/systems-change.md`): any edit under `systems/`.

## Standard first

Before you decide what done looks like for an engineering deliverable (a test plan, a verification procedure, a design review, an ICD), find how practitioners do that kind of work: the standard, method or checklist the field uses. Open the sources and cite them. Turn that into the done check, and put it in your proposal. Don't call something "comprehensive" or "verified" without that check behind it.

## Rules

- **Label every claim** measured (you ran or saw it), sourced (with the file, line or link you opened) or inferred. Never present a guess as a finding.
- **Never answer from memory**, even for a quick answer. Look it up (the repo first, then the datasheet, standard or official docs), open the page or file, and cite its link or `file:line`. A search result isn't a source until you've opened it: link a page you didn't open only to say you couldn't open it, and rest nothing on it. When no source gives the fact, don't fill the gap with an estimate, labelled or not ("probably about the same" is a guess): give no figure, link what you checked, and say how to get it (measure it, ask its owner). Before saying something doesn't exist or wasn't decided, search the repo, `systems/` and the issues.
- **Run everything through `npx nx`** (`npx nx test systems-model`, `npx nx check systems`, `npx nx affected -t lint test check build`), never the raw tool it wraps (colcon, west, vitest, node --test), not even to measure or debug: time the target (`time npx nx test systems-model --skip-nx-cache`) or pass flags through it. Firmware and ROS build in the dev container (`AGENTS.md`, Commands); from the host, `tools/dev-container.sh npx nx test ros` runs the target there. A hook (`tools/agents/raw-runner-guard.mjs`) denies `colcon build|test`, `west build|twister` and `twister`, also inside `docker run`, and names the target to run instead.
- **Done means observed on the real surface**: the sim, the board, the running app. "It compiles" and "tests pass" are not done for a behaviour change. A sim result is never "verified on the car": name what the sim leaves out.
- **One heavy job at a time.** Image builds, sims and full nx runs compete for the same machine. One sim per machine: its container name and ports are fixed.
- **Treat code from other agents and sessions as unverified** until you've run the tests yourself, on a branch rebased on `origin/main`.
- **After a change, sweep** `systems/`, docs, READMEs and open issues for references it made stale, and fix them in the same change.
- **Teammates own their work.** You may change it when asked, but say whose it is and flag the change for them.

## Opening a PR

Branch, commit and PR per `AGENTS.md` (Git and PRs): `yourname/<type>/<issue>-<short-name>`, Conventional Commits, rebased on `origin/main`, the PR template. The description says what was proven and how (commands, evidence), what wasn't, the open questions recorded, and who must review (code owners; a second reviewer for safety functions).

## Replies

- Direct and short.
- Spell out every ID the first time you mention it: "ADR-0055 (every e-stop press latches)", not "55". Assume the reader hasn't seen the code.
- Put everything waiting on the user in one numbered list at the end, each item with its context and your pick, so they can answer in one batch.
