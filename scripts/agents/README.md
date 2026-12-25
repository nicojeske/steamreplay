# Running several agents on one spec

For the coordinator of `/implement-spec` on the dev's Linux machine. The agents get [`brief.md`](brief.md); each script says at its top what it does.

1. Create the integration branch, check it out in the main checkout, and run `seed.sh` in the background.
2. Start each agent in its own worktree. Its prompt names the ticket, the spec, the integration branch, the notes folder and `scripts/agents/brief.md`, and what the tickets beside it own. Of two tickets that share files or a criterion, tell the second to finish that it merges the first and checks what they share.
3. When a ticket is done, merge it, start what it unblocks, and run `verify.sh <its worktree> <integration branch>` in the background. That is where the full UI suite runs. Remove the worktree once it passes. A failure goes to the agent whose ticket caused it, or to the next one on that code.
4. At the end, delete `~/.cache/steamreplay-seed` and run `scripts/clean-worktrees.sh`.
