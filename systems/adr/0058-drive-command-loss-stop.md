# ADR-0058: When drive commands stop but heartbeats don't, the sync MCU brakes and holds the stop until the operator re-arms

- **Status:** Proposed
- **Date:** 2026-12-05
- **Deciders:** Shrikar Vempati
- **Traces to:** SYS-04, SYS-21, SYS-22, ADR-0012, ADR-0016, ADR-0035, ADR-0039, ADR-0048, ADR-0052, ICD-sync-link, ICD-ros2-msgs
- **Amends, once accepted:** ADR-0052 (its held stop also covers lost drive commands)

## Context

The operator's heartbeat and the drive commands reach the sync MCU by separate paths, both through the car backend:

- The heartbeat comes from `arc_safety` on `/car/cmd/heartbeat`.
- The drive commands come from `arc_control` on `/car/cmd/drive`.

`ARC_DRIVE_COMMAND` is "latest wins", and [ICD-sync-link](../icd/sync-link.md) doesn't say what the sync MCU does when the commands stop while heartbeats keep arriving. If `arc_control` crashes or hangs, the watchdog stays fed and the car can hold its last speed and steering. This is [ICD-ros2-msgs](../icd/ros2-msgs.md) open issue 9 and #198.

The neighbouring failures are covered already:

- A silent teleop or experiment source: `arc_control` sends the zero command in its place every 10 ms (ICD-ros2-msgs, "Choosing who drives").
- A dead car backend: it stops forwarding the heartbeat too, so the watchdog stops the car (SYS-04).
- A dead sync MCU: each motor controller's command timeout brakes (ADR-0035). That timeout fires only when the sync MCU stops sending, so it doesn't cover this case.

So while the Orin is healthy, `ARC_DRIVE_COMMAND` never stops while the car is armed: `arc_control` always sends something. A gap means that `arc_control`, or the car backend's command path, has failed.

