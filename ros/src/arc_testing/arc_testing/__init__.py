"""Waiting in tests: for a condition, never for a fixed time.

A fixed sleep is a guess at how long something takes (discovery, a subscription,
a message arriving), and a busy CI machine makes the guess wrong. wait_until
checks the condition itself, as often as it can, until a timeout that only a
real failure reaches.
"""

import time

import rclpy

PERIOD_S = 0.05  # between checks; how long a node is spun for between them


def wait_until(condition, timeout, what, node=None):
    """The first truthy value of condition(), checked until `timeout` seconds pass.

    With a node, spins it between checks so its callbacks run; without one,
    sleeps. On timeout, raises AssertionError naming `what`: a string, or a
    function returning one (to describe the state at the time of failure).
    """
    end = time.monotonic() + timeout
    while True:
        value = condition()
        if value:
            return value
        if time.monotonic() >= end:
            detail = what() if callable(what) else what
            raise AssertionError(f'timed out after {timeout:g} s waiting for {detail}')
        if node is None:
            time.sleep(PERIOD_S)
        else:
            rclpy.spin_once(node, timeout_sec=PERIOD_S)


def spin_for(node, seconds):
    """Spins `node` for a fixed time: only to watch for what mustn't arrive."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rclpy.spin_once(node, timeout_sec=min(PERIOD_S, max(end - time.monotonic(), 0)))
