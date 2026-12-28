# Running several agents on one spec

For the coordinator of `/implement-spec` on the dev's Linux machine. The agents get [`brief.md`](brief.md); each script says at its top what it does.

1. Create the integration branch, check it out in the main checkout, and run `seed.sh` in the background.
2. Start each agent in its own worktree. Its prompt names the ticket, the spec, the integration branch, the notes folder and `scripts/agents/brief.md`, and what the tickets beside it own. Of two tickets that share files or a criterion, tell the second to finish that it merges the first and checks what they share.
3. When a ticket is done, merge it, start what it unblocks and remove its worktree. No full run after each merge: the agent has already run `check.sh` and the UI checks it touched on the merged code. Run `verify.sh <last worktree> <integration branch>` in the background once, when all tickets are merged; that is where the full UI suite runs, beside the reviews. After the fix round, the fixing agent runs it a second and last time. A failure goes to the agent that fixes the findings.
4. At the end, delete `~/.cache/steamreplay-seed` and run `scripts/clean-worktrees.sh`.
