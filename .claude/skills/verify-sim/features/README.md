# Simulator verification map

The maintained source for verifying the simulated car's user-facing behaviour. Read this index before driving the sim, then use the matching feature file as the recipe.

## Baseline preconditions

- `launch.sh` started the sim in this run, and `doctor.sh` reports healthy.
- No ground station is connected to the sim (a new hello replaces its session, and it would fight for the track).
- Unless a recipe says otherwise, the sim is as launched: no track, car at rest at (0, 0, 0).
- Never drive an instance this run did not start.

## Driving conventions

- Every action goes through `drive.py`, which speaks `ground-station/protocol.md` only.
- Recipes that need a track load `oval` first; tracks persist until the next `load_track`, so order recipes rather than relaunching.
- After a recipe that leaves the car moved, later recipes compare against the pose they record at their own start, never against (0, 0).

## Proof and skip reporting

- Proof is the step's `summary.json` with `"pass": true` plus its `states.jsonl`, under the run's evidence dir.
- Report `rtf` with any timing claim; below about 0.8, report the timing as unverified.
- A recipe that can't run reports the command, its exit code and the unmet precondition. Do not report a feature verified through a different feature's recipe.

## Feature entry contract

Each file: an H1 title, one paragraph on the user-visible behaviour, then `Sub-features`, `How to get to it (user POV)`, `Driving it with drive.py`, `Gotchas`.

## Features

- [Teleop drive](./teleop-drive.md): drive forward and turning; stop when teleop lapses.
- [Heartbeat stop](./heartbeat-stop.md): the SYS-04 stop when the operator link drops while teleop continues.
- [Load a track](./load-track.md): pick a bundled track; walls appear and the car moves to its start.
- [LiDAR scan](./lidar-scan.md): the `/scan` stream switches on when watched and sees the track's walls.
