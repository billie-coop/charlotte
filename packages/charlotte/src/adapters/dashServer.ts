/**
 * `charlotte dash`'s server: one page, and `/events`, which pushes the
 * products again whenever a watched file changes. Watches `.charlotte/`, the
 * version files' folders, and the git refs a fetch or deploy moves.
 */
import { createServer, type ServerResponse } from 'node:http';
import { Effect, Fiber, FileSystem, Path, Queue, Stream } from 'effect';
import { dashSnapshot } from '../ops/dash';
import { renderDashBody, renderDashError, renderDashPage } from '../ops/dashView';
import { loadConfig } from '../ops/workspace';
import { Repo } from '../ports/Repo';
import { run } from './run';

/** Folders to watch, each with the names in it that matter; `undefined` takes every change. */
type WatchList = ReadonlyMap<string, ReadonlySet<string> | undefined>;

/** Wait this long after a change for the rest of a burst (an editor's save, a release commit). */
const SETTLE_MS = 150;
/** A comment line now and then, so proxies keep the event stream open. */
const KEEPALIVE_MS = 25_000;

const sseUpdate = (body: string) => `event: update\ndata: ${JSON.stringify(body)}\n\n`;

export const serveDash = Effect.fn('Charlotte.serveDash')(function* (options: {
  readonly port: number;
  readonly host: string;
  readonly remote: string;
  readonly branch: string;
  /** Called once the server listens. */
  readonly onListening: (url: string) => Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* (yield* Repo).root;
  const gitDir = path.resolve(
    root,
    (yield* run({
      command: 'git',
      args: ['rev-parse', '--git-common-dir'],
      cwd: root,
    })).stdout.trim(),
  );

  const render = dashSnapshot(options).pipe(
    Effect.map(renderDashBody),
    Effect.catch((e) => Effect.succeed(renderDashError(e.message))),
  );
  let body = yield* render;
  const title = `charlotte · ${path.basename(root)}`;
  const clients = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(sseUpdate(body));
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.url === '/' || req.url?.startsWith('/?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(renderDashPage({ title, body }));
      return;
    }
    res.writeHead(404).end();
  });

  yield* Effect.acquireRelease(
    Effect.callback<void, Error>((resume) => {
      server.once('error', (e) => resume(Effect.fail(e)));
      server.listen(options.port, options.host, () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        for (const res of clients) res.end();
        server.close(() => resume(Effect.void));
      }),
  );
  const keepalive = setInterval(() => {
    for (const res of clients) res.write(': keepalive\n\n');
  }, KEEPALIVE_MS);
  yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(keepalive)));

  const changed = yield* Queue.unbounded<void>();
  const watchList = Effect.gen(function* () {
    const list = new Map<string, Set<string> | undefined>([
      [path.resolve(root, '.charlotte'), undefined],
      [gitDir, new Set(['packed-refs', 'FETCH_HEAD'])],
      [path.join(gitDir, 'refs'), undefined],
    ]);
    const config = yield* loadConfig().pipe(Effect.option);
    if (config._tag === 'Some')
      for (const product of Object.values(config.value.products))
        for (const file of product.versionFiles) {
          const dir = path.dirname(path.resolve(root, file.file));
          const names = list.get(dir) ?? new Set<string>();
          names.add(path.basename(file.file));
          list.set(dir, names);
        }
    return list as WatchList;
  });

  const watchFolder = (dir: string, names: ReadonlySet<string> | undefined) =>
    fs.watch(dir, { recursive: names === undefined }).pipe(
      Stream.filter((e) => names === undefined || names.has(path.basename(e.path))),
      Stream.runForEach(() => Queue.offer(changed, undefined)),
      // A folder that isn't there (no deploys yet) or goes away just isn't watched.
      Effect.ignore,
    );

  let watching: WatchList = new Map();
  let watchers: Effect.Effect<void> = Effect.void;
  const rewatch = Effect.gen(function* () {
    const next = yield* watchList;
    const same =
      next.size === watching.size &&
      [...next].every(([dir, names]) => {
        const had = watching.get(dir);
        return (
          watching.has(dir) &&
          (names === undefined
            ? had === undefined
            : had !== undefined && names.size === had.size && [...names].every((n) => had.has(n)))
        );
      });
    if (same) return;
    yield* watchers;
    const fibers = yield* Effect.forEach([...next], ([dir, names]) =>
      Effect.forkChild(watchFolder(dir, names)),
    );
    watchers = Effect.forEach(fibers, Fiber.interrupt, { discard: true });
    watching = next;
  });
  yield* rewatch;
  yield* Effect.addFinalizer(() => Effect.suspend(() => watchers));

  yield* options.onListening(
    `http://${options.host === '0.0.0.0' ? 'localhost' : options.host}:${options.port}/`,
  );

  // Each burst of changes becomes one refresh; only a changed page is sent.
  return yield* Effect.forever(
    Effect.gen(function* () {
      yield* Queue.take(changed);
      yield* Effect.sleep(SETTLE_MS);
      yield* Queue.clear(changed);
      yield* rewatch;
      const fresh = yield* render;
      if (fresh === body) return;
      body = fresh;
      for (const res of clients) res.write(sseUpdate(body));
    }),
  );
});
