#!/usr/bin/env node
/**
 * The `charlotte` command line. Reads `.charlotte/config.json` from the git
 * repository the current folder is in. `--summary <file>` appends a Markdown
 * report to that file (a CI job summary, say); `--plan <file>` hands a
 * release from `version` to `commit` and `push`.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Console, Effect, FileSystem, Layer, Option, Path } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import pkg from '../package.json' with { type: 'json' };
import { commandDeployerLayer } from './adapters/commandDeployer';
import { processCommandsLayer } from './adapters/commands';
import { serveDash } from './adapters/dashServer';
import { gitRepoLayer } from './adapters/git';
import { forgeLayer } from './adapters/forge';
import { type ChangeKind, type DeployAfter, parseTargetRef } from './core/changes';
import { ENVIRONMENTS, isEnvironment } from './core/deploy';
import { BUMPS } from './core/semver';
import type { CharlotteError, DeployFailed, DeployRefused } from './errors';
import { ConfigError } from './errors';
import { type DeployEvent, type DeployOutcome, deploy } from './ops/deploy';
import { renderEvent, renderOutcome, renderPlan, renderStopped } from './ops/deployView';
import { add, check, status } from './ops/inspect';
import { commit, notes, publishRelease, push, readPlan, writePlan } from './ops/publish';
import { renderStatus } from './ops/statusView';
import { colorOn } from './ops/style';
import { version } from './ops/version';
import { loadConfig } from './ops/workspace';
import { Forge } from './ports/Forge';

const describeError = (error: CharlotteError): string[] => {
  switch (error._tag) {
    case 'ReleaseRefused':
      return ['Release refused:', ...error.reasons];
    case 'DeployRefused':
      return ['Deploy refused:', ...error.reasons];
    case 'DeployFailed':
      return [`${error.product} deploy failed: ${error.message}`, 'Nothing was recorded.'];
    case 'CheckFailed':
      return ['Change files need attention:', ...error.problems.map((p) => `- ${p}`)];
    case 'FileError':
      return [`${error.path}: ${error.message}`];
    case 'ConditionError':
      return [`${error.product} bump condition ${error.condition}: ${error.message}`];
    default:
      return [error.message];
  }
};

/** "5 min ago", "3 h ago", "2 days ago". */
export const ago = (then: Date, now: Date): string => {
  const minutes = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
};

/** A path from the command line, relative to the current folder. */
const fromCwd = (path: string) => Effect.map(Path.Path, (p) => p.resolve(path));

const appendSummary = Effect.fnUntraced(function* (file: Option.Option<string>, markdown: string) {
  if (Option.isNone(file)) return;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(yield* fromCwd(file.value), `${markdown}\n`, { flag: 'a' });
});

/** Prints a failure, appends it to the summary, and sets a failing exit code. */
const reported =
  (summary: Option.Option<string>) =>
  <R>(program: Effect.Effect<void, CharlotteError, R>) =>
    program.pipe(
      Effect.catch((error: CharlotteError) =>
        Effect.gen(function* () {
          const lines = describeError(error);
          yield* Console.error(lines.join('\n'));
          yield* appendSummary(
            summary,
            `### ${lines[0] ?? 'Failed'}\n\n${lines.slice(1).join('\n')}`,
          ).pipe(Effect.ignore);
          process.exitCode = 1;
        }),
      ),
    );

const summaryFlag = Flag.String('summary').pipe(
  Flag.withDescription('Append a Markdown report to this file, e.g. $GITHUB_STEP_SUMMARY'),
  Flag.optional,
);
const planFlag = Flag.String('plan').pipe(
  Flag.withDescription('The release plan file written by `version`'),
);

