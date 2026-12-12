/** The npm building blocks as Effects; `index.ts` gives them to scripts as promises. */
import { Effect, FileSystem, Path, Schema } from 'effect';
import { jsonIndentOf } from '../formats/formats';
import { capture, type CommandLine, exec, fail } from '../kit/kit';

const Manifest = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty()),
  version: Schema.String.check(Schema.isNonEmpty()),
});
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));

export const readPackage = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(dir, 'package.json');
    const text = yield* fs.readFileString(file).pipe(Effect.mapError((e) => fail(e.message)));
    return yield* decodeManifest(text).pipe(Effect.mapError((e) => fail(`${file}: ${e.message}`)));
  });

export const checkVersion = (options: { readonly dir: string; readonly version: string }) =>
  Effect.gen(function* () {
    const { version } = yield* readPackage(options.dir);
    if (version !== options.version)
      return yield* fail(`${options.dir}/package.json is ${version}, not ${options.version}`);
  });

export const checkUnpublished = (options: { readonly name: string; readonly version: string }) =>
  Effect.gen(function* () {
    const id = `${options.name}@${options.version}`;
    const view = yield* capture(['npm', 'view', id, 'version']);
    if (view.exitCode === 0 && view.stdout.trim() !== '')
      return yield* fail(`${id} is already on npm`);
  });

/**
 * Packs the package into `destination` and returns the tarball's path.
 * devDependencies are left out of the packed package.json; the file is put
 * back however packing ends.
 */
export const pack = (options: {
  readonly dir: string;
  readonly destination: string;
  readonly tool?: 'npm' | 'bun' | undefined;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const io = <A, E extends { readonly message: string }, R>(e: Effect.Effect<A, E, R>) =>
      Effect.mapError(e, (x) => fail(x.message));
    const manifestPath = path.join(options.dir, 'package.json');
    const original = yield* io(fs.readFileString(manifestPath));
    const manifest = JSON.parse(original) as Record<string, unknown>;
    delete manifest.devDependencies;
    const stripped = `${JSON.stringify(manifest, null, jsonIndentOf(original) ?? '  ')}${original.endsWith('\n') ? '\n' : ''}`;
    const before = new Set(yield* io(fs.readDirectory(options.destination)));
    yield* Effect.acquireUseRelease(
      io(fs.writeFileString(manifestPath, stripped)),
      () =>
        exec(
          options.tool === 'bun'
            ? ['bun', 'pm', 'pack', '--destination', options.destination]
            : ['npm', 'pack', '--pack-destination', options.destination],
          { cwd: options.dir },
        ),
      () => fs.writeFileString(manifestPath, original).pipe(Effect.orDie),
    );
    const made = (yield* io(fs.readDirectory(options.destination))).filter(
      (f) => f.endsWith('.tgz') && !before.has(f),
    );
    const [tarball] = made;
    if (tarball === undefined || made.length > 1)
      return yield* fail(`expected one tarball from packing, found ${made.length}`);
    return path.join(options.destination, tarball);
  });

