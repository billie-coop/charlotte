import { Effect, FileSystem, Layer, Option } from 'effect';
import { ChildProcessSpawner } from 'effect/process';
import { RepoError } from '../errors';
import { Repo } from '../ports/Repo';
import { run } from './run';

/** Parses `git status --porcelain=v1 -z`: renames and copies carry the old path as an extra entry. */
export const parsePorcelain = (output: string): string[] => {
  const entries = output.split('\0').filter((e) => e.length > 0);
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? '';
    files.push(entry.slice(3));
    if (/^[RC]/.test(entry)) i++;
  }
  return files;
};

const lines = (text: string): string[] => text.split('\n').filter((l) => l.length > 0);

/** The `Repo` port on the git command line, run from `cwd` (the current folder by default). */
export const gitRepoLayer = (
  cwd?: string,
): Layer.Layer<Repo, never, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem> =>
  Layer.effect(
    Repo,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const from = cwd ?? process.cwd();

      const gitIn = (dir: string, args: readonly string[], env?: Record<string, string>) =>
        run({ command: 'git', args: ['-c', 'core.quotepath=off', ...args], cwd: dir, env }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError(
            (cause) => new RepoError({ message: `git ${args[0]}: ${cause.message}` }),
          ),
        );

      // Every file read asks for the root, so git is asked once.
      const root = yield* gitIn(from, ['rev-parse', '--show-toplevel']).pipe(
        Effect.flatMap((r) =>
          r.exitCode === 0
            ? Effect.succeed(r.stdout.trim())
            : Effect.fail(
                new RepoError({ message: `not inside a git repository: ${r.stderr.trim()}` }),
              ),
        ),
        Effect.cached,
      );

      /** Runs git at the repository root and fails on a non-zero exit. */
      const git = (args: readonly string[], env?: Record<string, string>) =>
        Effect.gen(function* () {
          const dir = yield* root;
          const result = yield* gitIn(dir, args, env);
          if (result.exitCode !== 0)
            return yield* new RepoError({
              message: `git ${args.join(' ')} failed: ${result.stderr.trim() || result.stdout.trim()}`,
            });
          return result.stdout;
        });

      /** Holds when `fetchDeployRefs` last fetched, inside the git directory. */
      const fetchedPath = git([
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'charlotte-fetched',
      ]).pipe(Effect.map((out) => out.trim()));

      return Repo.of({
        root,
        changedSince: (base) =>
          git(['diff', '--name-only', '--no-renames', `${base}...HEAD`]).pipe(Effect.map(lines)),
        mergeBase: (base) => git(['merge-base', base, 'HEAD']).pipe(Effect.map((s) => s.trim())),
        uncommitted: git(['status', '--porcelain=v1', '-z', '--untracked-files=all']).pipe(
          Effect.map(parsePorcelain),
        ),
        tagExists: (tag) =>
          Effect.gen(function* () {
            const dir = yield* root;
            const result = yield* gitIn(dir, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`]);
            return result.exitCode === 0;
          }),
        commit: ({ paths, message }) =>
          Effect.gen(function* () {
            yield* git(['add', '-A', '--', ...paths]);
            yield* git(['commit', '-m', message, '--', ...paths]);
          }),
        tag: ({ name, message }) => git(['tag', '-a', name, '-m', message]).pipe(Effect.asVoid),
        push: ({ remote, branch, tag }) =>
          git(['push', '--atomic', remote, `HEAD:refs/heads/${branch}`, `refs/tags/${tag}`]).pipe(
            Effect.asVoid,
          ),
        head: git(['rev-parse', 'HEAD']).pipe(Effect.map((out) => out.trim())),
        currentBranch: git(['branch', '--show-current']).pipe(
          Effect.map((out) => out.trim() || undefined),
        ),
        userName: git(['config', 'user.name']).pipe(
          Effect.map((out) => out.trim()),
          Effect.orElseSucceed(() => 'unknown'),
        ),
        tagsAtHead: git(['tag', '--points-at', 'HEAD']).pipe(Effect.map(lines)),
        tagsWithPrefix: (prefix) => git(['tag', '--list', `${prefix}*`]).pipe(Effect.map(lines)),
        fetchBranch: ({ remote, branch, skipFetch }) =>
          Effect.gen(function* () {
            const tracking = `refs/remotes/${remote}/${branch}`;
            if (!skipFetch)
              yield* git([
                'fetch',
                '--quiet',
                '--tags',
                remote,
                `+refs/heads/${branch}:${tracking}`,
              ]);
            return (yield* git(['rev-parse', tracking])).trim();
          }),
        fileAt: ({ commit, path }) =>
          Effect.gen(function* () {
            const dir = yield* root;
            const found = yield* gitIn(dir, ['rev-parse', '-q', '--verify', `${commit}:${path}`]);
            if (found.exitCode !== 0) return undefined;
            const blob = found.stdout.trim();
            return { blob, text: yield* git(['cat-file', 'blob', blob]) };
          }),
        commitFile: ({ parent, path, contents, message }) =>
          Effect.scoped(
            Effect.gen(function* () {
              const fail = (e: { readonly message: string }) =>
                new RepoError({ message: `writing ${path}: ${e.message}` });
              const scratch = yield* fs.makeTempDirectoryScoped().pipe(Effect.mapError(fail));
              const file = `${scratch}/contents`;
              yield* fs.writeFileString(file, contents).pipe(Effect.mapError(fail));
              const blob = (yield* git(['hash-object', '-w', file])).trim();
              // A scratch index, so the working tree and the real index stay as they are.
              const env = { GIT_INDEX_FILE: `${scratch}/index` };
              yield* git(['read-tree', parent], env);
              yield* git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], env);
              const tree = (yield* git(['write-tree'], env)).trim();
              return (yield* git(['commit-tree', tree, '-p', parent, '-m', message])).trim();
            }),
          ),
        pushCommit: ({ remote, branch, commit }) =>
          Effect.gen(function* () {
            const dir = yield* root;
            const result = yield* gitIn(dir, [
              'push',
              '--quiet',
              remote,
              `${commit}:refs/heads/${branch}`,
            ]);
            if (result.exitCode === 0) return 'pushed' as const;
            if (/rejected|fetch first|non-fast-forward/.test(result.stderr))
              return 'rejected' as const;
            return yield* new RepoError({ message: `git push failed: ${result.stderr.trim()}` });
          }),
        remoteRef: ({ remote, ref }) =>
          git(['ls-remote', remote, ref]).pipe(
            Effect.map(
              (out) =>
                lines(out)
                  .map((line) => line.split('\t'))
                  .find(([, name]) => name === ref)?.[0],
            ),
          ),
        pushRef: ({ remote, ref, commit }) =>
          git(['push', '--quiet', '--force', remote, `${commit}:${ref}`]).pipe(Effect.asVoid),
        fetchDeployRefs: ({ remote, branch }) =>
          Effect.gen(function* () {
            const tracking = `refs/remotes/${remote}/${branch}`;
            yield* git([
              'fetch',
              '--quiet',
              '--no-tags',
              // A deploy ref deleted on the remote goes here too.
              '--prune',
              remote,
              '+refs/deploys/*:refs/deploys/*',
              `+refs/heads/${branch}:${tracking}`,
            ]);
            yield* fs
              .writeFileString(yield* fetchedPath, `${new Date().toISOString()}\n`)
              .pipe(Effect.mapError((e) => new RepoError({ message: e.message })));
            return (yield* git(['rev-parse', tracking])).trim();
          }),
        lastFetched: Effect.gen(function* () {
          const text = yield* fs.readFileString(yield* fetchedPath).pipe(Effect.option);
          const date = Option.isSome(text) ? new Date(text.value.trim()) : undefined;
          return date && !Number.isNaN(date.getTime()) ? date : undefined;
        }),
        refsUnder: (prefix) =>
          git(['for-each-ref', '--format=%(refname) %(objectname)', prefix]).pipe(
            Effect.map(
              (out) =>
                new Map(
                  lines(out).map((line) => {
                    const [ref = '', commit = ''] = line.split(' ');
                    return [ref.slice(prefix.length), commit] as const;
                  }),
                ),
            ),
          ),
        remoteUrl: (remote) =>
          Effect.gen(function* () {
            const result = yield* gitIn(yield* root, ['remote', 'get-url', remote]);
            return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
          }),
        addedIn: ({ ref, dir }) =>
          git(['log', ref, '--diff-filter=A', '--format=%x00%H', '--name-only', '--', dir]).pipe(
            Effect.map((out) => {
              const added = new Map<string, string>();
              // Newest first, so the first commit seen for a file is its newest add.
              for (const entry of out.split('\0').filter((e) => e.trim().length > 0)) {
                const [commit = '', ...files] = lines(entry);
                for (const file of files) if (!added.has(file)) added.set(file, commit);
              }
              return added;
            }),
          ),
        compare: ({ commit, base, remote }) =>
          Effect.gen(function* () {
            const behind = Number(
              (yield* git(['rev-list', '--count', `${commit}..${base}`])).trim(),
            );
            const branches = lines(
              yield* git([
                'for-each-ref',
                '--contains',
                commit,
                '--format=%(refname)',
                `refs/remotes/${remote}/`,
              ]),
            )
              .map((ref) => ref.slice(`refs/remotes/${remote}/`.length))
              .filter((name) => name !== 'HEAD');
            return { behind, branches };
          }),
      });
    }),
  );
