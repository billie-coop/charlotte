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
import { processCommandsLayer } from '../../src/adapters/commands';
import { gitRepoLayer } from '../../src/adapters/git';
import { type GithubSettings, runWorkflow } from '../../src/github/index';
import { deploy } from '../../src/ops/deploy';
import { environments } from '../environments';

// GitHub's API is a local server: it answers what the blocks ask, and keeps each request.
const CLI = resolve(import.meta.dirname, '../../src/github/cli.ts');
const RUN = 'https://github.example.com/demo/site/actions/runs/7';
const WF = '/repos/demo/site/actions/workflows/docs.yml';
interface Request {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}
let requests: Request[] = [];
let github = {
  dispatchStatus: 200,
  /** The run's state each time it's asked for, the last one repeated. */
  states: [] as { status: string; conclusion: string | null }[],
  workflowState: 'active',
};
let server: Server;
let settings: GithubSettings;
let root = '';
const saved: Record<string, string | undefined> = {};

const answer = (req: Request): [number, unknown] => {
  if (req.method === 'GET' && req.url === '/repos/demo/site')
    return [200, { default_branch: 'trunk' }];
  if (req.method === 'GET' && req.url === WF)
    return [200, { name: 'Deploy docs', state: github.workflowState }];
  if (req.method === 'POST' && req.url === `${WF}/dispatches`)
    return github.dispatchStatus === 200
      ? [200, { workflow_run_id: 7, run_url: 'https://api.example.com/x', html_url: RUN }]
      : [github.dispatchStatus, undefined];
  if (req.method === 'GET' && req.url.startsWith(`${WF}/runs?`)) {
    const dispatch = requests.find((r) => r.method === 'POST')?.body as
      | { inputs: Record<string, string> }
      | undefined;
    return [
      200,
      {
        workflow_runs: [
          { id: 6, html_url: 'other', status: 'queued', conclusion: null, display_title: 'Docs' },
          {
            id: 7,
            html_url: RUN,
            status: 'queued',
            conclusion: null,
            display_title: `Docs ${dispatch?.inputs.id ?? ''}`,
          },
        ],
      },
    ];
  }
  if (req.method === 'GET' && req.url === '/repos/demo/site/actions/runs/7') {
    const asked = requests.filter((r) => r.url === req.url).length;
    return [
      200,
      { id: 7, html_url: RUN, ...github.states[Math.min(asked, github.states.length) - 1] },
    ];
  }
  return [404, { message: 'Not Found' }];
};
const quick = (o: Parameters<typeof runWorkflow>[0]) =>
  runWorkflow({ settings, pollInterval: '5 millis', ...o }).then(
    () => 'succeeded',
    (e: unknown) => String(e),
  );
const posts = () => requests.filter((r) => r.method === 'POST');

