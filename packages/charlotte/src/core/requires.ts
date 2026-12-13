/**
 * Deploy order a change asks for, once its release is cut.
 *
 * A change file's `api/functions after: viewer` becomes, when `api` releases,
 * a requirement in `.charlotte/requires/api.json`: from that release on, the
 * `functions` deploy needs a `viewer` release live that has the change. Which
 * one is settled when `api` releases: if `viewer` has a release pending, one
 * newer than its version now; if not, its version now or newer. Every later
 * release keeps the requirement, and a rollback of `viewer` below it is
 * refused while a release that needs it is live.
 */
import { Schema } from 'effect';
import { compareVersions, parseVersion, type Version } from './semver';

const NonEmpty = Schema.String.check(Schema.isNonEmpty());

/** The release a requirement needs live, on one target of the needed product. */
export const Need = Schema.Struct({
  product: NonEmpty,
  target: NonEmpty,
  /** A release newer than this one: the needed product had a release pending. */
  newerThan: Schema.optionalKey(NonEmpty),
  /** This release or a newer one: nothing was pending. */
  atLeast: Schema.optionalKey(NonEmpty),
});
export type Need = typeof Need.Type;

export const Requirement = Schema.Struct({
  /** The release of this product that first carried it; it holds for every release from there. */
  from: NonEmpty,
  /** The deploy target that waits; every production target when left out. */
  target: Schema.optionalKey(NonEmpty),
  /** The change file it came from. */
  change: NonEmpty,
  needs: Need,
});
export type Requirement = typeof Requirement.Type;

/** `.charlotte/requires/<product>.json`. `version` writes it; nobody edits it by hand. */
export const RequiresFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  product: NonEmpty,
  requires: Schema.Array(Requirement),
});
export type RequiresFile = typeof RequiresFile.Type;

export const formatRequiresFile = (file: RequiresFile, indent = '  '): string =>
  `${JSON.stringify(file, null, indent)}\n`;

/**
 * What a waiting release needs of another product, settled as it's cut: with
 * a release of it pending, one newer than its version now; without, its
 * version now or newer.
 */
export const resolveNeed = (options: {
  readonly product: string;
  readonly target: string;
  /** The needed product's version now. */
  readonly current: string;
  readonly pending: boolean;
}): Need => ({
  product: options.product,
  target: options.target,
  ...(options.pending ? { newerThan: options.current } : { atLeast: options.current }),
});

/** Whether `version` (a live one, or one rolled back to) meets the need. */
export const meetsNeed = (need: Need, version: string | undefined): boolean => {
  const have = version === undefined ? undefined : parseVersion(version);
  if (!have) return false;
  if (need.newerThan !== undefined) {
    const than = parseVersion(need.newerThan);
    return than !== undefined && compareVersions(have, than) > 0;
  }
  const least = need.atLeast === undefined ? undefined : parseVersion(need.atLeast);
  return least !== undefined && compareVersions(have, least) >= 0;
};

/** "viewer site newer than 1.0.1", "viewer site 1.0.1 or newer". */
export const describeNeed = (need: Need): string =>
  need.newerThan !== undefined
    ? `${need.product} ${need.target} newer than ${need.newerThan}`
    : `${need.product} ${need.target} ${need.atLeast ?? '?'} or newer`;

/**
 * The requirements a deploy of `target` at `version` must meet: those from a
 * release up to `version`. A deploy with no version (`identity: commit`)
 * ships main's tip, so every one.
 */
export const requirementsFor = (
  requires: readonly Requirement[],
  target: string,
  version: Version | undefined,
): Requirement[] =>
  requires.filter((r) => {
    if (r.target !== undefined && r.target !== target) return false;
    if (version === undefined) return true;
    const from = parseVersion(r.from);
    return from !== undefined && compareVersions(from, version) <= 0;
  });