const statusCommand = Command.make(
  'status',
  {
    remote: Flag.String('remote').pipe(Flag.withDefault('origin')),
    branch: Flag.String('branch').pipe(Flag.withDefault('main')),
    label: Flag.String('label').pipe(
      Flag.withDescription('Only the products with this label'),
      Flag.optional,
    ),
    fetch: Flag.Boolean('fetch').pipe(
      Flag.withDescription('Fetch what is on staging from the remote first'),
      Flag.withDefault(false),
    ),
  },
  ({ remote, branch, label, fetch }) =>
    status({ remote, branch, label: Option.getOrUndefined(label), fetch }).pipe(
      Effect.flatMap(({ products, fetchProblem, lastFetched }) =>
        Console.log(
          [
            label._tag === 'Some' && products.length === 0
              ? `No product has the label ${label.value}.`
              : renderStatus({
                  products,
                  branch,
                  color: colorOn(process.stdout),
                }),
            ...products.flatMap((p) => (p.drift ? [`\nWarning: ${p.drift}`] : [])),
            ...(fetchProblem
              ? [`\nStaging from the local copies; fetching from ${remote} failed: ${fetchProblem}`]
              : fetch || !products.some((p) => p.staging)
                ? []
                : [
                    lastFetched
                      ? `\nStaging as of the last fetch from ${remote}, ${ago(lastFetched, new Date())}; --fetch to update.`
                      : `\nStaging not fetched from ${remote} yet; --fetch to get it.`,
                  ]),
          ].join('\n'),
        ),
      ),
      reported(Option.none()),
    ),
).pipe(
  Command.withDescription(
    'Pending change files, the next release and what is on staging, for each product',
  ),
);

const checkCommand = Command.make(
  'check',
  {
    base: Flag.String('base').pipe(
      Flag.withDescription('The branch this one merges into'),
      Flag.withDefault('origin/main'),
    ),
    summary: summaryFlag,
  },
  ({ base, summary }) =>
    check({ base }).pipe(
      Effect.flatMap((result) => {
        const text =
          result.touched.length === 0
            ? 'Change files: this branch touches no product.'
            : `Change files: OK for ${result.touched.join(', ')}.`;
        const warnings = result.warnings.map((w) => `Warning: ${w}`);
        const notes = result.notCounted.map(
          (n) => `Not counted for ${n.product}: ${n.file} (only ${n.keys.join(', ')} changed)`,
        );
        const order = result.order.map((line) => `Deploy order: ${line}`);
        return Effect.andThen(
          Console.log([text, ...order, ...notes, ...warnings].join('\n')),
          appendSummary(
            summary,
            [`### ${text}`, ...order, ...notes, ...warnings].join('\n\n'),
          ).pipe(Effect.orDie),
        );
      }),
      reported(summary),
    ),
).pipe(
  Command.withDescription(
    'Fail when a branch changes a product without a change file, or the files break the rules',
  ),
);

const KINDS: readonly string[] = [...BUMPS, 'none'];
const isKind = (value: string): value is ChangeKind => KINDS.includes(value);

const addCommand = Command.make(
  'add',
  {
    entries: Argument.String('product:kind').pipe(
      Argument.withDescription('e.g. notes:minor calendar:none'),
      Argument.variadic({ min: 1 }),
    ),
    note: Flag.String('note').pipe(
      Flag.withDescription('One line for users'),
      Flag.withDefault(''),
    ),
    name: Flag.String('name').pipe(Flag.withDescription('File name, without .md'), Flag.optional),
    after: Flag.String('after').pipe(
      Flag.withDescription(
        'Deploy order: "viewer" (every product the file bumps waits for it) or "api/functions after viewer/site". Repeatable',
      ),
      Flag.atLeast(0),
    ),
  },
  ({ entries, note, name, after }) =>
    Effect.gen(function* () {
      const products = new Map<string, ChangeKind>();
      for (const entry of entries) {
        const [id = '', kind = ''] = entry.split(':');
        if (!isKind(kind))
          return yield* new ConfigError({
            message: `"${entry}": expected product:${KINDS.join('|')}`,
          });
        products.set(id, kind);
      }
      const order: DeployAfter[] = [];
      for (const text of after) {
        const [waitsText, needsText] = text.includes(' after ')
          ? text.split(' after ').map((t) => t.trim())
          : [undefined, text];
        const needs = parseTargetRef(needsText ?? '');
        const waiting =
          waitsText === undefined
            ? [...products].flatMap(([product, kind]) => (kind === 'none' ? [] : [{ product }]))
            : [parseTargetRef(waitsText)];
        if (!needs || waiting.some((w) => w === undefined))
          return yield* new ConfigError({
            message: `--after "${text}": expected product or product/target, or "<waiting> after <needed>"`,
          });
        for (const waits of waiting) if (waits) order.push({ waits, needs });
      }
      const path = yield* add({
        products,
        note,
        name: Option.getOrUndefined(name),
        after: order,
      });
      yield* Console.log(`Wrote ${path}`);
    }).pipe(reported(Option.none())),
).pipe(Command.withDescription('Write a change file'));

