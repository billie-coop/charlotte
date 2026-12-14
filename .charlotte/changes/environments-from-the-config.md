---
charlotte: minor
---

**Config change:** deploy environments come from the config, so a repo can have `dev`, `preview` or any others alongside `staging` and `production`. A config whose products deploy declares `"environments"`, and each environment names its behaviour: `deploys` (`any-commit`, `release` or `main`), `record` (`ref` or `file`), `from` (`anywhere` or `ci`), `rollback` (for `release`), and optionally `recordOnly` and `checkDependencies`. Nothing follows from a name any more, and charlotte refuses a config that deploys without `environments`, or a step under a name it doesn't declare. To keep what you have, add:

```json
"environments": {
  "staging": { "deploys": "any-commit", "record": "ref", "from": "anywhere" },
  "production": {
    "deploys": "release",
    "record": "file",
    "from": "ci",
    "rollback": "redeploy",
    "recordOnly": true,
    "checkDependencies": true
  }
}
```

A step still overrides `from` and `rollback`, and now `deploys`: replace `"identity": "commit"` with `"deploys": "main"`. Each environment kept by a ref moves `refs/deploys/<environment>/<product>/<target>` and gets its own lines in `status` and its own column in `dash`. The release action takes an `environment` input for its `targets`.
