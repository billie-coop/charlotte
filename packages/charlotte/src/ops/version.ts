/**
 * `charlotte version <product>`: works out the next release from the pending
 * change files, refuses what the rules and bump conditions refuse, then writes
 * the version files, the changelog, the used-up change files and the values
 * `outputChanged` conditions store, and checks its own diff. It commits nothing.
 */
import { DateTime, Effect, Schema } from 'effect';
import {
  CHANGES_DIR,
  conditionOutputPath,
  isDerived,
  type JsonVersionFile,
  nameOf,
  type Product,
  requiresPath,
  tagPrefixOf,
} from '../config';
import { orderNotes, prependSection, releaseDate, renderSection } from '../core/changelog';
import {
  type ChangeFile,
  formatChangeFile,
  formatTargetRef,
  withoutProduct,
} from '../core/changes';
import { matchesAny } from '../core/glob';
import { neededTarget } from '../core/order';
import { decideRelease, pendingBump } from '../core/policy';
import {
  describeNeed,
  formatRequiresFile,
  type Requirement,
  RequiresFile,
  resolveNeed,
} from '../core/requires';
import { type FileVersions, selfCheck } from '../core/selfCheck';
import { parseVersion, type Version } from '../core/semver';
import { renderTemplate, versionValues } from '../core/template';
import { ConfigError, FileError, ReleaseRefused } from '../errors';
import { formatFor, jsonIndentOf, readJsonKey, writeJsonKey } from '../formats/formats';
import { Commands } from '../ports/Commands';
import { Repo } from '../ports/Repo';
import { conditionOutputs, evaluateConditions } from './conditions';
import {
  loadConfig,
  productOf,
  readChanges,
  readFile,
  readFileIfExists,
  removeFile,
  writeFile,
} from './workspace';

export const ReleasePlan = Schema.Struct({
  product: Schema.String,
  name: Schema.String,
  previousVersion: Schema.String,
  version: Schema.String,
  bump: Schema.Literals(['patch', 'minor', 'major']),
  tag: Schema.String,
  /** The release commit's message. */
  message: Schema.String,
  /** Every path the release commit adds, edits or deletes. */
  files: Schema.Array(Schema.String),
  /** The changelog section, for release notes. */
  notes: Schema.String,
  /** The product's `generate` command: it ran (or on a dry run, would run), and the files it changed are in `files`. */
  generate: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A test release (`version --test-patch`), cut with nothing pending: for a dry run, never pushed. */
  test: Schema.optionalKey(Schema.Literal(true)),
  /** The deploy order its change files ask for, as recorded in `.charlotte/requires`, for people. */
  requires: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ReleasePlan = typeof ReleasePlan.Type;

/** The end of a command's output, indented, for a refusal. */
const lastLines = (output: string): string[] =>
  output === ''
    ? []
    : output
        .split('\n')
        .slice(-20)
        .map((line) => `  ${line}`);

const tryFormat = <A>(file: string, f: () => A) =>
  Effect.try({ try: f, catch: (e) => new FileError({ path: file, message: String(e) }) });

const decodeRequiresFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RequiresFile));

/** The product's first JSON version file's indent, for a new file charlotte writes; two spaces without one. */
const productIndent = Effect.fnUntraced(function* (product: Product) {
  const json = product.versionFiles.find((f) => f.format === 'json' || f.format === 'expo-app');
  const text = json ? yield* readFileIfExists(json.file) : undefined;
  return (text === undefined ? undefined : jsonIndentOf(text)) ?? '  ';
});

/** The current version, from the first version file; every other file must agree. */
export const readCurrentVersion = Effect.fnUntraced(function* (id: string, product: Product) {
  const versions: { file: string; version: string }[] = [];
  for (const file of product.versionFiles) {
    if (isDerived(file)) continue;
    const text = yield* readFile(file.file);
    versions.push({
      file: file.file,
      version: yield* tryFormat(file.file, () => formatFor(file).read(text)),
    });
  }
  const [first] = versions;
  const disagree = versions.filter((v) => v.version !== first?.version);
  if (!first || disagree.length > 0)
    return yield* new ReleaseRefused({
      reasons: [
        `${id}'s version files disagree:`,
        ...versions.map((v) => `  ${v.file}: ${v.version}`),
      ],
    });
  return first.version;
});

/** A derived field's value for `version`, its inputs read from `files` (pending writes) or disk. */
const derivedValue = Effect.fnUntraced(function* (options: {
  readonly file: JsonVersionFile & { readonly value: string };
  readonly version: Version;
  readonly stages: readonly string[] | undefined;
  readonly files: ReadonlyMap<string, string>;
}) {
  const values = versionValues(options.version, options.stages);
  for (const [name, input] of Object.entries(options.file.inputs ?? {})) {
    const text = options.files.get(input.file) ?? (yield* readFile(input.file));
    const raw = yield* tryFormat(input.file, () => readJsonKey(text, input.key));
    const part =
      input.part === undefined || typeof raw !== 'string'
        ? raw
        : parseVersion(raw.replace(/^[~^]/, ''))?.[input.part];
    if (typeof part !== 'string' && typeof part !== 'number')
      return yield* new ConfigError({
        message: `${input.file}: ${input.key}${input.part ? ` (its ${input.part})` : ''} gives no value for {${name}}: ${String(raw)}`,
      });
    values[name] = String(part);
  }
  const rendered = renderTemplate(options.file.value, values);
  if (rendered._tag === 'Invalid')
    return yield* new ConfigError({ message: `${options.file.file}: ${rendered.problem}` });
  return rendered.text;
});

