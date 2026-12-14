import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Cause, Effect, Exit, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { commandDeployerLayer } from '../../src/adapters/commandDeployer';
import { processCommandsLayer } from '../../src/adapters/commands';
import { gitRepoLayer } from '../../src/adapters/git';
import { type DeployContext, type DeployEvent, deploy } from '../../src/ops/deploy';
import { status } from '../../src/ops/inspect';
import { environments } from '../environments';

// Each deploy appends its environment and version to deployed.log, outside the repo, a pre-release's `pre=`, and `dry` on a dry run.
const logCommand = (log: string) => [
  'node',
  '-e',
  `require('fs').appendFileSync(${JSON.stringify(log)}, process.env.CHARLOTTE_ENVIRONMENT + ' ' + (process.env.CHARLOTTE_VERSION ?? process.env.CHARLOTTE_COMMIT) + (process.env.CHARLOTTE_PRERELEASE ? ' pre=' + process.env.CHARLOTTE_PRERELEASE : '') + (process.env.CHARLOTTE_DRY_RUN ? ' dry' : '') + '\\n')`,
];

let root = '';
let dir = '';
let remote = '';
let log = '';
/** What the last deploys told their caller, in order. */
let events: DeployEvent[] = [];

const config = () => ({
  environments,
  products: {
    db: {
      paths: ['apps/db/**'],
      versionFiles: [{ file: 'apps/db/package.json', format: 'json' }],
      changelog: 'apps/db/CHANGELOG.md',
      deploy: {
        migrations: {
          staging: { adapter: 'command', command: logCommand(log) },
          production: {
            adapter: 'command',
            command: logCommand(log),
            from: 'anywhere',
            rollback: 'refuse',
          },
        },
      },
    },
    // Two staging targets, each with its own ref.
    api: {
      paths: ['apps/api/**'],
      versionFiles: [{ file: 'apps/db/package.json', format: 'json' }],
      changelog: 'apps/api/CHANGELOG.md',
      deploy: {
        migrations: { staging: { adapter: 'command', command: logCommand(log) } },
        functions: { staging: { adapter: 'command', command: logCommand(log) } },
      },
    },
    feeds: {
      paths: ['apps/feeds/**'],
      versionFiles: [{ file: 'apps/site/package.json', format: 'json' }],
      changelog: 'apps/feeds/CHANGELOG.md',
      deploy: {
        feeds: {
          production: {
            adapter: 'command',
            command: logCommand(log),
            from: 'anywhere',
            deploys: 'main',
          },
        },
      },
    },
    site: {
      paths: ['apps/site/**'],
      versionFiles: [{ file: 'apps/site/package.json', format: 'json' }],
      changelog: 'apps/site/CHANGELOG.md',
      deploy: {
        site: {
          staging: { adapter: 'command', command: logCommand(log) },
          production: { adapter: 'command', command: logCommand(log), from: 'ci' },
          dependsOn: [{ product: 'db', atLeast: '1.1.0' }],
        },
      },
    },
  },
});

const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const git = (...args: string[]) => gitIn(dir, ...args);
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commitAll = (message: string) => {
  git('add', '-A');
  git('commit', '-q', '-m', message);
};
const tag = (name: string) => git('tag', '-a', name, '-m', name);
/** A release commit on the newest main, tagged and pushed, as the Release workflow does it. */
const release = (product: string, version: string) => {
  git('checkout', '-q', 'main');
  git('fetch', '-q', 'origin');
  git('merge', '-q', '--ff-only', 'origin/main');
  write(`apps/${product}/package.json`, `{ "version": "${version}" }\n`);
  commitAll(`release ${product} ${version}`);
  tag(`${product}-v${version}`);
  git('push', '-q', 'origin', 'HEAD:main', '--tags');
};
const remoteFile = (path: string) => {
  try {
    return gitIn(remote, 'show', `main:${path}`);
  } catch {
    return undefined;
  }
};
const deployed = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);

const layer = () => {
  const repo = gitRepoLayer(dir);
  return Layer.mergeAll(
    repo,
    commandDeployerLayer.pipe(Layer.provide(repo)),
    processCommandsLayer.pipe(Layer.provide(repo)),
  ).pipe(Layer.provideMerge(NodeServices.layer));
};

