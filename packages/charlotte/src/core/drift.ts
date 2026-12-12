/** Whether a product's version file still says what its newest release tag says. */
import { newestTag } from './conditions';
import { compareVersions, parseVersion } from './semver';

/**
 * A warning when the version file and the newest tag disagree, or `undefined`
 * when they agree or there's no tag yet. A file bumped without a release is
 * the common case: charlotte bumps from the file, so that version is skipped.
 */
export const versionDrift = (options: {
  readonly id: string;
  readonly current: string;
  readonly tagPrefix: string;
  readonly tags: readonly string[];
}): string | undefined => {
  const tag = newestTag(options.tagPrefix, options.tags);
  if (tag === undefined) return undefined;
  const tagged = tag.slice(options.tagPrefix.length);
  const current = parseVersion(options.current);
  const released = parseVersion(tagged);
  if (!current || !released) return undefined;
  const order = compareVersions(current, released);
  if (order === 0) return undefined;
  return order > 0
    ? `${options.id}: the version file says ${options.current}, but the newest tag is ${tag}. The next release bumps from ${options.current}, so ${options.current} itself is never released; set the file back to ${tagged}, or tag the commit that released ${options.current}.`
    : `${options.id}: the version file says ${options.current}, behind the newest tag, ${tag}.`;
};
