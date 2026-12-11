import { Config, Effect, Layer, Redacted, Schema } from 'effect';
import { ForgeError } from '../errors';
import { Forge } from '../ports/Forge';
import { Repo } from '../ports/Repo';

const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ html_url: Schema.String })),
);

/**
 * `https://<host>/<owner>/<repo>` from a remote's URL in any of git's forms:
 * `git@github.com:owner/repo.git`, `ssh://git@host/owner/repo`, `https://host/owner/repo.git`.
 */
export const githubRepoUrl = (remoteUrl: string): string | undefined => {
  const match =
    /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
      remoteUrl.trim(),
    );
  return match ? `https://${match[1]}/${match[2]}/${match[3]}` : undefined;
};

/**
 * The `github` forge adapter. Releases go through GitHub's REST API with the
 * token CI provides: `GITHUB_TOKEN`, `GITHUB_REPOSITORY` (owner/name) and, for
 * GitHub Enterprise, `GITHUB_API_URL`. Commit links come from `remote`'s URL.
 */
export const githubForgeLayer = (
  options: { readonly remote?: string } = {},
): Layer.Layer<Forge, never, Repo> =>
  Layer.effect(
    Forge,
    Effect.gen(function* () {
      const repo = yield* Repo;
      // Read on first use, then kept.
      const repoUrl = yield* repo.remoteUrl(options.remote ?? 'origin').pipe(
        Effect.map((url) => (url === undefined ? undefined : githubRepoUrl(url))),
        Effect.catch(() => Effect.succeed(undefined)),
        Effect.cached,
      );
      return Forge.of({
        createRelease: ({ tag, title, notes, prerelease }) =>
          Effect.gen(function* () {
            const settings = yield* Config.all({
              token: Config.Redacted('GITHUB_TOKEN'),
              repository: Config.String('GITHUB_REPOSITORY'),
              api: Config.String('GITHUB_API_URL').pipe(
                Config.withDefault('https://api.github.com'),
              ),
            }).pipe(
              Effect.mapError((e) => new ForgeError({ message: `GitHub settings: ${e.message}` })),
            );
            const response = yield* Effect.tryPromise({
              try: (signal) =>
                fetch(`${settings.api}/repos/${settings.repository}/releases`, {
                  method: 'POST',
                  signal,
                  headers: {
                    Accept: 'application/vnd.github+json',
                    Authorization: `Bearer ${Redacted.value(settings.token)}`,
                    'X-GitHub-Api-Version': '2022-11-28',
                  },
                  body: JSON.stringify({ tag_name: tag, name: title, body: notes, prerelease }),
                }),
              catch: (e) => new ForgeError({ message: `GitHub release for ${tag}: ${String(e)}` }),
            });
            const text = yield* Effect.tryPromise({
              try: () => response.text(),
              catch: (e) => new ForgeError({ message: `GitHub release for ${tag}: ${String(e)}` }),
            });
            if (!response.ok)
              return yield* new ForgeError({
                message: `GitHub release for ${tag}: ${response.status} ${text}`,
              });
            const created = yield* decodeRelease(text).pipe(
              Effect.mapError(
                (e) => new ForgeError({ message: `GitHub release for ${tag}: ${e.message}` }),
              ),
            );
            return created.html_url;
          }),
        // GitHub's commit page links the pull request that brought the commit in.
        commitUrl: (commit) =>
          Effect.map(repoUrl, (url) => (url === undefined ? undefined : `${url}/commit/${commit}`)),
      });
    }),
  );

/** The `none` forge adapter: publishes nothing. */
export const noForgeLayer: Layer.Layer<Forge> = Layer.succeed(
  Forge,
  Forge.of({ createRelease: () => Effect.undefined, commitUrl: () => Effect.undefined }),
);
