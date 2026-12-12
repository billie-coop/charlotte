/**
 * `@billie-coop/charlotte/npm`: building blocks for publishing a package to
 * npm, for a deploy script to import, and the `charlotte-npm publish` command
 * that runs them in order. Each returns a promise and rejects with an `Error`
 * that says what's wrong.
 */
import type { CommandLine } from '../kit/kit';
import { runBlock } from '../kit/kit';
import * as blocks from './blocks';

export type { CommandLine } from '../kit/kit';
export type { PublishPackageOptions } from './blocks';
export { distTag } from './blocks';

/** The package's name and version, from `<dir>/package.json`. */
export const readPackage = (dir: string) => runBlock(blocks.readPackage(dir));

/** Rejects unless `<dir>/package.json` holds `version`. */
export const checkVersion = (options: { readonly dir: string; readonly version: string }) =>
  runBlock(blocks.checkVersion(options));

/** Rejects when `name@version` is already on npm. */
export const checkUnpublished = (options: { readonly name: string; readonly version: string }) =>
  runBlock(blocks.checkUnpublished(options));

/** Packs without devDependencies, with npm or Bun (which writes out `catalog:` and `workspace:` versions); resolves with the tarball's path. */
export const pack = (options: {
  readonly dir: string;
  readonly destination: string;
  readonly tool?: 'npm' | 'bun' | undefined;
}) => runBlock(blocks.pack(options));

/** Rejects a `workspace:` or `catalog:` version left in the packed package.json. */
export const checkPackedVersions = (tarball: string) =>
  runBlock(blocks.checkPackedVersions(tarball));

/**
 * Installs the tarball in an empty project in `dir`, imports and requires it,
 * checking each of `exports` is there both ways, and runs `smoke` there.
 */
export const tryTarball = (options: {
  readonly tarball: string;
  readonly name: string;
  readonly dir: string;
  readonly imports?: readonly ('esm' | 'cjs')[] | undefined;
  readonly exports?: readonly string[] | undefined;
  readonly smoke?: CommandLine | undefined;
}) => runBlock(blocks.tryTarball(options));

/** `npm publish` of a tarball: `--dry-run` on a dry run, else `--provenance` when asked. */
export const publish = (options: Parameters<typeof blocks.publish>[0]) =>
  runBlock(blocks.publish(options));

/** Checks, builds, packs, tries and publishes, as `charlotte-npm publish` does. */
export const publishPackage = (options: blocks.PublishPackageOptions) =>
  runBlock(blocks.publishPackage(options));
