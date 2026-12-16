# charlotte

Versions, tags and changelogs per product in a monorepo, from change files, and the deploys that ship them. A command line and TypeScript library, built on [Effect](https://effect.website).

We use it ourselves, and it works for us. If it's useful to you, use it, or base your own tooling on it.

Docs: [billie-coop.github.io/charlotte](https://billie-coop.github.io/charlotte/). The same docs are in [`packages/charlotte/README.md`](./packages/charlotte/README.md), which is also the README on npm.

## Layout

- `packages/charlotte`: the published `@billie-coop/charlotte` package.
- `apps/website`: the docs site, deployed to GitHub Pages.
- `.charlotte/`: charlotte releases itself. Pull requests carry change files, and the Release workflow runs charlotte to cut the version, publish to npm and deploy the docs.

## Development

[mise](https://mise.jdx.dev) installs the Node and Bun versions pinned in `mise.toml`.

```sh
mise install
bun install
bun run verify   # lint, format, typecheck, test and build: what CI runs
bun run sync     # workspace dependencies and tsconfig references follow the imports
bun run dev      # the docs site on localhost:5420
```

The tests are offline: they run git in throwaway repositories.

## License

[MIT](./LICENSE)
