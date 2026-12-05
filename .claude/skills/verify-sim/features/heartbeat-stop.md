# Heartbeat stop

SYS-04 (the car stops within 0.15 s of losing the operator link): if heartbeats stop for more than 0.15 s, car_link overrides every command source and brakes the car to a stop, even while teleop packets keep arriving. This is the sim's stand-in for the car's operator-link watchdog.

## Sub-features

- `hb-gate` car_link reports reason `heartbeat` within about 0.15 s of the last heartbeat.
- `hb-stop` the car's true speed reaches zero within the timeout plus the ramp time (speed / 5 m/s²).
- `hb-teleop-ignored` teleop that keeps arriving after the cut does not move the car.

## How to get to it (user POV)

- Ground station page: the page stops sending heartbeats when it's hidden or closed, or when the helper dies; the Link tile shows `STOPPING`.
- Scripted: stop sending type-1 packets while type-2 packets continue.

## Driving it with drive.py

Preconditions:

- Doctor healthy; no track needed. On `oval`, a 2 s run at 1.5 m/s from the start pose ends about 3 m along the 10 m straight. After the teleop drive recipe (car about 2 m along), use `--speed 1.0`: reloading the same track does not move the car back (see [Load a track](./load-track.md)).

- **Cut heartbeats while driving.** Run `$PY $S/drive.py --out $RUN/hb heartbeat-stop --speed 1.5`. It drives 2 s with both streams, then sends teleop only. Pass: `speed_before_cut_mps` > speed / 3 (the car was really moving), `link_reason_heartbeat_after_s` < 0.45, `stopped_after_s` ≤ `allowed_s` (0.15 + speed / 5 + 0.5 s slack for the 30 Hz stream).
- **Proof.** `summary.json`, and in `states.jsonl` the frames after the cut, where `link.reason` turns `heartbeat` and `truth` stops changing.

## Gotchas

- This proves the sim's car_link, not the car's firmware watchdog. Don't cite it as SYS-04 verified on the car.
- `rtf` below about 0.8 stretches the stop in wall-clock time; report the timing as unverified then.
- No re-arm yet (protocol.md, "No re-arm"): after the stop, heartbeats returning let the car drive again at once. A recipe that expects a re-arm must fail until `arc_safety` lands.
