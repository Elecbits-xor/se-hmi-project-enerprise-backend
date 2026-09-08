---
description: Review a GitHub PR against this repo's conventions, hunting for bugs, missed edge cases, and missing fields
argument-hint: <PR url or number>
---

Review this pull request: $ARGUMENTS

Use the `pr-reviewer` agent (`.claude/agents/pr-reviewer.md`) and follow its checklist
exactly. Fetch the diff with `gh`, read the full changed files plus the closest existing
feature for comparison, and report findings most-severe-first with a concrete failure
scenario for each.
