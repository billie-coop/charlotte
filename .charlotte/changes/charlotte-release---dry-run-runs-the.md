---
charlotte: patch
---

`charlotte release --dry-run` runs the release command with `CHARLOTTE_DRY_RUN=1` when the config's `release` has `"dryRun": "command"`, and otherwise says what it would run. With it set, `charlotte-github release` checks the token, the repository and that the tag has no release yet, and creates nothing (`checkRelease` in `@billie-coop/charlotte/github`). The release action's dry run now runs `charlotte release --dry-run`, so a broken or missing release command shows up before the real release. Add `"dryRun": "command"` to a config whose release command is `charlotte-github release`.
