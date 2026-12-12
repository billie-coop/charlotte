---
charlotte: patch
---

`charlotte version --test-patch` cuts a test release when no change file is pending (a patch, or the product's `minimumBump`), labelled as a test in its output, changelog note and commit message, and `charlotte push` refuses it. The release action's dry run uses it, so a repo can dry-run a change to its release setup alone; a real release still needs a change file.
