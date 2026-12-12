#!/usr/bin/env node
/**
 * `charlotte-github`: charlotte's GitHub building blocks as commands.
 * `release` is the config's release command for GitHub releases.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, FileSystem } from 'effect';
import { Command } from 'effect/cli';
import pkg from '../../package.json' with { type: 'json' };
import { fail, reportFailure } from '../kit/kit';
import { createRelease } from './blocks';

const releaseCommand = Command.make('release', {}, () =>
  Effect.gen(function* () {
    const env = process.env;
    const tag = env.CHARLOTTE_TAG;
    const notesFile = env.CHARLOTTE_NOTES_FILE;
    if (!tag || !notesFile)
      return yield* fail(
        'run through charlotte release, or set CHARLOTTE_TAG and CHARLOTTE_NOTES_FILE',
      );
    const notes = yield* (yield* FileSystem.FileSystem)
      .readFileString(notesFile)
      .pipe(Effect.mapError((e) => fail(e.message)));
    const url = yield* createRelease({
      tag,
      title: env.CHARLOTTE_TITLE || tag,
      notes: notes.trimEnd(),
      prerelease: (env.CHARLOTTE_PRERELEASE ?? '') !== '',
    });
    console.log(`Published ${url}`);
  }).pipe(reportFailure),
).pipe(
  Command.withDescription(
    'Create the GitHub release charlotte release asks for, from CHARLOTTE_TAG, CHARLOTTE_TITLE, CHARLOTTE_NOTES_FILE and CHARLOTTE_PRERELEASE',
  ),
);

Command.make('charlotte-github').pipe(
  Command.withDescription("charlotte's GitHub building blocks, as commands"),
  Command.withSubcommands([releaseCommand]),
  Command.run({ version: pkg.version }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
