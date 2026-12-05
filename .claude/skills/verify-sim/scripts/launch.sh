#!/usr/bin/env bash
# Start the simulator with the ground-station bridge and wait until it is drivable.
# Prints the run's evidence directory on its last line. First run builds the image (several minutes).
set -euo pipefail
. "$(dirname "$0")/common.sh"

[ -f "$MARKER" ] && fail "a verify-sim instance is already recorded ($MARKER). Run doctor.sh, or cleanup.sh first."
[ -n "$(docker ps -aq -f name='^arc-sim$')" ] && fail "an arc-sim container exists that verify-sim didn't start (a teammate's sim or the ground station's). Not touching it: stop it yourself if it's yours (docker stop arc-sim)."

# The driver uses the ground station's own environment (same steps as ground-station/run.sh).
if [ ! -x "$VENV/bin/python" ]; then python3 -m venv "$VENV"; fi
if ! cmp -s "$REPO/ground-station/requirements.txt" "$VENV/requirements.installed"; then
  "$VENV/bin/pip" install -q --disable-pip-version-check -r "$REPO/ground-station/requirements.txt"
  cp "$REPO/ground-station/requirements.txt" "$VENV/requirements.installed"
fi

run="$STATE/runs/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$run"
git -C "$REPO" rev-parse HEAD > "$run/commit"
git -C "$REPO" status --short -- simulator ground-station > "$run/dirty"
setsid "$REPO/simulator/run.sh" --bridge > "$run/sim.log" 2>&1 < /dev/null &
pid=$!
printf 'run=%s\npid=%s\n' "$run" "$pid" > "$MARKER"
say "starting simulator/run.sh --bridge (pid $pid), log: $run/sim.log"

deadline=$((SECONDS + ${ARC_VERIFY_LAUNCH_TIMEOUT:-1200}))
until grep -q 'run.sh: bridge ready' "$run/sim.log"; do
  kill -0 "$pid" 2>/dev/null || { tail -20 "$run/sim.log" >&2; fail "run.sh exited before the bridge was ready (log above)"; }
  [ "$SECONDS" -ge "$deadline" ] && fail "no 'bridge ready' after ${ARC_VERIFY_LAUNCH_TIMEOUT:-1200}s; see $run/sim.log, then cleanup.sh"
  sleep 2
done
echo "container=$(docker ps -q --no-trunc -f name='^arc-sim$')" >> "$MARKER"

# Ready means drivable, not just answering HTTP: car_link must be reporting through the bridge.
for _ in $(seq 30); do
  "$VENV/bin/python" "$(dirname "$0")/drive.py" state > /dev/null 2>&1 && break
  sleep 1
done
"$VENV/bin/python" "$(dirname "$0")/drive.py" --out "$run/launch-state" state > /dev/null || fail "bridge is up but car_link isn't reporting; see $run/sim.log"
say "ready. Evidence for this run goes in:"
echo "$run"
