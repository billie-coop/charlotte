/**
 * The forge, from the config: `charlotte release` runs the configured release
 * command, and commit links come from the remote's URL or a `commitUrl`
 * template. Nothing here knows a particular forge.
 */
import { Effect, FileSystem, Layer, Path } from 'effect';
import { ForgeError } from '../errors';
import { Deployer } from '../ports/Deployer';
import { Forge } from '../ports/Forge';
import { Repo } from '../ports/Repo';

/**
 * `https://<host>/<path>` from a remote's URL in any of git's forms:
 * `git@host:owner/repo.git`, `ssh://git@host/group/sub/repo`, `https://host/owner/repo.git`.
 */
export const remoteWebUrl = (remoteUrl: string): string | undefined => {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^:]+?)(?:\.git)?\/?$/.exec(
    remoteUrl.trim(),
  );
  const [, host, path] = match ?? [];
  return host && path?.includes('/') && !path.startsWith('/')
    ? `https://${host}/${path}`
    : undefined;
};

export interface ForgeOptions {
  /** The remote commit links are made from. */
  readonly remote?: string | undefined;
  /** A commit's page, with `{commit}` for its hash; `<remote's web URL>/commit/{commit}` when left out. */
  readonly commitUrl?: string | undefined;
  /** Publishes a release; nothing is published when left out. */
  readonly releaseCommand?: readonly string[] | undefined;
}

export const forgeLayer = (
  options: ForgeOptions = {},
): Layer.Layer<Forge, never, Repo | Deployer | FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Forge,
    Effect.gen(function* () {
      const repo = yield* Repo;
      const deployer = yield* Deployer;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // Read on first use, then kept.
      const template = yield* (
        options.commitUrl !== undefined
          ? Effect.succeed<string | undefined>(options.commitUrl)
          : repo.remoteUrl(options.remote ?? 'origin').pipe(
              Effect.map((url) => {
                const web = url === undefined ? undefined : remoteWebUrl(url);
                return web === undefined ? undefined : `${web}/commit/{commit}`;
              }),
              Effect.orElseSucceed(() => undefined),
            )
      ).pipe(Effect.cached);
      return Forge.of({
        createRelease: ({ tag, title, notes, prerelease, product, version, dryRun }) =>
          Effect.gen(function* () {
            const command = options.releaseCommand;
            if (command === undefined) return false;
            const fail = (message: string) =>
              new ForgeError({ message: `release ${tag}: ${message}` });
            yield* Effect.scoped(
              Effect.gen(function* () {
                const dir = yield* fs
                  .makeTempDirectoryScoped({ prefix: 'charlotte-release-' })
                  .pipe(Effect.mapError((e) => fail(e.message)));
                const notesFile = path.join(dir, 'notes.md');
                yield* fs
                  .writeFileString(notesFile, `${notes}\n`)
                  .pipe(Effect.mapError((e) => fail(e.message)));
                yield* deployer
                  .run({
                    product,
                    command,
                    env: {
                      CHARLOTTE_PRODUCT: product,
                      CHARLOTTE_TAG: tag,
                      CHARLOTTE_VERSION: version,
                      CHARLOTTE_PRERELEASE: prerelease,
                      CHARLOTTE_TITLE: title,
                      CHARLOTTE_NOTES_FILE: notesFile,
                      CHARLOTTE_DRY_RUN: dryRun ? '1' : '',
                    },
                  })
                  .pipe(Effect.mapError((e) => fail(e.message)));
              }),
            );
            return true;
          }),
        commitUrl: (commit) =>
          Effect.map(template, (t) =>
            t === undefined ? undefined : t.replaceAll('{commit}', commit),
          ),
      });
    }),
  );
