import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Cause, Effect, Exit, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { commandDeployerLayer } from '../../src/adapters/commandDeployer';
import { processCommandsLayer } from '../../src/adapters/commands';
import { gitRepoLayer } from '../../src/adapters/git';
import { publishPackage } from '../../src/npm/index';
import { deploy } from '../../src/ops/deploy';
import { environments } from '../environments';

// npm on PATH is a shim: `view` and `publish` are logged and faked (nothing is published
// and nothing is asked of the registry); everything else is the real npm.
const CLI = resolve(import.meta.dirname, '../../src/npm/cli.ts');
let root = '';
let dir = '';
let log = '';
let path = '';
let cwd = '';

const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const write = (file: string, text: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify(
    {
      name: '@example/lib',
      version: '1.0.0',
      main: 'index.js',
      devDependencies: { 'left-pad': '1.3.0' },
      ...extra,
    },
    null,
    2,
  )}\n`;
const setUp = (extra: Record<string, unknown> = {}) => {
  write('packages/lib/package.json', manifest(extra));
  write('packages/lib/index.js', 'exports.answer = 42;\n');
};
const npmCalls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : 'succeeded';
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => 'succeeded',
    (e: unknown) => String(e),
  );

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'charlotte-npm-test-'));
  dir = join(root, 'work');
  log = join(root, 'npm.log');
  const shims = join(root, 'bin');
  mkdirSync(shims);
  const realNpm = execFileSync('which', ['npm'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(shims, 'npm'),
    `#!/bin/sh
case "$1" in
  view) echo "$@" >> "${log}"; [ -n "$FAKE_ON_NPM" ] && echo 1.0.0; exit 0 ;;
  publish) echo "$@" >> "${log}"; exit 0 ;;
  *) exec "${realNpm}" "$@" ;;
esac
`,
  );
  chmodSync(join(shims, 'npm'), 0o755);
  path = process.env.PATH ?? '';
  process.env.PATH = `${shims}:${path}`;
  mkdirSync(dir);
  cwd = process.cwd();
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(cwd);
  process.env.PATH = path;
  delete process.env.FAKE_ON_NPM;
  rmSync(root, { recursive: true, force: true });
});

describe('npm building blocks', () => {
  it('packs without devDependencies, tries the tarball, and publishes it', async () => {
    setUp();
    expect(
      await rejection(
        publishPackage({
          package: 'packages/lib',
          version: '1.0.0',
          prerelease: '',
          smoke: 'node -e "if (require(\'@example/lib\').answer !== 42) process.exit(1)"',
          provenance: true,
        }),
      ),
    ).toBe('succeeded');
    const [view, publish] = npmCalls();
    expect(view).toBe('view @example/lib@1.0.0 version');
    expect(publish).toMatch(
      /^publish \S+\/example-lib-1\.0\.0\.tgz --access public --tag latest --provenance$/,
    );
    // package.json is put back as it was.
    expect(readFileSync(join(dir, 'packages/lib/package.json'), 'utf8')).toBe(manifest());
  }, 60_000);

  it('refuses the wrong version, one already on npm, and a workspace: version left in', async () => {
    setUp({ dependencies: { other: 'workspace:*' } });
    expect(
      await rejection(publishPackage({ package: 'packages/lib', version: '2.0.0' })),
    ).toContain('packages/lib/package.json is 1.0.0, not 2.0.0');
    process.env.FAKE_ON_NPM = '1';
    expect(await rejection(publishPackage({ package: 'packages/lib' }))).toContain(
      '@example/lib@1.0.0 is already on npm',
    );
    delete process.env.FAKE_ON_NPM;
    expect(await rejection(publishPackage({ package: 'packages/lib' }))).toContain(
      'a workspace: or catalog: version is left',
    );
    expect(npmCalls().filter((c) => c.startsWith('publish'))).toEqual([]);
  }, 60_000);

  it('checks named exports in every import style, and refuses one that is missing', async () => {
    setUp();
    expect(await rejection(publishPackage({ package: 'packages/lib', exports: ['answer'] }))).toBe(
      'succeeded',
    );
    expect(
      await rejection(
        publishPackage({ package: 'packages/lib', imports: ['cjs'], exports: ['answer', 'nope'] }),
      ),
    ).toContain('exited 1');
    expect(npmCalls().filter((c) => c.startsWith('publish'))).toHaveLength(1);
  }, 60_000);
});

describe('charlotte-npm publish, as a deploy command', () => {
  const run = (dryRun: boolean) => {
    const repo = gitRepoLayer(dir);
    return Effect.runPromiseExit(
      deploy({
        product: 'lib',
        environment: 'production',
        rollback: false,
        dryRun,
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
  };
  const repoWith = (prerelease: string) => {
    const version = prerelease === '' ? '1.0.0' : `1.0.0-${prerelease}`;
    write(
      '.charlotte/config.json',
      JSON.stringify({
        environments,
        products: {
          lib: {
            tagPrefix: 'v',
            paths: ['packages/lib/**'],
            versionFiles: [{ file: 'packages/lib/package.json', format: 'json' }],
            changelog: 'CHANGELOG.md',
            deploy: {
              npm: {
                production: {
                  adapter: 'command',
                  command: [
                    'bun',
                    CLI,
                    'publish',
                    '--package',
                    'packages/lib',
                    '--imports',
                    'cjs',
                    '--export',
                    'answer',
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
    setUp({ version });
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'remote.git')]);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'tag.gpgsign', 'false');
    git('remote', 'add', 'origin', join(root, 'remote.git'));
    git('add', '-A');
    git('commit', '-q', '-m', `lib ${version}`);
    git('tag', '-a', `v${version}`, '-m', `v${version}`);
    git('push', '-q', 'origin', 'main', '--tags');
  };

  it('goes as far as npm publish --dry-run on a dry run, then publishes a pre-release to next', async () => {
    repoWith('rc.1');
    expect(failure(await run(true))).toBe('succeeded');
    expect(npmCalls()[1]).toMatch(/--tag next --dry-run$/);
    expect(failure(await run(false))).toBe('succeeded');
    expect(npmCalls()[3]).toMatch(/--tag next$/);
    expect(git('--git-dir', join(root, 'remote.git'), 'log', '-1', '--format=%s', 'main')).toBe(
      'deploy: lib 1.0.0-rc.1 to production (npm)',
    );
  }, 60_000);
});
