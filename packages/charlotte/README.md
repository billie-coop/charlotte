# charlotte

charlotte releases and deploys the products in a monorepo, each on its own version line: apps, plugins, sites, backends. Pull requests carry short change files; a release turns the pending ones into a version bump, a changelog section and a tag. A deploy runs the product's own deploy command in an environment the config defines (from that tag where the environment deploys releases), and keeps track of what's live in each.

Its rules are a few general building blocks: scripts that say how big a release must be, version fields made from the version, and deploys that need other deploys live first. Anything more particular is a recipe built from them, such as [Expo over-the-air updates](#recipe-expo-over-the-air-updates).

Named after Charlotte Dorsa Brevia, the historian of Kim Stanley Robinson's Mars trilogy.

## Status

charlotte is young, but it already cuts the releases and runs the deploys for the co-op's open-source repos and its monorepo: a handful of apps and a few dozen deploy targets.

Install it in the repository it releases, and run it from the root:

```sh
npm install --save-dev @billie-coop/charlotte
npx charlotte status
```

It needs Node 22 or newer and git.

## Change files

One Markdown file per change, in `.charlotte/changes/`, in the [Changesets](https://github.com/changesets/changesets) format:

```md
---
calendar: minor
clock: minor
---

Times follow your time zone when you travel.
```

- `patch`, `minor` or `major` per product. A release takes the largest pending one. A major also needs `--major`.
- `none` says the change touches a product and users won't notice. It passes the check and never causes a release.
- The note is what users read in the changelog and the release notes. A release lists its notes by the product's bump, biggest first, then in the order the change files were added; the file name doesn't matter.
- `api/functions after: viewer` says a deploy waits for another product's release with this change ([Deploy order](#deploy-order)).

`charlotte add notes-mobile:minor --note "Search remembers your last query."` writes one.

## Config

`.charlotte/config.json`, at the repository root. Paths are relative to the root.

```json
{
	"release": {
		"command": ["npx", "--no-install", "charlotte-github", "release"]
	},
	"timeZone": "America/Vancouver",
	"products": {
		"calendar": {
			"name": "Calendar",
			"description": "Calendar app for phones",
			"labels": ["brewing", "mobile"],
			"paths": ["apps/calendar/**"],
			"versionFiles": [
				{ "file": "apps/calendar/build.zig.zon", "format": "zon" },
				{ "file": "apps/calendar/package.json", "format": "json" }
			],
			"changelog": "apps/calendar/CHANGELOG.md",
			"minimumBump": "minor"
		}
	}
}
```

| Field            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`           | For people; the product id when left out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `description`    | One line for people on what the product is. charlotte doesn't use it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `labels`         | Free-form strings, to sort products however suits you: by status, team or platform. charlotte gives them no meaning; `charlotte status --label <label>` lists only the products that have it, and `dash` filters by them.                                                                                                                                                                                                                                                                                                                  |
| `group`          | Optional, free-form: products with the same group are listed together by `status` and `dash` ("Shop"), sorted by id; the rest come last under Other. charlotte gives it no meaning.                                                                                                                                                                                                                                                                                                                                                        |
| `tagPrefix`      | `<id>-v` when left out, so tags are `notes-mobile-v1.21.0`. charlotte tracks a product from its first release under its id: tags from before, or under an old name, are only git history, and a product with none has no deploy of a release until it releases.                                                                                                                                                                                                                                                                            |
| `paths`          | Globs (`**` crosses folders). A branch that changes a file under them needs a change file for the product. A `!pattern` leaves files out wherever it sits in the list: `["packages/x/**", "!packages/x/**/*.test.ts"]`.                                                                                                                                                                                                                                                                                                                    |
| `ignore`         | Changes that need no change file: `[{ "files": "packages/*/package.json", "format": "json", "keys": ["devDependencies"] }]`. `check` reads a changed file matching `files` at the base and at the head, removes the `keys` (dot paths, such as `scripts.lint`) from both, and doesn't count the file for the product if nothing else changed; it says which files it didn't count. A file added, deleted or that won't parse counts. `json` is the only format so far.                                                                     |
| `versionFiles`   | Where the version lives ([formats](#version-formats)). The first is the source of truth; all must agree, apart from [derived fields](#derived-fields).                                                                                                                                                                                                                                                                                                                                                                                     |
| `changelog`      | The product's changelog, newest release first. A changelog charlotte didn't start (its first `##` heading isn't `## 1.2.0 (2026-12-12)`) gets a divider under its title, the first time charlotte releases into it. charlotte's sections go above the divider, and everything below stays as it was, unread.                                                                                                                                                                                                                               |
| `minimumBump`    | The smallest release, e.g. `minor` for an app that ships only through a store. `patch` when left out.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `bumpConditions` | Scripts that say a release must be at least a given size ([Bump conditions](#bump-conditions)).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `prerelease`     | Pre-release stages and the one releases are cut in now ([Pre-releases](#pre-releases)).                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `releaseAfter`   | Products that release first, such as a library an app compiles in: `version` refuses while one of them has pending change files ([The rules](#the-rules)).                                                                                                                                                                                                                                                                                                                                                                                 |
| `changeFiles`    | `optional` lets a branch change the product without a change file: for a site deployed on every push and released now and then. `required` when left out.                                                                                                                                                                                                                                                                                                                                                                                  |
| `generate`       | Files built from the version outside `versionFiles`, such as test fixtures that embed it: `{ "command": ["bun", "run", "regenerate"], "files": ["conformance/*.json"] }`. `version` runs `command` from the root once the version files are written, with `CHARLOTTE_PRODUCT`, `CHARLOTTE_VERSION`, `CHARLOTTE_PREVIOUS_VERSION` and `CHARLOTTE_TAG`. The changed files that match the `files` globs go into the release commit; any other file that changes, or a failing command, stops the release. `version --dry-run` doesn't run it. |
| `deploy`         | What the product deploys, by target name ([Deploys](#deploys)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `release`        | The command `charlotte release` runs to publish a release, e.g. `{ "command": ["npx", "--no-install", "charlotte-github", "release"], "dryRun": "command" }` ([Releases on a forge](#releases-on-a-forge)). Left out, nothing is published.                                                                                                                                                                                                                                                                                                |
| `commitUrl`      | A commit's page, with `{commit}` for its hash, for `dash` and deploy output. Left out, it's the remote's web address plus `/commit/{commit}`, which GitHub, GitLab and Gitea all serve.                                                                                                                                                                                                                                                                                                                                                    |
| `timeZone`       | The IANA time zone that dates each release's changelog section (`America/Vancouver`). The machine's own when left out, and a CI runner's is UTC, so a release cut in CI in the evening in the Americas is dated the next day without it.                                                                                                                                                                                                                                                                                                   |

### Version formats

- `json`: a string at `key` (a dot path, `version` by default), or a [derived field](#derived-fields).
- `zon`: the `.version` field of a Zig `build.zig.zon`.
- `cmake`: the `VERSION` of the one `project()` call in a `CMakeLists.txt`. Numbers only, so not for a product with pre-releases.
- `expo-app`: `expo.version` in an Expo `app.json`.

Each format leaves the rest of the file alone; JSON keeps its indent and final newline.

### Derived fields

A `json` version file with a `value` holds something made from the version rather than the version itself, such as a store build number:

```json
{
	"file": "apps/app/Info.json",
	"format": "json",
	"key": "buildNumber",
	"value": "{sdk}{major:3}{minor:2}{patch:2}",
	"inputs": {
		"sdk": {
			"file": "apps/app/package.json",
			"key": "dependencies.sdk",
			"part": "major"
		}
	},
	"increasing": true
}
```

| Field        | Meaning                                                                                                                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `value`      | A template. `{version}`, `{major}`, `{minor}` and `{patch}` come from the new version, the [pre-release placeholders](#pre-releases) too, and other names from `inputs`. `{minor:2}` pads with zeros to two digits, and a value too wide for its slot is an error. 1.38.7 with `sdk` 58 makes `580013807`. |
| `inputs`     | Values read from other JSON files at release time: `file`, `key`, and `part` to take the `major`, `minor` or `patch` of a version there (a leading `^` or `~` is ignored).                                                                                                                                 |
| `increasing` | The new value must be a whole number larger than the old one.                                                                                                                                                                                                                                              |

A number in the file stays a number, so a template's leading zeros drop. A derived field is left out of the "files agree" check, and checked against its template after writing.

## The rules

- **The change files set the size.** A release takes the biggest pending bump. Nothing raises it: when `minimumBump` or a bump condition needs more, charlotte refuses, so every bump has a note someone wrote.
- **Major**: only when a change file asks and the release passes `--major`.
- **Release after**: a product with `releaseAfter` waits for those products. While one has pending change files (`none` aside), its release is refused with "release <it> first", so the app's release tag never builds an unreleased version of the library.
- **Self-checks** before anything is written: every version file says the new version, every derived field says what its template makes, and `increasing` fields went up. After writing, nothing outside the planned files may have changed.
- **The check on pull requests** fails when the branch changes a product with no change file for it (unless its change files are optional), a change file names an unknown product or asks for less than `minimumBump`, or a bump condition needs more than the pending change files ask for.

## Bump conditions

A bump condition is a script that says a release must be at least a given size. `version` and `check` run them; `status` doesn't. Each runs from the repository root with `CHARLOTTE_PRODUCT` and `CHARLOTTE_LAST_TAG` (the product's newest release tag) set.

```json
"bumpConditions": [
  {
    "name": "schema",
    "bump": "minor",
    "exitCode": ["sh", "-c", "! git diff --quiet \"$CHARLOTTE_LAST_TAG\" -- db/schema"]
  },
  {
    "name": "native",
    "bump": "minor",
    "outputChanged": ["node", "tools/native-fingerprint.mjs", "apps/app"]
  }
]
```

- **`exitCode`**: exit 0 means the release needs at least `bump`, 1 means it doesn't; anything else is an error. Usually a `git diff` against the last release tag. Before the first release there is nothing to compare with, so it counts as met.
- **`outputChanged`**: the script prints a value, and each release stores it in `.charlotte/conditions/<product>/<name>.txt`, from the released tree. The release needs at least `bump` when the value now differs from the stored one, or nothing is stored yet. For a fingerprint too costly to rebuild at an old tag. Print one line per part, and a refusal shows the lines that changed.

A condition that's met on a branch that doesn't touch the product, with nothing pending, fails nothing: only a release that's too small is at risk.

## Pre-releases

A product can release `0.2.0-alpha.0`, `0.2.0-beta.1` or `1.0.0-rc.2` on the way to a full release, [as SemVer has them](https://semver.org/#spec-item-9):

```json
"prerelease": { "stages": ["alpha", "beta", "rc"], "stage": "alpha" }
```

| Field    | Meaning                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stages` | The stages this product uses, in order: any words that start with a letter (`alpha`, `beta`, `rc`, `preview`). SemVer sorts them as text, so each must sort after the one before. |
| `stage`  | The stage releases are cut in now. Left out, releases are full versions.                                                                                                          |

While `stage` is set, `version` cuts `<base>-<stage>.<n>`. The change files still set the size, the way npm's `semver.inc` does it: a pre-release's base already holds the bump its shape shows (`0.2.0` came from a minor), so a bump up to that size stays on the base, and a bigger one moves past it.

| Current         | Pending        | `stage` | Next                                    |
| --------------- | -------------- | ------- | --------------------------------------- |
| `0.1.0`         | minor          | `alpha` | `0.2.0-alpha.0`                         |
| `0.2.0-alpha.0` | patch or minor | `alpha` | `0.2.0-alpha.1`                         |
| `0.2.0-alpha.1` | major          | `alpha` | `1.0.0-alpha.0`                         |
| `0.2.0-alpha.1` | patch or minor | `beta`  | `0.2.0-beta.0`                          |
| `0.2.0-beta.4`  | patch          | none    | `0.2.0`                                 |
| `0.2.0-rc.1`    | patch          | `beta`  | refused: `0.2.0-beta.0` sorts before it |

- **Graduating** is taking `stage` out of the config and releasing, with a change file like any release: its note leads the full release's section.
- **A release always goes up**, so a later stage, or a bigger bump, is the only way on.
- **Tags** are `<prefix><version>` (`ui-kit-v0.2.0-alpha.1`), and every comparison uses SemVer's order: `0.2.0` is newer than `0.2.0-rc.3`, for the newest release a deploy takes, rollbacks, `atLeast` and the bump conditions' last tag.
- **The changelog** has a section per release. A full release's notes (`charlotte notes`, and so `charlotte release`) add its pre-releases' sections under it, so they cover the whole cycle. `charlotte release` marks a pre-release as one on the forge.
- **Deploys of a release** take a pre-release tag like any release. The command gets `CHARLOTTE_PRERELEASE` (`rc.2`, or empty for a full release) to pick its channel: TestFlight only, `npm publish --tag next`, a beta feed.

Three placeholders, for [derived fields](#derived-fields), make store build numbers that go up through a cycle ([recipe](#recipe-pre-releases-through-a-store)):

| Placeholder    | `0.2.0-beta.3`                             | `0.2.0`                |
| -------------- | ------------------------------------------ | ---------------------- |
| `{prerelease}` | `beta.3`                                   | empty                  |
| `{preStage}`   | `2`: the stage's place in `stages`, from 1 | `4`: one past the last |
| `{preNumber}`  | `3`                                        | `0`                    |

`{major}`, `{minor}` and `{patch}` are the base's: `0`, `2`, `0` for both. `{preStage}` and `{preNumber}` come from the product's own stages, so a deploy's `match` can't use them.

## Commands

| Command                                                                                                        | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `charlotte status [--label <label>] [--fetch] [--remote origin] [--branch main]`                               | Each product's version, next release from its change files, pending change files and the commit each deploy ref points at ([Deploy refs](#deploy-refs)), by group, with each product's labels. Runs no bump conditions. In colour in a terminal; plain when piped or with `NO_COLOR` set. Warns when a product's version file disagrees with its newest release tag: a file bumped without a release means the next release skips that version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `charlotte check --base origin/main`                                                                           | The pull-request check. It warns, without failing, as `status` does when a version file disagrees with its newest tag (a clone without tags says nothing), and says what each [deploy order](#deploy-order) line the branch adds means now.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `charlotte add <product:kind>… --note "…" [--after <product[/target]>]`                                        | Writes a change file. `--after viewer` makes every product it bumps wait for `viewer` ([Deploy order](#deploy-order)); `--after "api/functions after viewer/site"` names both sides. Repeatable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `charlotte version <product> [--dry-run] [--major] [--test-patch] [--plan <file>]`                             | Runs the bump conditions, bumps the version files, writes the changelog, uses up the change files and stores the `outputChanged` values. Commits nothing. `--plan` writes the release plan for the commands below. `--test-patch`, for a dry run of the release setup: with no change file pending, cuts a test release anyway (a patch, or the product's `minimumBump`), labelled as a test in its output, changelog note and commit message; `push` refuses it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `charlotte commit --plan <file>`                                                                               | Commits exactly the plan's files and tags the commit. Pushes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `charlotte push --plan <file> [--remote origin] [--branch main]`                                               | Pushes the commit and the tag in one atomic push.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `charlotte notes <tag>`                                                                                        | A release's notes, from its changelog.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `charlotte release <tag> [--dry-run]`                                                                          | Publishes the release with its notes, through the config's `release` command. `--dry-run` runs it with `CHARLOTTE_DRY_RUN=1` when the config's `release` has `"dryRun": "command"`, and otherwise says what it would run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `charlotte deploy <product> <environment> [--target <t>] [--rollback] [--dry-run] [--record-only] [-- <args>]` | Checks, runs the target's deploy command, waits, and records the deploy ([Deploys](#deploys)). It shows each check and its result first, marks where the command's own output starts and ends, then says what it recorded, with links; `--dry-run` shows the same checks, and runs the command only for a target with `"dryRun": "command"`. `--rollback` and `--record-only` work only where the environment's settings allow them ([Environments](#environments)); `--record-only` records a release that is already live without running the command, for adopting charlotte ([The record of what's live](#the-record-of-whats-live)). `--record-out <file>` writes the record, or the ref to move, for a later job instead of pushing it; `--no-fetch` trusts the checkout's copy of the remote branch and tags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `charlotte dash [--port 4729] [--host 127.0.0.1] [--remote origin] [--branch main]`                            | A live page of every product in the browser, a row each by group: name, description, labels (filter by any), version, pending change files (each linked to the commit that added it), next release, deploy targets, and a column per environment: for one kept by a ref, the commit it points at (in the row the newest of the product's targets, the one fewest commits behind the branch; each target in its details), and for one kept in the record file, what's live. Two more views show how products depend on each other: _nested_, a row per group that opens into its products as a tree, one level at a time: at the top those that need nothing else in the group, and below each product those that need it (another product's deploy target in its `dependsOn`, or a `releaseAfter`), each product once, under the one it needs that sits deepest; and _graph_, a picture of them all, with the products sharing paths (the same pattern, or one inside a folder the other covers whole). The page keeps its labels and view in its URL (`?labels=launched&view=graph`). It watches the config, change files, version files, deploy records and git refs, and updates the open page as they change. Read-only. It runs no bump condition and fetches nothing, so the deploy refs are compared with the local copy of the branch: `git fetch` (or `charlotte status --fetch`) brings it up to date, and the page follows. A next release below one of the product's bump conditions is marked unchecked, since only `version` runs them. `--host 0.0.0.0` lets other machines open it. |

`--summary <file>` on `check` and `version` appends a Markdown report to that file, such as `$GITHUB_STEP_SUMMARY`. Failures exit 1 with the reasons.

### Releases on a forge

`charlotte release <tag>` runs the config's `release` command with the release in its environment: `CHARLOTTE_PRODUCT`, `CHARLOTTE_TAG`, `CHARLOTTE_VERSION`, `CHARLOTTE_PRERELEASE` (empty for a full release), `CHARLOTTE_TITLE` and `CHARLOTTE_NOTES_FILE`, a file holding the notes (`charlotte notes`). Any forge works through a command of its own.

For GitHub, `charlotte-github release` (part of `@billie-coop/charlotte`) creates the release through GitHub's API, with `GITHUB_TOKEN` (or `GH_TOKEN`), `GITHUB_REPOSITORY` and, for GitHub Enterprise, `GITHUB_API_URL`:

```json
"release": { "command": ["npx", "--no-install", "charlotte-github", "release"], "dryRun": "command" }
```

`charlotte release --dry-run` runs the command with `CHARLOTTE_DRY_RUN=1` when `release` has `"dryRun": "command"`, saying the command honours it and publishes nothing; left out, a dry run only says what it would run, since a command that doesn't read `CHARLOTTE_DRY_RUN` would really publish. With `CHARLOTTE_DRY_RUN=1`, `charlotte-github release` checks that the token can read the repository and that the tag has no release yet, and creates nothing. The tag itself isn't looked for: a dry run hasn't pushed it.

A script can do the same with `createRelease({ tag, title, notes, prerelease })` from `@billie-coop/charlotte/github`, and the dry run's checks with `checkRelease({ tag })`.

## Deploys

Releasing is two steps: **cut** (version, changelog, tag; the commands above) and **deploy**. charlotte wraps every deploy. Deploys are all different (a Worker, a migration, a store upload), so to charlotte each is a command that succeeds or fails.

In [12-factor](https://12factor.net/build-release-run) terms a _release_ is a deployable build plus config; here a release is the version cut, and a deploy ships it to an environment.

### Environments

The config names its environments and spells out how each behaves; nothing follows from a name. A config whose products deploy needs `environments`, in order from the least live to the most (`status` and `dash` show them in that order):

```json
"environments": {
  "dev": { "deploys": "any-commit", "record": "ref", "from": "anywhere" },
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

| Setting             | Meaning                                                                                                                                                                                                                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| name                | Lower-case letters, digits and dashes: it goes in the deploy refs and in `CHARLOTTE_ENVIRONMENT`.                                                                                                                                                                                                                                      |
| `deploys`           | Required. What may be deployed. `any-commit`: whatever is checked out, a branch too, identified by its commit. `release`: only the product's newest release tag, or an older one with `--rollback`; the command gets the tag and version. `main`: only the newest commit on main, for data that changes between releases; no rollback. |
| `record`            | Required. Where a deploy is kept. `ref`: `refs/deploys/<environment>/<product>/<target>` on the remote points at the deployed commit ([Deploy refs](#deploy-refs)). `file`: the target's entry for this environment in `.charlotte/deploys/<product>.json` on main ([The record of what's live](#the-record-of-whats-live)).           |
| `from`              | Required. `ci`: refused unless `CI=true`. A speed bump: the real lock is keeping the credentials only in CI. `anywhere`: a laptop too, for deploys done by hand (store uploads, databases).                                                                                                                                            |
| `rollback`          | Required when `deploys` is `release`, and only then. `redeploy`: `--rollback` runs the same command at an older tag. `refuse`: no rollback, for store releases and forward-only migrations.                                                                                                                                            |
| `recordOnly`        | `false` when left out. `true`: `--record-only` may record what's already live without running the command. Needs `record: "file"`.                                                                                                                                                                                                     |
| `checkDependencies` | `false` when left out. `true`: a target's `dependsOn`, and the [deploy order](#deploy-order) its releases asked for, are checked before a deploy here, each against the needed deploy's record in this same environment; and a rollback here is refused below what something live here needs. Needs `record: "file"`.                  |

A step may override `deploys`, `from` and `rollback` for its target: a store upload from `anywhere` with `"rollback": "refuse"` in an environment that otherwise deploys from CI, or a feed that deploys `main` next to targets that deploy releases. charlotte refuses a config that names an environment it doesn't declare, or a setting that can't apply (a `rollback` where nothing deploys releases, `recordOnly` kept by a ref).

### Deploy targets

```json
"deploy": {
  "site": {
    "staging": { "adapter": "command", "command": ["yarn", "workspace", "web", "deploy:staging"] },
    "production": {
      "adapter": "command",
      "command": ["yarn", "workspace", "web", "deploy:production"],
      "from": "ci"
    },
    "dependsOn": [{ "product": "db", "target": "migrations", "atLeast": "1.4.0" }]
  }
}
```

| Field                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| target name                   | A product can deploy several things (`ota`, `stores`, `desktop`); name one with `--target` when it has more than one.                                                                                                                                                                                                                                                                                                                                                                                             |
| environment name              | One step per environment the target deploys to. The command, run from the repository root with the terminal's input and output. It gets `CHARLOTTE_PRODUCT`, `CHARLOTTE_TARGET`, `CHARLOTTE_ENVIRONMENT`, `CHARLOTTE_COMMIT`, for a deploy of a release `CHARLOTTE_TAG`, `CHARLOTTE_VERSION` and `CHARLOTTE_PRERELEASE` ([Pre-releases](#pre-releases)), and unless it deploys any commit `CHARLOTTE_ROLLBACK`. `CHARLOTTE_DRY_RUN` is `1` on a dry run that runs the command (see `dryRun`) and empty otherwise. |
| `dryRun`                      | `command`: the command honours `CHARLOTTE_DRY_RUN=1` and does everything short of deploying (`npm publish --dry-run`), so `deploy --dry-run` runs it with that set, the same environment as a real deploy, and records nothing. Left out, a dry run only shows the checks: a command that doesn't read `CHARLOTTE_DRY_RUN` would really deploy.                                                                                                                                                                   |
| `deploys`, `from`, `rollback` | Optional: override the environment's setting for this step ([Environments](#environments)).                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `dependsOn`                   | Deploys that must be live first, checked in each environment with `checkDependencies`, against the same environment: another `product`'s, or with only `target`, another target of this product. `atLeast`: that version or newer, in SemVer's order (`1.0.0-rc.3` is older than `1.0.0`). `match`: a template, as for [derived fields](#derived-fields); the live version must render the same as the one being deployed, so `{major}.{minor}` asks for the same minor. charlotte checks; it sequences nothing.  |
| `adoption`                    | `gradual`: people take this deploy at their own pace (an over-the-air update, a store or APK build), so it being live doesn't mean they run it, and a change file can't [wait for it](#deploy-order). `immediate` when left out.                                                                                                                                                                                                                                                                                  |

### npm

`charlotte-npm publish`, part of `@billie-coop/charlotte`, is a deploy command for an npm package:

```json
"npm": {
  "production": {
    "adapter": "command",
    "command": ["npx", "--no-install", "charlotte-npm", "publish", "--package", "packages/calendar-kit", "--build", "bun run build", "--provenance"],
    "dryRun": "command",
    "from": "ci",
    "rollback": "refuse"
  }
}
```

In order, it:

1. checks that `package.json` holds `CHARLOTTE_VERSION` and that the version isn't on npm yet;
2. runs `--build`;
3. packs, leaving `devDependencies` out of the packed `package.json` (the file is put back afterwards), and refuses a leftover `workspace:` or `catalog:` version;
4. installs the tarball in an empty project, then imports it (ESM) and requires it (CommonJS), checking each `--export` is there both ways, and runs `--smoke` there;
5. publishes that tarball: a full release to `latest`, a pre-release (`CHARLOTTE_PRERELEASE`) to `next`.

With `CHARLOTTE_DRY_RUN=1` (`deploy --dry-run` and `"dryRun": "command"`) it goes as far as `npm publish --dry-run`.

| Flag               | Meaning                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `--package`        | The package's folder. Required.                                                                        |
| `--build`          | A shell command run before packing.                                                                    |
| `--pack`           | `npm` (the default), or `bun`, which writes out `catalog:` and `workspace:` versions.                  |
| `--imports`        | How the try-out project loads the package: `esm,cjs` (the default), `esm`, `cjs`, or `none` for a CLI. |
| `--export`         | A named export the package must have, checked in every import style tried. Repeatable.                 |
| `--smoke`          | A shell command run in the try-out project, e.g. `"npx my-cli --version"`.                             |
| `--access`         | `public` (the default) or `restricted`.                                                                |
| `--prerelease-tag` | The dist-tag for a pre-release; `next` by default.                                                     |
| `--provenance`     | Publish with `--provenance`, for npm trusted publishing from a CI npm supports.                        |
| after `--`         | Added to `npm publish`.                                                                                |

To do it differently, write your own script from the same steps. `@billie-coop/charlotte/npm` exports each one as an async function: `readPackage`, `checkVersion`, `checkUnpublished`, `pack`, `checkPackedVersions`, `tryTarball`, `distTag`, `publish`, and `publishPackage` for all of them. `deployEnv()` from `@billie-coop/charlotte` reads the `CHARLOTTE_*` variables:

```js
import { deployEnv } from "@billie-coop/charlotte";
import {
	checkUnpublished,
	pack,
	publish,
	readPackage,
	tryTarball,
} from "@billie-coop/charlotte/npm";

const env = deployEnv();
const { name, version } = await readPackage("packages/calendar-kit");
await checkUnpublished({ name, version });
const tarball = await pack({
	dir: "packages/calendar-kit",
	destination: "out",
	tool: "bun",
});
await tryTarball({ tarball, name, dir: "out/try", imports: ["esm"] });
await publish({
	tarball,
	tag: env.prerelease ? "next" : "latest",
	dryRun: env.dryRun,
});
```

### A GitHub workflow

`charlotte-github run-workflow`, part of `@billie-coop/charlotte`, is a deploy command for a deploy that GitHub only does from a workflow, such as GitHub Pages:

```json
"docs": {
  "production": {
    "adapter": "command",
    "command": ["npx", "--no-install", "charlotte-github", "run-workflow", "docs.yml", "--input", "ref={tag}"],
    "dryRun": "command",
    "from": "anywhere"
  }
}
```

It dispatches the workflow (it needs a `workflow_dispatch` trigger), follows the exact run that started, and fails when the run fails. With `CHARLOTTE_DRY_RUN=1` it checks that the workflow exists and is enabled, and runs nothing. It needs `GITHUB_TOKEN` (or `GH_TOKEN`) with `actions: write`, and reads `GITHUB_REPOSITORY` and `GITHUB_API_URL` as Actions sets them.

| Flag                | Meaning                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<workflow>`        | The workflow's file name (`docs.yml`) or id.                                                                                                                                                |
| `--ref`             | The branch or tag whose copy of the workflow runs; the repository's default branch by default.                                                                                              |
| `--input`           | `name=value`, as often as needed. `--ref` and the values can hold `{tag}`, `{version}`, `{commit}`, `{product}`, `{target}`, `{environment}` and `{prerelease}`, filled from `CHARLOTTE_*`. |
| `--repository`      | `owner/name`, for a workflow in another repository.                                                                                                                                         |
| `--run-name-input`  | For a GitHub that doesn't say which run a dispatch started (GitHub Enterprise Server): an input charlotte fills with an id, which the workflow puts in its `run-name`.                      |
| `--timeout-minutes` | How long to wait for the run; 60 by default.                                                                                                                                                |

`@billie-coop/charlotte/github` exports the steps for a script of your own: `githubSettings`, `defaultBranch`, `checkWorkflow`, `dispatchWorkflow` (resolves with the run, `{ runId, url }`), `waitForRun`, and `runWorkflow` for all of them.

### A docs site

A package's docs site can be set up two ways:

- **A deploy target of the package** (`"docs"` next to `"npm"`). The site deploys with each release, from the release tag, so the docs always match the version users install. A docs-only fix on main waits for the next release.
- **A product of its own**, with its own `paths`, tags and changelog, and `"changeFiles": "optional"` so a site change needs no change file. The site releases and deploys on its own, so a docs fix ships without a package release. A `dependsOn` on the package's target keeps it from going live ahead of the package.

A step with `"deploys": "main"` would deploy main's tip instead. For API docs, that publishes docs for code that isn't released yet.

### The rules

- **`deploys: "any-commit"`** deploys whatever is checked out, identified by its commit, and checks nothing beyond `from: "ci"` and the dependencies its environment asks for.
- **`deploys: "release"`** deploys only from a release tag, and only the product's newest; an older one with `--rollback` where `rollback` allows it, recorded as a rollback, with no version bump. Data and state never roll back.
- **`deploys: "main"`** deploys only the newest commit on main.
- **Dependencies** are read from the records on the newest main, in the environment being deployed to, and so is the [deploy order](#deploy-order) releases asked for.
- **Rollbacks** are refused, in an environment with `checkDependencies`, below what something live there needs: another deploy's `dependsOn` with `atLeast` or `match`, or a release's deploy order.
- A deploy that fails records nothing and moves no ref.
- **One deploy at a time** per environment kept in the record file, per repository: charlotte reads the records, then deploys, so two deploys at once can each miss the other. In GitHub Actions, a `concurrency` group on the deploying workflows does it.

### The record of what's live

`.charlotte/deploys/<product>.json`, one file per product, written only by charlotte: for each target, its last successful deploy to each environment with `"record": "file"`. It's written with the file's own indent, or for a new file with that of the product's first JSON version file, so it passes the repo's formatter (tabs under Biome's defaults).

```json
{
	"schemaVersion": 1,
	"product": "web",
	"targets": {
		"site": {
			"production": {
				"version": "2.3.0",
				"tag": "web-v2.3.0",
				"commit": "5114f85…",
				"deployedAt": "2026-12-09T21:40:50.326Z",
				"by": "octocat",
				"run": "https://github.com/…/actions/runs/1",
				"rollback": false
			}
		}
	}
}
```

`by` is `CHARLOTTE_ACTOR`, or the git user when it isn't set; `run` is `CHARLOTTE_RUN_URL`, left out when it isn't set. In GitHub Actions, set them from the run's context (charlotte's actions do):

```yaml
env:
  CHARLOTTE_ACTOR: ${{ github.actor }}
  CHARLOTTE_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
```

The fields map onto a GitHub Deployment or a CDEvent. Git keeps the history. A deploy made outside charlotte makes the record wrong without anyone noticing, so every such deploy goes through charlotte. charlotte does not check its record against the live services.

A release that was already live before charlotte, such as the version on npm when a repo adopts it, gets its record with `charlotte deploy <product> production --target <t> --record-only`, run at its release tag, in an environment with `"recordOnly": true`. The usual checks apply, apart from `from`, since nothing runs. The command is skipped; the record says `"recordOnly": true`, and its `deployedAt` is when it was recorded. Record products in dependency order, so each `dependsOn` finds what it needs live. Notes the changelog holds under an Unreleased heading are moved into change files by hand, once.

### Where the record is written

The deploy runs at a tag, but the record goes on the newest main: charlotte commits only its own product's file on top of main, without touching the checkout, and pushes, trying again when main moves. If the file changed on main since the deploy started, it stops instead of overwriting and prints the record. In CI, `--record-out <file>` writes the record for a job that holds the write token and installs nothing, as with releases.

### Deploy refs

An environment like staging runs whatever was deployed to it last, from main or from a branch. In an environment with `"record": "ref"`, after each successful deploy charlotte points a ref on the remote at the deployed commit, one ref per environment and deploy target, so an app's over-the-air update and its build on a test phone, or a database's migrations and its functions, each keep their own:

```
refs/deploys/<environment>/<product>/<target> → the deployed commit
```

- A forced update of a pointer, not of history: the commit stays on its own branch or on main. A branch deploy points the ref at the branch's commit; the next deploy from main points it back. Last deploy wins, like the environment itself.
- No files, no commits, no extra branch. The ref holds only the commit; who deployed and when stay in the CI run.
- Out of the way: a normal clone or fetch doesn't fetch it, and it isn't in GitHub's branch list. `charlotte status --fetch` fetches `refs/deploys/*` (and the branch) by explicit refspec, then shows each environment and target's commit, a line each, the branches that hold it when it isn't on main, and how far behind main it is:

```
launched
  Web    2.3.0  ⬆️ 2.3.1 patch         1 pending  ◆ staging site: add-search 5114f85, 3 behind main
  App    1.4.0  ⏭️ nothing to release             ● staging ota: main 7c01d2e
                                                  ○ dev adhoc: no deploy yet
```

Without `--fetch`, `status` uses the refs it fetched last time and says how long ago that was; when the fetch fails, it says so and does the same. To look by hand: `git ls-remote origin 'refs/deploys/*'`, or `git fetch origin '+refs/deploys/*:refs/deploys/*'`.

Pushing the ref needs write access to the repository. In CI, `--record-out <file>` writes `{ "ref", "commit" }` instead, for the job that holds the write token (on GitHub Actions, the built-in `GITHUB_TOKEN` with `contents: write` is enough).

## Deploy order

Sometimes one change decides which deploy goes first. Say the `api`'s functions stop sending a field the live `viewer` 1.0.1 requires, and the change also makes the viewer read both shapes. The viewer has to deploy first, then the functions, whatever the config's `dependsOn` says. A version in the config would stay there for good, so the change file says it:

```md
---
api: patch
api/functions after: viewer
---

Invoices no longer carry internal ids.
```

The order is kept in each environment with `checkDependencies` ([Environments](#environments)) that the waiting target deploys a release or main to, against the needed target's record in that same environment.

- **The line** is `<product>[/<target>] after: <product>[/<target>], …`. The waiting product has a bump in the same file, since its release carries the order. Without a target it holds all of its deploys that keep to the order. The product waited for needs a target only when it has more than one such deploy, and that target deploys releases in each environment where the waiting one keeps to the order.
- **`check`** says what the line means now: "api/functions deploys after viewer site newer than 1.0.1 (viewer's next release)". It refuses a line that names no product or target, one that waits for an `adoption: "gradual"` target or one that deploys main's newest commit, a change to the needed product marked `none` in the same branch (a `none` never releases), and waits that go round in a circle, counting the config's `dependsOn` and earlier releases' orders not yet met.
- **`version`** settles the line when the waiting product releases, and writes it to `.charlotte/requires/<product>.json`. If the product waited for has change files with a bump pending, the change is in its next release: `"newerThan": "1.0.1"`. If not, it's out already: `"atLeast": "1.0.1"`. A product with `changeFiles: "optional"` always counts as pending. Either release can be cut first.
- **`deploy`** refuses the waiting target until that release is live: "needs viewer site newer than 1.0.1 live in production first (api 1.0.2, drop-ids.md); 1.0.1 is live: deploy viewer first". The order holds for every later release of the waiting product too. Rolling the viewer back below it is refused while a release that needs it is live; rolling the api back below that release lifts it.
- **`dash`** shows, on each target, what a deploy of the newest release still waits for in each environment.

```json
{
	"schemaVersion": 1,
	"product": "api",
	"requires": [
		{
			"from": "1.0.2",
			"target": "functions",
			"change": "drop-ids.md",
			"needs": { "product": "viewer", "target": "site", "newerThan": "1.0.1" }
		}
	]
}
```

`from` is the release that first carried it; `target` is left out when every deploy waits. Like the deploy records, only charlotte writes it.

A chain works the same way: `viewer after: api/migrations` and `api/functions after: viewer`, in one change, deploy the migrations, then the viewer, then the functions.

Apps people update at their own pace can't be waited for: the backend has to keep working with the versions still in use (expand, then contract). An app waiting for the backend, `app/ota after: api/functions`, is fine.

## Ports and adapters

The core (change files, versions, the rules, changelogs, self-checks) does no IO. Everything outside goes through a port, and each port has adapters:

| Port       | Does                                                                                           | Adapters                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `Repo`     | Changed files, tags, commit, atomic push, a one-file commit on another branch, the deploy refs | `git`                                                                                  |
| `Commands` | Runs a bump condition's script and collects its output                                         | `process`                                                                              |
| `Forge`    | Publishes a release; makes a commit's URL, without a request                                   | `config`: runs the `release` command; commit URLs from `commitUrl` or the remote's URL |
| `Deployer` | Runs one deploy and waits                                                                      | `command`: runs any program, live                                                      |

Files go through Effect's `FileSystem`. Nothing in the core knows GitHub or npm: the building blocks for those (`@billie-coop/charlotte/github`, `charlotte-github`) are for the commands a config names.

## Recipe: Expo over-the-air updates

An over-the-air update ships an Expo app's JavaScript to the store builds people already have. charlotte knows nothing about that; its [building blocks](#bump-conditions) cover it:

- A **patch** goes over the air, so it's only safe while the native side is the same as at the last release. An `outputChanged` condition on the native fingerprint asks for a minor when it changed.
- A store build takes updates for its `runtimeVersion`. A derived field makes it `{major}.{minor}.0`, so every patch of 1.38 runs on the 1.38 builds and a minor starts a new runtime.
- Store build numbers move with every release, as derived fields.
- The update must only go out once the store build for that minor is live: the `ota` target depends on the `stores` target at the same `{major}.{minor}`.

With `staging` and `production` declared as in [Environments](#environments):

```json
"app": {
  "paths": ["apps/app/**"],
  "versionFiles": [
    { "file": "apps/app/package.json", "format": "json" },
    { "file": "apps/app/app.json", "format": "expo-app" },
    {
      "file": "apps/app/app.json",
      "format": "json",
      "key": "expo.runtimeVersion",
      "value": "{major}.{minor}.0"
    },
    {
      "file": "apps/app/app.json",
      "format": "json",
      "key": "expo.ios.buildNumber",
      "value": "{sdk}{major:3}{minor:2}{patch:2}",
      "inputs": { "sdk": { "file": "apps/app/package.json", "key": "dependencies.expo", "part": "major" } },
      "increasing": true
    },
    {
      "file": "apps/app/app.json",
      "format": "json",
      "key": "expo.android.versionCode",
      "value": "{sdk}{major:3}{minor:2}{patch:2}",
      "inputs": { "sdk": { "file": "apps/app/package.json", "key": "dependencies.expo", "part": "major" } },
      "increasing": true
    }
  ],
  "changelog": "apps/app/CHANGELOG.md",
  "bumpConditions": [
    {
      "name": "native",
      "bump": "minor",
      "outputChanged": ["node", "tools/expo-fingerprint.mjs", "apps/app"]
    }
  ],
  "deploy": {
    "ota": {
      "staging": { "adapter": "command", "command": ["yarn", "workspace", "app", "update:staging"] },
      "production": {
        "adapter": "command",
        "command": ["yarn", "workspace", "app", "update:production"],
        "from": "ci"
      },
      "dependsOn": [{ "target": "stores", "match": "{major}.{minor}" }]
    },
    "stores": {
      "production": {
        "adapter": "command",
        "command": ["yarn", "workspace", "app", "store:submit"],
        "from": "anywhere",
        "rollback": "refuse"
      }
    }
  }
}
```

The `{sdk}` input is the Expo SDK's major, so 1.38.7 on SDK 58 is build `580013807`.

`tools/expo-fingerprint.mjs`, a few lines over `@expo/fingerprint`, prints the whole hash and then one line per source, so a refused patch shows which sources changed:

```js
import { createFingerprintAsync } from "@expo/fingerprint";

const fingerprint = await createFingerprintAsync(process.argv[2]);
const sources = fingerprint.sources
	.map((s) => ({
		id: s.type === "contents" ? s.id : (s.filePath ?? s.name),
		hash: s.hash ?? "",
	}))
	.sort((a, b) => a.id.localeCompare(b.id));
console.log(
	[
		`${fingerprint.hash}  (whole app)`,
		...sources.map((s) => `${s.hash}  ${s.id}`),
	].join("\n"),
);
```

Tell `@expo/fingerprint` (in the app's `fingerprint.config.js`) to skip the version fields, or every bump looks native: `ExpoConfigVersions`, `ExpoConfigRuntimeVersionIfString` and `PackageJsonScriptsAll` in `sourceSkips`. The first release stores the fingerprint, so until then a patch is refused.

In CI, publish the update when the release plan's `bump` is `patch`, with `charlotte deploy app production --target ota`. A minor or major goes out as a store build first.

## Recipe: pre-releases through a store

Store versions are numbers: the App Store's version and build, Play's `versionCode`. A store app with [pre-releases](#pre-releases) keeps its full version in a plain file and derives the store's fields from it:

```json
"versionFiles": [
  { "file": "apps/app/package.json", "format": "json" },
  { "file": "apps/app/app.json", "format": "json", "key": "expo.version", "value": "{major}.{minor}.{patch}" },
  {
    "file": "apps/app/app.json",
    "format": "json",
    "key": "expo.android.versionCode",
    "value": "{major:2}{minor:2}{patch:2}{preStage:1}{preNumber:2}",
    "increasing": true
  }
],
"prerelease": { "stages": ["alpha", "beta", "rc"], "stage": "beta" }
```

- With stages `alpha`, `beta`, `rc`: `0.2.0-alpha.5` is build `200105`, `0.2.0-beta.0` is `200200`, `0.2.0-rc.2` is `200302` and `0.2.0` is `200400`. Each is bigger than the last, which `increasing` checks.
- `{preNumber:2}` allows 100 pre-releases of a stage; the 101st is refused as too wide for its slot.
- Nine digits stay under Play's largest `versionCode`, 2,100,000,000.
- The store shows `0.2.0` for every build of the cycle. The pre-release goes to testers through the deploy: its command reads `CHARLOTTE_PRERELEASE` and uploads to TestFlight or a Play testing track instead of releasing.
- An app already in a store with another build number scheme can't move to this one if its numbers would go down: `increasing` refuses the release.

## In CI

Run `charlotte check` on every pull request. For a release, one way to keep the write token away from installed dependencies:

1. A job with a read-only token runs your checks, then `charlotte version <product> --plan plan.json` and `charlotte commit --plan plan.json`, and hands the commits over as a git bundle (`git bundle create release.bundle HEAD refs/tags/<tag> ^<base>`).
2. A job that installs nothing holds the write token: it fetches the bundle, checks that only the product's release files changed, and pushes with `git push --atomic origin <head>:refs/heads/main refs/tags/<tag>`. The push is refused if `main` moved since the checks.

Where that separation doesn't matter to you, `charlotte push` and `charlotte release` do the second job's work in one install.

### GitHub Actions

charlotte has two composite actions for GitHub, used from charlotte's repository at a release tag. Each runs the charlotte your repository installs, so the CLI is the version your config was written for. The workflow checks out the full history (`fetch-depth: 0`), sets up its tools and installs its dependencies first.

The pull request check:

```yaml
on: pull_request
jobs:
  change-files:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with: { fetch-depth: 0 }
      - uses: jdx/mise-action@v5
      - run: bun install --frozen-lockfile
      - uses: billie-coop/charlotte/packages/charlotte/src/github/check@v0.2.0
```

The release, run by hand from main, a dry run first:

```yaml
on:
  workflow_dispatch:
    inputs:
      dry-run: { type: boolean, default: true }
      major: { type: boolean, default: false }
jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write # the release commit, its tag and the deploy records
      id-token: write # npm trusted publishing
      actions: write # a GitHub workflow deploy
    steps:
      - uses: actions/checkout@v6
        with: { fetch-depth: 0 }
      - uses: jdx/mise-action@v5
      - run: bun install --frozen-lockfile
      - uses: billie-coop/charlotte/packages/charlotte/src/github/release@v0.2.0
        with:
          product: calendar-kit
          environment: production
          targets: npm docs
          dry-run: ${{ inputs.dry-run }}
          major: ${{ inputs.major }}
```

The release action verifies (`verify`, `bun run verify` by default), cuts the release (`charlotte version` and `commit`), pushes it, publishes the GitHub release and deploys it to each of `targets` in order, in its `environment`. A dry run cuts the release on the runner only (with `--test-patch`, so it runs with no change file pending, to try a change to the release setup alone) and runs `charlotte release` and each deploy with `--dry-run`; it pushes and publishes nothing. `verify` and `check` run with `bash -c`, so either can chain commands: `bun run build && bun test`. Its other inputs: `branch` (`main`), `check` (a command run on the release commit), `release` (`true`), `charlotte` (how to run it; `npx --no-install charlotte`) and `token`. It sets `CHARLOTTE_ACTOR` and `CHARLOTTE_RUN_URL` for the deploy records, and outputs the release's `tag` and `version`. The check action takes `base`, the pull request's base branch by default, and `charlotte`.

## Development

The code is at [github.com/billie-coop/charlotte](https://github.com/billie-coop/charlotte). From its root:

```sh
bun install
bun run verify   # lint, format, typecheck, test and build
bun run sync     # workspace dependencies and tsconfig references follow the imports
bun run dev      # the docs site, with hot reload
```

`mise.toml` pins Node and Bun: run Bun through mise (`mise activate` in your shell, or `mise x -- bun …`). A global Bun can be another version; Bun 1.2.5 fails with a `TextDecoder` error.

charlotte releases itself to npm. npm reviews a brand-new package's first publish and shows a `0.0.0-stage` placeholder until it approves.

Tests run the core as plain functions and the commands against throwaway git repositories.

The docs site in `apps/website` renders this README, a page per section.
