---
charlotte: minor
---

**Config change:** the `"forge"` key is removed. charlotte no longer reads it, and a config that still has it publishes no release, so replace it. The core no longer knows GitHub: `charlotte release` runs a command, and `charlotte-github release` creates the GitHub release. Before:

```json
"forge": { "adapter": "github" },
```

After:

```json
"release": { "command": ["npx", "--no-install", "charlotte-github", "release"] },
```

A config with `"forge": { "adapter": "none" }` drops the line. Commit links in `dash` now come from the remote's web address, or from a `"commitUrl"` template such as `"https://git.example.com/team/app/commit/{commit}"`. Deploy records take who ran a deploy and its CI run from `CHARLOTTE_ACTOR` and `CHARLOTTE_RUN_URL` rather than GitHub's variables, so a release workflow sets them on its job:

```yaml
env:
  CHARLOTTE_ACTOR: ${{ github.actor }}
  CHARLOTTE_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
```

**Library API break:** `githubForgeLayer`, `noForgeLayer` and `githubRepoUrl` are gone from `@billie-coop/charlotte`. `forgeLayer` and `remoteWebUrl` replace them, and `createRelease` is in `@billie-coop/charlotte/github`.
