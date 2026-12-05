# Load a track

The operator picks a bundled track; the sim loads its walls into the running world and moves the car to the track's start pose in about a second, without interrupting car_link or the heartbeat chain.

## Sub-features

- `track-load` `track_status` goes `loading` → `ready` for the named track.
- `track-start` the car's true pose is the track's `start` from its yaml.
- `track-walls` walls exist where the map's occupied pixels are (seen by the LiDAR; see [LiDAR scan](./lidar-scan.md)).
- `track-reject` a name that isn't bundled fails with `no such track` (not scripted in drive.py yet: report it unverified).

## How to get to it (user POV)

- Ground station page: the track picker in sim mode (`{"type": "sim", "track": …}` to the server, which sends `load_track` to the bridge).
- Scripted: `{"type": "load_track", "name": "oval"}` on the bridge's `/ws`.

## Driving it with drive.py

Preconditions:

- Doctor healthy. Any car pose; the load moves it.

- **Load oval.** Run `$PY $S/drive.py --out $RUN/track load-track oval`. Pass: `track_status.status` `ready`, `start_error_m` < 0.25 against `expected_start` (read from `simulator/src/arc_sim/tracks/oval.yaml`).
- **Walls are there.** Run the [LiDAR scan](./lidar-scan.md) recipe: returns from the walls, which a blank plane never gives.
- **Proof.** `track/summary.json` and `track/states.jsonl` (the `track_status` messages and the jump in `truth`).

## Gotchas

- Loading the track that is already loaded is ignored (no `loading` → `ready`, no move). To reset the car, load another track or `null` first; with only `oval` bundled, the recipe cannot reset the car this way, so it reports what it saw.
- `track_status: ready` alone is not proof the walls spawned; check the scan.
