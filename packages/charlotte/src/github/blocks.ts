/** The GitHub building blocks as Effects; `index.ts` gives them to scripts as promises. */
import { Console, Duration, Effect, Schedule, Schema } from 'effect';
import { fail } from '../kit/kit';

export interface GithubSettings {
  readonly token: string;
  /** `owner/name`. */
  readonly repository: string;
  readonly api: string;
}

/** From `GITHUB_TOKEN` (or `GH_TOKEN`), `GITHUB_REPOSITORY` and `GITHUB_API_URL`, as Actions sets them. */
export const githubSettings = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  Effect.gen(function* () {
    const token = env.GITHUB_TOKEN || env.GH_TOKEN;
    if (!token) return yield* fail('GitHub settings: set GITHUB_TOKEN or GH_TOKEN');
    const repository = env.GITHUB_REPOSITORY;
    if (!repository) return yield* fail('GitHub settings: set GITHUB_REPOSITORY (owner/name)');
    return {
      token,
      repository,
      api: env.GITHUB_API_URL || 'https://api.github.com',
    } satisfies GithubSettings;
  });

/** A GitHub API call: the status and the body's text, whatever the status. */
export const call = (settings: GithubSettings, method: string, path: string, body?: unknown) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${settings.api}${path}`, {
        method,
        signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${settings.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, text: await response.text() };
    },
    catch: (e) => {
      // fetch's own message is just "fetch failed"; the cause says why.
      const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : '';
      return fail(`GitHub ${method} ${path}: ${String(e)}${cause}`);
    },
  });

/** A call that must answer `expect`, its body decoded. */
export const request = <A>(
  settings: GithubSettings,
  schema: Schema.Decoder<A>,
  method: string,
  path: string,
  options: { readonly body?: unknown; readonly expect?: number } = {},
) =>
  Effect.gen(function* () {
    const { status, text } = yield* call(settings, method, path, options.body);
    if (status !== (options.expect ?? 200))
      return yield* fail(`GitHub ${method} ${path}: ${status} ${text}`);
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError((e) => fail(`GitHub ${method} ${path}: ${e.message}`)),
    );
  });

/** Creates a GitHub release at an existing tag; returns its page. */
export const createRelease = (options: {
  readonly tag: string;
  readonly title: string;
  readonly notes: string;
  /** A pre-release: published as one, never marked the latest release. */
  readonly prerelease: boolean;
  readonly settings?: GithubSettings | undefined;
}) =>
  Effect.gen(function* () {
    const settings = options.settings ?? (yield* githubSettings());
    const created = yield* request(
      settings,
      Schema.Struct({ html_url: Schema.String }),
      'POST',
      `/repos/${settings.repository}/releases`,
      {
        body: {
          tag_name: options.tag,
          name: options.title,
          body: options.notes,
          prerelease: options.prerelease,
        },
        expect: 201,
      },
    );
    return created.html_url;
  });

/**
 * A dry run of `createRelease`: checks the token can read the repository and
 * that the tag has no release yet; creates nothing. The tag itself isn't
 * looked for, since a dry run hasn't pushed it.
 */
export const checkRelease = (options: {
  readonly tag: string;
  readonly settings?: GithubSettings | undefined;
}) =>
  Effect.gen(function* () {
    const settings = options.settings ?? (yield* githubSettings());
    const repo = yield* request(
      settings,
      Schema.Struct({
        full_name: Schema.String,
        permissions: Schema.optionalKey(Schema.Struct({ push: Schema.Boolean })),
      }),
      'GET',
      `/repos/${settings.repository}`,
    );
    if (repo.permissions?.push === false)
      return yield* fail(
        `the token can't write to ${repo.full_name}, so it can't create a release`,
      );
    const path = `/repos/${settings.repository}/releases/tags/${encodeURIComponent(options.tag)}`;
    const existing = yield* call(settings, 'GET', path);
    if (existing.status === 200)
      return yield* fail(`${repo.full_name} already has a release for ${options.tag}`);
    if (existing.status !== 404)
      return yield* fail(`GitHub GET ${path}: ${existing.status} ${existing.text}`);
  });

const Run = Schema.Struct({
  id: Schema.Int,
  html_url: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  display_title: Schema.optionalKey(Schema.String),
});

const workflowPath = (settings: GithubSettings, workflow: string) =>
  `/repos/${settings.repository}/actions/workflows/${encodeURIComponent(workflow)}`;

/** The repository's default branch. */
export const defaultBranch = (settings: GithubSettings) =>
  request(
    settings,
    Schema.Struct({ default_branch: Schema.String }),
    'GET',
    `/repos/${settings.repository}`,
  ).pipe(Effect.map((r) => r.default_branch));

/** Fails unless the workflow exists and is enabled; returns its name. */
export const checkWorkflow = (settings: GithubSettings, workflow: string) =>
  Effect.gen(function* () {
    const found = yield* request(
      settings,
      Schema.Struct({ name: Schema.String, state: Schema.String }),
      'GET',
      workflowPath(settings, workflow),
    );
    if (found.state !== 'active')
      return yield* fail(`${workflow} in ${settings.repository} is ${found.state}`);
    return found.name;
  });

export interface DispatchOptions {
  /** The workflow's file name (`docs.yml`) or id; it needs a `workflow_dispatch` trigger. */
  readonly workflow: string;
  /** The branch or tag whose workflow file runs. */
  readonly ref: string;
  readonly inputs?: Readonly<Record<string, string>> | undefined;
  /**
   * For a GitHub that doesn't say which run a dispatch started (GitHub Enterprise
   * Server): an input filled with an id, which the workflow puts in its `run-name`.
   */
  readonly runNameInput?: string | undefined;
  readonly pollInterval?: Duration.Input | undefined;
}

/** Starts the workflow and returns the run it started. */
export const dispatchWorkflow = (settings: GithubSettings, o: DispatchOptions) =>
  Effect.gen(function* () {
    const path = workflowPath(settings, o.workflow);
    const id = `charlotte-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const inputs = {
      ...o.inputs,
      ...(o.runNameInput === undefined ? {} : { [o.runNameInput]: id }),
    };
    const sent = yield* call(settings, 'POST', `${path}/dispatches`, {
      ref: o.ref,
      inputs,
      return_run_details: true,
    });
    if (sent.status === 200)
      return yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({ workflow_run_id: Schema.Int, html_url: Schema.String }),
        ),
      )(sent.text).pipe(
        Effect.map((d) => ({ runId: d.workflow_run_id, url: d.html_url })),
        Effect.mapError((e) => fail(`GitHub's answer to the dispatch: ${e.message}`)),
      );
    if (sent.status !== 204)
      return yield* fail(`GitHub POST ${path}/dispatches: ${sent.status} ${sent.text}`);
    if (o.runNameInput === undefined)
      return yield* fail(
        `${o.workflow} started, but GitHub didn't say which run it is, so it can't be followed. ` +
          'Name an input the workflow puts in its run-name (runNameInput, --run-name-input).',
      );
    // Look for it among the newest dispatched runs, for about a minute.
    const runs = Schema.Struct({ workflow_runs: Schema.Array(Run) });
    const found = yield* request(
      settings,
      runs,
      'GET',
      `${path}/runs?event=workflow_dispatch&per_page=30`,
    ).pipe(
      Effect.map((r) => r.workflow_runs.find((run) => run.display_title?.includes(id))),
      Effect.filterOrFail(
        (run) => run !== undefined,
        () => fail(`no run of ${o.workflow} named ${id}`),
      ),
      Effect.retry({ times: 12, schedule: Schedule.spaced(o.pollInterval ?? Duration.seconds(5)) }),
    );
    return { runId: found.id, url: found.html_url };
  });

