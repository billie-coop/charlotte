/**
 * Loads adapter modules, only when a config names them. charlotte's own load
 * lazily from this package; a repository's own, or a package it installs,
 * resolve from the repository root.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Effect, Layer } from 'effect';
import { ConfigError } from '../errors';
import { type AdapterModule, Adapters } from '../ports/Adapter';
import { Repo } from '../ports/Repo';

/** charlotte's own adapters by short name: each its own entry point, imported only here and only on use. */
const OWN: Readonly<Record<string, () => Promise<AdapterModule>>> = {
  github: () => import('../github/index'),
};

/** A module specifier, as opposed to a short name: a scope, a path, or a package subpath. */
export const isSpecifier = (name: string): boolean =>
  name.startsWith('@') || name.startsWith('.') || name.includes('/');

export const adaptersLayer: Layer.Layer<Adapters, never, Repo> = Layer.effect(
  Adapters,
  Effect.gen(function* () {
    const repo = yield* Repo;
    return Adapters.of({
      load: (name) =>
        Effect.gen(function* () {
          const own = OWN[name];
          if (own === undefined && !isSpecifier(name))
            return yield* new ConfigError({
              message: `adapter "${name}" is not one of charlotte's (${Object.keys(OWN).join(', ')}); another package's is named by its module specifier`,
            });
          const root = own ? '' : yield* repo.root.pipe(Effect.orElseSucceed(() => process.cwd()));
          return yield* Effect.tryPromise({
            try: (): Promise<AdapterModule> =>
              own
                ? own()
                : import(
                    pathToFileURL(createRequire(join(root, 'package.json')).resolve(name)).href
                  ),
            catch: (e) =>
              new ConfigError({
                message: `adapter "${name}" didn't load: ${e instanceof Error ? e.message : String(e)}`,
              }),
          });
        }),
    });
  }),
);
