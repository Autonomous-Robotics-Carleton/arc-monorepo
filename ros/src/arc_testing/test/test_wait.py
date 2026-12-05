"""wait_until returns as soon as its condition holds, fails naming what it
waited for, and runs a node's callbacks while it waits."""

import time

from arc_testing import spin_for, wait_until
import pytest
import rclpy
from std_msgs.msg import String


def test_returns_the_conditions_value_once_it_holds():
    checks = []

    def third_time():
        checks.append(1)
        return 'ready' if len(checks) == 3 else None

    assert wait_until(third_time, timeout=5, what='the third check') == 'ready'
    assert len(checks) == 3


def test_fails_after_the_timeout_naming_what_it_waited_for():
    start = time.monotonic()
    with pytest.raises(AssertionError, match=r'timed out after 0.3 s waiting for the moon'):
        wait_until(lambda: False, timeout=0.3, what='the moon')
    assert 0.3 <= time.monotonic() - start < 1.0


def test_describes_the_state_when_it_fails():
    state = {'seen': 0}
    with pytest.raises(AssertionError, match=r'waiting for 3 messages, 0 seen'):
        wait_until(lambda: False, timeout=0.1, what=lambda: f'3 messages, {state["seen"]} seen')


@pytest.fixture
def node():
    rclpy.init()
    node = rclpy.create_node('arc_testing_test_wait')
    yield node
    node.destroy_node()
    rclpy.shutdown()


def test_spins_the_node_while_waiting(node):
    received = []
    node.create_subscription(String, '/arc_testing/test_wait', received.append, 10)
    pub = node.create_publisher(String, '/arc_testing/test_wait', 10)
    node.create_timer(0.05, lambda: pub.publish(String(data='x')))
    assert wait_until(lambda: len(received) >= 3, timeout=10, what='3 messages', node=node)


def test_spin_for_runs_callbacks_for_the_whole_window(node):
    ticks = []
    node.create_timer(0.05, lambda: ticks.append(time.monotonic()))
    start = time.monotonic()
    spin_for(node, 0.5)
    assert 0.5 <= time.monotonic() - start < 1.0
    assert len(ticks) >= 5
