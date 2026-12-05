#!/usr/bin/env bash
# Stop only what launch.sh started. Never touches the evidence in $STATE/runs/.
set -uo pipefail
. "$(dirname "$0")/common.sh"
[ -f "$MARKER" ] || { say "nothing recorded to clean up ($MARKER missing)"; exit 0; }
run=$(marker run); pid=$(marker pid); cid=$(marker container)
if [ -n "$cid" ] && docker ps -q --no-trunc | grep -qx "$cid"; then
  docker stop "$cid" > /dev/null && say "stopped container ${cid:0:12}"
elif [ -n "$(docker ps -q -f name='^arc-sim$')" ]; then
  say "an arc-sim container is running but isn't the one launch.sh recorded; leaving it alone"
fi
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
  kill -TERM "$pid" 2>/dev/null; sleep 2; kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null
  say "stopped run.sh (pid $pid)"
fi
rm -f "$MARKER"
say "evidence kept in $run"
