import { Effect, Layer } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { DeployFailed } from '../errors';
import { Deployer } from '../ports/Deployer';
import { Repo } from '../ports/Repo';

/**
 * The `command` adapter: runs the deploy's command from the repository root
 * with the terminal's stdin, stdout and stderr, so its output streams live and
 * a command that asks a question can be answered.
 */
export const commandDeployerLayer: Layer.Layer<
  Deployer,
  never,
  Repo | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  Deployer,
  Effect.gen(function* () {
    const repo = yield* Repo;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Deployer.of({
      run: ({ product, command, env }) =>
        Effect.gen(function* () {
          const fail = (message: string) => new DeployFailed({ product, message });
          const cwd = yield* repo.root.pipe(Effect.mapError((e) => fail(e.message)));
          const [program = '', ...args] = command;
          const exitCode = yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(
                ChildProcess.make(program, args, {
                  cwd,
                  env,
                  extendEnv: true,
                  stdin: 'inherit',
                  stdout: 'inherit',
                  stderr: 'inherit',
                }),
              );
              return yield* handle.exitCode;
            }),
          ).pipe(Effect.mapError((e) => fail(`could not run ${program}: ${e.message}`)));
          if (Number(exitCode) !== 0)
            return yield* fail(`${command.join(' ')} exited ${Number(exitCode)}`);
        }),
    });
  }),
);