const versionCommand = Command.make(
  'version',
  {
    product: Argument.String('product'),
    major: Flag.Boolean('major').pipe(
      Flag.withDescription('Allow a major release'),
      Flag.withDefault(false),
    ),
    dryRun: Flag.Boolean('dry-run').pipe(
      Flag.withDescription('Plan it and write nothing'),
      Flag.withDefault(false),
    ),
    testPatch: Flag.Boolean('test-patch').pipe(
      Flag.withDescription(
        'With nothing pending, cut a test release (a patch, or the minimumBump) for a dry run of the release setup; push refuses it',
      ),
      Flag.withDefault(false),
    ),
    plan: Flag.String('plan').pipe(
      Flag.withDescription('Write the release plan to this file'),
      Flag.optional,
    ),
    summary: summaryFlag,
  },
  ({ product, major, dryRun, testPatch, plan: planFile, summary }) =>
    Effect.gen(function* () {
      const plan = yield* version({ product, allowMajor: major, dryRun, testPatch });
      if (Option.isSome(planFile)) yield* writePlan(yield* fromCwd(planFile.value), plan);
      const heading = `${dryRun ? 'Dry run: ' : ''}${plan.test ? 'Test release, nothing pending: ' : ''}${plan.name} ${plan.previousVersion} → ${plan.version} (${plan.bump}), tag ${plan.tag}`;
      const files = plan.files.map((f) => `- \`${f}\``).join('\n');
      const generate = plan.generate
        ? dryRun
          ? `\n\nWould run \`${plan.generate.join(' ')}\` and add the files it changes.`
          : `\n\nRan \`${plan.generate.join(' ')}\`; the files it changed are listed.`
        : '';
      const requires = plan.requires?.length
        ? `\n\nDeploy order:\n${plan.requires.map((r) => `- ${r}`).join('\n')}`
        : '';
      yield* Console.log(`${heading}\n\n${plan.notes}${requires}\n\nFiles:\n${files}${generate}`);
      yield* appendSummary(
        summary,
        `### ${heading}\n\n${plan.notes}${requires}\n\n<details><summary>Files</summary>\n\n${files}${generate}\n</details>`,
      ).pipe(Effect.orDie);
    }).pipe(reported(summary)),
).pipe(
  Command.withDescription(
    'Bump the version files, write the changelog and use up the change files',
  ),
);

const commitCommand = Command.make('commit', { plan: planFlag }, ({ plan }) =>
  Effect.gen(function* () {
    const loaded = yield* readPlan(yield* fromCwd(plan));
    yield* commit({ plan: loaded });
    yield* Console.log(`Committed "${loaded.message}" and tagged ${loaded.tag}`);
  }).pipe(reported(Option.none())),
).pipe(Command.withDescription('Commit the release’s files and tag the commit (no push)'));

const pushCommand = Command.make(
  'push',
  {
    plan: planFlag,
    remote: Flag.String('remote').pipe(Flag.withDefault('origin')),
    branch: Flag.String('branch').pipe(Flag.withDefault('main')),
  },
  ({ plan, remote, branch }) =>
    Effect.gen(function* () {
      const loaded = yield* readPlan(yield* fromCwd(plan));
      yield* push({ plan: loaded, remote, branch });
      yield* Console.log(`Pushed ${branch} and ${loaded.tag} to ${remote}`);
    }).pipe(reported(Option.none())),
).pipe(Command.withDescription('Push the release commit and its tag together'));

const notesCommand = Command.make('notes', { tag: Argument.String('tag') }, ({ tag }) =>
  notes(tag).pipe(
    Effect.flatMap((found) => Console.log(found.notes)),
    reported(Option.none()),
  ),
).pipe(Command.withDescription('Print a release’s notes from its changelog'));

const releaseCommand = Command.make(
  'release',
  {
    tag: Argument.String('tag'),
    dryRun: Flag.Boolean('dry-run').pipe(
      Flag.withDescription(
        'Run the release command with CHARLOTTE_DRY_RUN=1, if the config says it honours it; publish nothing',
      ),
      Flag.withDefault(false),
    ),
  },
  ({ tag, dryRun }) =>
    Effect.gen(function* () {
      const config = yield* loadConfig();
      const command = config.release?.command;
      if (dryRun && command !== undefined && config.release?.dryRun !== 'command') {
        yield* notes(tag);
        return yield* Console.log(
          `Dry run: would run ${command.join(' ')}; with "dryRun": "command" in the config's release, it runs with CHARLOTTE_DRY_RUN=1`,
        );
      }
      const ran = yield* publishRelease(tag, { dryRun }).pipe(
        Effect.provide(forgeLayer({ releaseCommand: command })),
      );
      if (!ran)
        yield* Console.log(
          `No release command configured; nothing ${dryRun ? 'would be published' : 'published'}`,
        );
      else if (dryRun)
        yield* Console.log('Dry run: the release command checked it; nothing published');
    }).pipe(reported(Option.none())),
).pipe(
  Command.withDescription("Publish a release with its notes, by the config's release command"),
);

