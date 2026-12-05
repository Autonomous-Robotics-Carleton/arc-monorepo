# LiDAR scan

The LiDAR (E-10 (the Hokuyo UST-10LX 2D LiDAR)) streams scans while something watches it: opening the bridge's `/scan` socket switches on the whole lazy chain down to Gazebo's renderer. Each frame carries the ranges and the LiDAR's mount pose from the URDF.

## Sub-features

- `scan-lazy` frames start after the socket opens (Gazebo renders only with a subscriber).
- `scan-frame` every frame parses per protocol.md (`/scan` table): header, `count` ranges, mount pose.
- `scan-walls` with a track loaded, rays return from its walls; on the blank plane none do.

## How to get to it (user POV)

- Ground station page: switch the LiDAR panel on; scans draw on the main view.
- Scripted: open `ws://127.0.0.1:8765/scan` with no `Origin` header (the bridge rejects browsers), as `server.py` does.

## Driving it with drive.py

Preconditions:

- Doctor healthy. For `scan-walls`, the `oval` track loaded (see [Load a track](./load-track.md)).

- **Read scans.** Run `$PY $S/drive.py --out $RUN/scan scan --seconds 3`. Pass: ≥ 5 frames, none malformed, and returns present exactly when `track_ready` is true. On `oval` at the start pose, `last.nearest_m` should be about 1 m (the car is mid-lane in a 2 m lane).
- **Proof.** `scan/summary.json` and `scan/scan.jsonl` (one line per frame: stamp, count, mount, returns, nearest).

## Gotchas

- The first frames take a moment while each lazy link subscribes; `drive.py` allows 5 s for the first.
- The rate is in sim time (`rate_hz_sim`); with `rtf` < 1 fewer frames arrive per wall-clock second.
- The LiDAR's mount pose is TBC until the ARC CAD places it; don't assert its value.
