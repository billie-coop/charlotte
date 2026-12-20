# Changelog

## 0.3.0 (2026-12-14)

- **Config change:** deploy environments come from the config, so a repo can have `dev`, `preview` or any others alongside `staging` and `production`. A config whose products deploy declares `"environments"`, and each environment names its behaviour: `deploys` (`any-commit`, `release` or `main`), `record` (`ref` or `file`), `from` (`anywhere` or `ci`), `rollback` (for `release`), and optionally `recordOnly` and `checkDependencies`. Nothing follows from a name any more, and charlotte refuses a config that deploys without `environments`, or a step under a name it doesn't declare. To keep what you have, add:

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

## 0.2.1 (2026-12-12)

- charlotte-npm publish takes `--export <name>`, repeatable: the try-out project checks that each named export is there in every import style it tries (`tryTarball` and `publishPackage` take `exports`).
- `charlotte release --dry-run` runs the release command with `CHARLOTTE_DRY_RUN=1` when the config's `release` has `"dryRun": "command"`, and otherwise says what it would run. With it set, `charlotte-github release` checks the token, the repository and that the tag has no release yet, and creates nothing (`checkRelease` in `@billie-coop/charlotte/github`). The release action's dry run now runs `charlotte release --dry-run`, so a broken or missing release command shows up before the real release. Add `"dryRun": "command"` to a config whose release command is `charlotte-github release`.
- The release action runs its `verify` and `check` inputs with `bash -c`, so either can chain commands (`bun run build && bun test`) instead of being split into words.
- `charlotte version --test-patch` cuts a test release when no change file is pending (a patch, or the product's `minimumBump`), labelled as a test in its output, changelog note and commit message, and `charlotte push` refuses it. The release action's dry run uses it, so a repo can dry-run a change to its release setup alone; a real release still needs a change file.

## 0.2.0 (2026-12-12)

- `status` and `check` warn when a product's version file disagrees with its newest release tag, such as a `package.json` bumped without a release, which the next release would skip past.
- A release lists its notes by bump, biggest first, then in the order the change files were added, instead of by file name.
- Release sections are dated in the config's new `timeZone` (an IANA name such as `America/Vancouver`), else on the machine's local date instead of UTC. A CI runner's clock is UTC, so a repo released from CI sets `timeZone`.
- A deploy step can say `"dryRun": "command"`: its command honours `CHARLOTTE_DRY_RUN=1`, so `deploy --dry-run` runs it with that set, the same environment as a real deploy, and records nothing. Steps without it behave as before. A real deploy sets `CHARLOTTE_DRY_RUN` empty.
- A changelog charlotte didn't start gets a divider under its title the first time charlotte releases into it. charlotte's sections go above it, and everything below is left as it was, unread. Before, its sections went in above the file's first `##` heading, mixed in with the old ones.
- `charlotte deploy <product> production --record-only` records a release that was already live before charlotte, without running the command, for adopting charlotte in a repo with releases out. The usual checks apply, apart from `from`.
- A product's generate command rebuilds files that embed the version (test fixtures, generated code) during version, and the files it changes go into the release commit.
- charlotte-npm publish is a deploy command for an npm package: it checks the version, builds, packs without devDependencies, tries the tarball in an empty project and publishes it, as far as npm publish --dry-run on a dry run. Its steps are exported from @billie-coop/charlotte/npm for scripts of your own, and deployEnv() reads the CHARLOTTE_* variables.
- **Config change:** the `"forge"` key is removed. charlotte no longer reads it, and a config that still has it publishes no release, so replace it. The core no longer knows GitHub: `charlotte release` runs a command, and `charlotte-github release` creates the GitHub release. Before:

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

- Changes that need no change file: a !pattern in paths leaves files out, and a product's ignore leaves out changes only to some keys of a JSON file, such as devDependencies.
- charlotte-github run-workflow is a deploy command for a deploy done by a GitHub Actions workflow: it dispatches the workflow, follows the run it started and fails when the run fails; a dry run checks the workflow. Its steps are exported from @billie-coop/charlotte/github.
- GitHub composite actions for a release and the pull request check: billie-coop/charlotte/packages/charlotte/src/github/release and …/github/check, used at a charlotte release tag.
- Change files from `charlotte add` have a blank line after the front matter, as Markdown formatters such as Oxfmt and Prettier write them, so a repo's format check passes on a fresh change file.
- Deploy records keep the repo's JSON indent: an existing record's own, or for a new record that of the product's first JSON version file. A repo whose formatter wants tabs no longer has to leave `.charlotte/deploys` out of formatting.
- `charlotte status` lists products without an "Other" heading when the config has no groups.
- A changelog note of several paragraphs or with a list is followed by a blank line, as Oxfmt and Prettier write it, so a repo's format check passes on the release commit.

## 0.1.0 (2026-12-12)

- First release on npm, as `@billie-coop/charlotte`.
