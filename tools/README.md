# tools

Developer scripts that don't run on the car (the `.mts` scripts need Node ≥ 22.18, which runs TypeScript directly): the `systems/` checker and ID lookup, interface code generation, VESC firmware vendoring, running firmware and ROS targets in the dev container from the host, the firmware-in-the-loop test, the split check, the Nx coverage check, the PR checks and the coding-agent setup.

| Script | What |
| --- | --- |
| `check-systems.mts` | Validates `systems/` (links, IDs, ADRs, verification); `nx check systems` |
| `systems-ids.mts` | Looks up `systems/` IDs as JSON, from the repo root: `node tools/systems-ids.mts SYS-04 ADR-0012`, a kind (`RSK`), or no arguments for all |
| [Altium source sync](altium-sync/README.md) | Imports the four active Altium 365 project checkouts or extracted source snapshots into `hardware/` for a later GitHub commit; `npx nx run altium-sync:sync` previews, `--apply` writes with recovery copies. Never stages, commits or pushes |
| `vesc-upstream.sh` | Imports and updates the vendored VESC firmware (ADR-0033): `import\|update <ref>`; stages the result without committing; exits 2 on conflicts |
| `firmware-in-loop/` | Phase 6 of `systems/software/setup-plan.md`: the sync MCU firmware on `native_sim` and the ROS car backend link up over UDP; `nx test firmware-in-loop` |
| `renode/` | Runs the sync MCU firmware's `nucleo_h723zg` build in Renode (#178): a NUCLEO-H723ZG platform, `nucleo_h723zg.repl`, and `nucleo_h723zg.resc` to load the ELF. Renode isn't in the dev container; findings in `systems/software/renode-investigation.md` |
| `dev-container.sh` | Runs a command in the dev container image from the host, as CI's dev-container job does (the repo at `/workspaces/arc-monorepo`): `tools/dev-container.sh npx nx test ros`. Uses the host's `node_modules`, so Linux or WSL hosts only; `ARC_DEV_IMAGE` picks another image (default `arc-dev:latest`, main's) |
| `gen-interfaces.sh` | Generates code from the machine-readable ICDs: the sync-link MAVLink code from `systems/icd/sync-link.xml` (ADR-0031) and the command-bus CAN code from `systems/icd/can-command.dbc`, into the sync MCU firmware and (MAVLink only) the ROS car backend. Needs the dev container's pymavlink and cantools. `--check` is `nx check sync-mcu` and `nx check ros` |
| `pr-checks/` | Checks on what a pull request changes, one Nx project per check, each with a `pr-check` target; the `pr-checks` CI job runs them on every pull request. [Below](#pr-checks) |
| `split-check/` | The split check (ADR-0047): fails if code above the split branches on which target it's on. `nx check split-check`, on every PR; [below](#split-check) |
| `nx-coverage/` | The Nx coverage check: fails if a test file is outside every Nx project. `nx check nx-coverage`, on every PR; [below](#nx-coverage-check) |
| `agents/` | The coding-agent setup (arc-mode): `after-search.mjs` reminds the agent after every web search that a result is a lead, not a source; `raw-runner-guard.mjs` denies a Bash command that runs `colcon build\|test`, `west build\|twister` or `twister` (also inside `docker run`/`exec`) and names the Nx target instead; `session-start.mjs` is the Claude Code SessionStart hook (plain JavaScript, so any Node the teammate has can run it) in `.claude/settings.json`, which loads `.claude/skills/arc-mode/SKILL.md` into every session; `check-agents.mts` checks the skills in `.claude/skills/` (Agent Skills frontmatter, relative links), the files `.claude/settings.json`'s hooks run, the `.gitignore` rules that keep personal `.claude/` files out of git, and the hook's output. `nx check agents`, `nx test agents` |

## Split check

ADR-0047: code above the split never asks which target it's on. Target names appear only in board files, device models and target configurations (plus the backends and bringup, which choose a target at launch). `split-check/split-check.mts` enforces it. CI runs it on every pull request, whatever it changes.

```bash
npx nx check split-check                         # every file git knows (tracked and new, not ignored)
node tools/split-check/split-check.mts <paths>   # only these files
npx nx test split-check                          # its own tests
```

It reads each line of C, C++, Python, TypeScript/JavaScript, CMake, Kconfig, shell, Dockerfiles and ROS launch files (`.launch.py`, `.launch.xml`, `.launch.yaml`), with comments and Python docstrings removed. It flags a line that is a branch condition and names a target:

- **Branch conditions:** `if`, `elif`, `while`, `switch`/`case`, `match`/`case`, comparisons (`==`, `!=`, `in`), conditional expressions, `strcmp`, `#if`/`#ifdef`, `IS_ENABLED`, CMake `if()` and generator expressions, Kconfig `depends on` and `if`, shell `[ ]`/`[[ ]]` and `case` patterns, and launch conditions (`IfCondition`, `LaunchConfigurationEquals`, `if=`, `unless:`). A table keyed by target name counts too when it's looked up by a value: `{'sim': a, 'car': b}[target]`, `{...}.get(target)`, or a name bound to such a table and indexed by a value anywhere in the file (`BACKENDS[target]`); a dict that only has fields named `sim` or `car` doesn't.
- **Target names**, listed in `split-check/rules.mts`: the targets (`sim`, `devhw`, `car`), worlds (`gazebo`, `webots`, `gym`), shortcuts (`replay`, `interface`) and sync MCU boards (`native_sim`, `nucleo_h723zg`, `arc_sync`), as whole string literals or as bare words in shell, CMake and Kconfig; the less common ones inside identifiers too (`is_sim`, `inGazebo`; not `car`, an everyday word here, and not ROS's `use_sim_time`); and Zephyr's board, SoC and architecture symbols (`CONFIG_BOARD_*`, `CONFIG_SOC_*`, `CONFIG_ARCH_POSIX`). Firmware branches on a feature instead (`CONFIG_NET_SOCKETS`), which the board's configuration turns on.

Where target names are allowed is a list of path globs in `rules.mts` (`ALLOWED`), each with its reason: board files, device models (`tools/sim/`), configurations (`config/`), every `ros/src/arc_backend_*` package, `arc_bringup`, test code (`test/` and `tests/` folders, `test_*.py`, `*_test.*`: tests assert on target names rather than branch on them, and the code they test is still checked), and the parts of the repo that aren't code above the split (the websites, tools, upstream VESC code, generated code, the ground station, the prototype simulator and the coding-agent skills in `.claude/`). Everything else is checked, so a new ROS package or firmware module is covered without changing the check.

**If it fails,** move the target-specific part below the split: into a board file, a device model, a target configuration or a backend, and let the code above it read a feature or a parameter instead of the target. A real exception that can't be fixed in the same change goes in `EXCEPTIONS` in `rules.mts`, with the follow-up issue that removes it; the check warns once an exception matches nothing.

It's line-based, so it can miss a condition split over several lines or a target name held in a variable first; reviewers still check for those.

## Nx coverage check

CI runs tests through `nx affected -t test`, which runs only Nx projects' test targets: a test file outside every project never runs. `nx-coverage/nx-coverage.mts` fails when one is. A project is a folder with a `project.json` (the workspace has no Nx plugins). A test file is any file in a `test/` or `tests/` folder, or named `test_*.py`, `*_test.*`, `*.test.*` or `*.spec.*`. Tracked and new files count, ignored ones don't.

```bash
npx nx check nx-coverage   # every test file git knows
npx nx test nx-coverage    # its own tests
```

**If it fails,** add a `project.json` with a `test` target to the folder that holds the tests (`ground-station/project.json` and `simulator/project.json` are small examples), and tag it `env:dev-container` if it needs the dev container's toolchains. CI runs it in its own job, `nx-coverage`.

## PR checks

Checks on what a pull request changes, rather than on the whole tree. Each reads only the commits and lines the pull request adds since it left `main`, so a mistake already on `main` doesn't fail every pull request after it. Each check is an Nx project in `pr-checks/<name>/` with a `pr-check` target and a `test` target, and its rule is at the top of its script.

```bash
npx nx show projects --with-target pr-check   # the checks
npx nx run-many -t pr-check                   # every check, on your branch against origin/main
npx nx run <name>:pr-check <base> <head>      # one check, on any range
```

A check compares `<head>` (default `$PR_HEAD`, else `HEAD`) with its merge base with `<base>` (default `$PR_BASE`, else `origin/main`). The `pr-checks` CI job sets both from the pull request. It's a job of its own and not a required check, so a red one shows on the pull request without blocking the merge or hiding the build's result. Fix what it found, or say in the pull request why it's wrong. A new check is a folder with its script, its tests and a `project.json` with both targets.

| Check | Fails when the pull request adds |
| --- | --- |
| `ros-test-waits` | A fixed sleep to a ROS test (a test folder under `ros/src/`): `sleep(` in Python (`time.sleep`, `asyncio.sleep`); `sleep_for`, `sleep_until`, `sleep`, `usleep` or `nanosleep` in C++. A sleep is a guess at how long discovery, a subscription or a message takes, and a busy CI machine makes the guess wrong. Wait for the condition instead: `wait_until` from the `arc_testing` package (a condition, a timeout and what it waits for; it spins a node between checks if given one), or `proc_output.assertWaitFor` in a launch test. A sleep that is meant, such as a window that watches for something that mustn't happen, says why on its line: `time.sleep(1.0)  # sleep-ok: <reason>` (`// sleep-ok:` in C++) |
