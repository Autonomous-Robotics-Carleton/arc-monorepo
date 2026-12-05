# Shared by launch.sh, doctor.sh and cleanup.sh. Sourced, not run.
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)
STATE=${ARC_VERIFY_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/arc-verify}
MARKER=$STATE/launched   # written by launch.sh: run dir, run.sh pid, container id
VENV=$REPO/ground-station/.venv
say() { echo "verify-sim: $*"; }
fail() { echo "verify-sim: $*" >&2; exit 1; }
marker() { [ -f "$MARKER" ] && sed -n "s/^$1=//p" "$MARKER"; }
