import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { gitRepoLayer } from '../../src/adapters/git';
import { commandDeployerLayer } from '../../src/adapters/commandDeployer';
import { forgeLayer, remoteWebUrl } from '../../src/adapters/forge';
import { dashSnapshot } from '../../src/ops/dash';
import { environments } from '../environments';

const command = { adapter: 'command', command: ['true'] };
const config = {
  environments,
  products: {
    site: {
      name: 'Demo Site',
      group: 'Demo',
      description: 'A site',
      labels: ['launched', 'web'],
      paths: ['apps/site/**'],
      versionFiles: [{ file: 'apps/site/package.json', format: 'json' }],
      changelog: 'apps/site/CHANGELOG.md',
      bumpConditions: [{ name: 'native', bump: 'minor', exitCode: ['false'] }],
      deploy: { site: { staging: command, production: { ...command, from: 'ci' } } },
    },
    lib: {
      labels: ['brewing'],
      paths: ['packages/lib/**'],
      versionFiles: [
        { file: 'packages/lib/package.json', format: 'json' },
        { file: 'packages/lib/build.zig.zon', format: 'zon' },
      ],
      changelog: 'packages/lib/CHANGELOG.md',
      deploy: {
        docs: {
          staging: command,
          dependsOn: [{ product: 'site', atLeast: '1.0.0' }],
        },
        migrations: { production: { ...command, from: 'anywhere' } },
        functions: { staging: command, dependsOn: [{ target: 'migrations' }] },
      },
    },
  },
};

const record = {
  version: '1.2.0',
  tag: 'site-v1.2.0',
  commit: 'abcdef1234567890',
  deployedAt: '2026-12-01T10:00:00.000Z',
  by: 'someone',
  rollback: false,
};

let dir = '';
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commitAll = (message: string) => {
  git('add', '-A');
  git('commit', '-q', '-m', message);
};

