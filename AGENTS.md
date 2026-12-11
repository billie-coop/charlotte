# charlotte

Versions, tags and changelogs per product in a monorepo, from change files, and the deploys that ship them, published as `@billie-coop/charlotte`. This repo follows the [Billie Co-op open-source stack](https://github.com/billie-coop/oss).

## Layout

- `packages/charlotte`: the published package. Source in `src/`, tests in `test/`, the CLI in `src/cli.ts`. The core (`src/core`) does no IO; everything outside goes through the ports in `src/ports`, with adapters in `src/adapters`.
- `packages/charlotte/README.md` is the docs: the npm README and, a page per h2, the docs site. Change the docs there.
- `apps/website`: the docs site (Vite, React, Tailwind), deployed to GitHub Pages by `docs.yml`. Its overview (`src/components/Overview.tsx`) is written by hand.

## Commands

mise pins Node and Bun (`mise.toml`); Bun installs and runs scripts.

```bash
bun install
bun run verify      # check, typecheck, test and build: what CI runs
bun run check       # vp check: Oxlint and Oxfmt (check:fix to fix)
bun run typecheck   # tsc -b, TypeScript 7 patched by effect-tsgo for Effect diagnostics
bun run test        # vp test (Vitest, on Node)
bun run build       # vp pack: dist/index.js, dist/cli.js and types; the docs site
bun run dev         # the docs site on localhost:5420
```

Try the CLI on any repository with a `.charlotte/config.json`: `node packages/charlotte/dist/cli.js status`, run from that repository.

## Conventions

- Use Effect's own modules (Schema, FileSystem, Config, the `effect/cli` commands) over hand-written versions.
- Tests are offline: the commands run against throwaway git repositories in a temp folder. Import from `vite-plus/test`, not `vitest`.
- `bunfig.toml` pins exact versions and only installs releases at least 14 days old. Effect (pinned at 4.1.6, like every Billie Co-op repo) is excepted, with the undici and ws versions it needs.
- No secrets or real credentials in fixtures; use `example.com`.
- The repo will be public: commits and PRs carry no internal names or links.
- Releases run from `.github/workflows/release.yml` by hand.
