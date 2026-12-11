import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    projects: ['packages/charlotte', 'apps/website'],
  },
  fmt: {
    singleQuote: true,
    printWidth: 100,
  },
});
