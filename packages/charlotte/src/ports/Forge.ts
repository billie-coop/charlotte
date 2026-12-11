import { Context, type Effect } from 'effect';
import type { ForgeError } from '../errors';

/** The forge port: where releases are published for people to read (GitHub, GitLab, Codeberg…). */
export class Forge extends Context.Service<
  Forge,
  {
    /** Returns the release's URL, or `undefined` when the adapter publishes nothing. */
    readonly createRelease: (options: {
      readonly tag: string;
      readonly title: string;
      readonly notes: string;
      /** A pre-release version: published as one, never marked the latest release. */
      readonly prerelease: boolean;
    }) => Effect.Effect<string | undefined, ForgeError>;
    /** A commit's page on the forge, made without a request; `undefined` when the adapter can't make one. */
    readonly commitUrl: (commit: string) => Effect.Effect<string | undefined>;
  }
>()('@billie-coop/charlotte/Forge') {}
