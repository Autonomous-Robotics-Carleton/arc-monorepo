# Teleop drive

The operator drives the car with speed and steering commands sent 50 times a second, with heartbeats alongside. The car moves while both arrive; when teleop stops for 0.15 s it brakes to a stop on car_link's 5 m/s² ramp (TBC).

## Sub-features

- `drive-straight` moves forward at the commanded speed.
- `drive-turn` turns left for positive steering, right for negative.
- `drive-teleop-lapse` stops, with car_link reason `teleop`, once teleop stops while heartbeats continue.

## How to get to it (user POV)

- Ground station page in sim mode: arrow keys or the drive controls (page → helper → car_link).
- Scripted, without the page: UDP to `127.0.0.1:9870` (simulator README, "Drive").

## Driving it with drive.py

Preconditions:

- Doctor healthy. A track is optional; on `oval`, keep runs to 2 s at 1 m/s so the car stays on the straight.

- **Drive straight.** Run `$PY $S/drive.py --out $RUN/drive drive --speed 1 --steer 0 --seconds 2`. Pass: `distance_m` ≥ a third of speed × time, `link_reasons_while_driving` is `["ok"]`, then `final_speed_mps` < 0.05 with `link_after.reason` `teleop`. `truth_before` → `truth_at_release` changes mostly along the heading (yaw ≈ constant).
- **Turn left.** Run `$PY $S/drive.py --out $RUN/turn drive --speed 1 --steer 0.3 --seconds 2`. Pass as above, and `truth_after.yaw` > `truth_before.yaw` (counter-clockwise is positive).
- **Proof.** `summary.json` and `states.jsonl` in each step dir.

## Gotchas

- The car turns less than commanded (about 0.66 of the requested yaw rate; simulator README, Known issues). Assert the turn's sign, not its size.
- On the `oval` start pose the car faces +x along the bottom straight; a long or fast run hits the end wall, and the walls' low friction lets the tyres climb and flip the car. Keep runs short.
- `distance_m` is less than speed × time: the ramp-up takes `speed / 5` s, and `rtf` < 1 slows the sim.