const snapshot = () =>
  Effect.runPromise(
    dashSnapshot({ remote: 'origin', branch: 'main' }).pipe(
      Effect.provide(
        forgeLayer()
          .pipe(Layer.provideMerge(commandDeployerLayer))
          .pipe(Layer.provideMerge(gitRepoLayer(dir)))
          .pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'charlotte-dash-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', 'git@github.com:demo/repo.git');
  write('.charlotte/config.json', JSON.stringify(config, null, 2));
  write('apps/site/package.json', '{ "version": "1.2.0" }\n');
  write('packages/lib/package.json', '{ "version": "0.3.0" }\n');
  write('packages/lib/build.zig.zon', '.{\n    .version = "0.3.0",\n}\n');
  write(
    '.charlotte/deploys/site.json',
    JSON.stringify({
      schemaVersion: 1,
      product: 'site',
      targets: { site: { production: record } },
    }),
  );
  commitAll('initial');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('dashSnapshot', () => {
  it('reads versions, pending change files, deploy targets and what is live', async () => {
    write('.charlotte/changes/a.md', '---\nsite: minor\nlib: none\n---\nA new page.\n');
    const { products, labels, environments: columns } = await snapshot();
    expect(labels).toEqual(['launched', 'web', 'brewing']);
    expect(columns).toEqual([
      { name: 'staging', record: 'ref' },
      { name: 'production', record: 'file' },
    ]);
    expect(products.map((p) => p.id)).toEqual(['site', 'lib']);
    expect(products[0]).toMatchObject({
      name: 'Demo Site',
      group: 'Demo',
      description: 'A site',
      version: '1.2.0',
      pending: [{ name: 'a.md', kind: 'minor', note: 'A new page.' }],
      next: { _tag: 'Release', version: '1.3.0', bump: 'minor' },
      unchecked: false,
      targets: [
        {
          name: 'site',
          deploys: [
            { environment: 'staging', from: 'anywhere', ref: { _tag: 'NoDeploy' } },
            { environment: 'production', from: 'ci', live: record },
          ],
        },
      ],
      problems: [],
    });
    expect(products[1]).toMatchObject({
      next: { _tag: 'Nothing' },
      targets: [
        {
          name: 'docs',
          deploys: [{ environment: 'staging', from: 'anywhere', ref: { _tag: 'NoDeploy' } }],
          dependsOn: ['site ≥ 1.0.0'],
        },
        {
          name: 'migrations',
          deploys: [{ environment: 'production', from: 'anywhere' }],
          dependsOn: [],
        },
        {
          name: 'functions',
          deploys: [{ environment: 'staging', from: 'anywhere', ref: { _tag: 'NoDeploy' } }],
          dependsOn: ['migrations'],
        },
      ],
    });
    expect(products[1]?.targets[1]?.deploys[0]?.live).toBeUndefined();
    // Only the dependency on another product is a link; functions → migrations stays a target's.
    expect(products[1]?.needs).toEqual([
      { product: 'site', deploys: [{ from: 'docs' }], releaseAfter: false },
    ]);
    expect(products[0]?.needs).toEqual([]);
    expect(products[0]?.sharesPaths).toEqual([]);
  });

  it('marks a release below a bump condition unchecked, without running it', async () => {
    write('.charlotte/changes/a.md', '---\nsite: patch\n---\nA fix.\n');
    const { products } = await snapshot();
    expect(products[0]).toMatchObject({
      next: { _tag: 'Release', version: '1.2.1', bump: 'patch' },
      unchecked: true,
    });
  });

  it('links each change file to the commit that added it, on main or else on HEAD', async () => {
    write('.charlotte/changes/merged.md', '---\nsite: minor\n---\nMerged.\n');
    commitAll('merged');
    const merged = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    write('.charlotte/changes/branch.md', '---\nsite: patch\n---\nOn a branch.\n');
    commitAll('branch');
    const onBranch = git('rev-parse', 'HEAD');
    write('.charlotte/changes/local.md', '---\nsite: patch\n---\nNot committed.\n');
    const { products } = await snapshot();
    expect(products[0]?.pending).toEqual([
      {
        name: 'branch.md',
        kind: 'patch',
        note: 'On a branch.',
        commit: onBranch,
        url: `https://github.com/demo/repo/commit/${onBranch}`,
      },
      { name: 'local.md', kind: 'patch', note: 'Not committed.' },
      {
        name: 'merged.md',
        kind: 'minor',
        note: 'Merged.',
        commit: merged,
        url: `https://github.com/demo/repo/commit/${merged}`,
      },
    ]);
  });

  it("places each target's staging against the local copy of the remote branch, without fetching", async () => {
    const deployed = git('rev-parse', 'HEAD');
    write('apps/site/index.html', 'new');
    commitAll('more');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/deploys/staging/site/site', deployed);
    // lib has no target named site, so this ref is nobody's.
    git('update-ref', 'refs/deploys/staging/lib/site', deployed);
    const { products } = await snapshot();
    expect(products[0]?.targets[0]?.deploys[0]?.ref).toEqual({
      _tag: 'Compared',
      commit: deployed,
      onMain: true,
      branches: ['main'],
      behind: 1,
    });
    expect(products[1]?.targets[0]?.deploys[0]?.ref).toEqual({ _tag: 'NoDeploy' });
  });

  it('reports a product it cannot read without failing the rest', async () => {
    write('packages/lib/package.json', '{ "version": "0.4.0" }\n');
    write('.charlotte/changes/broken.md', 'no front matter\n');
    const { products, invalidChanges } = await snapshot();
    expect(products[0]?.version).toBe('1.2.0');
    expect(products[1]?.version).toBeUndefined();
    expect(products[1]?.problems.join('\n')).toContain('version files disagree');
    expect(invalidChanges).toEqual([
      { name: 'broken.md', reason: 'has no front matter between --- lines' },
    ]);
  });
});

describe('remoteWebUrl', () => {
  it('reads every form of a remote URL', () => {
    for (const remote of [
      'git@github.com:owner/repo.git',
      'ssh://git@github.com/owner/repo',
      'https://github.com/owner/repo.git',
      'https://github.com/owner/repo',
    ])
      expect(remoteWebUrl(remote)).toBe('https://github.com/owner/repo');
    expect(remoteWebUrl('https://git.example.com:8443/team/app.git')).toBe(
      'https://git.example.com/team/app',
    );
    expect(remoteWebUrl('git@gitlab.example.com:group/sub/app.git')).toBe(
      'https://gitlab.example.com/group/sub/app',
    );
    expect(remoteWebUrl('/local/path')).toBeUndefined();
  });
});