beforeEach(async () => {
  requests = [];
  github = {
    dispatchStatus: 200,
    states: [
      { status: 'queued', conclusion: null },
      { status: 'in_progress', conclusion: null },
      { status: 'completed', conclusion: 'success' },
    ],
    workflowState: 'active',
  };
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      const request = {
        method: req.method ?? '',
        url: req.url ?? '',
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
      };
      requests.push(request);
      const [status, body] = answer(request);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  settings = {
    token: 't',
    repository: 'demo/site',
    api: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  root = mkdtempSync(join(tmpdir(), 'charlotte-workflow-test-'));
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  rmSync(root, { recursive: true, force: true });
});

describe('github workflow blocks', () => {
  it('dispatches on the default branch, follows the run it started, and succeeds when it does', async () => {
    expect(await quick({ workflow: 'docs.yml', inputs: { ref: 'v1.2.0' } })).toBe('succeeded');
    expect(posts()).toEqual([
      {
        method: 'POST',
        url: `${WF}/dispatches`,
        body: { ref: 'trunk', inputs: { ref: 'v1.2.0' }, return_run_details: true },
      },
    ]);
    expect(requests.filter((r) => r.url.endsWith('/runs/7'))).toHaveLength(3);
  });

  it('fails when the run fails', async () => {
    github.states = [{ status: 'completed', conclusion: 'failure' }];
    expect(await quick({ workflow: 'docs.yml', ref: 'main' })).toContain(`${RUN} ended failure`);
  });

  it('on a dry run checks the workflow and dispatches nothing', async () => {
    expect(await quick({ workflow: 'docs.yml', ref: 'main', dryRun: true })).toBe('succeeded');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([`GET ${WF}`]);
    github.workflowState = 'disabled_manually';
    expect(await quick({ workflow: 'docs.yml', ref: 'main', dryRun: true })).toContain(
      'is disabled_manually',
    );
  });

  it("finds the run by its run-name input when GitHub doesn't say which it started, or says how to", async () => {
    github.dispatchStatus = 204;
    expect(await quick({ workflow: 'docs.yml', ref: 'main' })).toContain(
      'Name an input the workflow puts in its run-name',
    );
    requests = [];
    expect(await quick({ workflow: 'docs.yml', ref: 'main', runNameInput: 'id' })).toBe(
      'succeeded',
    );
    expect(posts()[0]?.body).toMatchObject({
      inputs: { id: expect.stringMatching(/^charlotte-/) },
    });
  });
});

describe('charlotte-github run-workflow, as a deploy command', () => {
  it('fills {tag} from the deploy and records the deploy once the run succeeds', async () => {
    github.states = [{ status: 'completed', conclusion: 'success' }];
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_API_URL'])
      saved[name] = process.env[name];
    delete process.env.GITHUB_TOKEN;
    Object.assign(process.env, {
      GH_TOKEN: 't',
      GITHUB_REPOSITORY: 'demo/site',
      GITHUB_API_URL: settings.api,
    });
    const dir = join(root, 'work');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'remote.git')]);
    mkdirSync(dir);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    git('remote', 'add', 'origin', join(root, 'remote.git'));
    write(
      '.charlotte/config.json',
      JSON.stringify({
        environments,
        products: {
          site: {
            tagPrefix: 'v',
            paths: ['site/**'],
            versionFiles: [{ file: 'site/package.json', format: 'json' }],
            changelog: 'CHANGELOG.md',
            deploy: {
              docs: {
                production: {
                  adapter: 'command',
                  command: [
                    'bun',
                    CLI,
                    'run-workflow',
                    'docs.yml',
                    '--ref',
                    'main',
                    '--input',
                    'ref={tag}',
                  ],
                  dryRun: 'command',
                  from: 'anywhere',
                },
              },
            },
          },
        },
      }),
    );
    write('site/package.json', '{ "name": "site", "version": "1.2.0" }\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'site 1.2.0');
    git('tag', '-a', 'v1.2.0', '-m', 'v1.2.0');
    git('push', '-q', 'origin', 'main', '--tags');
    const repo = gitRepoLayer(dir);
    const exit = await Effect.runPromiseExit(
      deploy({
        product: 'site',
        environment: 'production',
        rollback: false,
        dryRun: false,
        remote: 'origin',
        branch: 'main',
        context: { inCi: false },
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            repo,
            commandDeployerLayer.pipe(Layer.provide(repo)),
            processCommandsLayer.pipe(Layer.provide(repo)),
          ).pipe(Layer.provideMerge(NodeServices.layer)),
        ),
      ),
    );
    expect(Exit.isSuccess(exit) ? 'ok' : String(Cause.squash(exit.cause))).toBe('ok');
    expect(posts()[0]?.body).toEqual({
      ref: 'main',
      inputs: { ref: 'v1.2.0' },
      return_run_details: true,
    });
    expect(git('--git-dir', join(root, 'remote.git'), 'log', '-1', '--format=%s', 'main')).toBe(
      'deploy: site 1.2.0 to production (docs)',
    );
  }, 30_000);
});