const describeDeploy = (o: DeployOutcome): string => {
  const what = o.version
    ? `${o.name} ${o.version} (${o.tag})`
    : `${o.name} at ${o.commit.slice(0, 12)}`;
  const heading = `${o.dryRun ? 'Dry run: ' : ''}${what} → ${o.environment} (${o.target})`;
  const lines = [
    heading,
    '',
    `Command: \`${o.runsOnDryRun ? 'CHARLOTTE_DRY_RUN=1 ' : ''}${o.command.join(' ')}\`${o.recordOnly ? ' (not run: record only)' : ''}`,
  ];
  if (o.ref)
    lines.push(
      '',
      o.dryRun
        ? `Would point ${o.ref} at ${o.commit}`
        : o.recorded === 'pushed'
          ? `Pointed ${o.ref} at ${o.commit}`
          : `${o.ref} → ${o.commit}, written for the next job`,
    );
  if (o.record)
    lines.push(
      '',
      o.dryRun
        ? 'Would record:'
        : o.recorded === 'pushed'
          ? 'Recorded on main:'
          : 'Record written for the next job:',
      '```json',
      JSON.stringify(o.record, null, 2),
      '```',
    );
  return lines.join('\n');
};

const deployCommand = Command.make(
  'deploy',
  {
    product: Argument.String('product'),
    environment: Argument.String('environment').pipe(
      Argument.withDescription(ENVIRONMENTS.join(' or ')),
    ),
    passThrough: Argument.String('args').pipe(
      Argument.withDescription('After --: added to the deploy command, e.g. -- --no-screenshots'),
      Argument.variadic({ min: 0 }),
    ),
    target: Flag.String('target').pipe(
      Flag.withDescription('Which deploy, when the product has more than one'),
      Flag.optional,
    ),
    rollback: Flag.Boolean('rollback').pipe(
      Flag.withDescription('Deploy a release older than the newest'),
      Flag.withDefault(false),
    ),
    dryRun: Flag.Boolean('dry-run').pipe(
      Flag.withDescription('Check and show what would run; run and record nothing'),
      Flag.withDefault(false),
    ),
    recordOnly: Flag.Boolean('record-only').pipe(
      Flag.withDescription(
        'Production: check and record a release that is already live, without running the command (adopting charlotte)',
      ),
      Flag.withDefault(false),
    ),
    remote: Flag.String('remote').pipe(Flag.withDefault('origin')),
    branch: Flag.String('branch').pipe(Flag.withDefault('main')),
    noFetch: Flag.Boolean('no-fetch').pipe(
      Flag.withDescription(
        'Use the checkout’s copy of the remote branch and tags, e.g. a CI checkout',
      ),
      Flag.withDefault(false),
    ),
    recordOut: Flag.String('record-out').pipe(
      Flag.withDescription(
        'Write the production record, or the staging ref to move, to this file for a later job to push',
      ),
      Flag.optional,
    ),
    summary: summaryFlag,
  },
  ({
    product,
    environment,
    passThrough,
    target,
    rollback,
    dryRun,
    recordOnly,
    remote,
    branch,
    noFetch,
    recordOut,
    summary,
  }) =>
    Effect.gen(function* () {
      if (!isEnvironment(environment))
        return yield* new ConfigError({
          message: `"${environment}" is not an environment: ${ENVIRONMENTS.join(' or ')}`,
        });
      const env = process.env;
      const color = colorOn(process.stdout);
      // Once the checks are shown, a refusal needn't repeat them.
      let planned = false;
      const onEvent = (event: DeployEvent) =>
        Effect.suspend(() => {
          if (event._tag !== 'Planned') return Console.log(renderEvent(event, color));
          planned = true;
          return Console.log(renderPlan(event.plan, color));
        });
      /** A refusal or a failed command: say nothing was recorded, and why. */
      const stopped = (error: DeployRefused | DeployFailed) =>
        Effect.gen(function* () {
          yield* Console.error(
            renderStopped(
              error._tag === 'DeployRefused'
                ? {
                    why: 'refused',
                    details: planned ? [] : error.reasons,
                    color: colorOn(process.stderr),
                  }
                : { why: 'failed', details: [error.message], color: colorOn(process.stderr) },
            ),
          );
          const lines = describeError(error);
          yield* appendSummary(
            summary,
            `### ${lines[0] ?? 'Failed'}\n\n${lines.slice(1).join('\n')}`,
          ).pipe(Effect.ignore);
          process.exitCode = 1;
        });
      const config = yield* loadConfig();
      const forge = forgeLayer({ remote, commitUrl: config.commitUrl });
      const outcome = yield* deploy({
        product,
        environment,
        target: Option.getOrUndefined(target),
        rollback,
        dryRun,
        recordOnly,
        extraArgs: passThrough,
        remote,
        branch,
        noFetch,
        recordOut: Option.isSome(recordOut) ? yield* fromCwd(recordOut.value) : undefined,
        // The CI says who ran it and where: the actions set these from GitHub's context.
        context: {
          inCi: env.CI === 'true',
          actor: env.CHARLOTTE_ACTOR || undefined,
          runUrl: env.CHARLOTTE_RUN_URL || undefined,
        },
        onEvent,
      }).pipe(Effect.catchTags({ DeployRefused: stopped, DeployFailed: stopped }));
      if (outcome === undefined) return;
      const links = yield* Effect.gen(function* () {
        const f = yield* Forge;
        if (outcome.dryRun) return {};
        return {
          commit: yield* f.commitUrl(outcome.commit),
          record: outcome.recordCommit ? yield* f.commitUrl(outcome.recordCommit) : undefined,
        };
      }).pipe(Effect.provide(forge));
      yield* Console.log(renderOutcome({ outcome, links, color }));
      yield* appendSummary(summary, `### ${describeDeploy(outcome)}`).pipe(Effect.orDie);
    }).pipe(reported(summary)),
).pipe(
  Command.withDescription(
    'Deploy a product: check, run its deploy command, wait, and record what is live',
  ),
);