const ci: DeployContext = { inCi: true, actor: 'ci-bot', runUrl: 'https://ci/run/1' };
const laptop: DeployContext = { inCi: false };

const run = (options: {
  product: string;
  environment: string;
  target?: string;
  rollback?: boolean;
  dryRun?: boolean;
  recordOnly?: boolean;
  recordOut?: string;
  context?: DeployContext;
}) =>
  Effect.runPromiseExit(
    deploy({
      product: options.product,
      environment: options.environment,
      target: options.target,
      rollback: options.rollback ?? false,
      dryRun: options.dryRun ?? false,
      recordOnly: options.recordOnly,
      remote: 'origin',
      branch: 'main',
      recordOut: options.recordOut,
      context: options.context ?? ci,
      onEvent: (event) => Effect.sync(() => events.push(event)),
    }).pipe(Effect.provide(layer())),
  );

const refusal = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? JSON.stringify(exit.cause) : 'succeeded';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'charlotte-deploy-'));
  dir = join(root, 'work');
  remote = join(root, 'remote.git');
  log = join(root, 'deployed.log');
  events = [];
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('remote', 'add', 'origin', remote);
  write('.charlotte/config.json', JSON.stringify(config(), null, 2));
  write('apps/db/package.json', '{ "version": "1.0.0" }\n');
  write('apps/site/package.json', '{ "version": "2.0.0" }\n');
  commitAll('start');
  tag('db-v1.0.0');
  tag('site-v2.0.0');
  git('push', '-q', 'origin', 'main', '--tags');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const remoteRef = (ref: string) => {
  try {
    return gitIn(remote, 'rev-parse', '-q', '--verify', ref);
  } catch {
    return undefined;
  }
};
const statusOf = async (fetch: boolean) => {
  const exit = await Effect.runPromiseExit(
    status({ remote: 'origin', branch: 'main', fetch }).pipe(Effect.provide(layer())),
  );
  if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
  return exit.value;
};
/** Each product's deploy refs in staging, by target. */
const stagingStatus = async (fetch = true) =>
  Object.fromEntries(
    (await statusOf(fetch)).products.map((p) => [
      p.id,
      p.refs &&
        Object.fromEntries(
          p.refs.filter((r) => r.environment === 'staging').map((r) => [r.target, r.status]),
        ),
    ]),
  );

describe('staging', () => {
  it('deploys any commit, points the staging ref at it, and records no file', async () => {
    const exit = await run({ product: 'site', environment: 'staging', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(deployed()).toEqual([`staging ${git('rev-parse', 'HEAD')}`]);
    expect(remoteRef('refs/deploys/staging/site/site')).toBe(git('rev-parse', 'HEAD'));
    expect(remoteFile('.charlotte/deploys/site.json')).toBeUndefined();
  });

  it('moves the ref to a branch, and back to an older main commit', async () => {
    const mainCommit = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature');
    write('apps/site/page.html', 'new\n');
    commitAll('feature work');
    await run({ product: 'site', environment: 'staging', context: laptop });
    expect(remoteRef('refs/deploys/staging/site/site')).toBe(git('rev-parse', 'HEAD'));

    git('checkout', '-q', 'main');
    await run({ product: 'site', environment: 'staging', context: laptop });
    expect(remoteRef('refs/deploys/staging/site/site')).toBe(mainCommit);
  });

  it('writes the ref to move for a later job in CI, and pushes nothing', async () => {
    const out = join(root, 'ref.json');
    const exit = await run({ product: 'site', environment: 'staging', recordOut: out });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(remoteRef('refs/deploys/staging/site/site')).toBeUndefined();
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      ref: 'refs/deploys/staging/site/site',
      commit: git('rev-parse', 'HEAD'),
    });
  });

  it("moves only the deployed target's ref", async () => {
    const start = git('rev-parse', 'HEAD');
    await run({ product: 'api', target: 'migrations', environment: 'staging', context: laptop });
    write('apps/api/x.sql', 'select 1;\n');
    commitAll('more');
    await run({ product: 'api', target: 'functions', environment: 'staging', context: laptop });
    expect(remoteRef('refs/deploys/staging/api/migrations')).toBe(start);
    expect(remoteRef('refs/deploys/staging/api/functions')).toBe(git('rev-parse', 'HEAD'));
  });

  it('runs and moves nothing on a dry run', async () => {
    await run({ product: 'site', environment: 'staging', dryRun: true, context: laptop });
    expect(deployed()).toEqual([]);
    expect(remoteRef('refs/deploys/staging/site/site')).toBeUndefined();
  });

  it('moves nothing when the deploy fails', async () => {
    const cfg = config();
    cfg.products.site.deploy.site.staging.command = ['node', '-e', 'process.exit(3)'];
    write('.charlotte/config.json', JSON.stringify(cfg, null, 2));
    commitAll('failing deploy');
    const exit = await run({ product: 'site', environment: 'staging', context: laptop });
    expect(refusal(exit)).toContain('exited 3');
    expect(remoteRef('refs/deploys/staging/site/site')).toBeUndefined();
  });
});

