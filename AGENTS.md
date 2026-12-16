# charlotte

Versions, tags and changelogs per product in a monorepo, from change files, and the deploys that ship them, published as `@billie-coop/charlotte`. This repo follows the [Billie Co-op open-source stack](https://github.com/billie-coop/oss).

## Layout

- `packages/charlotte`: the published package. Source in `src/`, tests in `test/`, the CLI in `src/cli.ts`. The core (`src/core`) does no IO; everything outside goes through the ports in `src/ports`, with adapters in `src/adapters`.
- Building blocks tied to one service (`src/npm`, `src/github`) are entry points of their own (`@billie-coop/charlotte/npm`, `…/github`), with a command each (`charlotte-npm`, `charlotte-github`) that a config's deploy or release command runs. The core never imports them; `test/modules.test.ts` enforces it. Composite actions for GitHub are in `src/github/release` and `src/github/check`.
- `packages/charlotte/README.md` is the docs: the npm README and, a page per h2, the docs site. Change the docs there.
- `apps/website`: the docs site (Vite, React, Tailwind), deployed to GitHub Pages by `docs.yml`. Its overview (`src/components/Overview.tsx`) is written by hand.
- `.charlotte/`: charlotte's own release config, change files and deploy records. charlotte releases itself.

## Commands

mise pins Node and Bun (`mise.toml`); Bun installs and runs scripts. Run Bun through mise (mise activated, or `mise x -- bun …`): a global Bun can be the wrong version, and Bun 1.2.5 fails with a `TextDecoder` error.

```bash
bun install
bun run verify      # check, sync:check, typecheck, test and build: what CI runs
bun run check       # vp check: Oxlint and Oxfmt (check:fix to fix)
bun run sync        # serenity-now: workspace dependencies and tsconfig references follow the imports (sync:check to check)
bun run typecheck   # tsc -b, TypeScript 7 patched by effect-tsgo for Effect diagnostics
bun run test        # vp test (Vitest, on Node)
bun run build       # vp pack: dist/index.js, dist/cli.js and types; the docs site
bun run dev         # the docs site on localhost:5420
```

Try the CLI on any repository with a `.charlotte/config.json`: `node packages/charlotte/dist/cli.js status`, run from that repository.

## Conventions

- Use Effect's own modules (Schema, FileSystem, Config, the `effect/cli` commands) over hand-written versions.
- serenity-now (`serenity-now.config.jsonc`) owns each workspace's workspace dependencies, its tsconfig `paths` and `references`, and the root `tsconfig.json`'s project list. After changing imports between workspaces, or adding one, run `bun run sync` and commit what it changes rather than editing those by hand.
- Tests are offline: the commands run against throwaway git repositories in a temp folder. Import from `vite-plus/test`, not `vitest`.
- `bunfig.toml` pins exact versions and only installs releases at least 14 days old. Effect (pinned at 4.1.6, like every Billie Co-op repo) is excepted, with the undici and ws versions it needs.
- No secrets or real credentials in fixtures; use `example.com`.
- The repo will be public: commits and PRs carry no internal names or links.

## Releasing

charlotte releases itself, run from this repo's source (`bun run charlotte`). This repo sets the pattern for the other Billie Co-op open-source repos: once charlotte is on npm they adopt it in place of the shared release workflow in [oss](https://github.com/billie-coop/oss).

- A pull request that changes `packages/charlotte` adds a change file: `bun run charlotte add charlotte:patch --note "…"` (`minor`, `major`, or `none` for a change users won't notice). The note is what users read in the changelog. CI's Change files check fails without one.
- No version-bump pull request: run the Release workflow (`release.yml`) by hand from `main`, once as a dry run (the default), then with dry run unticked. It uses charlotte's own release action (`packages/charlotte/src/github/release`) from the checkout, the one the other repos use at a tag: `verify`, then `charlotte version` (package version, `CHANGELOG.md`, change files used up), `charlotte commit` and `charlotte push` (the release commit and its `v<version>` tag on main), `charlotte release` (the GitHub release), and deploys the release to its two targets. CI's Change files job uses the check action (`src/github/check`) the same way.
- Targets, in `.charlotte/config.json`: `npm` (`charlotte-npm publish`, run from source: packs, tries the tarball, publishes with trusted publishing and provenance; pre-releases to `next`) and `docs` (`charlotte-github run-workflow`: runs `docs.yml` at the tag and waits). The docs deploy with each release, so they match what's on npm. charlotte records each deploy in `.charlotte/deploys/charlotte.json` on main; deploy only through `charlotte deploy`, or the record goes stale.
- npm reviews a brand-new package's first publish and shows a `0.0.0-stage` placeholder until it approves.
- `bun run charlotte status` shows the version, the next release and the pending change files.
