## Agent skills

### Issue tracker

Issues live in GitHub Issues (nicojeske/steamreplay), via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Grilling

When grilling the user (the `grilling` skill, or any skill that calls it), ask each round's questions with the `AskUserQuestion` tool, not as plain text. Up to 4 questions per call: split a larger round across several calls. Put the recommended answer first, with "(Recommended)" in its label.

### Model and effort per ticket

When cutting tickets (`to-tickets`, or `to-spec` if it lists tickets), give each ticket a `Model / effort:` line in its body, such as `sonnet / medium` for routine CLI or cache work and `opus / high` for a hard port or tricky numerics. Pick the cheapest pair that can do the ticket well. `implement-spec` passes that line to each implementer's Agent call as `model` and `effort`. A ticket without the line gets one from the user before its agent starts. The agents around the tickets are fixed: the Standards reviewer and the review-fix agent run on `sonnet`; the Spec reviewer keeps the session model.

### Agents in worktrees

When several agents build a spec (`implement-spec`): `scripts/agents/README.md` for the coordinator, `scripts/agents/brief.md` for each agent.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
