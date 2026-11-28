# Renode: running the real ARM sync-MCU firmware

- **Status:** Investigation done (2026-10-29), #178. The kernel clock's drift was traced to its cause on 2026-11-06 (below). The recommendation at the end was a proposal; the open questions were then decided on 2026-11-06 ([Decisions](#decisions-2026-11-06)), apart from the kernel-clock choice.
- **Question:** can Renode run our real ARM build of the sync MCU firmware (ADR-0017), and do its STM32H7 models cover the peripherals the firmware will drive (E-30: Ethernet, FD-CAN, SPI, timers, GPIO)? [`simulation.md`](simulation.md) lists this as an open question.
- **Traces to:** SYS-33, ADR-0028, ADR-0047, ADR-0049
- **Reproduce:** [`tools/renode/`](../../tools/renode/) (a NUCLEO-H723ZG platform and a script that runs the firmware on it)

## Answer

**Yes for the NUCLEO-H723ZG build, with gaps.** Renode 1.17.0 boots the unmodified `nucleo_h723zg` ELF and prints every line the firmware logs at startup. Renode has no STM32H723 platform, so ours reuses its STM32H7 model (written for the H743/H753) with five changes in [`nucleo_h723zg.repl`](../../tools/renode/nucleo_h723zg.repl). On that platform, upstream Zephyr's own driver tests built for `nucleo_h723zg` pass for FD-CAN (all three controllers, classic and FD), Ethernet (TCP and UDP, between two emulated boards and to the host), PTP, GPIO and timers. SPI transfers complete, but nothing answers on the bus, and no models exist for our SPI sensors.

The `arc_sync` build also boots, and showed a real bug in it (below).

## What was run

All builds ran in the dev container's toolchain (Zephyr v4.4.2, Zephyr SDK 1.0.1, as pinned in `.devcontainer/Dockerfile` and `firmware/sync-mcu/west.yml`). Renode ran on the host, outside the container.

| Item | Version or source |
| --- | --- |
| Renode | 1.17.0 portable for Linux (`renode-1.17.0.linux-portable.tar.gz` from the GitHub release, sha256 `4ba7c68b59e2447f188ef4b4b112fcccd2802582c460beedceb63b84e5605a5f`); reports build `1.17.0+20260907gitf1dd1b4af`, .NET 8.0.12 |
| Our firmware | `firmware/sync-mcu/app` at this branch's base, built with `west build -b nucleo_h723zg` and `-b arc_sync`, as `nx build sync-mcu` does. Unmodified |
| Peripheral tests | Upstream Zephyr v4.4.2 tests and samples, built for `nucleo_h723zg` with no changes except where the table says |
| Starting platform | Renode's `platforms/boards/nucleo_h753zi.repl` and `platforms/cpus/stm32h7.repl` |

Runs used `renode --disable-gui --console`, Renode's logging UART analyzer on USART3, `emulation RunFor` for a fixed virtual time, and CPU hooks to read kernel variables where the firmware prints nothing.

## Results

