/**
 * After `version`: commit and tag the release locally, push both together, and
 * publish its notes on the forge. Each is its own command, so a CI can run
 * them in separate jobs with separate permissions.
 */
import { Effect, Schema } from 'effect';
import { nameOf, tagPrefixOf } from '../config';
import { prereleaseSections, sectionFor } from '../core/changelog';
import { selfCheck } from '../core/selfCheck';
import { parseVersion } from '../core/semver';
import { ConfigError, FileError, ReleaseRefused } from '../errors';
import { Forge } from '../ports/Forge';
import { Repo } from '../ports/Repo';
import { ReleasePlan } from './version';
import { loadConfig, readFile, readFileIfExists, writeFile } from './workspace';

const decodePlan = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleasePlan));

export const readPlan = Effect.fnUntraced(function* (path: string) {
  const text = yield* readFile(path);
  return yield* decodePlan(text).pipe(
    Effect.mapError((e) => new FileError({ path, message: e.message })),
  );
});

export const writePlan = (path: string, plan: ReleasePlan) =>
  writeFile(path, `${JSON.stringify(plan, null, 2)}\n`);

/** Commits the plan's files, and only those, then tags the commit. */
export const commit = Effect.fn('Charlotte.commit')(function* (options: {
  readonly plan: ReleasePlan;
}) {
  const repo = yield* Repo;
  const { plan } = options;
  const stray = selfCheck({
    files: [],
    changedFiles: yield* repo.uncommitted,
    plannedFiles: plan.files,
  });
  if (stray.length > 0) return yield* new ReleaseRefused({ reasons: stray });
  if (yield* repo.tagExists(plan.tag))
    return yield* new ReleaseRefused({ reasons: [`tag ${plan.tag} already exists`] });
  yield* repo.commit({ paths: plan.files, message: plan.message });
  yield* repo.tag({ name: plan.tag, message: `${plan.name} ${plan.version}` });
});

export const push = Effect.fn('Charlotte.push')(function* (options: {
  readonly plan: ReleasePlan;
  readonly remote: string;
  readonly branch: string;
}) {
  if (options.plan.test)
    return yield* new ReleaseRefused({
      reasons: [
        `${options.plan.tag} is a test release (version --test-patch), for a dry run only: it is never pushed`,
      ],
    });
  yield* (yield* Repo).push({
    remote: options.remote,
    branch: options.branch,
    tag: options.plan.tag,
  });
});

/** The product and version a tag names, by the longest matching tag prefix. */
export const productForTag = Effect.fnUntraced(function* (tag: string) {
  const config = yield* loadConfig();
  const matches = Object.entries(config.products)
    .map(([id, product]) => ({ id, product, prefix: tagPrefixOf(id, product) }))
    .filter(
      (m) => tag.startsWith(m.prefix) && parseVersion(tag.slice(m.prefix.length)) !== undefined,
    )
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const match = matches[0];
  if (!match) return yield* new ConfigError({ message: `no product's tags look like ${tag}` });
  return { ...match, version: tag.slice(match.prefix.length) };
});

/** A release's notes, from the product's changelog; a full release's add its pre-releases' sections. */
export const notes = Effect.fn('Charlotte.notes')(function* (tag: string) {
  const { id, product, version } = yield* productForTag(tag);
  const changelog = (yield* readFileIfExists(product.changelog)) ?? '';
  const section = sectionFor(changelog, version);
  if (section === undefined)
    return yield* new ReleaseRefused({
      reasons: [`${product.changelog} has no section for ${version}`],
    });
  return {
    id,
    name: nameOf(id, product),
    version,
    notes: [section, ...prereleaseSections(changelog, version)].join('\n\n'),
  };
});

export const publishRelease = Effect.fn('Charlotte.publishRelease')(function* (
  tag: string,
  options: { readonly dryRun?: boolean | undefined } = {},
) {
  const found = yield* notes(tag);
  return yield* (yield* Forge).createRelease({
    product: found.id,
    tag,
    version: found.version,
    title: `${found.name} ${found.version}`,
    notes: found.notes,
    prerelease: (parseVersion(found.version)?.prerelease ?? []).join('.'),
    dryRun: options.dryRun,
  });
});