The sync MCU work in progress (#75, branch `ashwin/sync_board`, not on `main`) already drops a command older than 150 ms and sends an all-zero command in its place. That doesn't use the brake ramp, and the car drives again as soon as a fresh command arrives. Its Kconfig help leaves the behaviour to this decision.

## Options

Where the timeout lives:

| Option | Pros | Cons |
| --- | --- | --- |
| **A. A drive-command timeout on the sync MCU: no `ARC_DRIVE_COMMAND` for 150 ms (TBC) while armed → brake on the e-stop ramp** | Covers every failure above the sync MCU, including a car backend that still forwards heartbeats but no commands; runs beside the watchdog, on the real-time side (ADR-0016) | Changes the sync MCU's safety work in progress (#75, #146) |
| B. The car backend sends the zero command after a silence on `/car/cmd/drive` | Orin only | Misses a stuck command path in the car backend; safety logic on Linux, which can pause a process at any time (ADR-0016); the zero command stops on the envelope's acceleration limit, not the brake ramp |
| C. Both | Two layers | B's zero commands keep the sync MCU fed, so A never fires while B works, and the stop is never held. Two timers watch one failure |

How the stop ends:

| Option | Pros | Cons |
| --- | --- | --- |
| 1. Drive again when fresh commands arrive | No operator action | A restarted `arc_control` forwards the operator's stick at once, so the car moves off by itself if the stick is held. An `arc_control` that hangs and recovers stops and starts the car repeatedly |
| **2. Hold the stop until the operator re-arms, as after a heartbeat stop (ADR-0052)** | The same rule as every other stop: a person decides every restart. Reuses the re-arm the ground station already offers | One press after each `arc_control` restart |

## Criteria

1. Every failure above the sync MCU stops the car (SYS-04, SYS-21).
2. A stop never restarts motion by itself (ADR-0039, ADR-0052).
3. Every stop uses the same brake ramp (ADR-0012).
4. One mechanism per failure, not two that can hide each other.
5. No new state for the operator to learn.

## Decision

Proposed: option A, with the stop held until the operator re-arms (option 2).

1. **The sync MCU brakes when drive commands stop.** If the car is armed and no `ARC_DRIVE_COMMAND` has arrived for 150 ms (TBC, the same as SYS-04's watchdog), the sync MCU brakes on the e-stop ramp (ADR-0012), as it does after a heartbeat stop.
   - The timer starts with the first command after a re-arm. While the car is armed but no command has arrived yet, the car stays stopped and nothing trips.
2. **The stop is held like a heartbeat stop (ADR-0052).**
   - The sync MCU disarms, and driving resumes only after the operator re-arms. No e-stop cycle is needed.
   - Heartbeats are still arriving, so the watchdog state reads `ARC_WATCHDOG_NOT_ARMED`, and the ground station offers the re-arm on its existing condition.
   - The first commands after the re-arm are zero, as after every re-arm (ICD-sync-link).
3. **The car backend never makes up a drive command.**
   - It sends each `/car/cmd/drive` message over the sync link once, as it arrives, and never repeats one.
   - When the topic has no publisher, the car backend sends nothing.
   - When the topic has the wrong publishers (ICD-ros2-msgs, "One publisher per command"), it still raises the fault, but it sends nothing instead of the zero command. The sync MCU's stop then handles that case too, and the stop is held.
   - Option B is not adopted.

## Open questions

These have to be settled before this ADR is accepted:

1. **A only, or A and B.** This ADR proposes A, with the car backend's rule in decision 3 replacing B.
2. **How the stop ends.** This ADR proposes the brake ramp and a held stop. The alternative is the sync MCU's current behaviour: a zero command, and driving again on fresh commands.
3. **Whether the operator sees the cause.** `ARC_SAFETY_STATE` has no field for why the watchdog is `NOT_ARMED`, so after a command-loss stop the ground station shows only that the car needs a re-arm. Showing the cause needs a new field or watchdog value in [`sync-link.xml`](../icd/sync-link.xml), or an `ARC_FAULT` event when the stop starts.
4. **Agreement from the sync MCU work's owner.** Decision 1 changes `safety_decide()` on `ashwin/sync_board` (#75, #146).
5. **Which requirement carries it.** SYS-04 covers the lost heartbeat only. Either SYS-04 or SYS-21 gets a clause for lost drive commands, or the 150 ms (TBC) stays traced to SYS-04's watchdog timeout as it is here.

## Consequences

- **The sync MCU:** in `safety_decide()` on `ashwin/sync_board`, a stale command while armed brakes and disarms, instead of producing a zero command. It's a safety function: its own tests and a second reviewer.
- **ADR-0052** gets "amended by ADR-0058" on acceptance.
- **[`sync-link.xml`](../icd/sync-link.xml):** the description of `ARC_WATCHDOG_NOT_ARMED` lists the stops it follows. It adds this one on acceptance, which regenerates the code (`tools/gen-interfaces.sh`).
- **ICD-ros2-msgs:** on acceptance, decision 3 replaces the `/car/cmd/drive` row of "One publisher per command" and closes open issue 9. "A restart stops the car" stays true, and the stop is now held.
- **Two meanings of "zero command" go away for the stop.** `arc_control`'s zero command holds the steering and allows the envelope's full acceleration. The sync MCU's current all-zero output sets the acceleration to 0 and centres the steering. Once the stop brakes on the ramp, the drive part of that output no longer matters. The steering during the stop does what it does during a heartbeat stop.
- **Not covered:** an `arc_control` that is still running but stuck, publishing the same non-zero command forever. That's for `arc_control`'s own tests (#151).
- **The twin injects a new fault:** killing or freezing a ROS node (the fault catalogue as scenarios, #172).
- **Reopen if** the Orin under load (rig R8, SYS-21) shows gaps in `ARC_DRIVE_COMMAND` long enough to cause false stops at 150 ms.

## Verification

The twin test, in the scenario format that [`simulation.md`](../software/simulation.md) proposes. It runs once the scenario runner (#157), the car backend's command path (#85) and the sync MCU's safety work (#75, #146) exist. The scripted driver commands through teleop, which `arc_control` forwards as soon as it's back, so the test fails if the car drives off by itself:

```yaml
verifies: SYS-21
decision: ADR-0058
profile: twin
world: {track: oval}
envelope: {max_speed: 3.0}
driver: {scripted: {speed: 3.0, via: teleop}}
events:
  - {at: 5.0, kill: arc_control}      # SIGKILL
  - {at: 10.0, restart: arc_control}
  - {at: 15.0, rearm: operator}
pass:
  - braking on the e-stop ramp starts within CONFIG_ARC_COMMAND_TIMEOUT_MS of the last ARC_DRIVE_COMMAND
  - the watchdog never reads NO_HEARTBEAT
  - from the stop until the re-arm, the speed stays 0 and the watchdog reads NOT_ARMED, including after the restart
  - after the re-arm, the car drives again
```

A second run replaces the kill with `{at: 5.0, freeze: arc_control}` (SIGSTOP) and `{at: 10.0, thaw: arc_control}` (SIGCONT), with the same pass criteria.
