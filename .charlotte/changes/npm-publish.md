---
charlotte: minor
---

charlotte-npm publish is a deploy command for an npm package: it checks the version, builds, packs without devDependencies, tries the tarball in an empty project and publishes it, as far as npm publish --dry-run on a dry run. Its steps are exported from @billie-coop/charlotte/npm for scripts of your own, and deployEnv() reads the CHARLOTTE_* variables.
