import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, Exit, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { commandDeployerLayer } from '../../src/adapters/commandDeployer';
import { processCommandsLayer } from '../../src/adapters/commands';
import { forgeLayer } from '../../src/adapters/forge';
import { gitRepoLayer } from '../../src/adapters/git';
import { Forge } from '../../src/ports/Forge';
import { check, status } from '../../src/ops/inspect';
import { commit, publishRelease, push } from '../../src/ops/publish';
import { version } from '../../src/ops/version';

// The `native` condition's output is the contents of native.txt.
const nativeScript = `process.stdout.write(require('fs').readFileSync('apps/app/native.txt','utf8'))`;

const config = {
  products: {
    app: {
      name: 'Demo App',
      labels: ['launched', 'mobile'],
      paths: ['apps/app/**'],
      versionFiles: [
        { file: 'apps/app/package.json', format: 'json' },
        { file: 'apps/app/app.json', format: 'json', key: 'app.version' },
        {
          file: 'apps/app/app.json',
          format: 'json',
          key: 'app.runtime',
          value: '{major}.{minor}.0',
        },
        {
          file: 'apps/app/app.json',
          format: 'json',
          key: 'app.build',
          value: '{sdk}{major:3}{minor:2}{patch:2}',
          inputs: {
            sdk: { file: 'apps/app/package.json', key: 'dependencies.sdk', part: 'major' },
          },
          increasing: true,
        },
      ],
      changelog: 'apps/app/CHANGELOG.md',
      bumpConditions: [
        { name: 'native', bump: 'minor', outputChanged: ['node', '-e', nativeScript] },
      ] as { name: string; bump: string; outputChanged?: string[]; exitCode?: string[] }[],
    },
    zig: {
      labels: ['brewing'],
      paths: ['apps/zig/**'],
      versionFiles: [{ file: 'apps/zig/build.zig.zon', format: 'zon' }],
      changelog: 'apps/zig/CHANGELOG.md',
      minimumBump: 'minor',
    },
  },
};

let dir = '';
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (path: string) => readFileSync(join(dir, path), 'utf8');
const commitAll = (message: string) => {
  git('add', '-A');
  git('commit', '-q', '-m', message);
};

const layer = () => {
  const repo = gitRepoLayer(dir);
  return Layer.mergeAll(repo, processCommandsLayer.pipe(Layer.provide(repo))).pipe(
    Layer.provideMerge(NodeServices.layer),
  );
};
const runOk = <A, E>(effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layer>>>) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer())));
const runExit = <A, E>(effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof layer>>>) =>
  Effect.runPromiseExit(effect.pipe(Effect.provide(layer())));