describe('status', () => {
  it('shows each staging commit, its branch when it isn’t on main, and how far behind main it is', async () => {
    expect(await stagingStatus()).toEqual({
      db: { migrations: { _tag: 'NoDeploy' } },
      api: { migrations: { _tag: 'NoDeploy' }, functions: { _tag: 'NoDeploy' } },
      feeds: undefined,
      site: { site: { _tag: 'NoDeploy' } },
    });

    const start = git('rev-parse', 'HEAD');
    await run({ product: 'db', target: 'migrations', environment: 'staging', context: laptop });
    git('checkout', '-q', '-b', 'feature');
    write('apps/site/page.html', 'new\n');
    commitAll('feature work');
    git('push', '-q', 'origin', 'feature');
    await run({ product: 'site', environment: 'staging', context: laptop });
    const feature = git('rev-parse', 'HEAD');
    expect(await stagingStatus()).toMatchObject({
      db: { migrations: { _tag: 'Compared', commit: start, onMain: true, behind: 0 } },
      api: { migrations: { _tag: 'NoDeploy' }, functions: { _tag: 'NoDeploy' } },
      site: {
        site: {
          _tag: 'Compared',
          commit: feature,
          onMain: false,
          branches: ['feature'],
          behind: 0,
        },
      },
    });

    release('db', '1.1.0');
    // A fresh clone has none of the refs until charlotte fetches them.
    const clone = join(root, 'clone');
    execFileSync('git', ['clone', '-q', remote, clone]);
    expect(gitIn(clone, 'for-each-ref', 'refs/deploys')).toBe('');
    dir = clone;
    // Without --fetch it reads only what's local, and says when that was fetched.
    expect(await stagingStatus(false)).toMatchObject({ db: { migrations: { _tag: 'NoDeploy' } } });
    expect((await statusOf(false)).lastFetched).toBeUndefined();
    expect(await stagingStatus()).toMatchObject({
      db: { migrations: { _tag: 'Compared', commit: start, onMain: true, behind: 1 } },
      site: { site: { _tag: 'Compared', commit: feature, onMain: false, behind: 1 } },
    });
    expect((await statusOf(false)).lastFetched).toBeInstanceOf(Date);
  });

  it('fetches the per-target refs over a local ref in the one-per-product shape', async () => {
    const start = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/deploys/staging/db', start);
    await run({ product: 'db', target: 'migrations', environment: 'staging', context: laptop });
    expect(await stagingStatus()).toMatchObject({
      db: { migrations: { _tag: 'Compared', commit: start } },
    });
    expect(git('for-each-ref', '--format=%(refname)', 'refs/deploys/staging/db')).toBe(
      'refs/deploys/staging/db/migrations',
    );
  });
});

