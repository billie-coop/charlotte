import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Cause, Effect, Exit, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { gitRepoLayer } from '../../src/adapters/git';
import { adaptersLayer } from '../../src/adapters/load';
import { githubCiContext } from '../../src/github/index';
import { forgeAdapterOf } from '../../src/ops/forge';
import { Adapters } from '../../src/ports/Adapter';

let dir = '';
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const layer = () =>
  adaptersLayer.pipe(Layer.provide(gitRepoLayer(dir)), Layer.provide(NodeServices.layer));
const load = (name: string) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      return yield* (yield* Adapters).load(name);
    }).pipe(Effect.provide(layer())),
  );
const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : 'loaded';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'charlotte-adapters-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  write('package.json', '{ "name": "repo", "private": true }\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('adapters', () => {
  it("loads charlotte's own by short name", async () => {
    const exit = await load('github');
    expect(Exit.isSuccess(exit) && typeof exit.value.forge?.layer).toBe('function');
  });

  it('refuses a short name that is not one of charlotte’s', async () => {
    expect(failure(await load('gitlab'))).toContain(
      `adapter "gitlab" is not one of charlotte's (github)`,
    );
  });

  it("loads a repository's own module by its specifier, from the repository root", async () => {
    write(
      'tools/forge.mjs',
      "export const forge = { layer: () => undefined, ciContext: () => ({ actor: 'tool' }) };\n",
    );
    const exit = await load('./tools/forge.mjs');
    expect(Exit.isSuccess(exit) && exit.value.forge?.ciContext?.({})).toEqual({ actor: 'tool' });
    expect(failure(await load('./tools/missing.mjs'))).toContain(
      `adapter "./tools/missing.mjs" didn't load`,
    );
  });

  it('reads the forge a config names, and none for none', async () => {
    write('tools/empty.mjs', 'export const nothing = 1;\n');
    const forgeOf = (adapter?: string) =>
      Effect.runPromiseExit(
        forgeAdapterOf({ products: {}, ...(adapter ? { forge: { adapter } } : {}) }).pipe(
          Effect.provide(layer()),
        ),
      );
    const none = await forgeOf('none');
    expect(failure(none)).toBe('loaded');
    expect(Exit.isSuccess(none) && none.value).toBeUndefined();
    const unset = await forgeOf();
    expect(Exit.isSuccess(unset) && unset.value).toBeUndefined();
    expect(failure(await forgeOf('./tools/empty.mjs'))).toContain('has no forge');
  });

  it('reads a GitHub Actions run from its environment', () => {
    expect(
      githubCiContext({
        GITHUB_ACTOR: 'octocat',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'demo/repo',
        GITHUB_RUN_ID: '7',
      }),
    ).toEqual({ actor: 'octocat', runUrl: 'https://github.com/demo/repo/actions/runs/7' });
    expect(githubCiContext({})).toEqual({ actor: undefined, runUrl: undefined });
  });

  it('keeps adapters out of the core: only the loader reaches them, and only with import()', () => {
    const src = join(__dirname, '../../src');
    const files = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)],
      );
    const adapterDirs = ['github'];
    const offenders = files(src)
      .map((f) => relative(src, f))
      .filter((f) => !adapterDirs.some((a) => f.startsWith(`${a}/`)))
      .flatMap((f) => {
        const text = readFileSync(join(src, f), 'utf8');
        return adapterDirs.flatMap((a) => {
          const reached = new RegExp(`['"](?:\\.\\.?/)+(?:src/)?${a}/`).test(text);
          const lazily = f === 'adapters/load.ts' && !new RegExp(`from ['"][./]+${a}/`).test(text);
          return reached && !lazily ? [`${f} imports ${a}`] : [];
        });
      });
    expect(offenders).toEqual([]);
  });
});
