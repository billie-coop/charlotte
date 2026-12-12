import { Effect, Layer } from 'effect';
import { Forge } from '../ports/Forge';

/** The `none` forge adapter, built in: publishes nothing and links nothing. */
export const noForgeLayer: Layer.Layer<Forge> = Layer.succeed(
  Forge,
  Forge.of({ createRelease: () => Effect.undefined, commitUrl: () => Effect.undefined }),
);
