/**
 * What charlotte's building blocks (`@billie-coop/charlotte/npm`, `…/github`)
 * share: running programs, and turning an Effect into the plain promise a
 * script awaits.
 */
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Cause, Effect, Exit, Schema } from 'effect';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';
import { run } from '../adapters/run';

/** A building block that couldn't do its job; the message says why. */
export class StepFailed extends Schema.TaggedError<StepFailed>()('StepFailed', {
  message: Schema.String,
}) {}

export const fail = (message: string): StepFailed => new StepFailed({ message });

export interface RunOptions {
  /** Where it runs; the current directory when left out. */
  readonly cwd?: string | undefined;
  /** Added to the inherited environment. */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** A command as given in a config or on a command line: argv, or a string the shell runs. */
export type CommandLine = string | readonly string[];

const argv = (command: CommandLine): readonly [string, readonly string[], boolean] =>
  typeof command === 'string' ? [command, [], true] : [command[0] ?? '', command.slice(1), false];

const show = (command: CommandLine) => (typeof command === 'string' ? command : command.join(' '));

/** Runs with the terminal's output; a non-zero exit fails. */
export const exec = (command: CommandLine, options: RunOptions = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [program, args, shell] = argv(command);
    const exitCode = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(program, args, {
            cwd: options.cwd ?? process.cwd(),
            env: { ...options.env },
            extendEnv: true,
            shell,
            stdin: 'inherit',
            stdout: 'inherit',
            stderr: 'inherit',
          }),
        );
        return yield* handle.exitCode;
      }),
    ).pipe(Effect.mapError((e) => fail(`${show(command)}: ${e.message}`)));
    if (Number(exitCode) !== 0) return yield* fail(`${show(command)} exited ${Number(exitCode)}`);
  });

/** Runs and collects the output; a non-zero exit is a result. */
export const capture = (command: readonly string[], options: RunOptions = {}) =>
  run({
    command: command[0] ?? '',
    args: command.slice(1),
    cwd: options.cwd ?? process.cwd(),
    env: { ...options.env },
  }).pipe(Effect.mapError((e) => fail(`${command.join(' ')}: ${e.message}`)));

/** Runs a building block for a script: resolves with its value, or rejects with an `Error` saying why. */
export const runBlock = async <A>(
  effect: Effect.Effect<A, StepFailed, NodeServices.NodeServices>,
): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(NodeServices.layer)));
  if (Exit.isSuccess(exit)) return exit.value;
  const error = Cause.squash(exit.cause);
  throw new Error(error instanceof Error ? error.message : String(error));
};

/** For a command: prints a failure's message, not a stack, and exits 1. */
export const reportFailure = <R>(program: Effect.Effect<void, StepFailed, R>) =>
  program.pipe(
    Effect.catch((error: StepFailed) =>
      Effect.sync(() => {
        console.error(error.message);
        process.exitCode = 1;
      }),
    ),
  );
