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
  tagPrefixOf,
} from '../config';
import { orderNotes, prependSection, renderSection } from '../core/changelog';
import { type ChangeFile, formatChangeFile, withoutProduct } from '../core/changes';
import { decideRelease } from '../core/policy';
import { type FileVersions, selfCheck } from '../core/selfCheck';
import { parseVersion, type Version } from '../core/semver';
import { renderTemplate, versionValues } from '../core/template';
import { ConfigError, FileError, ReleaseRefused } from '../errors';
import { formatFor, readJsonKey, writeJsonKey } from '../formats/formats';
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
});
export type ReleasePlan = typeof ReleasePlan.Type;

const tryFormat = <A>(file: string, f: () => A) =>
  Effect.try({ try: f, catch: (e) => new FileError({ path: file, message: String(e) }) });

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

const today = Effect.map(DateTime.now, (now) => DateTime.formatIso(now).slice(0, 10));

export const version = Effect.fn('Charlotte.version')(function* (options: {
  readonly product: string;
  readonly allowMajor: boolean;
  readonly dryRun: boolean;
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
  const decision = decideRelease({
    id,
    product,
    currentVersion,
    changes,
    conditions: yield* evaluateConditions(id, product),
    allowMajor: options.allowMajor,
  });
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
    date: yield* today,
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
    const path = `${CHANGES_DIR}/${change.name}`;
    const rest = withoutProduct(change, id);
    if (rest) writes.set(path, formatChangeFile(rest.products, rest.note));
    else deletes.push(path);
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
    message: `release: ${id} ${decision.version}`,
    files,
    notes: section.split('\n').slice(1).join('\n').trim(),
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

  const stray = selfCheck({
    files: [],
    changedFiles: yield* repo.uncommitted,
    plannedFiles: files,
  });
  if (stray.length > 0) return yield* new ReleaseRefused({ reasons: stray });
  return plan;
});
