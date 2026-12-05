### Systems change

**You own the change. `systems/` is the record other people build from: every ID resolves, every number has a parent, and no decision is made in passing.** Triggers on any edit under `systems/`: requirements, ICDs, ADRs, budgets, risks, BOM, verification, handoff and review files. The repo's own rules are the bar. This playbook is the order to apply them in and how to prove it.

The rules live in `AGENTS.md` ("Rules for `systems/`"), `systems/README.md` (IDs, rules, status values) and `systems/adr/README.md`. Read them first, every time: they change.

1. **Name the change and sort it.** One sentence: what changes, in which file, and which IDs it touches. Then sort it:
   - It aligns a doc with a decision already recorded (an ADR, a requirement, an ICD): do it, and cite that record.
   - It needs a new value, part, approach or target: it isn't yours to pick. Go to step 5.
   - It changes what an accepted ADR decided: go to step 4.

2. **Look up every ID before you cite it.** For each ID you write, existing or new, run `node tools/systems-ids.mts SYS-04 RSK-09 ADR-0015`. It prints each ID's definition, title, status and the files that mention it, and for an ID that doesn't exist it prints `not defined:` and exits 1. It only knows `SYS`, `LIM`, `RSK`, `E` and `ADR`. Check `ICD-<name>` against the file in `icd/` by hand. Subsystem prefixes (`PWR-`, `DRV-`…) have no home file yet, so don't cite one. Cite what's current: a `Deleted` requirement or a `Superseded` ADR is cited only as history, next to its successor. A new ID takes the next unused number in its home file, counting `Deleted` rows.

3. **Trace every value up; keep unknowns unknown.** Each number you add names its parent `SYS` requirement next to it, with a unit. If a value has no parent, list it under "Spec items with no parent yet" in `requirements/system.md`. An unsettled value keeps its number, marked `TBD` (not settled yet) or `TBC` (proposed, waiting for confirmation), as in `5 ms (TBC)`; a bare `TBD` only when there's no number at all. Either marker says who settles it and what it waits on. Before moving on, run `npx nx run vague-values:pr-check`, which flags a `~` or "about" value added to `requirements/`, `verification/` or `icd/`, and grep your other added lines for `~|about|around|approximately|roughly`: none may describe a value.

4. **Supersede accepted decisions; never edit them.** If the change alters what an accepted ADR decided, write a new ADR from `adr/0000-template.md` at the next number. Record the link on both sides plus the index row, as `AGENTS.md` says. On an accepted ADR, only its pointer fields change (Status, `Amends:`, `Supersedes:`, `Superseded by:`, `Traces to:`), unless the edit leaves the decision as it was (a fixed link, a clarification): then the same change records `Amended (YYYY-MM-DD, why)` on that line. Record an amendment (`Amends:` / "amended by") on both sides by hand, because the checker doesn't check amendments. An ADR an agent writes is `Proposed`, with the owner as decider, and a recommendation in it is labelled as one (ADR-0022 and ADR-0023 show the pattern).

5. **Record open questions instead of deciding.** When the change needs a choice the owner hasn't made, write it down where the repo keeps open items. That's the document's own "Open questions" / "Open issues" section, or the handoff tables (`systems/handoff/*.md`: question, recommendation, who decides, what it blocks). A new `needs-decision` issue is an outbound message: draft it and ask (every issue goes in #110). Each open question states the question, the options known, your recommendation labelled as one, who decides and what it blocks. Never fill it with your pick.

6. **Sweep what the change makes stale, in the same change.** For each ID you changed, the lookup's `referencedBy` lists every file that mentions it: read each one. Also check what sits downstream of `systems/`:
   - the verification plan (a new requirement needs a method and a row)
   - budgets and `architecture.md`
   - docs pages
   - code constants
   - generated code: run `tools/gen-interfaces.sh` after an ICD schema change.

   A changed ICD needs both owners' sign-off.

7. **Run the check** on the final state: `npx nx check systems` (add `--skip-nx-cache` when you need a fresh run). It catches:
   - broken links
   - undefined or duplicate `SYS`/`LIM`/`RSK`/`E`/`ADR` IDs
   - incomplete ADR headers and one-sided supersession
   - ADR index mismatches
   - requirements without a verification method or plan row
   - stale "ADRs 0001–00nn" ranges

   If you touched `libs/systems-model`, also run `npx nx test systems-model`.

8. **Hand-check what the check can't see.** Each of these passes `nx check systems` while breaking a rule. Check each one on `git diff origin/main -- systems/`:
   - No accepted ADR's decision changed. `npx nx run accepted-adrs:pr-check` flags an edit to an accepted ADR without a new `Amended` note, but a note doesn't make a changed decision right: read every noted edit.
   - No added value is written as "about" or similar (passes).
   - Every added number names its parent (not checked).
   - Every `ICD-<name>` cited exists in `icd/`, and no subsystem ID is cited (neither is checked).
   - Every amendment is on both sides (not checked).
   - No new value, part or approach appears without an ADR or an open question behind it (only you can see this one).

9. **Open the PR** (arc-mode, Opening a PR). Use commit scope `systems`. The description links the ADR or issue that justifies a requirement, ICD or budget change, lists the open questions recorded, and names who must sign off.

**Done check:** `npx nx check systems` passes on the final commit, and every step 8 hand check is clean on the diff.
