# platform

Everything needed to turn a Jetson into the car's computer: image setup, kernel configuration, containers and system services.

ADR-0016 requires a reproducible image: the JetPack version (7.2.1), kernel configuration (PREEMPT_RT) and package set, pinned here in version control. Nothing is here yet: the image comes after the software setup plan (issue #89), and the experiment containers' limits (SYS-21) are still TBD (`experiments/README.md`, issue #88).

The image covers both builds (ADR-0046): v1.0 runs on the team's Orin Nano Super developer kit, flashed with the `jetson-orin-nano-devkit-super` configuration so its 25 W and MAXN_SUPER modes exist ([builds](../systems/builds.md)); v1.1 runs on the Orin NX on the Antmicro carrier.

`dev-kit/` has setup notes for that dev kit, written for bench use before it became v1.0's computer. They also render on the docs site under Handbook.

## Logs after offload, and the car's keys

Two operational questions have no answer yet (#185). This section lists what the repo already fixes and what's left to decide. Record each answer here once its owner decides it.

### Logs

What's already fixed:

- `arc_logging` records each run on the car's NVMe, in its own directory, `$ARC_LOG_DIR/<UTC start>_<target>`. The directory holds a standard rosbag2 MCAP log in chunks, plus a run record: target, car, car configuration hash, profile and git version ([Logs in the ROS workspace](../ros/README.md#logs)).
- Each run logs one profile (ADR-0056). `minimal` is the default and leaves out camera images, at ≤ 10 MB/s (TBC). `full` logs every topic, 178 GB per 10-minute run on v1.0.
- v1.0's 1 TB drive (E-04) holds 4 `full` runs between offloads, and one `full` run takes 27 min to copy over gigabit Ethernet (ADR-0056). A 10-minute `minimal` run is ≤ 6 GB (TBC, from the ≤ 10 MB/s estimate).
- v1.1's drive is 4 TB and swappable (E-04).
- `arc_logging` never deletes a log. A run doesn't start recording below its profile's free-space minimum, and a `full` run without room records `minimal` instead (ADR-0056).
- Logs come off the car through the ground station (#93), over the team network or the service Ethernet port (ADR-0015). That part of the ground station isn't built yet.
- Nothing is chosen or budgeted to hold logs once they're off the car: [`systems/budgets/cost.csv`](../systems/budgets/cost.csv) has no row for it.

Open questions:

1. Where do offloaded logs live? Candidates seen so far: a team drive or NAS, external SSDs, university storage, cloud object storage, or Foxglove (see [What other teams do](#what-other-teams-do)).
2. How long is each profile kept? A 10-minute `full` run is 178 GB, and a `minimal` one is ≤ 6 GB (TBC).
3. Who decides that a `full` run is worth keeping, and what happens to the rest?
4. Is a run found by its directory name and run record alone, or does it also need an index, such as a list of runs or a dataset or scenario name?
5. Who copies logs off the car, and when: after every session, or when the free-space warning fires?
6. Do `full` runs come off over the network, or by swapping the drive?
7. Does storage need a row in [`systems/budgets/cost.csv`](../systems/budgets/cost.csv) (SYS-17)?

### The car's keys

What exists today:

- The repo is public, so no key or password goes in it.
- v1.0's dev kit is set up with one shared login, `arc` ([auto-VNC notes](dev-kit/auto-vnc.mdx)). Its remote desktop runs on x11vnc and noVNC. The notes don't say how the remote desktop is authenticated.
- The dev kit's Discord notifier keeps a webhook URL in `/etc/jetson-discord.env` on the dev kit ([Discord notifier notes](dev-kit/discord-notifier.mdx)).
- The team router (GL.iNet Flint 3, OpenWrt) has an admin login and the team network's Wi-Fi passphrase (ADR-0015). The car's own hotspot (E-08) has a passphrase too. The travel router (G-02), if bought, adds another admin login.
- If #142 chooses signed commands for the sync MCU, the signing key needs a holder.
- GitHub Actions holds two secrets besides its own token: `WATCHTOWER_TOKEN` (the docs site's deploy hook) and `DISCORD_WEBHOOK_URL`. Org owners and repo admins can replace them, but nobody can read them back.
- The ground station listens on the operator's laptop only and has no password ([ground station](../ground-station/README.md)).

Open questions:

1. Does each member get their own SSH key on the car, or does the team keep the shared `arc` login?
2. Where are shared passwords kept: a password manager, and on whose account?
3. Who holds each key: a named person, or a role such as the dev lead? Who holds a second copy?
4. When a holder leaves the team, which passwords change, and who removes their SSH key?
5. How is the car's remote desktop authenticated, and does the car keep it?
6. If #142 chooses signing, where does the signing key live, and who can sign?
7. Who owns the GitHub organization, and does a faculty advisor hold an owner seat?

### What other teams do

Few teams publish how they handle either question. These are the sources found on 2026-12-05:

- Chalmers Formula Student Driverless records every topic to MCAP on the car, offloads later, and browses runs in Foxglove because their laptops lacked space ([Foxglove spotlight](https://foxglove.dev/blog/spotlight-building-a-driverless-racecar-for-formula-student-2022)).
- Foxglove's Academic plan is free with a university email. It includes 1 TB of storage and 1 TB a month of transfer, with a hard cap ([pricing](https://docs.foxglove.dev/docs/pricing)). Whether a Carleton address qualifies is unchecked.
- Foxglove's recording guidance says to keep light telemetry indefinitely and to decide deliberately what to keep of heavy sensor data. It gives no retention periods ([recording best practices](https://www.foxglove.dev/blog/best-practices-for-recording-and-uploading-robotics-data)).
- A 30-person ROS 2 racecar team moved bags off the car on USB sticks and had no way to search them ([ROS Discourse thread](https://discourse.openrobotics.org/t/rosbag-data-management-for-robotics-projects/34745)).
- Virginia Tech AutoBoat keeps team passwords in Bitwarden. Past officers hand GitHub, Google Drive and Discord admin rights to new officers at each yearly change ([new-officer guide](https://autoboat-vt.github.io/documentation/business_finances/readme_for_new_officers/)).
- FRC Team 694 shared two passwords across every account until someone changed the password on one of their main email accounts. They moved to 1Password Business with a vault per sub-team ([1Password case study](https://1password.com/blog/powerful-precise-password-management-for-team-694)).

No team found publishes a retention period, an SSH or router policy, or an offboarding checklist.
