/**
 * SemVer 2.0.0 versions: `major.minor.patch` with an optional pre-release
 * (`1.0.0-rc.2`), ordered by the spec's precedence. Build metadata (`+…`) is
 * not supported.
 */

export type Bump = 'major' | 'minor' | 'patch';

export const BUMPS: readonly Bump[] = ['patch', 'minor', 'major'];

/** A pre-release identifier: digits are a number, anything else a string. */
export type Identifier = string | number;

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Empty for a full release. */
  readonly prerelease: readonly Identifier[];
}

const NUMBER = '0|[1-9]\\d*';
const IDENTIFIER = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const PATTERN = new RegExp(
  `^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?$`,
);

export const parseVersion = (text: string): Version | undefined => {
  const match = PATTERN.exec(text);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease:
      match[4] === undefined
        ? []
        : match[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)),
  };
};

export const formatVersion = (v: Version): string =>
  `${v.major}.${v.minor}.${v.patch}${v.prerelease.length > 0 ? `-${v.prerelease.join('.')}` : ''}`;

export const isPrerelease = (v: Version): boolean => v.prerelease.length > 0;

/** The full release a pre-release leads to: `1.2.0` for `1.2.0-beta.3`. */
export const baseOf = (v: Version): Version => ({ ...v, prerelease: [] });

/**
 * The next version up by `bump`, as npm's `semver.inc` does it. A pre-release's
 * base already holds the bump its shape shows (`1.2.0-beta.3` came from a
 * minor), so a bump up to that size lands on the base and a bigger one moves past it.
 */
export const bumpVersion = (v: Version, bump: Bump): Version => {
  const pre = isPrerelease(v);
  switch (bump) {
    case 'major':
      return pre && v.minor === 0 && v.patch === 0
        ? baseOf(v)
        : { major: v.major + 1, minor: 0, patch: 0, prerelease: [] };
    case 'minor':
      return pre && v.patch === 0
        ? baseOf(v)
        : { major: v.major, minor: v.minor + 1, patch: 0, prerelease: [] };
    case 'patch':
      return pre ? baseOf(v) : { ...v, patch: v.patch + 1 };
  }
};

/**
 * The next release from `current` for a pending `bump`: a full release without
 * a `stage`, otherwise `<base>-<stage>.<n>`, counting on from the current
 * pre-release when it is the same base and stage. The caller checks it goes up.
 */
export const nextVersion = (options: {
  readonly current: Version;
  readonly bump: Bump;
  readonly stage?: string | undefined;
}): Version => {
  const { current, stage } = options;
  const target = bumpVersion(current, options.bump);
  if (stage === undefined) return target;
  const sameBase = isPrerelease(current) && compareVersions(target, baseOf(current)) === 0;
  const [label, n, ...rest] = current.prerelease;
  if (sameBase && label === stage && typeof n === 'number' && rest.length === 0)
    return { ...target, prerelease: [stage, n + 1] };
  return { ...target, prerelease: [stage, 0] };
};

const compareIdentifiers = (a: Identifier, b: Identifier): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  // Numbers sort before words; words compare by ASCII, as the spec says.
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** SemVer precedence: `1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-beta < 1.0.0-rc.1 < 1.0.0`. */
export const compareVersions = (a: Version, b: Version): number => {
  const base = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (base !== 0) return base;
  if (!isPrerelease(a) || !isPrerelease(b))
    return Number(isPrerelease(b)) - Number(isPrerelease(a));
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i++) {
    const order = compareIdentifiers(a.prerelease[i] ?? 0, b.prerelease[i] ?? 0);
    if (order !== 0) return order;
  }
  return a.prerelease.length - b.prerelease.length;
};

/** The larger of two bumps; `undefined` counts as no bump. */
export const maxBump = (a: Bump | undefined, b: Bump | undefined): Bump | undefined => {
  if (!a) return b;
  if (!b) return a;
  return BUMPS.indexOf(a) >= BUMPS.indexOf(b) ? a : b;
};
