# website

The docs site for charlotte: an overview and the docs pages. Vite, React and Tailwind, deployed to GitHub Pages by `.github/workflows/docs.yml`.

```sh
bun run dev                     # from the repo root: the dev server on :5420
bun run --filter website build  # static site in apps/website/dist
```

- The docs pages are charlotte's README (`packages/charlotte/README.md`), rendered as it is: a page per h2, with the text above the first h2 as the introduction. Edit the README, not the site. Its `#anchor` links are pointed at the page that holds the heading, and sections link as `#<page>/<section>`, so links work on GitHub Pages without a server fallback.
- The overview (`src/components/Overview.tsx`) is written by hand. Its examples are made up (a Shop with web, mobile and database products), in the shape of charlotte's real output; keep them in step when the output changes.
- `src/markdown.test.ts` fails when a README link points at no section.
- The theme follows the other Billie Co-op sites: dark by default, with the Light/Dark choice kept in `billie-coop-theme` localStorage.
