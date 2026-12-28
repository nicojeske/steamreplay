# Brief for an agent that builds a ticket or fixes review findings

Your prompt names your ticket, the spec, the **integration branch** and the **notes folder**. Read the ticket and the spec with `gh issue view <n> --json body,comments` (the spec sections your ticket names, plus Testing Decisions and Out of Scope). Finished tickets leave `<n>.md` in the notes folder: read the ones yours builds on.

**Memory comes first.** The user works and plays on this PC, and an uncapped build once ran it out of memory and killed their apps. Every heavy command (cargo, `pnpm check`, UI checks, the trial app) goes through a wrapper in `scripts/agents/`. The wrappers cap memory and let one heavy command run at a time over all agents: a build, a check, a UI check or a trial app. A trial app keeps the turn until you stop it, so collect what you want to look at, look, and stop it. A call waits up to 9 minutes for its turn; retry on exit 75. If it says that RAM or swap is short, don't retry in a loop: go on with light work, then end your turn with what is left to run. A plain `pnpm vitest run <file>`, `pnpm lint` or `pnpm typecheck` is fine. Don't start subagents.

**Never wait in a loop.** Start anything that can take over 2 minutes with `run_in_background`, do other work meanwhile, and when nothing is left, end your turn: its end wakes you. A foreground command is moved to the background after 3 minutes whatever its timeout, so a `sleep` or `until` loop only makes you notice the end late. Run what doesn't depend on each other side by side in one tool call.

1. **Set up:** `scripts/agents/setup-worktree.sh <integration branch>` from your worktree root. It puts you on that branch and copies build output. Work only in your worktree.
2. **Build it** with the Skill tool's `tdd`. Read `CODING_STANDARDS.md` and `GLOSSARY.md` first. The spec settles the test seams with the user. The ticket's text and criteria are the scope; other tickets are built beside yours, so keep your diff to what yours needs.
3. **Try it in the app**, every behaviour you added or changed, also what already has unit tests. `research/ui-driving.md` describes the UI checks and the trial app. The wrappers also hide the sound devices: the test recordings are a loud tone and must never reach the user's speakers.
   - `ui-all.sh ui-check-cuts ui-check-frame:panels` runs the named UI checks. A check that ends without an error message was killed at the memory limit, not by your change. `netns.sh node <script>` is for a script of your own, with `TMPDIR=/var/tmp`.
   - `trial.sh start` (in the background), `trial.sh run <<'JS' … JS`, `trial.sh stop` for the made-up library.
   - `capped.sh cargo build --workspace` (in `src-tauri`) after a Rust or Tauri configuration change, also one that a merge brought.
   - Look at your screenshots yourself, in dark and light, at 960×600 and at the narrowest panels (220 px left, 300 px right) where you add or lengthen something.
   - New parts of the UI checks are files in `scripts/ui-frame/`. A throwaway check stays out of the commit.
4. **Commit** in small steps, with the attribution trailer. Commits are signed through 1Password; if signing fails, wait and retry, and never turn it off. If it keeps failing, report that.
5. **Finish:** merge the tip of the integration branch into yours once, keeping both sides' intent. On the result run only the checks of what you or the merge touched, and name them in your report: `pnpm lint` and `pnpm typecheck`, clippy and the tests of the crates and files (through `capped.sh`), the UI checks, and the regenerated `src/bindings.ts`. The full `check.sh` and UI suite are the coordinator's: they run once, when all tickets are merged. An agent that fixes review findings is the last one and runs `check.sh` and the full `ui-all.sh` itself.
6. **Write `<n>.md`** in the notes folder: each criterion with what you did to check it and the result, what you decided that the ticket left open, and what isn't checked. It becomes the ticket's closing comment, so write it for the user in plain words. End with "For later tickets" if they need to know something (a function to use, a trap).

Report in at most 10 lines: branch, last commit, the merged tip, what was checked with its result, open problems. Leave pushing, the issues and the integration branch to the coordinator. Stop only processes you started. Before you delete something you didn't create, look at what is in it; delete your own run and log folders by their full literal paths. The scratchpad is shared with other agents: keep your files in a folder named after your ticket.

Known:
- `ui-check-frame:panels` sometimes stops with "timed out waiting for the recording after a reload" (WebKit's page process hangs). "timed out waiting for the recording" elsewhere is load. Rerun that check once, alone.
- `ui-check-frame:dialogs` can miss its double-click beside a Rust build ("timed out waiting for the bar to maximise the window"). Rerun it alone.
- The mock is the only Fireshare you call, and the seeded profile the only one you use.
- The teammates use Windows: paths, file names and renames over open files must work there, though only Linux can be tried here.