| What | How it was tested | Result |
| --- | --- | --- |
| Boot, our `nucleo_h723zg` build | The firmware as built | Boots; logs the banner and every module's start line on USART3, then runs its main loop. Needed one platform fix: Zephyr's backup-SRAM driver waits on a PWR register bit Renode's stub didn't set |
| Kernel clock | A hook on the main loop's 100 ms sleep, 60 s of virtual time | SysTick ran at 550 MHz: Renode's RCC model works it out from the PLL registers the firmware writes. Kernel time drifted 742 µs behind virtual time over 60 s. The cause is in Zephyr's SysTick driver, made larger by Renode's instruction timing: see [Why kernel time drifts](#why-kernel-time-drifts) |
| Repeatability, one machine | The same 60 s run three times, paced to the wall clock and as fast as possible | The same virtual timestamp at every one of the 600 wakeups. As fast as possible, the 60 s took 5.1 s of host time with the firmware idle |
| Boot, our `arc_sync` build | The firmware as built, on the same platform | Boots to the main loop with SysTick at 64 MHz (the skeleton's internal oscillator), then panics. A real bug, not the emulator: see below |
| FD-CAN1, loopback | `tests/drivers/can/api` (CAN FD on by default for this board) | 65 passed, 0 failed, 8 skipped (power management, transceiver, RTR, two too-low-bitrate cases) |
| FD-CAN3 | The same test with `zephyr,canbus` moved to FDCAN3 | Fails on Renode's H7 platform, which has no FDCAN3. Passes, with the same counts as FDCAN1, once FDCAN3 is added to the platform |
| FD-CAN between boards | `samples/drivers/can/counter` without loopback, two machines on a Renode CAN hub | Each board receives the other's counter every 0.5 s |
| Ethernet between boards | `samples/net/sockets/echo_server` and `echo_client`, two machines on a Renode switch, 10 s | 3,964 to 3,969 TCP and 41 to 46 UDP echoes over IPv4 and IPv6 in three runs, with no errors or warnings logged. The counts differ from run to run, so two connected machines don't repeat exactly. The client must start after the server is listening, or its first connection is refused |
| Ethernet to the host | `echo_server` (address moved off this machine's own subnet) on a host TAP interface | Ping from Linux 5 of 5; a UDP datagram from Linux `nc` echoed back |
| PTP | `samples/net/ptp`, one machine | The port becomes grandmaster and sends Sync and Follow_Up messages. Timestamps weren't checked against a second clock |
| GPIO | `samples/basic/blinky` | The board's green LED model (PB0) toggles every second |
| Timers | `samples/drivers/counter/alarm` on TIM2, with upstream's STM32H735G-DK overlay | Alarms fired 10% late (2 s at 2.2 s): Renode fixes the timer clock at 250 MHz, and the NUCLEO's is 275 MHz. With 275 MHz set in the platform, alarms at 2 s, 6 s, 14 s and 30 s, as set |
| SPI1 | `tests/drivers/spi/spi_loopback` (upstream has a NUCLEO-H723ZG overlay) | On Renode's H7 platform SPI1 isn't modelled, and the driver spins. With Renode's `STM32H7_SPI` model added at SPI1, 8 tests pass and 20 fail: nothing loops MOSI back to MISO, and a transfer takes no time (the timing test fails) |
| CAN to Linux SocketCAN | — | Not tested: this machine's kernel has the `vcan` module but doesn't load it, and `can-utils` isn't installed. Renode has a `CreateSocketCANBridge` command for it |
| PWM | `tests/drivers/pwm/pwm_api` | Not tested: upstream has no NUCLEO-H723ZG configuration for it, and the build fails |

### The platform changes

All five are in [`tools/renode/nucleo_h723zg.repl`](../../tools/renode/nucleo_h723zg.repl), on top of Renode's NUCLEO-H753ZI:

1. **PWR:** CR2 reads back with the backup regulator enabled, so the backup-SRAM driver's wait finishes.
2. **Timer clocks:** 275 MHz instead of Renode's fixed 250 MHz, from the clock tree in Zephyr's NUCLEO-H723ZG devicetree.
3. **DWT cycle counter:** 550 MHz, the core clock.
4. **FDCAN3:** added; addresses and interrupts from Zephyr's `stm32h723.dtsi`.
5. **SPI1:** Renode's `STM32H7_SPI` model added at SPI1's address.

## What Renode doesn't cover yet

| Gap | Matters for |
| --- | --- |
| No STM32H723 platform upstream; ours is the H743/H753 model with changes, so other H723-only differences (memory sizes, TIM23 and TIM24, UART9 and USART10, OCTOSPI) aren't modelled | Anything that uses those parts |
| SPI2, SPI3, SPI5 and SPI6 aren't modelled. SPI mode, speed and timing aren't modelled on any SPI | The IMU and angle-sensor buses (E-20 to E-24); which SPI instances the car uses is TBD (`arc_sync.dts`) |
| No device models for our sensors: none for the AS5047P (E-22 to E-24) or a VL53L4 ToF (E-26). Renode has an LSM6DSO IMU model, but it isn't used for the ISM330DHCX (E-20, E-21): we write our own models ([decision 3](#3-sensor-models-write-our-own)) | Testing the sensor drivers |
| Timer input capture and output compare to pins: not tested | Camera triggers and PPS (ADR-0021) |
| USART links to the motor controllers: the USART model is used for the console only; the other links weren't tested | Controller telemetry (ADR-0034) |
| Instruction timing: Renode runs the Cortex-M7 at a fixed 100 MIPS (`PerformanceInMips`), 10 ns of virtual time per instruction; the real core at 550 MHz takes about 1 to 2 ns | How long code takes in virtual time, and anything that scales with it, such as the kernel clock's drift (below) |
| The emulated PHY reports a 10 Mbit/s half-duplex link | Nothing found so far; noted in case link speed matters to a test |
| The `arc_sync` platform: its clocks run from the 64 MHz internal oscillator until the crystal is chosen, and its pins are TBD, so it has no platform file of its own yet | Running `arc_sync` builds |

## A bug found in the `arc_sync` build

The `arc_sync` firmware panics as soon as its main loop first sleeps. `app/prj.conf` turns on logging and asserts (`CONFIG_LOG=y`, `CONFIG_ASSERT=y`), and the board's defconfig turns off the console and serial, so the build has no log backend. Zephyr's logging thread asserts that at least one backend exists. The assert fails and the kernel halts. The ELF confirms it: its log-backend list is empty, and the `nucleo_h723zg` build's has one entry.

The same would happen on the real board. **Fixed (2026-11-07):** no logging on `arc_sync` until it has a console. `firmware/sync-mcu/app/boards/arc_sync.conf` sets `CONFIG_LOG=n`; `CONFIG_ASSERT` stays on and the `nucleo_h723zg` build keeps its logging. In Renode, the fixed build sleeps and wakes normally. The file is removed once `arc_sync` has a console or another log backend.

## Why kernel time drifts

Investigated 2026-11-06 with Renode 1.17.0 on the platform above. **The kernel loses about 20 instructions' worth of time each time Zephyr's SysTick driver reprograms the timer.** Renode makes the loss larger than it would be on the chip, because it runs the CPU at 100 MIPS. Renode's clock model is not the cause: the DWT cycle counter matched virtual time to the nanosecond in every run.

### How it was measured

A probe app, not our firmware, built for `nucleo_h723zg` in the dev container. After each 100 ms `k_sleep` it records `k_uptime_ticks()`, `k_cycle_get_64()` and DWT `CYCCNT`, then calls an empty function. A Renode CPU hook on that function logs the three values with Renode's virtual time (`LocalTimeSource.ElapsedVirtualTime`). Each run lasted 10 s of virtual time, about 100 wakeups, and the drift is kernel time against virtual time over the run.

| Run | Kernel settings | Drift |
| --- | --- | --- |
| A | Tickless, 10 kHz ticks (our firmware's) | −12.4 ppm: the 742 µs in 60 s above. Exactly 1,245 ns lost per wakeup |
| A, CPU at 200 MIPS | As A, `cpu PerformanceInMips 200` | −6.1 ppm (612 ns per wakeup) |
| A, CPU at 550 MIPS | As A, `cpu PerformanceInMips 550` | −2.2 ppm (223 ns per wakeup) |
| A, one-instruction blocks | As A, `cpu MaximumBlockSize 1` | −10.6 ppm |
| B | Tickless off (100 Hz ticks, the default with tickless off) | +0.1 ppm |
| C | Tickless, 1 kHz ticks | −12.3 ppm |
| D | Tickless off, 1 kHz ticks | +1.0 ppm |
| E | As A, plus a thread that sleeps 1 ms in a loop | −539 ppm |

DWT matched virtual time in every run, so the 550 MHz clock Renode works out from the PLL registers is not rounded.

### The cause

- **The loss is a count of instructions, not a stretch of time.** At 100, 200 and 550 MIPS, each wakeup loses about 122 instructions' worth of virtual time. Splitting translation blocks into single instructions barely changes it, so it isn't Renode's block batching.
- **It happens only when the timer is reprogrammed.** In tickless mode, a 100 ms sleep calls `sys_clock_set_timeout` 6 times, because the 24-bit SysTick wraps about every 30 ms at 550 MHz. That makes about 20 instructions per call. With tickless off, the driver never rewrites `VAL`, and the loss goes away (B, D).
- **The driver doesn't count two short gaps.** `sys_clock_set_timeout` (`drivers/timer/cortex_m_systick.c`, Zephyr v4.4.2) adds `elapsed()`, counted up to that function's last `VAL` read, and then the time between its own two reads of `VAL` (`val1`, `val2`). Two stretches are counted nowhere:
  - the gap between the last `VAL` read in `elapsed()` and the read of `val1`: 17 instructions in the probe's disassembly
  - the gap between the read of `val2` and the `SysTick->VAL = 0` write that restarts the counter: 4 instructions

  Together that is about 21 instructions per call, against the ~20 measured.
- **It grows with load.** The more often the kernel reprograms the timer, the more time it loses: one extra thread waking at 1 kHz takes the drift from 12 ppm to 539 ppm (E).
- **Renode's SysTick period differs slightly from the chip's, but only slightly.** With tickless off, kernel time runs about 1 ns per SysTick period fast (+0.1 ppm in B, +1.0 ppm in D). One explanation would be Renode's period being a cycle shorter than the chip's `LOAD + 1`, but that wasn't confirmed.

### What it means

- **On the chip.** The same instructions run there, so the same loss is expected, only smaller. The 550 MIPS run, about 1 instruction per cycle, gives a rough guess: about 2 ppm idle, and on the order of 100 ppm with a thread waking at 1 kHz. Unverified: it needs the probe run on a NUCLEO-H723ZG against a reference clock.
- **Timestamps.** `time_base_now_ns()` (`firmware/sync-mcu/app/src/time_base.c`) is a stub that reads `k_uptime_ticks()`, so the drift would reach every sample's timestamp and change with CPU load. That affects SYS-07's 10 µs budget. A time base on a free-running hardware timer, or on DWT `CYCCNT` extended to 64 bits, never resets its counter and has no such loss. `time_base.h` already plans a hardware timer.
- **Timeouts.** Even 539 ppm is about 80 µs over the 150 ms watchdog (SYS-04), well inside its tolerance.
- **Timing results from Renode.** Measure with DWT or a hardware timer, not kernel uptime.

### Options for the kernel clock

> [!IMPORTANT]
> Options for the firmware owner, not a decision.

| Option | Gains | Costs |
| --- | --- | --- |
| Accept the drift and document it | No work | Kernel time drifts with CPU load. Nothing that needs accurate time can use it |
| Tickless off (`CONFIG_TICKLESS_KERNEL=n`) | Measured drift about 0 (B); one config line | A SysTick interrupt every tick, 10,000 a second at today's rate. The CPU cost hasn't been measured. Tickless exists to save power at idle, which the car doesn't need |
| Tickless off with 1 kHz ticks | A tenth of the interrupts; +1.0 ppm (D) | Timeouts rounded to 1 ms |
| Fix the driver upstream | Reusing the `VAL` read from `elapsed()` as `val1` would remove the 17-instruction gap, about 80% of the loss, for everyone | The 4-instruction gap before `VAL = 0` remains. Until upstream takes the fix, we would carry a patch to Zephyr |
| A compare-based system timer, such as Zephyr's STM32 LPTIM driver | No reset of a free-running counter, so no loss | LPTIM runs from the 32.768 kHz LSE, which doesn't divide 10 kHz ticks evenly; more board configuration |

Not checked: whether upstream Zephyr already knows about the gap.

## How this fits the twin

The twin runs the firmware on `native_sim` (ADR-0047), which exercises our code but not the STM32 drivers: [`simulation.md`](simulation.md)'s "Not exercised" column lists the FD-CAN, Ethernet, SPI and timer peripherals. Renode covers part of that column:

- **It runs the drivers that will ship.** The Ethernet, FD-CAN and timer drivers tested above are the STM32 drivers in the `nucleo_h723zg` build, not host substitutes.
- **It has its own virtual clock.** A one-machine run repeats exactly (two machines on a network didn't, above), and Renode ships a C client (`tools/external_control_client`) that advances time step by step (`renode_run_for`) and reaches GPIO, CAN, SPI and ADC peripherals from outside. That is the kind of control ADR-0049's lockstep needs. It wasn't tested here.
- **It doesn't replace `native_sim`.** The sensor and controller models planned for `native_sim` would need Renode versions, and the twin's network would need a bridge to Renode (the TAP above).

## Proposal for the owner

> [!IMPORTANT]
> A proposal, not a decision: what to use Renode for, if anything, is the owner's call.

- **Use Renode for driver-level CI of the `nucleo_h723zg` build** once #175 turns on Ethernet and FD-CAN in our application. Our firmware would then run its own sync link and CAN buses on the emulated board: two machines, or one plus the ROS car backend over a TAP. It needs no hardware, and the platform in `tools/renode/` already passes Zephyr's tests for both.
- **Keep `native_sim` as the twin's firmware target** (ADR-0047) for now. Renode in the twin's lockstep would need every device model rewritten for Renode and its clock driven by the simulator. That's worth an ADR of its own only if driver-level CI shows it pays off.
- **Fix the `arc_sync` logging panic** (done 2026-11-07: `app/boards/arc_sync.conf`), and add an `arc_sync` platform once its pin map and crystal exist.
- **Offer the H723 changes upstream** (FDCAN3, timer clocks, the PWR bit) to Renode, so this platform shrinks to the board's own parts.

## Decisions (2026-11-06)

Taken by Ashwin (AshwinSri23) on the five questions this investigation left open. Four are decided. The fifth, the kernel clock, has its cause found but its fix still to choose. The work they lead to is left for #175 and the rest of #178.

> [!NOTE]
> ICD-sync-link names Shrikar Vempati as the firmware owner, and he decided the twin's design (ADR-0047, ADR-0049). He hasn't signed these decisions off yet.

| # | Question | Decision | Waits on |
| --- | --- | --- | --- |
| 1 | What to use Renode for, and where it runs | Driver-level tests of the `nucleo_h723zg` build in CI, in a job of its own | #175, decisions 4 and 5 |
| 2 | Why kernel time drifts | Cause found. Which fix to take is still open | The drift on a real NUCLEO-H723ZG; the owner's choice |
| 3 | Renode's LSM6DSO model, or our own sensor models | Our own model for every sensor | The sensor drivers, the ToF part, the SPI bus assignment |
| 4 | How the firmware's CAN reaches the twin | SocketCAN on a virtual CAN interface (`vcan`) | Nothing to start; CAN FD over Renode's bridge still to test |
| 5 | Whether Renode joins the twin's network | Yes: a tap into the twin's Docker network at the sync MCU's address | #175 |

### 1. Renode in CI: driver-level tests, in a job of their own

**Question.** Which of the proposal's uses to adopt, if any; and if CI, which runner image carries Renode (`.devcontainer/` or a separate one).

**Decision.** Run the `nucleo_h723zg` build in Renode in CI as driver-level tests: our firmware's own sync link over the emulated Ethernet, and its CAN buses over the emulated FD-CAN. A separate CI job downloads the pinned Renode release (1.17.0, checked against the sha256 in [What was run](#what-was-run)) and runs the ELFs the build job produced. Renode isn't added to `.devcontainer/` and gets no runner image of its own.

**Why.**
- **It tests what `native_sim` can't.** `native_sim` swaps the STM32 drivers for host stand-ins ([`simulation.md`](simulation.md)'s "Not exercised" column). In Renode, the Ethernet and FD-CAN drivers that ship are the ones that run, so driver and pin-configuration mistakes show up before the boards arrive.
- **Renode's side already works.** The platform in `tools/renode/` passes Zephyr's own FD-CAN and Ethernet tests. What's left is our application, not Renode.
- **A separate job is cheap to keep and to drop.** It keeps Renode's 184 MB unpacked out of everyone's dev container, and can be removed if it doesn't pay off.

**Costs.** Renode's version is pinned in a second place, outside the dev container.

**Waits on.** #175 (Ethernet and FD-CAN in our app), and decisions 4 and 5 for how the emulated board reaches the rest of the test.

### 2. Kernel clock drift: cause found, fix not chosen

**Question.** Why kernel time drifts behind Renode's virtual time (742 µs in 60 s).

**Finding.** Zephyr's SysTick driver loses about 20 instructions' worth of time each time it reprograms the timer, and Renode's fixed 100 MIPS makes each instruction take longer than on the chip. Renode's clock model isn't the cause. Details are in [Why kernel time drifts](#why-kernel-time-drifts).

**What it changes.**
- Timing results from Renode are measured with DWT or a hardware timer, not kernel uptime.
- The drift reaches every timestamp while `time_base_now_ns()` reads kernel uptime (SYS-07). Moving the time base to a hardware timer, as `time_base.h` already plans, removes that.
- The safety timeouts aren't materially affected (SYS-04).

**Still open.**
- Which kernel-clock option to take, from the [options table](#options-for-the-kernel-clock). The cheapest is `CONFIG_TICKLESS_KERNEL=n`, whose CPU cost hasn't been measured.
- How large the drift is on a real NUCLEO-H723ZG, measured against a reference clock.

### 3. Sensor models: write our own

**Question.** Can Renode's LSM6DSO model stand in for the ISM330DHCX, or must a model be written? The same question for the AS5047P and the ToF part (E-26, TBC).

**Decision.** Write Renode peripheral models for the parts on the car: the ISM330DHCX IMU (E-20, E-21), the AS5047P angle sensors (E-22 to E-24) and the ToF sensor (E-26). Renode's LSM6DSO model isn't adapted for the ISM330DHCX.

**Why.**
- **A model from each part's own datasheet answers the way that part does.** An adapted LSM6DSO could differ in small ways (its ID register, for one), and a driver tested against it could pass in Renode and fail on the car.
- **It covers every sensor, not only the IMU.** Renode has nothing for the AS5047P or a ToF part, so those need models either way.

**Known risk.** The same person will write each driver and its model. A misread datasheet then ends up in both, as with the twin's fakes, and the Renode test passes. A review catches it only if the model is checked against the datasheet, not against the driver.

**Waits on.** The sensor drivers, the choice of ToF part (E-26, TBC), and which SPI bus each sensor uses (`arc_sync.dts`).

**Still open: how to reduce the known risk.** Options for the firmware owner, not decided:

| Option | What it brings in that the author didn't write |
| --- | --- |
| Use Zephyr's own driver where one exists | An independent reading of the datasheet. Zephyr v4.4.2 has an `ism330dhcx` driver, and `vl53l0x` and `vl53l1x` for ToF parts (E-26 is TBC). It has none for the AS5047P; `ams_as5048` is a related part, not the same one |
| Record a real sensor's SPI transactions on the bench (a breakout board on the NUCLEO-H723ZG) and replay them against the model | The part's real behaviour, the way `golden.h` uses frames made by pymavlink rather than by our code |
| Cite the datasheet section for each register and behaviour in the model, and review the model against the datasheet | Nothing new, but it makes the review check the right thing |
| Write the model's tests from the datasheet before the driver | Nothing new, but it keeps the driver from shaping the model |

### 4. CAN between the firmware and the twin: SocketCAN

**Question.** Whether Renode's SocketCAN bridge can carry CAN FD frames to the twin's motor-controller models, and so how the firmware's CAN should reach the twin.

**Decision.** The twin's CAN goes through Linux SocketCAN on a virtual CAN interface (`vcan`). Every part of the twin joins the same interface:
- the firmware on `native_sim`, through Zephyr's SocketCAN driver for `native_sim`
- the firmware in Renode, through Renode's `CreateSocketCANBridge`
- the twin's fake bus, `tools/sim/arcsim/canbus.py`

**Why.**
- **One bus for both targets.** `native_sim` firmware and Renode firmware reach the same fake controllers the same way, with no bridge code of ours.
- **Both ends already exist:** Zephyr's `native_sim` driver ([`tools/sim/DESIGN.md`](../../tools/sim/DESIGN.md)) and Renode's bridge.
- **Standard tools work on it.** `candump` and `cansend` can watch and inject traffic.
- **It carries CAN FD.** Today's UDP link (`can_udp_bridge.c`) carries classic frames only, 8 data bytes at most. The steering bus needs CAN FD (ADR-0019).

**Costs.**
- Every developer machine and CI runner needs the `vcan` module loaded, and root to create the interface. Not every kernel ships `vcan`. The machine the investigation ran on has the module but doesn't load it, and `can-utils` isn't installed.

**Still open.**
- CAN FD over Renode's bridge is untested.
- Whether GitHub's runners allow `vcan` and root isn't checked.
- Whether `can_udp_bridge` and its UDP format stay as a fallback for machines without `vcan`, or go.
- How the shared bus fits ADR-0049's lockstep isn't covered. `vcan` delivers frames on the host's wall clock, and Renode runs on its own virtual clock, while the twin's firmware and device models advance only when the simulator grants time.

### 5. Network: the real Ethernet path in Renode, on the twin's network

**Question.** Whether a Renode tap can join the twin's Docker network at the car's addresses (ICD-network).

**Decision.** Yes. Once #175 turns on Ethernet, connect the emulated board to the twin's Docker network (192.168.70.0/24) through a tap, at the sync MCU's address, 192.168.70.2. The sync link then runs through the STM32 Ethernet driver and Zephyr's network stack against the Orin side: the fake Orin or the ROS car backend. Nothing is done before #175, because until then our app has no network to connect.

**Why.**
- **Two layers that carry the sync link on the car never run in the twin today.** On `native_sim` the firmware uses its container's Linux sockets, so these are skipped:
  - the STM32 Ethernet driver: MAC, PHY, pins, and the address filters PTP needs
  - Zephyr's network stack: ARP, IP, UDP, buffer pools, address settings
- **Some bugs only show in those layers:** too few buffers for 500 Hz commands plus the sensor stream, a wrong netmask, the PHY or pins set up wrong, PTP frames filtered out.
- **The car's real addresses reuse what exists.** The address test (`tools/sim/addresses_in_loop.sh`) and the Orin side work unchanged.
- **A tap to the host already worked** in this investigation (ping 5 of 5).

**Costs.**
- Creating a tap needs root.
- Docker names its bridge itself, so the script has to look it up.

**Waits on.** #175.

**Still open.**
- Whether a tap works on a Docker `--internal` network: Docker's firewall rules might drop its traffic.
- Whether CI runners allow root to create the tap.

## Open questions

What's still open after the decisions above.

| Question | From | Blocks |
| --- | --- | --- |
| The firmware owner's sign-off on decisions 1 to 5 | All | Treating them as settled |
| Which kernel-clock option to take, and the drift on a real NUCLEO-H723ZG | 2 | Timestamps from kernel time; timing results from Renode |
| How to reduce the risk of one person writing both a driver and its model | 3 | Sensor driver tests in Renode |
| Whether Renode's SocketCAN bridge carries CAN FD frames | 4 | The steering bus in Renode |
| Whether GitHub's runners allow `vcan`, a tap and root | 1, 4, 5 | The Renode CI job, and SocketCAN in CI |
| Whether `can_udp_bridge`'s UDP link stays as a fallback | 4 | Machines without `vcan` |
| How a shared `vcan` bus fits ADR-0049's lockstep | 4 | Mixing Renode firmware with the twin's device models |
| Whether a tap works on a Docker `--internal` network | 5 | Renode firmware in the twin's network |