const releaseOf = async (product: string, options: { major?: boolean } = {}) => {
  const plan = await runOk(version({ product, allowMajor: options.major ?? false, dryRun: false }));
  await runOk(commit({ plan }));
  return plan;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'charlotte-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  write('.charlotte/config.json', JSON.stringify(config, null, 2));
  write(
    'apps/app/package.json',
    '{\n  "name": "app",\n  "version": "1.4.0",\n  "dependencies": {\n    "sdk": "58.0.21"\n  }\n}\n',
  );
  write(
    'apps/app/app.json',
    '{\n  "app": {\n    "version": "1.4.0",\n    "build": "580010400",\n    "runtime": "1.4.0"\n  }\n}\n',
  );
  write('apps/app/native.txt', 'native-1\n');
  write('apps/zig/build.zig.zon', '.{\n    .version = "1.1.0",\n}\n');
  commitAll('initial');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('version and commit', () => {
  it('releases a store-only product as a minor, then commits and tags it', async () => {
    write('.charlotte/changes/a.md', '---\nzig: minor\napp: none\n---\nTimes follow your zone.\n');
    commitAll('feat');
    const plan = await releaseOf('zig');
    expect(plan).toMatchObject({ version: '1.2.0', tag: 'zig-v1.2.0', bump: 'minor' });
    expect(read('apps/zig/build.zig.zon')).toContain('"1.2.0"');
    expect(read('apps/zig/CHANGELOG.md')).toMatch(
      /^# zig changelog\n\n## 1\.2\.0 \(\d{4}-\d\d-\d\d\)\n\n- Times follow your zone\.\n$/,
    );
    // The app's `none` stays for the app's own release.
    expect(read('.charlotte/changes/a.md')).toBe(
      '---\napp: none\n---\n\nTimes follow your zone.\n',
    );
    expect(git('status', '--porcelain')).toBe('');
    expect(git('log', '-1', '--format=%s')).toBe('release: zig 1.2.0');
    expect(git('rev-parse', 'zig-v1.2.0^{commit}')).toBe(git('rev-parse', 'HEAD'));
  });

  it("dates the changelog section in the config's time zone, and refuses one that isn't", async () => {
    const zoned = (timeZone: string) =>
      write('.charlotte/config.json', JSON.stringify({ ...config, timeZone }, null, 2));
    zoned('Mars/Olympus_Mons');
    commitAll('a zone that is not one');
    const refused = await runExit(version({ product: 'zig', allowMajor: false, dryRun: true }));
    expect(JSON.stringify(refused)).toContain('is not an IANA time zone');
    // Kiritimati is UTC+14, so for most of the day its date differs from UTC's.
    zoned('Pacific/Kiritimati');
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nA change.\n');
    commitAll('feat');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(
      new Date(),
    );
    await releaseOf('zig');
    expect(read('apps/zig/CHANGELOG.md')).toContain(`## 1.2.0 (${day})`);
  });

  it('lists notes by bump, then oldest change file first', async () => {
    write('.charlotte/changes/z-first.md', '---\nzig: patch\n---\nFirst fix.\n');
    commitAll('first');
    write('.charlotte/changes/a-second.md', '---\nzig: patch\n---\nSecond fix.\n');
    commitAll('second');
    write('.charlotte/changes/m-feature.md', '---\nzig: minor\n---\nA feature.\n');
    commitAll('third');
    await releaseOf('zig');
    expect(read('apps/zig/CHANGELOG.md')).toContain('- A feature.\n- First fix.\n- Second fix.\n');
  });

  it('refuses a patch for a store-only product', async () => {
    write('.charlotte/changes/a.md', '---\nzig: patch\n---\nFix.\n');
    commitAll('fix');
    const exit = await runExit(version({ product: 'zig', allowMajor: false, dryRun: false }));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(git('status', '--porcelain')).toBe('');
  });

  it('refuses a patch until a release stores the condition’s value, then allows it', async () => {
    write('.charlotte/changes/a.md', '---\napp: patch\n---\nFix totals.\n');
    commitAll('fix');
    const first = await runExit(version({ product: 'app', allowMajor: false, dryRun: false }));
    expect(Exit.isFailure(first)).toBe(true);

    write('.charlotte/changes/b.md', '---\napp: minor\n---\nCamera scanning.\n');
    commitAll('feat');
    const minor = await releaseOf('app');
    expect(minor.version).toBe('1.5.0');
    expect(JSON.parse(read('apps/app/app.json')).app).toMatchObject({
      version: '1.5.0',
      runtime: '1.5.0',
      build: '580010500',
    });
    expect(read('.charlotte/conditions/app/native.txt')).toBe('native-1\n');

    write('.charlotte/changes/c.md', '---\napp: patch\n---\nFix rounding.\n');
    commitAll('fix');
    const patch = await releaseOf('app');
    expect(patch.version).toBe('1.5.1');
    expect(JSON.parse(read('apps/app/app.json')).app).toMatchObject({
      runtime: '1.5.0',
      build: '580010501',
    });
    expect(read('apps/app/CHANGELOG.md').indexOf('## 1.5.1')).toBeLessThan(
      read('apps/app/CHANGELOG.md').indexOf('## 1.5.0'),
    );
  });

  it('refuses a patch when the condition’s output changed since the last release', async () => {
    write('.charlotte/changes/b.md', '---\napp: minor\n---\nCamera scanning.\n');
    commitAll('feat');
    await releaseOf('app');
    write('apps/app/native.txt', 'native-2\n');
    write('.charlotte/changes/c.md', '---\napp: patch\n---\nNew native module.\n');
    commitAll('fix');
    const exit = await runExit(version({ product: 'app', allowMajor: false, dryRun: false }));
    const cause = Exit.isFailure(exit) ? JSON.stringify(exit.cause) : '';
    expect(cause).toContain('native changed since the last release:');
    expect(cause).toContain('  - native-1');
    expect(cause).toContain('  + native-2');
  });

  it('stores the output of the released tree when a version file is an input', async () => {
    const withVersionInput = structuredClone(config);
    const script = `const fs=require('fs');console.log(fs.readFileSync('apps/app/native.txt','utf8').trim()+'@'+JSON.parse(fs.readFileSync('apps/app/package.json','utf8')).version)`;
    withVersionInput.products.app.bumpConditions = [
      { name: 'native', bump: 'minor', outputChanged: ['node', '-e', script] },
    ];
    write('.charlotte/config.json', JSON.stringify(withVersionInput, null, 2));
    write('.charlotte/changes/b.md', '---\napp: minor\n---\nCamera scanning.\n');
    commitAll('feat');
    await releaseOf('app');
    expect(read('.charlotte/conditions/app/native.txt')).toBe('native-1@1.5.0\n');
    write('.charlotte/changes/c.md', '---\napp: patch\n---\nFix rounding.\n');
    commitAll('fix');
    expect((await releaseOf('app')).version).toBe('1.5.1');
  });

  it('runs an exit-code condition against the last release tag', async () => {
    const withExit = structuredClone(config);
    // Exit 0 (needs a minor) when native.txt changed since the last release.
    withExit.products.app.bumpConditions = [
      {
        name: 'native-dir',
        bump: 'minor',
        exitCode: ['sh', '-c', '! git diff --quiet "$CHARLOTTE_LAST_TAG" -- apps/app/native.txt'],
      },
    ];
    write('.charlotte/config.json', JSON.stringify(withExit, null, 2));
    write('.charlotte/changes/a.md', '---\napp: patch\n---\nFix.\n');
    commitAll('fix');
    // No earlier release: nothing to compare with, so a patch is refused.
    expect(
      Exit.isFailure(await runExit(version({ product: 'app', allowMajor: false, dryRun: true }))),
    ).toBe(true);
    git('tag', 'app-v1.4.0');
    expect((await releaseOf('app')).version).toBe('1.4.1');
    write('apps/app/native.txt', 'native-2\n');
    write('.charlotte/changes/b.md', '---\napp: patch\n---\nFix again.\n');
    commitAll('fix');
    const exit = await runExit(version({ product: 'app', allowMajor: false, dryRun: true }));
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain(
      'native-dir says app needs at least a minor since app-v1.4.1',
    );
  });

  it('plans without writing on a dry run', async () => {
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nX.\n');
    commitAll('feat');
    const plan = await runOk(version({ product: 'zig', allowMajor: false, dryRun: true }));
    expect(plan.files).toEqual([
      '.charlotte/changes/a.md',
      'apps/zig/CHANGELOG.md',
      'apps/zig/build.zig.zon',
    ]);
    expect(git('status', '--porcelain')).toBe('');
    expect(existsSync(join(dir, 'apps/zig/CHANGELOG.md'))).toBe(false);
  });

  it('cuts a test release with nothing pending only when asked, and push refuses it', async () => {
    const refusal = async (exit: Promise<Exit.Exit<unknown, unknown>>) => {
      const e = await exit;
      return Exit.isFailure(e) ? JSON.stringify(e.cause) : 'succeeded';
    };
    expect(
      await refusal(runExit(version({ product: 'zig', allowMajor: false, dryRun: true }))),
    ).toContain('no pending change files with a bump for zig');
    const plan = await runOk(
      version({ product: 'zig', allowMajor: false, dryRun: false, testPatch: true }),
    );
    // zig's smallest release is a minor.
    expect(plan).toMatchObject({ version: '1.2.0', bump: 'minor', test: true });
    expect(plan.message).toBe('release: zig 1.2.0 (test)');
    expect(read('apps/zig/CHANGELOG.md')).toContain(
      '- Test release, from no change file: a dry run only, never pushed.',
    );
    await runOk(commit({ plan }));
    expect(git('log', '-1', '--format=%s')).toBe('release: zig 1.2.0 (test)');
    expect(await refusal(runExit(push({ plan, remote: 'origin', branch: 'main' })))).toContain(
      'zig-v1.2.0 is a test release',
    );
    // With a change file pending, it's the real release, not a test.
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nReal.\n');
    commitAll('feat');
    const real = await runOk(
      version({ product: 'zig', allowMajor: false, dryRun: true, testPatch: true }),
    );
    expect(real.test).toBeUndefined();
    expect(real.notes).toContain('Real.');
  });

  it('refuses a dirty tree, an existing tag, and disagreeing version files', async () => {
    write('.charlotte/changes/a.md', '---\napp: minor\n---\nX.\n');
    commitAll('feat');
    git('tag', 'app-v1.5.0');
    expect(
      Exit.isFailure(await runExit(version({ product: 'app', allowMajor: false, dryRun: true }))),
    ).toBe(true);
    git('tag', '-d', 'app-v1.5.0');
    write('apps/app/package.json', '{\n  "version": "1.3.0"\n}\n');
    expect(
      Exit.isFailure(await runExit(version({ product: 'app', allowMajor: false, dryRun: true }))),
    ).toBe(true);
    commitAll('drift');
    expect(
      Exit.isFailure(await runExit(version({ product: 'app', allowMajor: false, dryRun: true }))),
    ).toBe(true);
  });
});

describe('check', () => {
  it('fails a patch when a condition needs a minor', async () => {
    write('.charlotte/conditions/app/native.txt', 'native-1\n');
    commitAll('baseline');
    git('checkout', '-q', '-b', 'feature');
    write('apps/app/native.txt', 'native-2\n');
    write('.charlotte/changes/a.md', '---\napp: patch\n---\nNew module.\n');
    commitAll('feat');
    const exit = await runExit(check({ base: 'main' }));
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain(
      'app needs a pending minor change file: native changed since the last release:',
    );
    write('.charlotte/changes/a.md', '---\napp: minor\n---\nNew module.\n');
    commitAll('minor');
    expect(await runOk(check({ base: 'main' }))).toMatchObject({ problems: [], touched: ['app'] });
  });

  it('fails a branch that changes a product without a change file, and passes once it has one', async () => {
    git('checkout', '-q', '-b', 'feature');
    write('apps/zig/src/main.zig', 'pub fn main() void {}\n');
    commitAll('feat');
    expect(Exit.isFailure(await runExit(check({ base: 'main' })))).toBe(true);
    write('.charlotte/changes/zig-main.md', '---\nzig: minor\n---\nA main.\n');
    commitAll('note');
    expect(await runOk(check({ base: 'main' }))).toMatchObject({ problems: [], touched: ['zig'] });
  });

  it("doesn't count files a !pattern leaves out, or a change only to keys the product ignores", async () => {
    write(
      '.charlotte/config.json',
      JSON.stringify(
        {
          ...config,
          products: {
            ...config.products,
            app: {
              ...config.products.app,
              paths: ['apps/app/**', '!apps/app/**/*.test.ts'],
              ignore: [{ files: 'apps/*/package.json', format: 'json', keys: ['devDependencies'] }],
            },
          },
        },
        null,
        2,
      ),
    );
    commitAll('filters');
    git('checkout', '-q', '-b', 'feature');
    write('apps/app/src/a.test.ts', 'test\n');
    const manifest = JSON.parse(read('apps/app/package.json')) as Record<string, unknown>;
    write(
      'apps/app/package.json',
      JSON.stringify({ ...manifest, devDependencies: { lint: '1.0.0' } }, null, 2),
    );
    commitAll('tests and a dev dependency');
    expect(await runOk(check({ base: 'main' }))).toMatchObject({
      problems: [],
      touched: [],
      notCounted: [{ product: 'app', file: 'apps/app/package.json', keys: ['devDependencies'] }],
    });
    write(
      'apps/app/package.json',
      JSON.stringify({ ...manifest, dependencies: { sdk: '59.0.0' } }, null, 2),
    );
    commitAll('a runtime dependency');
    expect(Exit.isFailure(await runExit(check({ base: 'main' })))).toBe(true);
  });
});

describe('status', () => {
  it('lists only the products with a label when asked', async () => {
    const ids = async (label?: string) =>
      (await runOk(status({ remote: 'origin', branch: 'main', label }))).products.map((p) => p.id);
    expect(await ids()).toEqual(['app', 'zig']);
    expect(await ids('brewing')).toEqual(['zig']);
    expect(await ids('mobile')).toEqual(['app']);
    expect(await ids('shelved')).toEqual([]);
  });

  it('warns, in status and check, when a version file is ahead of the newest tag', async () => {
    const drift = async () =>
      Object.fromEntries(
        (await runOk(status({ remote: 'origin', branch: 'main' }))).products.map((p) => [
          p.id,
          p.drift,
        ]),
      );
    // No tags yet: nothing to compare with.
    expect(await drift()).toEqual({ app: undefined, zig: undefined });
    git('tag', 'zig-v1.0.0');
    git('tag', 'app-v1.4.0');
    expect((await drift()).zig).toContain(
      'the version file says 1.1.0, but the newest tag is zig-v1.0.0',
    );
    expect((await drift()).app).toBeUndefined();
    const checked = await runOk(check({ base: 'main' }));
    expect(checked.problems).toEqual([]);
    expect(checked.warnings).toEqual([expect.stringContaining('zig: the version file says 1.1.0')]);
    git('tag', 'zig-v1.1.0');
    expect((await drift()).zig).toBeUndefined();
  });
});

describe('release', () => {
  it("runs the config's release command with the release in its environment", async () => {
    const out = join(dir, 'release.txt');
    const script = `const fs = require('fs'); const e = process.env; fs.writeFileSync(${JSON.stringify(out)}, [e.CHARLOTTE_PRODUCT, e.CHARLOTTE_TAG, e.CHARLOTTE_VERSION, JSON.stringify(e.CHARLOTTE_PRERELEASE), e.CHARLOTTE_TITLE, fs.readFileSync(e.CHARLOTTE_NOTES_FILE, 'utf8')].join('|'))`;
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nTimes follow your zone.\n');
    commitAll('feat');
    await releaseOf('zig');
    const repo = gitRepoLayer(dir);
    const forge = forgeLayer({ releaseCommand: ['node', '-e', script] }).pipe(
      Layer.provide(commandDeployerLayer),
      Layer.provideMerge(repo),
      Layer.provideMerge(NodeServices.layer),
    );
    expect(await runOk(publishRelease('zig-v1.2.0').pipe(Effect.provide(forge)))).toBe(true);
    expect(read('release.txt')).toBe(
      'zig|zig-v1.2.0|1.2.0|""|zig 1.2.0|- Times follow your zone.\n',
    );
    expect(
      await runOk(
        publishRelease('zig-v1.2.0').pipe(
          Effect.provide(
            forgeLayer().pipe(
              Layer.provide(commandDeployerLayer),
              Layer.provideMerge(repo),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        ),
      ),
    ).toBe(false);
  });

  it('publishes the changelog section through the forge port', async () => {
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nTimes follow your zone.\n');
    commitAll('feat');
    await releaseOf('zig');
    const published: unknown[] = [];
    const forge = Layer.succeed(
      Forge,
      Forge.of({
        createRelease: (options) =>
          Effect.sync(() => {
            published.push(options);
            return true;
          }),
        commitUrl: () => Effect.undefined,
      }),
    );
    const done = await runOk(publishRelease('zig-v1.2.0').pipe(Effect.provide(forge)));
    expect(done).toBe(true);
    expect(published).toEqual([
      {
        product: 'zig',
        tag: 'zig-v1.2.0',
        version: '1.2.0',
        title: 'zig 1.2.0',
        notes: '- Times follow your zone.',
        prerelease: '',
      },
    ]);
  });

  it('cuts pre-releases through a cycle, graduates, and publishes the cycle’s notes', async () => {
    const zig = config.products.zig;
    const configWith = (stage?: string) => {
      write(
        '.charlotte/config.json',
        JSON.stringify(
          {
            ...config,
            products: {
              ...config.products,
              zig: {
                ...zig,
                versionFiles: [
                  ...zig.versionFiles,
                  {
                    file: 'apps/zig/store.json',
                    format: 'json',
                    key: 'code',
                    value: '{major:2}{minor:2}{patch:2}{preStage:1}{preNumber:2}',
                    increasing: true,
                  },
                ],
                prerelease: { stages: ['alpha', 'beta', 'rc'], ...(stage ? { stage } : {}) },
              },
            },
          },
          null,
          2,
        ),
      );
      commitAll(`stage ${stage ?? 'none'}`);
    };
    const cut = async (name: string, note: string) => {
      write(`.charlotte/changes/${name}.md`, `---\nzig: minor\n---\n${note}\n`);
      commitAll(note);
      const plan = await releaseOf('zig');
      return { version: plan.version, code: JSON.parse(read('apps/zig/store.json')).code };
    };
    write('apps/zig/store.json', '{ "code": 10100400 }\n');
    configWith('alpha');
    expect(await cut('a', 'Alpha one.')).toEqual({ version: '1.2.0-alpha.0', code: 10200100 });
    expect(await cut('b', 'Alpha two.')).toEqual({ version: '1.2.0-alpha.1', code: 10200101 });
    configWith('beta');
    expect(await cut('c', 'Beta.')).toEqual({ version: '1.2.0-beta.0', code: 10200200 });
    configWith();
    expect(await cut('d', 'Ready.')).toEqual({ version: '1.2.0', code: 10200400 });
    expect(read('apps/zig/build.zig.zon')).toContain('"1.2.0"');
    expect(git('tag', '--list', 'zig-v*')).toBe(
      ['zig-v1.2.0', 'zig-v1.2.0-alpha.0', 'zig-v1.2.0-alpha.1', 'zig-v1.2.0-beta.0'].join('\n'),
    );

    const published: unknown[] = [];
    const forge = Layer.succeed(
      Forge,
      Forge.of({
        createRelease: (options) =>
          Effect.sync(() => {
            published.push(options);
            return true;
          }),
        commitUrl: () => Effect.undefined,
      }),
    );
    await runOk(publishRelease('zig-v1.2.0-beta.0').pipe(Effect.provide(forge)));
    await runOk(publishRelease('zig-v1.2.0').pipe(Effect.provide(forge)));
    expect(published).toEqual([
      {
        product: 'zig',
        tag: 'zig-v1.2.0-beta.0',
        version: '1.2.0-beta.0',
        title: 'zig 1.2.0-beta.0',
        notes: '- Beta.',
        prerelease: 'beta.0',
      },
      {
        product: 'zig',
        tag: 'zig-v1.2.0',
        version: '1.2.0',
        title: 'zig 1.2.0',
        notes: [
          '- Ready.',
          '### 1.2.0-beta.0\n\n- Beta.',
          '### 1.2.0-alpha.1\n\n- Alpha two.',
          '### 1.2.0-alpha.0\n\n- Alpha one.',
        ].join('\n\n'),
        prerelease: '',
      },
    ]);
  });
});

describe('generate', () => {
  // Writes the version into gen/<product>.txt, and anything else it's told to.
  const generator = (extra = '') =>
    `const fs = require('fs'); fs.mkdirSync('gen', { recursive: true }); fs.writeFileSync('gen/' + process.env.CHARLOTTE_PRODUCT + '.txt', process.env.CHARLOTTE_VERSION + ' from ' + process.env.CHARLOTTE_PREVIOUS_VERSION + '\\n'); ${extra}`;
  const withGenerate = (script: string, files = ['gen/*.txt']) => {
    write(
      '.charlotte/config.json',
      JSON.stringify(
        {
          ...config,
          products: {
            ...config.products,
            zig: { ...config.products.zig, generate: { command: ['node', '-e', script], files } },
          },
        },
        null,
        2,
      ),
    );
    write('.charlotte/changes/a.md', '---\nzig: minor\n---\nA change.\n');
    commitAll('feat');
  };

  it('runs after the version files are written, and the files it changes join the release', async () => {
    withGenerate(generator());
    const plan = await releaseOf('zig');
    expect(plan.files).toContain('gen/zig.txt');
    expect(plan.generate).toEqual(['node', '-e', generator()]);
    expect(read('gen/zig.txt')).toBe('1.2.0 from 1.1.0\n');
    expect(git('status', '--porcelain')).toBe('');
    expect(git('show', '--name-only', '--format=', 'HEAD')).toContain('gen/zig.txt');
  });

  it("doesn't run on a dry run", async () => {
    withGenerate(generator());
    const plan = await runOk(version({ product: 'zig', allowMajor: false, dryRun: true }));
    expect(plan.generate).toBeDefined();
    expect(plan.files).not.toContain('gen/zig.txt');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('stops the release when it changes a file outside its files, or fails', async () => {
    withGenerate(generator("fs.writeFileSync('stray.txt', 'x');"));
    const stray = await runExit(version({ product: 'zig', allowMajor: false, dryRun: false }));
    expect(JSON.stringify(stray)).toContain('stray.txt changed but is not part of the release');
    git('reset', '-q', '--hard');
    git('clean', '-qfd');
    withGenerate("console.error('no zig here'); process.exit(3)");
    const failed = await runExit(version({ product: 'zig', allowMajor: false, dryRun: false }));
    expect(JSON.stringify(failed)).toContain('exited 3');
    expect(JSON.stringify(failed)).toContain('no zig here');
  });
});
