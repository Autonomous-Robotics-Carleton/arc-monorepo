# AGENTS.md

Guidance for AI coding agents (and people) working in this repo. Human-facing setup and conventions are in [`.github/CONTRIBUTING.md`](.github/CONTRIBUTING.md); this file is the short version plus what an agent needs to avoid mistakes.

## What this repo is

The monorepo for ARC (Autonomous Robotics Carleton): a 1/10-scale 4WD autonomy research car. It holds the car's systems engineering, the code that will run on it, its hardware designs, the docs site and the club website. It's public and MIT licensed, except `firmware/vesc/` (GPL-3.0, the vendored VESC firmware).

| Path | What | Format |
| --- | --- | --- |
| `systems/` | **Source of truth for the car**: requirements, decisions (ADRs), interfaces (ICDs), budgets, risks, BOM, verification. Read [`systems/README.md`](systems/README.md) first | Markdown + CSV |
| `ros/` | ROS 2 Jazzy workspace for the car's Orin (Orin Nano dev kit on v1.0, Orin NX on v1.1): the car interface, a backend per target (Gazebo, Webots, gym, replay, car) and `arc_bringup` (`target:=`, `sim:=`, `sensors:=`) | colcon |
| `firmware/` | `sync-mcu/` (Zephyr; builds for native_sim, NUCLEO-H723ZG and the car's `arc_sync`) and `vesc/` (upstream VESC firmware for the A50S motor controllers, plus our modules in `vesc/arc/`) | west, make, CMake |
| `ground-station/` | The operator's app, run natively on a laptop: `server.py` and `helper.py` (Python) and a plain HTML/JS page. Contracts in `ground-station/protocol.md` | Python, HTML |
| `simulator/` | Gazebo simulator in Docker, standing in for the car; `run.sh --bridge` serves the ground station | Docker, ROS 2 |
| `experiments/` | Team experiments and their template (scaffold) | |
| `.devcontainer/` | The dev container every firmware and ROS build runs in; CI uses the same image | Docker |
| `hardware/` | Board designs and mechanical exports; Altium scaffolds (no circuitry yet) for the motherboard and sensor boards, imported by `tools/altium-sync/` | |
| `platform/` | Jetson image and services; `dev-kit/` has notes for the Orin Nano dev kit (v1.0's computer) | |
| `config/cars/` | One configuration file per car (ADR-0051): geometry, tyre, gearing, steering; read by ROS now, the sync MCU build later | YAML + JSON Schema |
| `tools/` | Repo scripts: the `systems/` checker and ID lookup, interface code generation, VESC vendoring, Altium source sync, the firmware-in-the-loop test | Node, Bash |
| `libs/systems-model/` | Parser for `systems/`: IDs, definitions, references, ADRs, checks | TypeScript |
| `apps/docs/` | Docs site (Fumadocs on Next.js), docs.arcarleton.ca | MDX |
| `apps/web/` | Club website (Next.js); its docs are in `apps/web/docs/` | |

## Commands

Node 22 (`.nvmrc`); pnpm via `corepack enable`. It's an Nx workspace: run things through `npx nx`.

```bash
pnpm install
npx nx show projects                     # every project (docs, web, systems, ros, sync-mcu, …), car-config
npx nx affected -t lint test check build # what CI runs, for your changes
npx nx run-many -t pr-check              # the pull request checks, on your branch (tools/README.md)
npx nx check systems                     # validate systems/ (links, IDs, ADRs, verification)
npx nx test systems-model
npx nx dev docs                          # http://localhost:3000
node tools/systems-ids.mts SYS-04 ADR-0012   # look up IDs (or a kind: RSK)
```

Firmware and ROS are built in the dev container (`.devcontainer/`, ADR-0029: the supported path, and what CI uses). From the host, `tools/dev-container.sh` runs a command in the same image, mounted as CI mounts it: `tools/dev-container.sh npx nx test ros` (Linux or WSL; `pnpm install` first).

```bash
npx nx build sync-mcu && npx nx test sync-mcu   # three boards in one build; twister on native_sim
npx nx build vesc && npx nx test vesc           # A50S firmware; host tests for vesc/arc/
npx nx build ros && npx nx test ros             # colcon; launch tests per backend, sync-link round trip
npx nx test firmware-in-loop                    # native_sim firmware and ROS link up over UDP
tools/gen-interfaces.sh                         # regenerate code from systems/icd/ (--check in CI)
```

## How agents work here

Claude Code loads [arc-mode](.claude/skills/arc-mode/SKILL.md) into every session (a SessionStart hook in `.claude/settings.json`). Its core, for any agent:

- **Talk before you act.** A question, "look into" or "dont change anything yet" means investigate and propose, with no edits. After an explicit go, finish the reversible work without stalling.
- **Even after go, stop and ask before** an engineering or product decision (record an open question instead), a change to a safety function (it needs its own tests and a second reviewer), touching `firmware/vesc/bldc/` USB, CAN or upload code, any outbound message (issues, comments, review requests), a merge (people merge, once) and anything irreversible.
- **Prove it on the real surface**: the sim (`.claude/skills/verify-sim/`) or nx targets, against a run on the base commit. "It compiles" isn't done.
- **Label claims** measured, sourced (with the file or link) or inferred.
- **Never answer from memory.** Open the file, datasheet or page and cite it. A search result isn't a source until you've opened it, and with no source, give no figure. A hook reminds the agent after every web search (`tools/agents/after-search.mjs`).
- **Firmware and ROS through Nx.** A hook denies a Bash command that runs `colcon build|test`, `west build|twister` or `twister`, also inside `docker run` or `docker exec`, and names the Nx target to run instead (`tools/agents/raw-runner-guard.mjs`).

## Rules for `systems/`

- **It wins.** If `architecture.md`, a README, code or anything else disagrees with a requirement, ADR or ICD in `systems/`, the `systems/` file is right. Flag the conflict; don't silently pick one.
- **IDs**: `SYS-nn` and `LIM-nn` (requirements/system.md), `RSK-nn` (risks.md), `E-nn` (bom/electrical.md), `ADR-nnnn` (one file per decision in adr/). IDs are never reused; a dropped item keeps its row marked *Deleted*. Every mention of an ID must refer to one that's defined; `nx check systems` enforces it.
- **Every number has a parent requirement.** An unsettled value keeps its number and is marked `TBD` (not settled yet) or `TBC` (proposed, waiting for confirmation): `5 ms (TBC)`, never `~5 ms` or "about 5 ms". A bare `TBD` is only for a value with no number at all.
- **Never rewrite an accepted ADR's decision.** Write a new ADR that supersedes or amends it, and record the link on both sides (`Status: Superseded by ADR-x` / `Supersedes: ADR-y`, or `amended by ADR-x` on the Status line / `Amends: ADR-y`), plus the status in `adr/README.md`. Any other edit to an accepted ADR records `Amended (YYYY-MM-DD, why)` on its Status line in the same change; only its pointer fields (Status, `Amends:`, `Supersedes:`, `Superseded by:`, `Traces to:`) change without one, and the `accepted-adrs` PR check flags an edit that has none.
- **Don't make engineering decisions.** Aligning a doc with decisions already recorded is fine; choosing a part, value or design is the owner's call. Record new questions as open items instead.
- Keep `systems/` free of site config: plain Markdown that reads well on GitHub. Use GitHub alerts (`> [!NOTE]`) rather than JSX.

## Firmware, ROS and generated code

- **Generated code is never edited by hand.** `tools/gen-interfaces.sh` generates C from `systems/icd/sync-link.xml` (MAVLink 2) into `firmware/sync-mcu/app/generated/arc_mavlink/` and `ros/src/arc_backend_car/include/arc_mavlink/`, and from `systems/icd/can-command.dbc` into `firmware/sync-mcu/app/generated/can_command/`. Change the schema, regenerate, commit both; `nx check sync-mcu` and `nx check ros` fail on stale code.
- **`firmware/vesc/bldc/` is upstream VESC firmware, GPL-3.0** (ADR-0033). Our changes are ordinary commits there; upstream updates go through `tools/vesc-upstream.sh update <ref>` in a PR of their own. Never copy code from `firmware/vesc/` into MIT parts of the repo. Don't touch its USB, CAN or firmware-upload code: a broken build can then only be recovered over SWD (RSK-20).
- **Safety functions** (e-stop routine, watchdog, safety envelope) stay fail-safe until implemented, and every change gets its own tests and a second reviewer.
- **The dev container image is tagged by the hash of its inputs** (`.devcontainer/**`, `west.yml`); CI builds and smoke-tests a new one when they change, and runs the affected firmware and ROS projects in it. A change to `.devcontainer/` alone affects no Nx project, so run `npx nx run-many -t build test -p sync-mcu vesc ros firmware-in-loop` in the new image yourself. Fork PRs run in `:latest`.

Gotchas:
- With rootless Docker, the container's root is your own user: run containers with `--user root` to write to the repo, and never `chown` files to uid 1000 inside one (that maps to a different user on the host, and git can no longer delete them).
- Upstream VESC's own `.gitignore` ignores `tools` and `.vscode`, which it also tracks; `tools/vesc-upstream.sh` force-adds on import for this reason.

## Ground station and simulator

- **`ground-station/protocol.md` is the contract** between the page, `helper.py`, `server.py` and the bridge and car_link in `simulator/`. A message change updates both sides and that file in the same commit. Values in it are provisional (TBC) until the car's teleop receiver is recorded in `systems/` (ADR-0015).
- **The heartbeat chain is a safety path** (SYS-04): page → helper every 50 ms, helper → car_link at 50 Hz only while the page's are fresh, car_link stops the car after 0.15 s without one. Don't add anything that sends heartbeats or teleop on its own, keeps them going while the page is hidden, or hides a stop from the operator.
- **The page is one file, `ground-station/web/index.html`**: no build step and no external requests. Its look follows the ground station design system, summarised in `ground-station/README.md` ("The page"): tokens in `:root`, lowercase labels, colour only for state, free-floating panels registered in `PANELS`. The product name is `arc ground station`, lowercase.
- Both are Nx projects with a test target, so CI runs their tests when they change: `npx nx test ground-station` (Python 3, in a `.venv` like `run.sh` makes) and `npx nx test simulator` (builds the sim image, needs Docker). Neither is built or run by CI: run them by hand (`ground-station/run.sh`, `simulator/run.sh`).

## Docs site

- Pages come from several places, declared in `apps/docs/source.config.ts` and combined in `apps/docs/lib/source.ts`: `apps/docs/content/docs/` (index, handbook, car topology, the software overview and reference; MDX), `systems/` (→ `/docs/car`, except the pages one discipline reads, which go to `/docs/electrical`, `/docs/mechanical` or `/docs/software`: `systemsPages`, their titles `systemsTitles` and their sidebars `systemsSidebar` in `lib/source.ts`; a moved page gets a redirect in `next.config.mjs`), the software READMEs in `ros/`, `firmware/`, `experiments/`, `platform/`, `tools/` and `libs/*/` (→ `/docs/software`; their page names and titles are `softwareReadmes` in `lib/source.ts`), `apps/web/docs/`, `platform/dev-kit/`, `.github/CONTRIBUTING.md`.
- **A new source of pages** also goes in the docs build's `inputs` in `apps/docs/project.json`: that's how `nx affected` knows to rebuild the site when it changes.
- **Software reference pages are generated at build time**: the message tables from `systems/icd/sync-link.xml` and `can-command.dbc`, and the project list from every `project.json` (`apps/docs/components/reference/`).
- **Format:** MDX for site-written pages; plain Markdown for `systems/`, READMEs and `CONTRIBUTING.md`. Don't convert between them.
- **Links are written as relative file paths** (`../systems/risks.md`) so they work on GitHub too; the site turns them into page URLs, or GitHub links for files that aren't pages.
- **IDs are linked automatically** (remark plugin in `apps/docs/lib/remark-system-ids.ts`); don't hand-link them.
- For LLMs: `/llms.txt`, `/llms-full.txt`, `/ids.json`, and every page as Markdown at its URL + `.md`.

Gotchas:
- After changing a remark plugin, delete `apps/docs/.next`: compiled pages are cached by content.
- Don't run `nx build docs` (or `nx affected … build`) while `nx dev docs` is running: both write `apps/docs/.next`, and the dev server starts returning 500s. Stop it, or restart it after with a clean `.next`.
- Never point a docs collection at the repo root: fumadocs watches each collection's directory in dev, and the root includes `node_modules`. `ros/` and `firmware/` are watched too, so a firmware or ROS build while `nx dev docs` runs makes it rescan its pages; that's harmless.
- `libs/systems-model` is TypeScript that Node runs directly (imports use `.ts`). The site bundles it; `source.config.ts` code must import it by relative path, not by package name.
- The production server doesn't run fumadocs-mdx; anything that reads files must happen at build time (static routes, prerendered pages).

## Git and PRs

- Open work is in GitHub issues, indexed in #110 and labelled by area (`firmware`, `ros`, `electrical`, `mechanical`, `ground-station`, `safety`) plus `needs-decision` / `blocked`. The ground station works against the simulator only; the car side doesn't exist yet (#71).
- **Every new issue goes in #110.** A workflow (`.github/workflows/issue-index.yml`) adds it under "New, not sorted yet" with its labels. Whoever opened it then moves the line into its area section, with what it waits on (`- #123 (after #75)`), and adds the area label if it's missing.
- Branch from `main`: `yourname/<type>/<issue>-<short-name>` (issue number optional).
- [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): summary`, imperative, ≤ 72 chars. Scope is usually the project: `systems`, `systems-model`, `docs`, `web`, `ros`, `sync-mcu`, `vesc`, `firmware-in-loop`, `tools`, `devcontainer`, `experiments`, `hardware`, `platform`, `ci`. One logical change per commit.
- **No AI attribution in commits.** The person who opens the PR is the author: no co-author trailer or "Generated with" line naming an AI tool (Claude, Copilot, Cursor, …). The `no-ai-attribution` PR check flags one in the PR's commits.
- Rebase on `origin/main`; never merge `main` into a branch, and don't use GitHub's "Update branch" (it creates a merge commit).
- PRs use the template in `.github/pull_request_template.md`. They're merged **once**, with "Rebase and merge" (or "Squash and merge" for messy branches). If a PR's commits are already on `main`, close it instead.
- Check `git status` before committing: files already staged by `git mv` or `git rm` get swept into the next commit.
- **Engineering practices** (flaky tests, incidents become tests, releases, hardware runners, coverage) are in [`.github/CONTRIBUTING.md`](.github/CONTRIBUTING.md#engineering-practices). Never re-run a flaky test until it passes: fix it or quarantine it.
