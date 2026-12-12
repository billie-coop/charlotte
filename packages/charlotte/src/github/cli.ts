#!/usr/bin/env node
/**
 * `charlotte-github`: charlotte's GitHub building blocks as commands.
 * `release` is the config's release command for GitHub releases;
 * `run-workflow` is a deploy command for a deploy done by a workflow.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, FileSystem, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import pkg from '../../package.json' with { type: 'json' };
import { fail, reportFailure } from '../kit/kit';
import { checkRelease, createRelease, fillTemplate, githubSettings, runWorkflow } from './blocks';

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
    const title = env.CHARLOTTE_TITLE || tag;
    if (env.CHARLOTTE_DRY_RUN === '1') {
      yield* checkRelease({ tag });
      console.log(`Would publish ${title} at ${tag}; the token, repository and tag check out`);
      return;
    }
    const url = yield* createRelease({
      tag,
      title,
      notes: notes.trimEnd(),
      prerelease: (env.CHARLOTTE_PRERELEASE ?? '') !== '',
    });
    console.log(`Published ${url}`);
  }).pipe(reportFailure),
).pipe(
  Command.withDescription(
    'Create the GitHub release charlotte release asks for, from CHARLOTTE_TAG, CHARLOTTE_TITLE, CHARLOTTE_NOTES_FILE and CHARLOTTE_PRERELEASE. CHARLOTTE_DRY_RUN=1 only checks it',
  ),
);

const runWorkflowCommand = Command.make(
  'run-workflow',
  {
    workflow: Argument.String('workflow').pipe(
      Argument.withDescription("The workflow's file name (docs.yml) or id"),
    ),
    ref: Flag.String('ref').pipe(
      Flag.withDescription(
        'The branch or tag whose workflow runs; the default branch when left out',
      ),
      Flag.optional,
    ),
    input: Flag.KeyValuePair('input').pipe(
      Flag.withDescription(
        'A workflow input, name=value; {tag}, {version}, {commit}… are filled in',
      ),
      Flag.withDefault({}),
    ),
    repository: Flag.String('repository').pipe(
      Flag.withDescription('owner/name, for a workflow in another repository'),
      Flag.optional,
    ),
    runNameInput: Flag.String('run-name-input').pipe(
      Flag.withDescription(
        "An input the workflow puts in its run-name, for a GitHub that doesn't say which run it started",
      ),
      Flag.optional,
    ),
    timeoutMinutes: Flag.Int('timeout-minutes').pipe(Flag.withDefault(60)),
  },
  (o) =>
    Effect.gen(function* () {
      const env = process.env;
      const set = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);
      const values = {
        tag: set(env.CHARLOTTE_TAG),
        version: set(env.CHARLOTTE_VERSION),
        commit: set(env.CHARLOTTE_COMMIT),
        product: set(env.CHARLOTTE_PRODUCT),
        target: set(env.CHARLOTTE_TARGET),
        environment: set(env.CHARLOTTE_ENVIRONMENT),
        prerelease: env.CHARLOTTE_PRERELEASE ?? '',
      };
      const inputs: Record<string, string> = {};
      for (const [name, value] of Object.entries(o.input))
        inputs[name] = yield* fillTemplate(value, values);
      const ref = Option.isSome(o.ref) ? yield* fillTemplate(o.ref.value, values) : undefined;
      yield* runWorkflow({
        workflow: o.workflow,
        ref,
        inputs,
        runNameInput: Option.getOrUndefined(o.runNameInput),
        timeoutMinutes: o.timeoutMinutes,
        dryRun: env.CHARLOTTE_DRY_RUN === '1',
        settings: Option.isSome(o.repository)
          ? { ...(yield* githubSettings()), repository: o.repository.value }
          : undefined,
      });
    }).pipe(reportFailure),
).pipe(
  Command.withDescription(
    'Run a GitHub Actions workflow and wait for it; fail when it fails. CHARLOTTE_DRY_RUN=1 only checks it',
  ),
);

Command.make('charlotte-github').pipe(
  Command.withDescription("charlotte's GitHub building blocks, as commands"),
  Command.withSubcommands([releaseCommand, runWorkflowCommand]),
  Command.run({ version: pkg.version }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
