---
charlotte: minor
---

A change file can say a deploy waits for another product's release: `api/functions after: viewer`. charlotte records it with the release, holds the deploy until that release is live, and refuses a rollback below it, in each environment with `checkDependencies`. A rollback there below what a live `dependsOn` with `atLeast` or `match` needs is refused too, and `"adoption": "gradual"` marks over-the-air and store deploys.
