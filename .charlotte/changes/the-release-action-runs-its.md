---
charlotte: patch
---

The release action runs its `verify` and `check` inputs with `bash -c`, so either can chain commands (`bun run build && bun test`) instead of being split into words.
