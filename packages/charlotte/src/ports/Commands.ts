import { Context, type Effect } from 'effect';
import type { CommandError } from '../errors';

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The commands port: runs a program from the repository root and collects its output. */
export class Commands extends Context.Service<
  Commands,
  {
    /** A non-zero exit is a result; failing to start the program is the error. */
    readonly run: (options: {
      readonly command: readonly string[];
      /** Added to the inherited environment. */
      readonly env: Record<string, string>;
    }) => Effect.Effect<CommandResult, CommandError>;
  }
>()('@billie-coop/charlotte/Commands') {}
