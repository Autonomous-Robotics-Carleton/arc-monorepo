#!/usr/bin/env bash
# Read-only: is there a sim worth driving, and is it the one verify-sim started from this checkout?
set -uo pipefail
. "$(dirname "$0")/common.sh"
ok=1
check() { if eval "$2" >/dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1"; ok=0; fi; }

say "doctor"
cid=$(docker ps -q --no-trunc -f name='^arc-sim$')
check "an arc-sim container is running" '[ -n "$cid" ]'
check "verify-sim started it (marker $MARKER)" '[ -n "$cid" ] && [ "$(marker container)" = "$cid" ]'
check "it runs the current arc-sim image" '[ "$(docker inspect -f {{.Image}} arc-sim)" = "$(docker image inspect -f {{.Id}} arc-sim)" ]'
check "simulator/ unchanged since launch" '[ "$(git -C "$REPO" rev-parse HEAD)" = "$(cat "$(marker run)/commit")" ] && [ "$(git -C "$REPO" status --short -- simulator ground-station)" = "$(cat "$(marker run)/dirty")" ]'
check "bridge answers http://127.0.0.1:8765/track.json" 'curl -sf http://127.0.0.1:8765/track.json'
check "ports 8765/tcp and 9870/udp are arc-sim's" '[ "$(docker port arc-sim | grep -cE "^(8765/tcp|9870/udp) -> 127.0.0.1")" -eq 2 ]'
echo "  state:"
"$VENV/bin/python" "$(dirname "$0")/drive.py" state 2>&1 | sed 's/^/    /' || ok=0
[ "$ok" = 1 ] && say "healthy" || { say "not healthy: fix the FAIL lines (or cleanup.sh, then launch.sh)"; exit 1; }
