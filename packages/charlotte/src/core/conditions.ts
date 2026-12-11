/** Pure helpers for bump conditions: the last release's tag, stored values and their diffs. */
import { compareVersions, parseVersion, type Version } from './semver';

/** The product's newest release tag by version, or `undefined` before its first release. */
export const newestTag = (prefix: string, tags: readonly string[]): string | undefined => {
  let newest: { tag: string; version: Version } | undefined;
  for (const tag of tags) {
    const version = tag.startsWith(prefix) ? parseVersion(tag.slice(prefix.length)) : undefined;
    if (version && (!newest || compareVersions(version, newest.version) > 0))
      newest = { tag, version };
  }
  return newest?.tag;
};

/** A condition's output as stored: trailing whitespace dropped, one final newline. */
export const normalizeOutput = (output: string): string => `${output.trimEnd()}\n`;

/** At most `limit` lines, and a count of the rest. */
export const capLines = (lines: readonly string[], limit = 20): string[] =>
  lines.length > limit
    ? [...lines.slice(0, limit), `…and ${lines.length - limit} more`]
    : [...lines];

/** The lines only one side has, `-` for the stored value and `+` for the new one, capped so a big change doesn't flood the summary. */
export const diffLines = (before: string, after: string, limit = 20): string[] => {
  const old = before.split('\n').filter((l) => l.length > 0);
  const now = after.split('\n').filter((l) => l.length > 0);
  const oldSet = new Set(old);
  const nowSet = new Set(now);
  return capLines(
    [
      ...old.filter((l) => !nowSet.has(l)).map((l) => `- ${l}`),
      ...now.filter((l) => !oldSet.has(l)).map((l) => `+ ${l}`),
    ],
    limit,
  );
};