/** Off the usual dev-server ports, so it doesn't collide with an app's. */
const DASH_PORT = 4729;

const dashCommand = Command.make(
  'dash',
  {
    port: Flag.Int('port').pipe(Flag.withDefault(DASH_PORT)),
    host: Flag.String('host').pipe(
      Flag.withDescription('Where to listen; 0.0.0.0 for other machines too'),
      Flag.withDefault('127.0.0.1'),
    ),
    remote: Flag.String('remote').pipe(Flag.withDefault('origin')),
    branch: Flag.String('branch').pipe(Flag.withDefault('main')),
  },
  (options) =>
    Effect.gen(function* () {
      // Change files link to their commits; the config at start says how, if it sets commitUrl.
      const config = yield* loadConfig().pipe(Effect.option);
      const forge = forgeLayer({
        remote: options.remote,
        commitUrl: Option.isSome(config) ? config.value.commitUrl : undefined,
      });
      return yield* Effect.scoped(
        serveDash({
          ...options,
          onListening: (url) =>
            Console.log(
              `charlotte dash on ${url}\nStaging compares with the local copy of ${options.remote}/${options.branch}; git fetch to bring it up to date.`,
            ),
        }),
      ).pipe(Effect.provide(forge));
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(error.message);
          process.exitCode = 1;
        }),
      ),
    ),
).pipe(
  Command.withDescription(
    'A live page of every product: versions, pending change files, staging and production',
  ),
);

const charlotte = Command.make('charlotte').pipe(
  Command.withDescription(
    'Versions, tags and changelogs per product, from change files, and the deploys that ship them',
  ),
  Command.withSubcommands([
    statusCommand,
    checkCommand,
    addCommand,
    versionCommand,
    commitCommand,
    pushCommand,
    notesCommand,
    releaseCommand,
    deployCommand,
    dashCommand,
  ]),
);

const repo = gitRepoLayer();
const services = Layer.mergeAll(
  repo,
  processCommandsLayer.pipe(Layer.provide(repo)),
  commandDeployerLayer.pipe(Layer.provide(repo)),
).pipe(Layer.provideMerge(NodeServices.layer));

charlotte.pipe(
  Command.run({ version: pkg.version }),
  Effect.provide(services),
  NodeRuntime.runMain,
);
