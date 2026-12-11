## Agent skills

### Issue tracker

Issues live in GitHub Issues (nicojeske/steamreplay), via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default labels: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Grilling

When grilling the user (the `grilling` skill, or any skill that calls it), ask each round's questions with the `AskUserQuestion` tool, not as plain text. Up to 4 questions per call: split a larger round across several calls. Put the recommended answer first, with "(Recommended)" in its label.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
