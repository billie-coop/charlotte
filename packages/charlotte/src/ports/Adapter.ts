/**
 * What an adapter module exports. charlotte's own adapters are entry points of
 * this package (`@billie-coop/charlotte/github`); anyone else's is a package
 * the repository installs. The core never imports one: a config names it, and
 * only then is it loaded (`adapters/load.ts`).
 */
import { Context, type Effect, type Layer } from 'effect';
import type { ConfigError } from '../errors';
import type { Forge } from './Forge';
import type { Repo } from './Repo';

/** Who ran a CI job and the run's page, read from the CI's environment. */
export interface CiContext {
  readonly actor?: string | undefined;
  readonly runUrl?: string | undefined;
}

/** A forge: where releases are published, and what commits link to. */
export interface ForgeAdapter {
  /** The Forge port; commit links come from `remote`'s URL. */
  readonly layer: (options: { readonly remote: string }) => Layer.Layer<Forge, never, Repo>;
  /** The CI run that is deploying, for the deploy record; left out when the forge has no CI. */
  readonly ciContext?: (env: Readonly<Record<string, string | undefined>>) => CiContext;
}

/** An adapter module's exports: each part it provides. */
export interface AdapterModule {
  readonly forge?: ForgeAdapter;
}

/** The adapter-loading port: an adapter module by the name a config gives it. */
export class Adapters extends Context.Service<
  Adapters,
  {
    /**
     * `github`: charlotte's own entry point of that name. A module specifier
     * (`@acme/charlotte-fly`, `./tools/adapter.js`): resolved from the repository root.
     */
    readonly load: (name: string) => Effect.Effect<AdapterModule, ConfigError>;
  }
>()('@billie-coop/charlotte/Adapters') {}
