"""For the launch tests: wait for arc_logging's status on /diagnostics."""

from arc_testing import wait_until
from diagnostic_msgs.msg import DiagnosticArray, DiagnosticStatus
import rclpy

LEVELS = {DiagnosticStatus.OK: 'OK', DiagnosticStatus.WARN: 'WARN',
          DiagnosticStatus.ERROR: 'ERROR', DiagnosticStatus.STALE: 'STALE'}


def wait_for_status(level, text, timeout=20.0):
    """arc_logging's first status at `level` whose message contains `text`."""
    rclpy.init()
    node = rclpy.create_node('arc_logging_test_diagnostics')
    found = []

    def on_diagnostics(msg):
        found.extend(s for s in msg.status
                     if s.name == 'arc_logging' and s.level == level and text in s.message)

    node.create_subscription(DiagnosticArray, '/diagnostics', on_diagnostics, 10)
    try:
        return wait_until(lambda: found and found[0], timeout,
                          f'{LEVELS[level]} on /diagnostics saying "{text}"', node=node)
    finally:
        node.destroy_node()
        rclpy.shutdown()
