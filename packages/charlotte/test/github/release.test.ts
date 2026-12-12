import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Cause, Effect, Exit, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { commandDeployerLayer } from '../../src/adapters/commandDeployer';
import { forgeLayer } from '../../src/adapters/forge';
import { gitRepoLayer } from '../../src/adapters/git';
import { checkRelease, createRelease } from '../../src/github/index';
import { publishRelease } from '../../src/ops/publish';

// GitHub's API is a local server that keeps each request.
const CLI = resolve(import.meta.dirname, '../../src/github/cli.ts');
const CHARLOTTE = resolve(import.meta.dirname, '../../src/cli.ts');
let requests: { method: string; url: string; auth: string; body: unknown }[] = [];
// What the fake GitHub says: whether the tag has a release, and the token's push permission.
let github: { releaseExists: boolean; push: boolean | undefined } = {
  releaseExists: false,
  push: undefined,
};
let server: Server;
let api = '';
let dir = '';
const saved: Record<string, string | undefined> = {};

const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const write = (file: string, text: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};

beforeEach(async () => {
  requests = [];
  github = { releaseExists: false, push: undefined };
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization ?? '',
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
      });
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && req.url === '/repos/demo/lib')
        return answer(200, {
          full_name: 'demo/lib',
          ...(github.push === undefined ? {} : { permissions: { push: github.push } }),
        });
      if (req.method === 'GET' && req.url?.startsWith('/repos/demo/lib/releases/tags/'))
        return github.releaseExists
          ? answer(200, { html_url: 'https://github.example.com/demo/lib/releases/1' })
          : answer(404, { message: 'Not Found' });
      answer(201, { html_url: 'https://github.example.com/demo/lib/releases/1' });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_API_URL'])
    saved[name] = process.env[name];
  delete process.env.GITHUB_TOKEN;
  Object.assign(process.env, {
    GH_TOKEN: 'test-token',
    GITHUB_REPOSITORY: 'demo/lib',
    GITHUB_API_URL: api,
  });
  dir = mkdtempSync(join(tmpdir(), 'charlotte-github-test-'));
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  rmSync(dir, { recursive: true, force: true });
});

describe('github building blocks', () => {
  it('createRelease posts the release and resolves with its page', async () => {
    const settings = { token: 't', repository: 'demo/lib', api };
    expect(
      await createRelease({
        tag: 'v1.0.0',
        title: 'lib 1.0.0',
        notes: '- A.',
        prerelease: false,
        settings,
      }),
    ).toBe('https://github.example.com/demo/lib/releases/1');
    expect(requests).toEqual([
      {
        method: 'POST',
        url: '/repos/demo/lib/releases',
        auth: 'Bearer t',
        body: { tag_name: 'v1.0.0', name: 'lib 1.0.0', body: '- A.', prerelease: false },
      },
    ]);
  });

  it('checkRelease checks the repository and that the tag has no release, creating nothing', async () => {
    const settings = { token: 't', repository: 'demo/lib', api };
    const rejection = (p: Promise<unknown>) =>
      p.then(
        () => 'succeeded',
        (e: unknown) => String(e),
      );
    expect(await rejection(checkRelease({ tag: 'v1.0.0', settings }))).toBe('succeeded');
    github.push = false;
    expect(await rejection(checkRelease({ tag: 'v1.0.0', settings }))).toContain(
      "the token can't write to demo/lib",
    );
    github = { releaseExists: true, push: true };
    expect(await rejection(checkRelease({ tag: 'v1.0.0', settings }))).toContain(
      'demo/lib already has a release for v1.0.0',
    );
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /repos/demo/lib',
      'GET /repos/demo/lib/releases/tags/v1.0.0',
      'GET /repos/demo/lib',
      'GET /repos/demo/lib',
      'GET /repos/demo/lib/releases/tags/v1.0.0',
    ]);
  });

  it('charlotte-github release, as the release command, publishes what charlotte release passes it', async () => {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    write(
      '.charlotte/config.json',
      JSON.stringify({
        products: {
          lib: {
            tagPrefix: 'v',
            paths: ['lib/**'],
            versionFiles: [{ file: 'lib/package.json', format: 'json' }],
            changelog: 'CHANGELOG.md',
          },
        },
      }),
    );
    write('lib/package.json', '{ "version": "1.1.0-rc.1" }\n');
    write('CHANGELOG.md', '# lib changelog\n\n## 1.1.0-rc.1 (2026-12-11)\n\n- Faster.\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'lib 1.1.0-rc.1');
    const repo = gitRepoLayer(dir);
    const layer = forgeLayer({ releaseCommand: ['bun', CLI, 'release'] }).pipe(
      Layer.provide(commandDeployerLayer),
      Layer.provideMerge(repo),
      Layer.provideMerge(NodeServices.layer),
    );
    const release = async (dryRun: boolean) => {
      const exit = await Effect.runPromiseExit(
        publishRelease('v1.1.0-rc.1', { dryRun }).pipe(Effect.provide(layer)),
      );
      return Exit.isSuccess(exit) ? 'ok' : String(Cause.squash(exit.cause));
    };
    // A dry run checks the repository and the tag, and creates nothing.
    expect(await release(true)).toBe('ok');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /repos/demo/lib',
      'GET /repos/demo/lib/releases/tags/v1.1.0-rc.1',
    ]);
    requests = [];
    expect(await release(false)).toBe('ok');
    expect(requests.map((r) => r.body)).toEqual([
      { tag_name: 'v1.1.0-rc.1', name: 'lib 1.1.0-rc.1', body: '- Faster.', prerelease: true },
    ]);
  });

  it('charlotte release --dry-run runs the release command only when the config says it honours CHARLOTTE_DRY_RUN', async () => {
    git('init', '-q', '-b', 'main');
    const config = (release: Record<string, unknown>) =>
      write(
        '.charlotte/config.json',
        JSON.stringify({
          release: { command: ['bun', CLI, 'release'], ...release },
          products: {
            lib: {
              tagPrefix: 'v',
              paths: ['lib/**'],
              versionFiles: [{ file: 'lib/package.json', format: 'json' }],
              changelog: 'CHANGELOG.md',
            },
          },
        }),
      );
    write('lib/package.json', '{ "version": "1.0.0" }\n');
    write('CHANGELOG.md', '# lib changelog\n\n## 1.0.0 (2026-12-11)\n\n- First.\n');
    // Not execFileSync: the fake GitHub runs in this process and has to answer.
    const dryRun = async () =>
      (
        await promisify(execFile)('bun', [CHARLOTTE, 'release', 'v1.0.0', '--dry-run'], {
          cwd: dir,
          encoding: 'utf8',
        })
      ).stdout;
    config({});
    expect(await dryRun()).toContain(`Dry run: would run bun ${CLI} release`);
    expect(requests).toEqual([]);
    config({ dryRun: 'command' });
    expect(await dryRun()).toContain('Would publish lib 1.0.0 at v1.0.0');
    expect(requests.map((r) => r.method)).toEqual(['GET', 'GET']);
  }, 30_000);
});