describe('production', () => {
  it('records a local deploy on main, on top of whatever main has', async () => {
    // main moves on after the tag; the record goes on top without touching the checkout.
    git('checkout', '-q', '-b', 'other');
    write('notes.txt', 'later\n');
    commitAll('later work');
    git('push', '-q', 'origin', 'other:main');
    git('checkout', '-q', 'db-v1.0.0');

    const exit = await run({ product: 'db', environment: 'production', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(deployed()).toEqual(['production 1.0.0']);
    const record = JSON.parse(remoteFile('.charlotte/deploys/db.json') ?? '{}');
    expect(record.targets.migrations.production).toMatchObject({
      version: '1.0.0',
      tag: 'db-v1.0.0',
      by: 'Test',
      rollback: false,
    });
    expect(remoteFile('notes.txt')).toBe('later');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('deploys a pre-release, telling the command its stage and number', async () => {
    release('db', '1.1.0-rc.2');
    const exit = await run({ product: 'db', environment: 'production', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(deployed()).toEqual(['production 1.1.0-rc.2 pre=rc.2']);
    expect(JSON.parse(remoteFile('.charlotte/deploys/db.json') ?? '{}')).toMatchObject({
      targets: { migrations: { production: { version: '1.1.0-rc.2', tag: 'db-v1.1.0-rc.2' } } },
    });
  });

  it('records a release that is already live without running the command, from anywhere', async () => {
    // Adopting in dependency order: db first, since site needs db 1.1.0 live.
    release('db', '1.1.0');
    expect(
      Exit.isSuccess(
        await run({ product: 'db', environment: 'production', recordOnly: true, context: laptop }),
      ),
    ).toBe(true);
    git('checkout', '-q', 'site-v2.0.0');
    // site deploys only from CI; recording what's live runs nothing, so a laptop may do it.
    const exit = await run({
      product: 'site',
      environment: 'production',
      recordOnly: true,
      context: laptop,
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(deployed()).toEqual([]);
    expect(JSON.parse(remoteFile('.charlotte/deploys/site.json') ?? '{}')).toMatchObject({
      targets: { site: { production: { version: '2.0.0', tag: 'site-v2.0.0', recordOnly: true } } },
    });
    expect(gitIn(remote, 'log', '-1', '--format=%s', 'main')).toBe(
      'deploy: site 2.0.0 to production (site, record only)',
    );
    // The usual checks still apply: an untagged commit is refused.
    git('checkout', '-q', 'main');
    git('fetch', '-q', 'origin');
    git('merge', '-q', '--ff-only', 'origin/main');
    write('apps/site/x.txt', 'x\n');
    commitAll('untagged');
    git('push', '-q', 'origin', 'main');
    const refused = await run({
      product: 'site',
      environment: 'production',
      recordOnly: true,
      context: laptop,
    });
    expect(refusal(refused)).toContain('only from a release tag');
    const staging = await run({
      product: 'site',
      environment: 'staging',
      recordOnly: true,
      context: laptop,
    });
    expect(refusal(staging)).toContain(
      "staging doesn't allow --record-only (its recordOnly is off)",
    );
  });

  it("writes a new record with the indent of the product's version file", async () => {
    write('apps/db/package.json', '{\n\t"version": "1.1.0"\n}\n');
    commitAll('release db 1.1.0');
    tag('db-v1.1.0');
    git('push', '-q', 'origin', 'main', '--tags');
    expect(
      Exit.isSuccess(await run({ product: 'db', environment: 'production', context: laptop })),
    ).toBe(true);
    expect(remoteFile('.charlotte/deploys/db.json')).toMatch(
      /^\{\n\t"schemaVersion": 1,\n\t"product"/,
    );
  });

  it("keeps an existing record's indent", async () => {
    expect(
      Exit.isSuccess(await run({ product: 'db', environment: 'production', context: laptop })),
    ).toBe(true);
    git('fetch', '-q', 'origin');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--ff-only', 'origin/main');
    const record = JSON.parse(readFileSync(join(dir, '.charlotte/deploys/db.json'), 'utf8'));
    write('.charlotte/deploys/db.json', `${JSON.stringify(record, null, 4)}\n`);
    commitAll('format the record');
    git('push', '-q', 'origin', 'main');
    release('db', '1.1.0');
    expect(
      Exit.isSuccess(await run({ product: 'db', environment: 'production', context: laptop })),
    ).toBe(true);
    const after = remoteFile('.charlotte/deploys/db.json') ?? '';
    expect(after).toMatch(/^\{\n {4}"schemaVersion": 1,/);
    expect(JSON.parse(after).targets.migrations.production.version).toBe('1.1.0');
  });

  it('refuses a commit without a release tag', async () => {
    write('apps/db/x.sql', 'select 1;\n');
    commitAll('untagged');
    const exit = await run({ product: 'db', environment: 'production', context: laptop });
    expect(refusal(exit)).toContain('only from a release tag');
    expect(deployed()).toEqual([]);
  });

  it('refuses a CI-only deploy outside CI', async () => {
    const exit = await run({ product: 'site', environment: 'production', context: laptop });
    expect(refusal(exit)).toContain('only from CI');
  });

  it('needs its dependencies live at the version it asks for', async () => {
    expect(refusal(await run({ product: 'site', environment: 'production' }))).toContain(
      'no production record',
    );
    await run({ product: 'db', environment: 'production', context: laptop });
    expect(refusal(await run({ product: 'site', environment: 'production' }))).toContain(
      'needs db at 1.1.0 or newer in production; 1.0.0 is live',
    );

    release('db', '1.1.0');
    await run({ product: 'db', environment: 'production', context: laptop });
    git('checkout', '-q', 'site-v2.0.0');
    const exit = await run({
      product: 'site',
      environment: 'production',
      recordOut: join(root, 'r.json'),
    });
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it('needs another of its own targets live at a matching version', async () => {
    const cfg = config();
    const step = { adapter: 'command', command: logCommand(log), from: 'anywhere' };
    const withTargets = {
      ...cfg.products,
      site: {
        ...cfg.products.site,
        deploy: {
          site: {
            ...cfg.products.site.deploy.site,
            dependsOn: [{ product: 'db', target: 'migrations', atLeast: '1.1.0' }],
          },
        },
      },
      db: {
        ...cfg.products.db,
        deploy: {
          ...cfg.products.db.deploy,
          stores: { production: step },
          update: {
            production: step,
            dependsOn: [{ target: 'stores', match: '{major}.{minor}' }],
          },
        },
      },
    };
    write(
      '.charlotte/config.json',
      JSON.stringify({ environments, products: withTargets }, null, 2),
    );
    commitAll('targets');
    git('push', '-q', 'origin', 'HEAD:main');
    release('db', '1.1.0');
    const update = () =>
      run({ product: 'db', environment: 'production', target: 'update', context: laptop });
    expect(refusal(await update())).toContain('needs db stores live in production first');
    await run({ product: 'db', environment: 'production', target: 'stores', context: laptop });
    release('db', '1.1.1');
    expect(Exit.isSuccess(await update())).toBe(true);
    release('db', '1.2.0');
    expect(refusal(await update())).toContain(
      'needs db stores live at 1.2 ({major}.{minor}) in production; 1.1.0 is live',
    );
  });

  it('writes the record for a later job in CI, and pushes nothing', async () => {
    const out = join(root, 'record.json');
    const exitDb = await run({ product: 'db', environment: 'production', context: laptop });
    expect(Exit.isSuccess(exitDb)).toBe(true);
    release('db', '1.1.0');
    await run({ product: 'db', environment: 'production', context: laptop });
    git('checkout', '-q', 'site-v2.0.0');

    const before = remoteFile('.charlotte/deploys/site.json');
    const exit = await run({ product: 'site', environment: 'production', recordOut: out });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(remoteFile('.charlotte/deploys/site.json')).toBe(before);
    const pending = JSON.parse(readFileSync(out, 'utf8'));
    expect(pending.path).toBe('.charlotte/deploys/site.json');
    expect(pending.before).toBeNull();
    expect(JSON.parse(pending.contents).targets.site.production).toMatchObject({
      version: '2.0.0',
      by: 'ci-bot',
      run: 'https://ci/run/1',
    });
  });

  it('takes an older tag only as a rollback, and only where rollback is allowed', async () => {
    release('site', '2.1.0');
    release('db', '1.1.0');
    await run({ product: 'db', environment: 'production', context: laptop });

    git('checkout', '-q', 'site-v2.0.0');
    expect(refusal(await run({ product: 'site', environment: 'production' }))).toContain(
      'not the newest release',
    );
    const out = join(root, 'r.json');
    const exit = await run({
      product: 'site',
      environment: 'production',
      rollback: true,
      recordOut: out,
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(
      JSON.parse(JSON.parse(readFileSync(out, 'utf8')).contents).targets.site.production.rollback,
    ).toBe(true);

    git('checkout', '-q', 'db-v1.0.0');
    expect(
      refusal(
        await run({ product: 'db', environment: 'production', rollback: true, context: laptop }),
      ),
    ).toContain('can’t roll back');
  });

  it('leaves the record alone when it changed on main since the deploy started', async () => {
    await run({ product: 'db', environment: 'production', context: laptop });
    // Someone else's record lands between this deploy's start and its push: simulated by a
    // deploy command that rewrites the record on main.
    const clone = join(root, 'clone');
    const sneaky = `require('child_process').execSync('git clone -q ${remote} ${clone} && cd ${clone} && git -c user.name=X -c user.email=x@x commit -q --allow-empty -m x && echo changed > .charlotte/deploys/db.json && git add -A && git -c user.name=X -c user.email=x@x commit -q -m y && git push -q origin HEAD:main')`;
    const cfg = config();
    cfg.products.db.deploy.migrations.production.command = ['node', '-e', sneaky];
    write('.charlotte/config.json', JSON.stringify(cfg, null, 2));
    release('db', '1.1.0');

    const exit = await run({ product: 'db', environment: 'production', context: laptop });
    expect(refusal(exit)).toContain('changed on main since this deploy started');
    expect(remoteFile('.charlotte/deploys/db.json')).toBe('changed');
  });

  it('records nothing when the deploy fails', async () => {
    const cfg = config();
    cfg.products.db.deploy.migrations.production.command = ['node', '-e', 'process.exit(3)'];
    write('.charlotte/config.json', JSON.stringify(cfg, null, 2));
    commitAll('failing deploy');
    tag('db-v1.1.0');
    const exit = await run({ product: 'db', environment: 'production', context: laptop });
    expect(refusal(exit)).toContain('exited 3');
    expect(remoteFile('.charlotte/deploys/db.json')).toBeUndefined();
  });

  it('deploys main’s newest commit when the deploy is identified by commit', async () => {
    const exit = await run({ product: 'feeds', environment: 'production', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    const record = JSON.parse(remoteFile('.charlotte/deploys/feeds.json') ?? '{}');
    expect(record.targets.feeds.production.version).toBeUndefined();
    expect(record.targets.feeds.production.commit).toBe(git('rev-parse', 'HEAD'));

    // main has moved on (the record commit): this checkout is no longer its tip.
    expect(
      refusal(await run({ product: 'feeds', environment: 'production', context: laptop })),
    ).toContain('only from the newest main');
    git('fetch', '-q', 'origin');
    git('merge', '-q', '--ff-only', 'origin/main');
    expect(
      refusal(
        await run({ product: 'feeds', environment: 'production', rollback: true, context: laptop }),
      ),
    ).toContain('no rollback');
  });
});

describe('what it tells as it goes', () => {
  const tags = () => events.map((e) => e._tag);
  const planOf = () => {
    const planned = events.find((e) => e._tag === 'Planned');
    if (!planned) throw new Error('no plan');
    return planned.plan;
  };

  it('staging: the plan, then the command between Started and Finished, and the ref moved from → to', async () => {
    const first = git('rev-parse', 'HEAD');
    const exit = await run({ product: 'site', environment: 'staging', context: laptop });
    expect(tags()).toEqual(['Planned', 'Started', 'Finished']);
    expect(planOf()).toMatchObject({ branch: 'main', previous: null, checks: [], commit: first });
    const finished = events[2];
    expect(finished?._tag === 'Finished' && finished.failure).toBeUndefined();
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      recorded: 'pushed',
      previous: null,
    });

    git('checkout', '-q', '-b', 'feature');
    write('apps/site/page.html', 'new\n');
    commitAll('feature work');
    events = [];
    const again = await run({ product: 'site', environment: 'staging', context: laptop });
    expect(planOf()).toMatchObject({ branch: 'feature', previous: first });
    expect(Exit.isSuccess(again) && again.value.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('production: every check and its result, and the commit that holds the record', async () => {
    release('db', '1.1.0');
    await run({ product: 'db', environment: 'production', context: laptop });
    git('checkout', '-q', 'site-v2.0.0');
    events = [];
    const exit = await run({ product: 'site', environment: 'production' });
    expect(planOf().checks).toEqual([
      { name: 'from', ok: true, detail: 'CI only; running in CI' },
      { name: 'release tag', ok: true, detail: 'site-v2.0.0 on this commit' },
      { name: 'newest', ok: true, detail: 'site-v2.0.0 is the newest release' },
      { name: 'rollback', ok: true, detail: 'no' },
      { name: 'db', ok: true, detail: '1.1.0 live, needs 1.1.0 or newer' },
    ]);
    expect(planOf()).toMatchObject({ branch: undefined, tag: 'site-v2.0.0', version: '2.0.0' });
    expect(Exit.isSuccess(exit) && exit.value.recordCommit).toBe(
      gitIn(remote, 'rev-parse', 'main'),
    );
  });

  it('a refusal shows its checks, with the failing one, and runs nothing', async () => {
    const exit = await run({ product: 'site', environment: 'production' });
    expect(Exit.isFailure(exit)).toBe(true);
    expect(tags()).toEqual(['Planned']);
    expect(planOf().checks.filter((c) => !c.ok)).toEqual([
      {
        name: 'db',
        ok: false,
        detail: 'needs db live in production first; it has no production record',
      },
    ]);
  });

  it('a rollback says which release is newer', async () => {
    release('db', '1.1.0');
    git('checkout', '-q', 'site-v2.0.0');
    write('apps/site/package.json', '{ "version": "2.1.0" }\n');
    commitAll('site 2.1.0');
    tag('site-v2.1.0');
    git('checkout', '-q', 'site-v2.0.0');
    await run({ product: 'site', environment: 'production', rollback: true });
    expect(planOf().checks.find((c) => c.name === 'rollback')).toEqual({
      name: 'rollback',
      ok: true,
      detail: 'site-v2.0.0 is older than site-v2.1.0',
    });
  });

  it('a failed command ends with Finished and its failure', async () => {
    const cfg = config();
    cfg.products.site.deploy.site.staging.command = ['node', '-e', 'process.exit(3)'];
    write('.charlotte/config.json', JSON.stringify(cfg, null, 2));
    commitAll('failing deploy');
    await run({ product: 'site', environment: 'staging', context: laptop });
    expect(tags()).toEqual(['Planned', 'Started', 'Finished']);
    const finished = events[2];
    expect(finished?._tag === 'Finished' && finished.failure).toContain('exited 3');
  });

  it('runs a command that honours CHARLOTTE_DRY_RUN on a dry run, and records nothing', async () => {
    const cfg = config();
    write(
      '.charlotte/config.json',
      JSON.stringify(
        {
          ...cfg,
          products: {
            ...cfg.products,
            db: {
              ...cfg.products.db,
              deploy: {
                migrations: {
                  staging: { ...cfg.products.db.deploy.migrations.staging, dryRun: 'command' },
                  production: {
                    ...cfg.products.db.deploy.migrations.production,
                    dryRun: 'command',
                  },
                },
              },
            },
          },
        },
        null,
        2,
      ),
    );
    commitAll('db deploys honour CHARLOTTE_DRY_RUN');
    git('push', '-q', 'origin', 'main');
    release('db', '1.1.0-rc.1');
    const prod = await run({
      product: 'db',
      environment: 'production',
      dryRun: true,
      context: laptop,
    });
    expect(Exit.isSuccess(prod)).toBe(true);
    expect(tags()).toEqual(['Planned', 'Started', 'Finished']);
    expect(planOf().runsOnDryRun).toBe(true);
    await run({ product: 'db', environment: 'staging', dryRun: true, context: laptop });
    // The same environment as a real deploy, version and stage included.
    expect(deployed()).toEqual([
      'production 1.1.0-rc.1 pre=rc.1 dry',
      `staging ${git('rev-parse', 'HEAD')} dry`,
    ]);
    expect(remoteFile('.charlotte/deploys/db.json')).toBeUndefined();
    expect(remoteRef('refs/deploys/staging/db/migrations')).toBeUndefined();
    // A record-only dry run runs nothing, even for a step that honours CHARLOTTE_DRY_RUN.
    await run({
      product: 'db',
      environment: 'production',
      dryRun: true,
      recordOnly: true,
      context: laptop,
    });
    expect(deployed()).toHaveLength(2);
  });

  it('a real deploy clears a CHARLOTTE_DRY_RUN it inherits', async () => {
    process.env.CHARLOTTE_DRY_RUN = '1';
    try {
      await run({ product: 'site', environment: 'staging', context: laptop });
    } finally {
      delete process.env.CHARLOTTE_DRY_RUN;
    }
    expect(deployed()).toEqual([`staging ${git('rev-parse', 'HEAD')}`]);
  });

  it('a dry run tells only the plan', async () => {
    await run({ product: 'site', environment: 'staging', dryRun: true, context: laptop });
    expect(tags()).toEqual(['Planned']);
    expect(planOf().dryRun).toBe(true);
  });
});

describe('environments from the config', () => {
  /** The config with more environments, and a product deploying to them. */
  const withEnvironments = () => {
    const cfg = config();
    write(
      '.charlotte/config.json',
      JSON.stringify(
        {
          environments: {
            dev: { deploys: 'any-commit', record: 'ref', from: 'anywhere' },
            ...environments,
            beta: { deploys: 'release', record: 'file', from: 'anywhere', rollback: 'refuse' },
          },
          products: {
            ...cfg.products,
            app: {
              paths: ['apps/app/**'],
              versionFiles: [{ file: 'apps/site/package.json', format: 'json' }],
              changelog: 'apps/app/CHANGELOG.md',
              deploy: {
                client: {
                  dev: { adapter: 'command', command: logCommand(log) },
                  beta: { adapter: 'command', command: logCommand(log) },
                },
              },
            },
          },
        },
        null,
        2,
      ),
    );
    commitAll('environments');
    git('push', '-q', 'origin', 'HEAD:main');
  };

  it('deploys any commit to dev and points its own ref at it', async () => {
    withEnvironments();
    const exit = await run({ product: 'app', environment: 'dev', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    const head = git('rev-parse', 'HEAD');
    expect(deployed()).toEqual([`dev ${head}`]);
    expect(remoteRef('refs/deploys/dev/app/client')).toBe(head);
    expect(remoteRef('refs/deploys/staging/app/client')).toBeUndefined();
    expect(remoteFile('.charlotte/deploys/app.json')).toBeUndefined();
    const refs = (await statusOf(true)).products.find((p) => p.id === 'app')?.refs;
    expect(refs).toEqual([
      {
        environment: 'dev',
        target: 'client',
        status: { _tag: 'Compared', commit: head, onMain: true, branches: ['main'], behind: 0 },
      },
    ]);
  });

  it('deploys a release to an environment not named production, and records it under its name', async () => {
    withEnvironments();
    tag('app-v2.0.0');
    git('push', '-q', 'origin', '--tags');
    const exit = await run({ product: 'app', environment: 'beta', context: laptop });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(deployed()).toEqual(['beta 2.0.0']);
    const record = JSON.parse(remoteFile('.charlotte/deploys/app.json') ?? '{}');
    expect(Object.keys(record.targets.client)).toEqual(['beta']);
    expect(record.targets.client.beta).toMatchObject({ version: '2.0.0', tag: 'app-v2.0.0' });
    expect(gitIn(remote, 'log', '-1', '--format=%s', 'main')).toBe(
      'deploy: app 2.0.0 to beta (client)',
    );
    // beta's settings, not production's: no rollback, no --record-only.
    expect(
      refusal(await run({ product: 'app', environment: 'beta', rollback: true, context: laptop })),
    ).toContain('app can’t roll back');
    expect(
      refusal(
        await run({ product: 'app', environment: 'beta', recordOnly: true, context: laptop }),
      ),
    ).toContain("beta doesn't allow --record-only (its recordOnly is off)");
  });

  it('refuses an environment the config does not declare, and one the target has no step in', async () => {
    withEnvironments();
    expect(refusal(await run({ product: 'app', environment: 'prod', context: laptop }))).toContain(
      '\\"prod\\" is not an environment: dev, staging, production or beta',
    );
    expect(
      refusal(await run({ product: 'app', environment: 'staging', context: laptop })),
    ).toContain('app client has no staging deploy');
    expect(deployed()).toEqual([]);
  });

  it('refuses --rollback where the environment deploys any commit', async () => {
    withEnvironments();
    expect(
      refusal(await run({ product: 'app', environment: 'dev', rollback: true, context: laptop })),
    ).toContain('--rollback is for a deploy of a release; dev deploys any commit');
  });
});
