#!/usr/bin/env python3
"""Drive the running sim the way the ground station does, and record what happened.

Speaks only ground-station/protocol.md: UDP heartbeat + teleop to car_link (127.0.0.1:9870) and the
bridge websocket (ws://127.0.0.1:8765/ws). Every state frame received goes to <out>/states.jsonl; the
verdict and the numbers behind it go to <out>/summary.json. Exit 0 = pass, 1 = fail, 2 = could not run.

    drive.py state                      [--out DIR]   one state + track_status snapshot (read-only)
    drive.py load-track NAME            [--out DIR]   load a bundled track, check the car is at its start
    drive.py drive --speed 1 --steer 0 --seconds 2    [--out DIR]   drive, then let teleop lapse
    drive.py heartbeat-stop --speed 1.5 [--out DIR]   drive, cut heartbeats, check the SYS-04 stop
    drive.py scan [--seconds 3]         [--out DIR]   open the /scan socket as server.py does; check frames

Needs `websockets` (ground-station/requirements.txt); use ground-station/.venv/bin/python.
A hello replaces car_link's session: a ground station driving the same sim is told `replaced`.
"""
import argparse
import json
import math
import random
import socket
import struct
import sys
import threading
import time
from pathlib import Path

try:
    from websockets.sync.client import connect
except ImportError:
    sys.exit("drive.py needs websockets: run it with ground-station/.venv/bin/python (see SKILL.md)")

CAR = ("127.0.0.1", 9870)
BRIDGE_WS = "ws://127.0.0.1:8765/ws"
PACKET = struct.Struct("<4sBIIdff")
HEARTBEAT, TELEOP, HELLO, ACK, REJECT = 1, 2, 3, 4, 5
TICK = 0.02  # 50 Hz, as the helper sends
HEARTBEAT_TIMEOUT = 0.15  # SYS-04, car_link's gate
RAMP = 5.0  # m/s², car_link's braking ramp (TBC)
REPO = Path(__file__).resolve().parents[4]


class Bridge:
    """Reads the bridge's /ws in a thread; keeps every frame with its arrival time."""

    def __init__(self, log_path):
        self.frames, self.track_status, self.lock = [], None, threading.Lock()
        self.log = open(log_path, "a") if log_path else None
        self.ws = connect(BRIDGE_WS, open_timeout=5)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for raw in self.ws:
            msg = json.loads(raw)
            msg["_t"] = time.monotonic()
            with self.lock:
                if msg.get("type") == "state":
                    self.frames.append(msg)
                elif msg.get("type") == "track_status":
                    self.track_status = msg
            if self.log:
                self.log.write(json.dumps(msg) + "\n")

    def send(self, msg):
        self.ws.send(json.dumps(msg))

    def latest(self):
        with self.lock:
            return self.frames[-1] if self.frames else None

    def since(self, t):
        with self.lock:
            return [f for f in self.frames if f["_t"] >= t]

    def wait(self, pred, timeout):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if pred():
                return True
            time.sleep(0.02)
        return False


