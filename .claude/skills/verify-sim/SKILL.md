---
name: verify-sim
description: Launch ARC's Gazebo simulator (simulator/, Docker) with the ground-station bridge and drive the car the way the ground station does, over the car_link UDP heartbeat/teleop link and the bridge websocket, capturing the car's true pose as proof. Use to prove a change to simulator/, car_link, the bridge, tracks or sensors on the running sim, or any claim about how the simulated car behaves (drives, stops on heartbeat loss, loads a track, streams LiDAR).
---

# verify-sim

Proves behaviour on the running simulator, not in unit tests. The surface is the one the ground station uses ([`ground-station/protocol.md`](../../../ground-station/protocol.md), the contract): UDP heartbeat + teleop to car_link on `127.0.0.1:9870`, and the bridge on `127.0.0.1:8765` (`/ws` state at 30 Hz, `/scan`, `/track.json`). Proof is Gazebo's true pose (`truth` in each state frame), car_link's own status, and sensor frames, never a script's own idea of what it sent.

Other surfaces, not driven by this skill: the ground station page (`ground-station/web/index.html` through `server.py` and `helper.py`, a browser), and ROS topics inside the container (`docker exec arc-sim /entrypoint.sh ros2 topic echo …`, fine for a second view). A change to the page or `server.py`/`helper.py` is not proven by this skill: say so rather than reporting it verified.

All paths below are from the repo root. Scripts are in `.claude/skills/verify-sim/scripts/`; call that `S`.

## Safety

The heartbeat chain is a safety path (SYS-04 (the car stops within 0.15 s of losing the operator link), AGENTS.md). `drive.py` refuses to run unless the bridge reports `"source": "sim"`, so it can never drive the real car. Never point it at another host, and never leave a heartbeat sender running unattended: every `drive.py` command stops sending before it exits.

## Launch

```bash
S=.claude/skills/verify-sim/scripts
RUN=$($S/launch.sh | tail -1)    # prints the evidence dir for this run on its last line
```

`launch.sh` refuses if an `arc-sim` container already exists (a teammate's sim, or one the ground station started): one sim per machine, since the container name and ports are fixed. It sets up `ground-station/.venv` (the driver needs `websockets`), runs `simulator/run.sh --bridge` detached with its log in `$RUN/sim.log`, waits for run.sh's `bridge ready` line, then waits until car_link reports through the bridge, which is the point the car is drivable. The first launch builds the `arc-sim` image (about 9 minutes, measured once on a laptop; cached after, and a cached launch is ready in about 15 s). The build is heavy: don't run it alongside other builds.

The sim starts with no track: the car sits on a blank plane at (0, 0).

## Doctor

```bash
$S/doctor.sh
```

Read-only. Checks: an `arc-sim` container is running, launch.sh started it (marker in `~/.local/state/arc-verify/launched`), it runs the current `arc-sim` image, `simulator/` and `ground-station/` are unchanged since launch (otherwise the container runs old code: cleanup, then launch again, which rebuilds), the bridge answers, ports 8765/tcp and 9870/udp belong to it, and a state snapshot shows car_link reporting. Run it first whenever anything looks off.

## Drive

Each command prints a JSON verdict, writes it to `<out>/summary.json` with every state frame in `<out>/states.jsonl`, and exits 0 pass, 1 fail, 2 could not run.

```bash
PY=ground-station/.venv/bin/python
$PY $S/drive.py --out $RUN/state state                          # snapshot: true pose, link, rtf, track
$PY $S/drive.py --out $RUN/track load-track oval                # load a bundled track, car moved to its start
$PY $S/drive.py --out $RUN/drive drive --speed 1 --steer 0 --seconds 2
$PY $S/drive.py --out $RUN/hb heartbeat-stop --speed 1.5        # SYS-04 stop
$PY $S/drive.py --out $RUN/scan scan --seconds 3                # LiDAR frames over /scan
```

The pass rules are in each command's `summary.json` (`pass`) and its comment in `drive.py`. The tracks are `simulator/src/arc_sim/tracks/*.yaml` (bundled: `oval`). Steering is clamped by car_link to ±0.4189 rad. Each `drive`/`heartbeat-stop` says hello with a new session, which replaces any ground station's session (it is told `replaced` and stops sending).

The features and their recipes are in [`features/`](features/README.md): read the index before driving.

## Evidence

Every run's evidence goes in `~/.local/state/arc-verify/runs/<timestamp>/` (outside the repo and the container, so cleanup can't touch it):

- `commit`, `dirty`: what code the sim was built from
- `sim.log`: run.sh's output, including the build steps and the container's ROS logs
- `<step>/summary.json`, `<step>/states.jsonl`, `scan/scan.jsonl`: the verdict, every state frame the bridge sent during the step, every parsed scan

Proof standards:
- Drive the real path: UDP to car_link and the bridge websocket, the same packets and messages the ground station sends. Never publish to `/sim/cmd_vel` or call Gazebo services directly to make the car move; that skips car_link, the thing under test.
- Judge motion by `truth` (Gazebo's pose), not `estimate` (odometry), unless the claim is about odometry. `estimate` drifts in turns (simulator README, Known issues).
- Capture before and after: each summary has the pose before, at release and after, plus the full stream.
- Report `rtf` (real-time factor). Below about 0.8 the sim is starved for CPU and timing claims (stop distance, rates) don't hold; say so instead of passing them.
- A side effect counts only when observed: a loaded track is the car's true pose at the track's `start` and LiDAR returns from its walls, not `track_status: ready` alone.

## Cleanup

```bash
$S/cleanup.sh
```

Stops the container and the run.sh that launch.sh recorded, by container ID and PID, never by name: a sim it didn't start is left alone. Removes the marker. Keeps `~/.local/state/arc-verify/runs/`. Run it after every run, failed ones too.

## Helpers

| Script | What |
| --- | --- |
| `scripts/launch.sh` | start the sim + bridge, wait until drivable, print the evidence dir |
| `scripts/doctor.sh` | read-only health check of the running instance |
| `scripts/drive.py` | the driver: `state`, `load-track NAME`, `drive`, `heartbeat-stop`, `scan`; `--help` for options |
| `scripts/cleanup.sh` | stop what launch.sh started, keep evidence |
| `scripts/common.sh` | paths shared by the shell scripts (sourced) |

`ARC_VERIFY_DIR` moves the state and evidence directory; `ARC_VERIFY_LAUNCH_TIMEOUT` (seconds, default 1200) bounds the first build.
