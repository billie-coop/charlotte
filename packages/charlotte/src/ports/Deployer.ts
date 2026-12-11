import { Context, type Effect } from 'effect';
import type { DeployFailed } from '../errors';

/**
 * The deployer port: runs one deploy and waits for it. Deploys are all
 * different (a Worker, a database migration, a store upload), so to charlotte
 * each is a step that succeeds or fails.
 */
export class Deployer extends Context.Service<
  Deployer,
  {
    readonly run: (options: {
      readonly product: string;
      readonly command: readonly string[];
      /** Added to the inherited environment. */
      readonly env: Record<string, string>;
    }) => Effect.Effect<void, DeployFailed>;
  }
>()('@billie-coop/charlotte/Deployer') {}
