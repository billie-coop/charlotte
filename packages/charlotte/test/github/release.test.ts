import { execFileSync } from 'node:child_process';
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
import { createRelease } from '../../src/github/index';
import { publishRelease } from '../../src/ops/publish';

// GitHub's API is a local server that keeps each request.
const CLI = resolve(import.meta.dirname, '../../src/github/cli.ts');
let requests: { method: string; url: string; auth: string; body: unknown }[] = [];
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
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization ?? '',
        body: JSON.parse(text) as unknown,
      });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ html_url: 'https://github.example.com/demo/lib/releases/1' }));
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
    const exit = await Effect.runPromiseExit(
      publishRelease('v1.1.0-rc.1').pipe(Effect.provide(layer)),
    );
    expect(Exit.isSuccess(exit) ? 'ok' : String(Cause.squash(exit.cause))).toBe('ok');
    expect(requests.map((r) => r.body)).toEqual([
      { tag_name: 'v1.1.0-rc.1', name: 'lib 1.1.0-rc.1', body: '- Faster.', prerelease: true },
    ]);
  });
});
