/** The GitHub building blocks as Effects; `index.ts` gives them to scripts as promises. */
import { Effect, Schema } from 'effect';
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
