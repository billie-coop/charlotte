import { Effect, Layer } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { CommandError } from '../errors';
import { Commands } from '../ports/Commands';
import { Repo } from '../ports/Repo';
import { run } from './run';

/** The `Commands` port as child processes, run from the repository root. */
export const processCommandsLayer: Layer.Layer<
  Commands,
  never,
  Repo | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Commands,
  Effect.gen(function* () {
    const repo = yield* Repo;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Commands.of({
      run: ({ command, env }) =>
        Effect.gen(function* () {
          const cwd = yield* repo.root.pipe(
            Effect.mapError((e) => new CommandError({ message: e.message })),
          );
          const [program = '', ...args] = command;
          return yield* run({ command: program, args, cwd, env }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError(
              (e) => new CommandError({ message: `could not run ${program}: ${e.message}` }),
            ),
          );
        }),
    });
  }),
);