/** Waits for the run to finish; fails unless it succeeds. */
export const waitForRun = (
  settings: GithubSettings,
  o: {
    readonly runId: number;
    readonly timeoutMinutes?: number | undefined;
    readonly pollInterval?: Duration.Input | undefined;
  },
) =>
  Effect.gen(function* () {
    const minutes = o.timeoutMinutes ?? 60;
    const finished = yield* request(
      settings,
      Run,
      'GET',
      `/repos/${settings.repository}/actions/runs/${o.runId}`,
    ).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(o.pollInterval ?? Duration.seconds(5)),
        until: (r) => r.status === 'completed',
      }),
      Effect.timeoutOrElse({
        duration: Duration.minutes(minutes),
        orElse: () => Effect.fail(fail(`run ${o.runId} hadn't finished after ${minutes} minutes`)),
      }),
    );
    if (finished.conclusion !== 'success')
      return yield* fail(
        `${finished.html_url} ended ${finished.conclusion ?? 'without a conclusion'}`,
      );
    return finished.html_url;
  });

export interface RunWorkflowOptions extends Omit<DispatchOptions, 'ref'> {
  /** The repository's default branch when left out. */
  readonly ref?: string | undefined;
  readonly timeoutMinutes?: number | undefined;
  /** Check the workflow and dispatch nothing. */
  readonly dryRun?: boolean | undefined;
  readonly settings?: GithubSettings | undefined;
}

/** Checks the workflow, dispatches it, follows its run and fails when the run fails; a dry run only checks. */
export const runWorkflow = (o: RunWorkflowOptions) =>
  Effect.gen(function* () {
    const settings = o.settings ?? (yield* githubSettings());
    const ref = o.ref ?? (yield* defaultBranch(settings));
    const name = yield* checkWorkflow(settings, o.workflow);
    const what = `${name} (${o.workflow}) at ${ref}`;
    if (o.dryRun) {
      yield* Console.log(`Would run ${what}, inputs ${JSON.stringify(o.inputs ?? {})}`);
      return;
    }
    const { runId, url } = yield* dispatchWorkflow(settings, { ...o, ref });
    yield* Console.log(`Running ${what}: ${url}`);
    yield* waitForRun(settings, {
      runId,
      timeoutMinutes: o.timeoutMinutes,
      pollInterval: o.pollInterval,
    });
    yield* Console.log(`${name} succeeded: ${url}`);
  });

/** `{tag}`, `{version}`… filled from `values`; fails on one with no value. */
export const fillTemplate = (text: string, values: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const missing: string[] = [];
    const filled = text.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) => {
      const value = values[name];
      if (value === undefined) missing.push(name);
      return value ?? whole;
    });
    if (missing.length > 0)
      return yield* fail(`"${text}" needs {${missing[0]}}, which this deploy has none of`);
    return filled;
  });
