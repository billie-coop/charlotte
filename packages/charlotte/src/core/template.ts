/**
 * Templates made from a version, for derived fields and deploy dependencies:
 * `{major}.{minor}`, or `{sdk}{major:3}{minor:2}{patch:2}` for a store build
 * number. `{name:N}` pads with zeros to N digits.
 */
import { formatVersion, isPrerelease, type Version } from './semver';

const PLACEHOLDER = /\{([A-Za-z][\w-]*)(?::(\d+))?\}/g;

export const VERSION_PLACEHOLDERS: readonly string[] = [
  'version',
  'major',
  'minor',
  'patch',
  'prerelease',
  'preStage',
  'preNumber',
];

export const placeholdersOf = (template: string): string[] =>
  [...template.matchAll(PLACEHOLDER)].map((m) => m[1] ?? '');

/**
 * A version's placeholders. `{major}`, `{minor}` and `{patch}` are the base, so
 * `1.0.0-rc.2` gives 1, 0, 0. With the product's pre-release `stages`,
 * `{preStage}` is the stage's place in them from 1, one past the last for a
 * full release, and `{preNumber}` the `<n>` of `<stage>.<n>`, 0 for a full
 * release: digits that go up through a release cycle, for store build numbers.
 * Either is left out when the pre-release isn't `<stage>.<n>` of a known stage.
 */
export const versionValues = (
  v: Version,
  stages: readonly string[] = [],
): Record<string, string> => {
  const [stage, n, ...rest] = v.prerelease;
  const index = typeof stage === 'string' ? stages.indexOf(stage) : -1;
  const shaped = index !== -1 && typeof n === 'number' && rest.length === 0;
  const pre = isPrerelease(v);
  return {
    version: formatVersion(v),
    major: String(v.major),
    minor: String(v.minor),
    patch: String(v.patch),
    prerelease: v.prerelease.join('.'),
    ...(!pre ? { preStage: String(stages.length + 1), preNumber: '0' } : {}),
    ...(shaped ? { preStage: String(index + 1), preNumber: String(n) } : {}),
  };
};

export type Rendered =
  | { readonly _tag: 'Rendered'; readonly text: string }
  | { readonly _tag: 'Invalid'; readonly problem: string };

export const renderTemplate = (
  template: string,
  values: Readonly<Record<string, string>>,
): Rendered => {
  const problems: string[] = [];
  const text = template.replace(PLACEHOLDER, (whole, name: string, width?: string) => {
    const value = values[name];
    if (value === undefined) {
      problems.push(`${whole} is not a known placeholder`);
      return whole;
    }
    if (width === undefined) return value;
    // A value wider than its slot would run into the next one.
    if (value.length > Number(width)) problems.push(`${name} ${value} is wider than ${width}`);
    return value.padStart(Number(width), '0');
  });
  return problems.length > 0
    ? { _tag: 'Invalid', problem: `${template}: ${problems.join('; ')}` }
    : { _tag: 'Rendered', text };
};
