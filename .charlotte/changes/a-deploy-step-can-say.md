---
charlotte: minor
---

A deploy step can say `"dryRun": "command"`: its command honours `CHARLOTTE_DRY_RUN=1`, so `deploy --dry-run` runs it with that set, the same environment as a real deploy, and records nothing. Steps without it behave as before. A real deploy sets `CHARLOTTE_DRY_RUN` empty.