export const version = Effect.fn('Charlotte.version')(function* (options: {
  readonly product: string;
  readonly allowMajor: boolean;
  readonly dryRun: boolean;
  /** With nothing pending, cut a test patch from a made-up change, for a dry run of the release setup. */
  readonly testPatch?: boolean | undefined;
}) {
  const repo = yield* Repo;
  const config = yield* loadConfig();
  const id = options.product;
  const product = yield* productOf(config, id);

  const dirty = options.dryRun ? [] : yield* repo.uncommitted;
  if (dirty.length > 0)
    return yield* new ReleaseRefused({
      reasons: [
        'the working tree has uncommitted changes:',
        ...dirty.slice(0, 10).map((f) => `  ${f}`),
      ],
    });

  const parsed = yield* readChanges();
  const invalid = parsed.flatMap((r) =>
    r._tag === 'Invalid' ? [`${CHANGES_DIR}/${r.name} ${r.reason}`] : [],
  );
  if (invalid.length > 0) return yield* new ReleaseRefused({ reasons: invalid });
  const changes: ChangeFile[] = parsed.flatMap((r) => (r._tag === 'Parsed' ? [r.change] : []));

  const currentVersion = yield* readCurrentVersion(id, product);
  const conditions = yield* evaluateConditions(id, product);
  const decide = (pending: readonly ChangeFile[]) =>
    decideRelease({
      id,
      product,
      currentVersion,
      changes: pending,
      conditions,
      allowMajor: options.allowMajor,
    });
  // Nothing pending and a test patch asked for: a made-up change at the smallest
  // bump the product takes, used up by nothing.
  const testChange: ChangeFile = {
    name: '',
    products: new Map([[id, product.minimumBump ?? 'patch']]),
    note: 'Test release, from no change file: a dry run only, never pushed.',
  };
  let decision = decide(changes);
  const test = decision._tag === 'Nothing' && options.testPatch === true;
  if (test) decision = decide([...changes, testChange]);
  if (decision._tag === 'Nothing') return yield* new ReleaseRefused({ reasons: [decision.reason] });
  if (decision._tag === 'Refused') return yield* new ReleaseRefused({ reasons: decision.reasons });

  const tag = `${tagPrefixOf(id, product)}${decision.version}`;
  if (yield* repo.tagExists(tag))
    return yield* new ReleaseRefused({ reasons: [`tag ${tag} already exists`] });

  // Every write is computed first, so a dry run and a real run plan the same thing.
  const writes = new Map<string, string>();
  const deletes: string[] = [];
  const fileVersions: FileVersions[] = [];
  const next = parseVersion(decision.version);
  if (!next)
    return yield* new ReleaseRefused({ reasons: [`${decision.version} is not a SemVer version`] });
  for (const file of product.versionFiles) {
    const before = writes.get(file.file) ?? (yield* readFile(file.file));
    const expected = isDerived(file)
      ? yield* derivedValue({
          file,
          version: next,
          stages: product.prerelease?.stages,
          files: writes,
        })
      : decision.version;
    const after = yield* tryFormat(file.file, () =>
      isDerived(file)
        ? writeJsonKey(before, file.key ?? 'version', expected)
        : formatFor(file).write(before, expected),
    );
    writes.set(file.file, after);
    fileVersions.push({ file, before, after, expected });
  }

  const name = nameOf(id, product);
  // Newest add first, so the oldest change file ranks lowest.
  const addedNewestFirst = [
    ...(yield* repo
      .addedIn({ ref: 'HEAD', dir: CHANGES_DIR })
      .pipe(Effect.catch(() => Effect.succeed(new Map<string, string>())))).keys(),
  ];
  const section = renderSection({
    version: decision.version,
    date: releaseDate(yield* DateTime.now, config.timeZone),
    changes: orderNotes({
      product: id,
      changes: decision.changes,
      added: new Map(
        addedNewestFirst.map((path, i) => [
          path.slice(CHANGES_DIR.length + 1),
          addedNewestFirst.length - i,
        ]),
      ),
    }),
  });
  writes.set(
    product.changelog,
    prependSection({
      existing: yield* readFileIfExists(product.changelog),
      title: `${name} changelog`,
      section,
    }),
  );

  for (const change of decision.used) {
    if (change === testChange) continue;
    const path = `${CHANGES_DIR}/${change.name}`;
    const rest = withoutProduct(change, id);
    if (rest) writes.set(path, formatChangeFile(rest.products, rest.note, rest.after));
    else deletes.push(path);
  }

  // The deploy order the change files ask for, settled now and kept with the
  // release: a needed product with a release pending needs a newer one.
  const requirements: Requirement[] = [];
  for (const change of decision.used) {
    for (const { waits, needs } of change.after ?? []) {
      if (waits.product !== id) continue;
      const resolved = neededTarget(config, needs);
      if ('refused' in resolved)
        return yield* new ReleaseRefused({
          reasons: [`${CHANGES_DIR}/${change.name}: ${resolved.refused}`],
        });
      const needed = yield* productOf(config, needs.product);
      const self = needs.product === id;
      const pending =
        self ||
        needed.changeFiles === 'optional' ||
        pendingBump(changes, needs.product) !== undefined;
      if (!pending && (yield* repo.tagsWithPrefix(tagPrefixOf(needs.product, needed))).length === 0)
        return yield* new ReleaseRefused({
          reasons: [
            `${CHANGES_DIR}/${change.name}: ${formatTargetRef(waits)} deploys after ${needs.product}, which has no release and nothing pending to release`,
          ],
        });
      requirements.push({
        from: decision.version,
        ...(waits.target === undefined ? {} : { target: waits.target }),
        change: change.name,
        needs: resolveNeed({
          product: needs.product,
          target: resolved.name,
          current: self ? currentVersion : yield* readCurrentVersion(needs.product, needed),
          pending,
        }),
      });
    }
  }
  if (requirements.length > 0) {
    const path = requiresPath(id);
    const text = yield* readFileIfExists(path);
    const existing =
      text === undefined
        ? undefined
        : yield* decodeRequiresFile(text).pipe(
            Effect.mapError((e) => new FileError({ path, message: e.message })),
          );
    writes.set(
      path,
      formatRequiresFile(
        {
          schemaVersion: 1,
          product: id,
          requires: [...(existing?.requires ?? []), ...requirements],
        },
        (text === undefined ? undefined : jsonIndentOf(text)) ?? (yield* productIndent(product)),
      ),
    );
  }

  // Their values come from the released tree, once it's written: a version file can be an input.
  const stored = (product.bumpConditions ?? []).flatMap((c) =>
    'outputChanged' in c ? [conditionOutputPath(id, c.name)] : [],
  );
  const files = [...new Set([...writes.keys(), ...stored, ...deletes])].sort();
  const plan: ReleasePlan = {
    product: id,
    name,
    previousVersion: currentVersion,
    version: decision.version,
    bump: decision.bump,
    tag,
    message: `release: ${id} ${decision.version}${test ? ' (test)' : ''}`,
    files,
    notes: section.split('\n').slice(1).join('\n').trim(),
    ...(product.generate ? { generate: product.generate.command } : {}),
    ...(test ? { test: true as const } : {}),
    ...(requirements.length > 0
      ? {
          requires: requirements.map(
            (r) =>
              `${r.target === undefined ? 'every deploy' : r.target} waits for ${describeNeed(r.needs)} (${r.change})`,
          ),
        }
      : {}),
  };

  const contentProblems = yield* tryFormat('version files', () =>
    selfCheck({
      files: fileVersions,
      changedFiles: [],
      plannedFiles: files,
    }),
  );
  if (contentProblems.length > 0) return yield* new ReleaseRefused({ reasons: contentProblems });
  if (options.dryRun) return plan;

  for (const [path, contents] of writes) yield* writeFile(path, contents);
  for (const path of deletes) yield* removeFile(path);
  for (const [path, contents] of yield* conditionOutputs(id, product))
    yield* writeFile(path, contents);

  // Files built from the new version: the ones `generate` changes, among its `files`, join the release.
  const generated: string[] = [];
  if (product.generate) {
    const { command, files: patterns } = product.generate;
    const result = yield* (yield* Commands)
      .run({
        command,
        env: {
          CHARLOTTE_PRODUCT: id,
          CHARLOTTE_VERSION: decision.version,
          CHARLOTTE_PREVIOUS_VERSION: currentVersion,
          CHARLOTTE_TAG: tag,
        },
      })
      .pipe(
        Effect.mapError(
          (e) => new ReleaseRefused({ reasons: [`generate: ${command.join(' ')}: ${e.message}`] }),
        ),
      );
    if (result.exitCode !== 0)
      return yield* new ReleaseRefused({
        reasons: [
          `generate: ${command.join(' ')} exited ${result.exitCode}`,
          ...lastLines(result.stderr.trim() || result.stdout.trim()),
        ],
      });
    for (const path of yield* repo.uncommitted)
      if (!files.includes(path) && matchesAny(path, patterns)) generated.push(path);
  }
  const planned = [...files, ...generated].sort();

  const stray = selfCheck({
    files: [],
    changedFiles: yield* repo.uncommitted,
    plannedFiles: planned,
  });
  if (stray.length > 0) return yield* new ReleaseRefused({ reasons: stray });
  return { ...plan, files: planned };
});