/** Refuses a `workspace:` or `catalog:` version left in the packed package.json. */
export const checkPackedVersions = (tarball: string) =>
  Effect.gen(function* () {
    const packed = yield* capture(['tar', '-xOzf', tarball, 'package/package.json']);
    if (packed.exitCode !== 0) return yield* fail(`couldn't read ${tarball}: ${packed.stderr}`);
    if (/"(?:workspace|catalog):/.test(packed.stdout))
      return yield* fail('a workspace: or catalog: version is left in the packed package.json');
  });

/**
 * Installs the tarball in an empty project in `dir`, as a user would, then
 * imports it (`esm`) and requires it (`cjs`), checking each of `exports` is
 * there both ways, and runs `smoke` there.
 */
export const tryTarball = (options: {
  readonly tarball: string;
  readonly name: string;
  readonly dir: string;
  readonly imports?: readonly ('esm' | 'cjs')[] | undefined;
  /** Named exports the package must have, in every import style tried. */
  readonly exports?: readonly string[] | undefined;
  readonly smoke?: CommandLine | undefined;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs
      .makeDirectory(options.dir, { recursive: true })
      .pipe(Effect.mapError((e) => fail(e.message)));
    yield* fs
      .writeFileString(
        path.join(options.dir, 'package.json'),
        '{ "name": "charlotte-try", "version": "0.0.0", "private": true }\n',
      )
      .pipe(Effect.mapError((e) => fail(e.message)));
    const cwd = options.dir;
    yield* exec(['npm', 'install', '--no-audit', '--no-fund', options.tarball], { cwd });
    const id = JSON.stringify(options.name);
    const names = options.exports ?? [];
    const loaded = names.length > 0 ? ` with ${names.join(', ')}` : '';
    // Exits 1 naming any of `names` the loaded module `m` lacks.
    const check = (how: 'esm' | 'cjs', done: string) =>
      `const missing = ${JSON.stringify(names)}.filter((n) => !(n in m));` +
      ` if (missing.length > 0) { console.error(${JSON.stringify(`${options.name} (${how}) has no export `)} + missing.join(', ')); process.exit(1); }` +
      ` console.log(${JSON.stringify(`${done} ${options.name}${loaded}`)});`;
    for (const kind of options.imports ?? ['esm', 'cjs'])
      yield* exec(
        kind === 'esm'
          ? [
              'node',
              '--input-type=module',
              '-e',
              `const m = await import(${id}); ${check('esm', 'Imported')}`,
            ]
          : ['node', '-e', `const m = require(${id}); ${check('cjs', 'Required')}`],
        { cwd },
      );
    if (options.smoke !== undefined) yield* exec(options.smoke, { cwd });
  });

/** `latest` for a full release; `prereleaseTag` (`next` by default) for a pre-release. */
export const distTag = (options: {
  readonly prerelease: string;
  readonly prereleaseTag?: string | undefined;
}) => (options.prerelease === '' ? 'latest' : (options.prereleaseTag ?? 'next'));

export const publish = (options: {
  readonly tarball: string;
  readonly tag: string;
  readonly access?: 'public' | 'restricted' | undefined;
  /** `--provenance`: npm trusted publishing from a CI npm supports. Not on a dry run. */
  readonly provenance?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
  /** More `npm publish` arguments. */
  readonly args?: readonly string[] | undefined;
}) =>
  exec([
    'npm',
    'publish',
    options.tarball,
    '--access',
    options.access ?? 'public',
    '--tag',
    options.tag,
    ...(options.dryRun ? ['--dry-run'] : options.provenance ? ['--provenance'] : []),
    ...(options.args ?? []),
  ]);

export interface PublishPackageOptions {
  /** The package's folder. */
  readonly package: string;
  /** The version the package must hold; `CHARLOTTE_VERSION` in the command. */
  readonly version?: string | undefined;
  /** The pre-release part of the version, empty for a full release. */
  readonly prerelease?: string | undefined;
  readonly build?: CommandLine | undefined;
  readonly pack?: 'npm' | 'bun' | undefined;
  readonly imports?: readonly ('esm' | 'cjs')[] | undefined;
  /** Named exports to check for in every import style tried. */
  readonly exports?: readonly string[] | undefined;
  readonly smoke?: CommandLine | undefined;
  readonly access?: 'public' | 'restricted' | undefined;
  readonly prereleaseTag?: string | undefined;
  readonly provenance?: boolean | undefined;
  /** Everything but publishing for real: `npm publish --dry-run`. */
  readonly dryRun?: boolean | undefined;
  readonly args?: readonly string[] | undefined;
}

/** The whole publish: check, build, pack, try, publish. */
export const publishPackage = (o: PublishPackageOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.resolve(o.package);
      const { name, version } = yield* readPackage(dir);
      if (o.version !== undefined) yield* checkVersion({ dir, version: o.version });
      yield* checkUnpublished({ name, version });
      if (o.build !== undefined) yield* exec(o.build);
      const out = yield* fs
        .makeTempDirectoryScoped({ prefix: 'charlotte-npm-' })
        .pipe(Effect.mapError((e) => fail(e.message)));
      const tarball = yield* pack({ dir, destination: out, tool: o.pack });
      yield* checkPackedVersions(tarball);
      yield* tryTarball({
        tarball,
        name,
        dir: path.join(out, 'try'),
        imports: o.imports,
        exports: o.exports,
        smoke: o.smoke,
      });
      yield* publish({
        tarball,
        tag: distTag({ prerelease: o.prerelease ?? '', prereleaseTag: o.prereleaseTag }),
        access: o.access,
        provenance: o.provenance,
        dryRun: o.dryRun,
        args: o.args,
      });
    }),
  );
