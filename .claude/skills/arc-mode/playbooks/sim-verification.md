### Sim verification

**You own this task. The sim run is the proof, not the diff.** Triggers on any change to firmware, ROS nodes, the simulator, a link protocol or the ground-station bridge, and on any claim about how the car behaves. The run on the base commit is what makes the head run mean something: without it, a passing number can't be told apart from one that was always passing.

Heavy steps (image builds, sims, firmware and ROS nx targets) run one at a time.

1. **Name the claim and its surface.** Write one sentence: what behaviour changes, and what observable would show it (a pose, a stop time, an error metric, a log line). Then find the surface that exercises it, in this order:
   - the [`verify-sim`](../../verify-sim/SKILL.md) skill: the Gazebo sim in `simulator/`, driven over the ground station's own protocol, judged by Gazebo's true pose. Read it and its `features/` map, and use the feature recipe that covers the claim.
   - the tests that run code in a sim: `npx nx test firmware-in-loop` (the sync MCU firmware on native_sim linked to the ROS car backend), `npx nx test sync-mcu` (twister on native_sim), `npx nx test ros` (launch tests per backend).
   - none of these reaches the claim: say so, and propose a new `verify-sim` feature recipe. Don't claim the change verified on a surface that doesn't exercise it.

2. **Baseline on the base commit.** `git worktree add` the merge base (`git merge-base origin/main HEAD`) in scratch space, outside the checkout, and run the exact recipe there: same track, parameters and inputs. Keep its evidence. When the behaviour is new and the base can't run the recipe at all, record that run failing: that is the baseline.

3. **Run the head.** Same recipe, same inputs, on the change. One sim per machine (fixed container name and ports): finish and clean up the baseline first. For a noisy metric, run it enough times that the difference is bigger than the spread between runs, and report the spread.

4. **Compare.** Put base and head side by side, per metric. The claimed difference shows up, and nothing else moved beyond the spread. An unexplained change in a metric you didn't mean to touch is a finding: investigate it or report it, never average it away. Check the run was valid: real-time factor near 1 (`rtf` in verify-sim's state), no dropped frames, no job killed for memory (exit 137). A starved run proves nothing about timing.

5. **Run the tests for the affected projects**: `npx nx affected -t lint test check build`, plus the dev-container projects you touched (`AGENTS.md`, Commands). `simulator/` isn't an nx project: run its pytest in the image `run.sh` builds (`simulator/README.md`, Tests). The tests show the branch's behaviour, and the sim comparison shows the claim. Both pass, or it isn't done.

6. **Keep the evidence, clean up the instances.** Evidence lives outside the worktrees (verify-sim writes it to `~/.local/state/arc-verify/runs/`), named by commit. Keep each step's stderr next to its summary: a step that crashes writes no summary, and its exit code alone doesn't say why. Run verify-sim's cleanup after every run, failed ones too, and remove the baseline worktree.

7. **Open the PR** (arc-mode, Opening a PR). The description carries the base-vs-head table and where the evidence lives.

**Reply:** the claim, the surface and recipe used, the base-vs-head table (measured), the tests run, and what the sim doesn't stand in for. A sim result is never "verified on the car" or "on the board": name the gap, such as real sensor noise, timing on the target, or hardware the sim leaves out.
