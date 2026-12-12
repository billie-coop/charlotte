import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The command tests run git in throwaway repositories.
    testTimeout: 20_000,
  },
  pack: {
    entry: {
      index: 'src/index.ts',
      cli: 'src/cli.ts',
      github: 'src/github/index.ts',
      'github-cli': 'src/github/cli.ts',
      npm: 'src/npm/index.ts',
      'npm-cli': 'src/npm/cli.ts',
    },
    format: ['esm'],
    platform: 'node',
    dts: true,
    fixedExtension: false,
    clean: true,
    sourcemap: true,
  },
});
