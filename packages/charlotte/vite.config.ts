import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The command tests run git in throwaway repositories.
    testTimeout: 20_000,
  },
  pack: {
    // Each adapter is its own entry point, which the core only imports lazily, when a config names it.
    entry: { index: 'src/index.ts', cli: 'src/cli.ts', github: 'src/github/index.ts' },
    format: ['esm'],
    platform: 'node',
    dts: true,
    fixedExtension: false,
    clean: true,
    sourcemap: true,
  },
});
