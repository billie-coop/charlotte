import { Context, type Effect } from 'effect';
import type { ForgeError } from '../errors';

/** The forge port: where releases are published for people to read, and what commits link to. */
export class Forge extends Context.Service<
  Forge,
  {
    /** Publishes a release; `false` when nothing is set up to publish one. */
    readonly createRelease: (options: {
      readonly product: string;
      readonly tag: string;
      readonly version: string;
      readonly title: string;
      readonly notes: string;
      /** The version's pre-release part (`rc.2`): published as a pre-release. Empty for a full release. */
      readonly prerelease: string;
      /** Runs the release command with `CHARLOTTE_DRY_RUN=1`: it checks and publishes nothing. */
      readonly dryRun?: boolean | undefined;
    }) => Effect.Effect<boolean, ForgeError>;
    /** A commit's page, made without a request; `undefined` when there's no way to make one. */
    readonly commitUrl: (commit: string) => Effect.Effect<string | undefined>;
  }
>()('@billie-coop/charlotte/Forge') {}
