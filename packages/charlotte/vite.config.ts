import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The command tests run git in throwaway repositories.
    testTimeout: 20_000,
  },
  pack: {
    entry: ['src/index.ts', 'src/cli.ts'],
    format: ['esm'],
    platform: 'node',
    dts: true,
    fixedExtension: false,
    clean: true,
    sourcemap: true,
  },
});
