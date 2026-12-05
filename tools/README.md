# tools

Developer scripts that don't run on the car (the `.mts` scripts need Node ≥ 22.18, which runs TypeScript directly): the `systems/` checker and ID lookup, interface code generation, VESC firmware vendoring, the firmware-in-the-loop test, the split check, the ROS test-wait check and the coding-agent setup.

| Script | What |
| --- | --- |
| `check-systems.mts` | Validates `systems/` (links, IDs, ADRs, verification); `nx check systems` |
| `systems-ids.mts` | Looks up `systems/` IDs as JSON, from the repo root: `node tools/systems-ids.mts SYS-04 ADR-0012`, a kind (`RSK`), or no arguments for all |
| [Altium source sync](altium-sync/README.md) | Imports the four active Altium 365 project checkouts or extracted source snapshots into `hardware/` for a later GitHub commit; `npx nx run altium-sync:sync` previews, `--apply` writes with recovery copies. Never stages, commits or pushes |
| `vesc-upstream.sh` | Imports and updates the vendored VESC firmware (ADR-0033): `import\|update <ref>`; stages the result without committing; exits 2 on conflicts |
| `firmware-in-loop/` | Phase 6 of `systems/software/setup-plan.md`: the sync MCU firmware on `native_sim` and the ROS car backend link up over UDP; `nx test firmware-in-loop` |
| `renode/` | Runs the sync MCU firmware's `nucleo_h723zg` build in Renode (#178): a NUCLEO-H723ZG platform, `nucleo_h723zg.repl`, and `nucleo_h723zg.resc` to load the ELF. Renode isn't in the dev container; findings in `systems/software/renode-investigation.md` |
| `gen-interfaces.sh` | Generates code from the machine-readable ICDs: the sync-link MAVLink code from `systems/icd/sync-link.xml` (ADR-0031) and the command-bus CAN code from `systems/icd/can-command.dbc`, into the sync MCU firmware and (MAVLink only) the ROS car backend. Needs the dev container's pymavlink and cantools. `--check` is `nx check sync-mcu` and `nx check ros` |
| `split-check/` | The split check (ADR-0047): fails if code above the split branches on which target it's on. `nx check split-check`, on every PR; [below](#split-check) |
| `ros-test-waits/` | Fails if a pull request adds a fixed sleep to a ROS test. `nx run ros-test-waits:check-added`, a CI job of its own on every PR; [below](#ros-test-waits) |
| `agents/` | The coding-agent setup (arc-mode): `after-search.mjs` reminds the agent after every web search that a result is a lead, not a source; `session-start.mjs` is the Claude Code SessionStart hook (plain JavaScript, so any Node the teammate has can run it) in `.claude/settings.json`, which loads `.claude/skills/arc-mode/SKILL.md` into every session; `check-agents.mts` checks the skills in `.claude/skills/` (Agent Skills frontmatter, relative links), the files `.claude/settings.json`'s hooks run, the `.gitignore` rules that keep personal `.claude/` files out of git, and the hook's output. `nx check agents`, `nx test agents` |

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

## ROS test waits

A ROS test waits for the condition it needs, never for a fixed time: a sleep is a guess at how long discovery, a subscription or a message takes, and a busy CI machine makes the guess wrong. `ros-test-waits/ros-test-waits.mts` reads the lines a change adds to a test folder under `ros/src/` and flags a sleep: `sleep(` in Python (`time.sleep`, `asyncio.sleep`), `sleep_for`, `sleep_until`, `sleep`, `usleep` or `nanosleep` in C++. Lines already on `main` aren't read.

```bash
npx nx run ros-test-waits:check-added              # what this branch adds since its merge base with origin/main
node tools/ros-test-waits/ros-test-waits.mts <base> # since another base
npx nx test ros-test-waits                         # its own tests
```

CI runs it on every pull request as the `ros-test-waits` job, apart from the build and test jobs: a finding shows red there, and doesn't hide whether the build passed. Nothing is a required check on `main`, so it doesn't block a merge.

**If it fails,** wait for the condition instead: `wait_until` from the `arc_testing` package (a condition, a timeout and what it waits for; it spins a node between checks if given one), or `proc_output.assertWaitFor` in a launch test. A sleep that is meant, such as a window that watches for something that mustn't happen, says why on its own line: `time.sleep(1.0)  # sleep-ok: <reason>` (or `// sleep-ok:` in C++).
