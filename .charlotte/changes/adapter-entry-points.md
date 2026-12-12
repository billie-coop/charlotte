---
charlotte: minor
---

The GitHub forge moved out of the core into its own entry point, `@billie-coop/charlotte/github`, which charlotte loads only when a config names it. `forge.adapter` also takes another package's forge adapter by its module specifier. Configs need no change. Two other changes:

- **Library API break:** `githubForgeLayer` and `githubRepoUrl` are no longer exported from `@billie-coop/charlotte`; import them from `@billie-coop/charlotte/github`. The CLI is unaffected.
- Deploy records get the GitHub Actions run link and actor only when the forge is `github`; with `forge: none` they record the git user and no run link.