class Link:
    """The helper's side of car_link: hello until acked, then heartbeat + teleop at 50 Hz."""

    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.settimeout(0.1)
        self.session = random.getrandbits(32)
        self.seq = {HEARTBEAT: 0, TELEOP: 0}

    def hello(self, timeout=3.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            self.sock.sendto(PACKET.pack(b"ARC0", HELLO, self.session, 0, time.monotonic(), 0, 0), CAR)
            try:
                _, kind, session, *_ = PACKET.unpack(self.sock.recv(64))
                if (kind, session) == (ACK, self.session):
                    return True
            except (socket.timeout, struct.error):
                pass
        return False

    def send(self, kind, speed=0.0, steer=0.0):
        self.sock.sendto(PACKET.pack(b"ARC0", kind, self.session, self.seq[kind], time.monotonic(), speed, steer), CAR)
        self.seq[kind] += 1

    def run(self, seconds, speed=0.0, steer=0.0, heartbeat=True, teleop=True):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if heartbeat:
                self.send(HEARTBEAT)
            if teleop:
                self.send(TELEOP, speed, steer)
            time.sleep(TICK)


def speeds(frames):
    """(t, speed m/s) from consecutive true poses."""
    out = []
    for a, b in zip(frames, frames[1:]):
        if a.get("truth") and b.get("truth") and b["_t"] > a["_t"]:
            d = math.hypot(b["truth"]["x"] - a["truth"]["x"], b["truth"]["y"] - a["truth"]["y"])
            out.append((b["_t"], d / (b["_t"] - a["_t"])))
    return out


def smoothed(points, window=5):
    return [(points[i][0], sum(v for _, v in points[max(0, i - window + 1) : i + 1]) / min(i + 1, window)) for i in range(len(points))]


def pose(frame):
    return frame and frame.get("truth") and {k: round(frame["truth"][k], 3) for k in ("x", "y", "yaw")}


def wait_for_truth(bridge, check, out):
    """Right after launch the first state frames carry no true pose yet: wait for one before driving."""
    if not bridge.wait(lambda: (bridge.latest() or {}).get("truth"), 10):
        finish(out, {"check": check, "pass": False, "error": "the bridge sent no true pose (truth) within 10 s"})


def finish(out, result):
    print(json.dumps(result, indent=2))
    if out:
        (out / "summary.json").write_text(json.dumps(result, indent=2) + "\n")
    sys.exit(0 if result["pass"] else 1)


def cmd_state(bridge, link, args, out):
    ok = bridge.wait(lambda: bridge.latest() and bridge.track_status, 5)
    f = bridge.latest()
    finish(out, {"check": "state", "pass": bool(ok and f and f.get("link") is not None),
                 "truth": pose(f), "link": f and f.get("link"), "rtf": f and f.get("rtf"), "track_status": bridge.track_status})


def cmd_load_track(bridge, link, args, out):
    spec = REPO / "simulator/src/arc_sim/tracks" / f"{args.name}.yaml"
    start = [0.0, 0.0, 0.0]
    for line in spec.read_text().splitlines():
        if line.startswith("start:"):
            start = [float(v) for v in line.split("[")[1].split("]")[0].split(",")]
    bridge.wait(lambda: bridge.track_status, 5)
    bridge.send({"type": "load_track", "name": args.name})
    ready = bridge.wait(lambda: (bridge.track_status or {}).get("name") == args.name
                        and bridge.track_status.get("status") in ("ready", "failed"), 15)
    time.sleep(0.5)  # let the moved pose reach the state stream
    f = bridge.latest()
    err = f and f.get("truth") and math.hypot(f["truth"]["x"] - start[0], f["truth"]["y"] - start[1])
    finish(out, {"check": "load-track", "track": args.name, "track_status": bridge.track_status,
                 "expected_start": start, "truth": pose(f), "start_error_m": err and round(err, 3),
                 "pass": bool(ready and bridge.track_status.get("status") == "ready" and err is not None and err < 0.25)})


def cmd_drive(bridge, link, args, out):
    if not link.hello():
        finish(out, {"check": "drive", "pass": False, "error": "car_link never acked the hello"})
    wait_for_truth(bridge, "drive", out)
    before = bridge.latest()
    t0 = time.monotonic()
    link.run(args.seconds, args.speed, args.steer)
    t_cmd_end = time.monotonic()
    mid = bridge.latest()
    link.run(1.0 + args.speed / RAMP, heartbeat=True, teleop=False)  # teleop lapses: stop on the ramp
    after = bridge.latest()
    driving = [f for f in bridge.since(t0) if f["_t"] <= t_cmd_end]
    moved = math.hypot(mid["truth"]["x"] - before["truth"]["x"], mid["truth"]["y"] - before["truth"]["y"])
    reasons = sorted({(f.get("link") or {}).get("reason") for f in driving[len(driving) // 2 :]} - {None})
    final_speed = smoothed(speeds(bridge.since(t_cmd_end)))[-1][1]
    expected = args.speed * args.seconds
    finish(out, {
        "check": "drive", "speed_cmd": args.speed, "steer_cmd": args.steer, "seconds": args.seconds,
        "truth_before": pose(before), "truth_at_release": pose(mid), "truth_after": pose(after),
        "distance_m": round(moved, 3), "expected_upper_m": round(expected, 3),
        "link_reasons_while_driving": reasons,
        "link_after": after.get("link"), "final_speed_mps": round(final_speed, 3), "rtf": after.get("rtf"),
        # Moved at least a third of speed × time (ramp-up and rtf < 1 eat the rest), link healthy while
        # driving, and stopped with reason "teleop" once teleop lapsed.
        "pass": moved >= expected / 3 and reasons == ["ok"] and final_speed < 0.05
                and (after.get("link") or {}).get("reason") == "teleop",
    })


def cmd_heartbeat_stop(bridge, link, args, out):
    if not link.hello():
        finish(out, {"check": "heartbeat-stop", "pass": False, "error": "car_link never acked the hello"})
    wait_for_truth(bridge, "heartbeat-stop", out)
    link.run(2.0, args.speed, 0.0)
    v_before = smoothed(speeds(bridge.since(time.monotonic() - 0.5)))[-1][1]
    t_cut = time.monotonic()
    link.run(1.5 + args.speed / RAMP, args.speed, 0.0, heartbeat=False)  # teleop keeps coming; heartbeats stop
    after = bridge.since(t_cut)
    gated = next((f["_t"] - t_cut for f in after if (f.get("link") or {}).get("reason") == "heartbeat"), None)
    v = smoothed(speeds(after))
    stopped = next((t - t_cut for t, s in v if s < 0.05), None)
    allowed = HEARTBEAT_TIMEOUT + args.speed / RAMP + 0.5  # timeout + ramp time + slack for the 30 Hz stream
    finish(out, {
        "check": "heartbeat-stop", "speed_cmd": args.speed, "speed_before_cut_mps": round(v_before, 3),
        "link_reason_heartbeat_after_s": gated and round(gated, 3), "stopped_after_s": stopped and round(stopped, 3),
        "allowed_s": round(allowed, 3), "rtf": after[-1].get("rtf") if after else None,
        # The car was really moving, car_link reported the heartbeat gate, and the true pose came to rest
        # within the SYS-04 timeout plus the 5 m/s² ramp, while teleop was still arriving.
        "pass": v_before > args.speed / 3 and gated is not None and gated < HEARTBEAT_TIMEOUT + 0.3
                and stopped is not None and stopped <= allowed,
    })


def cmd_scan(bridge, link, args, out):
    """Opening /scan is the subscription (lazy chain down to Gazebo); read frames like server.py."""
    head = struct.Struct("<dffffIfff")
    frames, bad = [], []
    with connect("ws://127.0.0.1:8765/scan", open_timeout=5) as ws:  # no Origin, as server.py connects
        end = time.monotonic() + args.seconds + 5  # the lazy chain takes a moment to switch on
        first = None
        while time.monotonic() < end and (first is None or time.monotonic() - first < args.seconds):
            try:
                raw = ws.recv(timeout=1)
            except TimeoutError:
                continue
            first = first or time.monotonic()
            stamp, amin, ainc, rmin, rmax, count, mx, my, myaw = head.unpack_from(raw)
            if len(raw) != head.size + 4 * count:
                bad.append(len(raw)); continue
            ranges = struct.unpack_from(f"<{count}f", raw, head.size)
            hits = [r for r in ranges if rmin <= r <= rmax]
            frames.append({"stamp": stamp, "count": count, "mount": [round(mx, 3), round(my, 3), round(myaw, 3)],
                           "returns": len(hits), "nearest_m": round(min(hits), 3) if hits else None})
    if out:
        (out / "scan.jsonl").write_text("".join(json.dumps(f) + "\n" for f in frames))
    track = (bridge.track_status or {}).get("status") == "ready"
    last = frames[-1] if frames else {}
    span = frames[-1]["stamp"] - frames[0]["stamp"] if len(frames) > 1 else 0
    finish(out, {
        "check": "scan", "frames": len(frames), "malformed": bad, "sim_seconds": round(span, 3),
        "rate_hz_sim": round((len(frames) - 1) / span, 1) if span else None, "last": last,
        "track_ready": track, "track_status": bridge.track_status,
        # Frames arrive and parse; with a track loaded the walls give returns, with none the plane gives none.
        "pass": len(frames) >= 5 and not bad and (last.get("returns", 0) > 0) == track,
    })


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--out", type=Path, help="evidence directory (created); omit to print only")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("state")
    lt = sub.add_parser("load-track"); lt.add_argument("name")
    d = sub.add_parser("drive")
    d.add_argument("--speed", type=float, default=1.0); d.add_argument("--steer", type=float, default=0.0)
    d.add_argument("--seconds", type=float, default=2.0)
    h = sub.add_parser("heartbeat-stop"); h.add_argument("--speed", type=float, default=1.5)
    s = sub.add_parser("scan"); s.add_argument("--seconds", type=float, default=3.0)
    args = p.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    try:
        bridge = Bridge(args.out / "states.jsonl" if args.out else None)
    except OSError as e:
        print(f"drive.py: bridge not reachable at {BRIDGE_WS}: {e}. Run doctor.sh.", file=sys.stderr)
        sys.exit(2)
    # The heartbeat chain is a safety path (AGENTS.md, SYS-04): this script may only ever drive the sim.
    if not bridge.wait(bridge.latest, 5):
        print("drive.py: the bridge sent no state in 5 s. Run doctor.sh.", file=sys.stderr)
        sys.exit(2)
    if bridge.latest().get("source") != "sim":
        print(f"drive.py: the bridge reports source {bridge.latest().get('source')!r}, not 'sim'. Refusing to drive.", file=sys.stderr)
        sys.exit(2)
    {"state": cmd_state, "load-track": cmd_load_track, "drive": cmd_drive,
     "heartbeat-stop": cmd_heartbeat_stop, "scan": cmd_scan}[args.cmd](bridge, Link(), args, args.out)


if __name__ == "__main__":
    main()
