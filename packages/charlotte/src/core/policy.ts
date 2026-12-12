/**
 * The release rules, as pure functions over what the ports found.
 *
 * Change files set a release's size: the biggest pending bump. A product's
 * `minimumBump` and its bump conditions only check that size is big enough;
 * when it isn't, the release is refused rather than raised, so every bump has
 * a note a person wrote.
 */
import { type CharlotteConfig, isDerived, type Product } from '../config';
import type { ChangeFile, ParseResult } from './changes';
import { isNegated, matchesAny } from './glob';
import {
  BUMPS,
  type Bump,
  compareVersions,
  formatVersion,
  maxBump,
  nextVersion,
  parseVersion,
} from './semver';
import { placeholdersOf, VERSION_PLACEHOLDERS } from './template';

/** What one bump condition found. */
export type ConditionOutcome =
  | { readonly _tag: 'NotMet'; readonly name: string; readonly bump: Bump }
  | {
      readonly _tag: 'Met';
      readonly name: string;
      readonly bump: Bump;
      /** Why, for people; the first line is the headline. */
      readonly reasons: readonly string[];
      /** `false` when nothing from an earlier release could be compared, so it counts as met. */
      readonly baseline: boolean;
    };

export type Decision =
  | { readonly _tag: 'Nothing'; readonly reason: string }
  | { readonly _tag: 'Refused'; readonly reasons: readonly string[] }
  | {
      readonly _tag: 'Release';
      readonly bump: Bump;
      readonly version: string;
      /** Change files with a bump for this product: they go in the changelog. */
      readonly changes: readonly ChangeFile[];
      /** Every change file naming this product, `none` included: all are used up. */
      readonly used: readonly ChangeFile[];
    };

export const changesFor = (changes: readonly ChangeFile[], id: string): ChangeFile[] =>
  changes.filter((c) => c.products.has(id));

export const pendingBump = (changes: readonly ChangeFile[], id: string): Bump | undefined =>
  changes.reduce<Bump | undefined>((acc, c) => {
    const kind = c.products.get(id);
    return kind === undefined || kind === 'none' ? acc : maxBump(acc, kind);
  }, undefined);

const isBelow = (bump: Bump | undefined, than: Bump): boolean =>
  bump === undefined || BUMPS.indexOf(bump) < BUMPS.indexOf(than);

/** The conditions that need more than `bump`. */
export const unmetConditions = (
  conditions: readonly ConditionOutcome[],
  bump: Bump | undefined,
): Extract<ConditionOutcome, { _tag: 'Met' }>[] =>
  conditions.flatMap((c) => (c._tag === 'Met' && isBelow(bump, c.bump) ? [c] : []));

export const decideRelease = (options: {
  readonly id: string;
  readonly product: Product;
  readonly currentVersion: string;
  readonly changes: readonly ChangeFile[];
  /** Left empty where conditions aren't run (`status`). */
  readonly conditions: readonly ConditionOutcome[];
  readonly allowMajor: boolean;
}): Decision => {
  const { id, product } = options;
  const current = parseVersion(options.currentVersion);
  if (!current)
    return {
      _tag: 'Refused',
      reasons: [`current version "${options.currentVersion}" is not a SemVer version`],
    };
  const used = changesFor(options.changes, id);
  const bump = pendingBump(used, id);
  if (!bump) return { _tag: 'Nothing', reason: `no pending change files with a bump for ${id}` };
  const before = (product.releaseAfter ?? []).filter((dep) => pendingBump(options.changes, dep));
  if (before.length > 0)
    return {
      _tag: 'Refused',
      reasons: before.map(
        (dep) => `release ${dep} first: it has pending change files (releaseAfter)`,
      ),
    };
  if (bump === 'major' && !options.allowMajor)
    return {
      _tag: 'Refused',
      reasons: ['a change file asks for a major release; confirm it with --major'],
    };
  const minimum = product.minimumBump;
  if (minimum !== undefined && isBelow(bump, minimum))
    return {
      _tag: 'Refused',
      reasons: [
        `${id} releases at least a ${minimum} (minimumBump); mark one of its change files ${minimum}`,
      ],
    };
  const unmet = unmetConditions(options.conditions, bump);
  if (unmet.length > 0) {
    const needed = unmet.reduce<Bump>((acc, c) => maxBump(acc, c.bump) ?? acc, bump);
    return {
      _tag: 'Refused',
      reasons: [
        `a ${bump} for ${id} can’t ship:`,
        ...unmet.flatMap((c) => c.reasons.map((r) => `  ${r}`)),
        `Mark one of its change files ${needed}, then release again.`,
      ],
    };
  }
  const next = nextVersion({ current, bump, stage: product.prerelease?.stage });
  if (compareVersions(next, current) <= 0)
    return {
      _tag: 'Refused',
      reasons: [
        `${formatVersion(next)} would sort before ${options.currentVersion}: a release must go up. Use a later pre-release stage, or a bigger bump.`,
      ],
    };
  return {
    _tag: 'Release',
    bump,
    version: formatVersion(next),
    changes: used.filter((c) => c.products.get(id) !== 'none'),
    used,
  };
};

export interface CheckInput {
  readonly config: CharlotteConfig;
  /** Files this branch changed against its base, repo-relative. */
  readonly changedFiles: readonly string[];
  /** Every change file in the changes folder at the branch head. */
  readonly parsed: readonly ParseResult[];
  /** Names of change files this branch added or edited. */
  readonly touchedChangeFiles: readonly string[];
  /** Each product's bump conditions, for the products that have any. */
  readonly conditions: ReadonlyMap<string, readonly ConditionOutcome[]>;
  readonly changesDir: string;
  /** Changed files that don't count for a product (its `ignore`), by product. */
  readonly ignored?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
}

export interface CheckResult {
  readonly problems: readonly string[];
  /** Products this branch touched. */
  readonly touched: readonly string[];
}

export const checkBranch = (input: CheckInput): CheckResult => {
  const problems: string[] = [];
  const products = input.config.products;
  const valid: ChangeFile[] = [];
  for (const result of input.parsed) {
    if (result._tag === 'Invalid')
      problems.push(`${input.changesDir}/${result.name} ${result.reason}`);
    else valid.push(result.change);
  }
  for (const change of valid) {
    for (const [id, kind] of change.products) {
      const product = products[id];
      if (!product) {
        problems.push(
          `${input.changesDir}/${change.name} names "${id}", which is not a product in the config`,
        );
        continue;
      }
      const minimum = product.minimumBump;
      if (kind !== 'none' && minimum !== undefined && isBelow(kind, minimum))
        problems.push(
          `${input.changesDir}/${change.name} asks for a ${id} ${kind}, but ${id} releases at least a ${minimum}: use ${minimum}`,
        );
    }
  }

  const productFiles = input.changedFiles.filter((f) => !f.startsWith(`${input.changesDir}/`));
  const touched = Object.entries(products)
    .filter(([id, product]) =>
      productFiles.some((f) => matchesProduct(f, product) && !input.ignored?.get(id)?.has(f)),
    )
    .map(([id]) => id);
  const touchedNotes = valid.filter((c) => input.touchedChangeFiles.includes(c.name));
  for (const id of touched) {
    if (products[id]?.changeFiles === 'optional') continue;
    if (!touchedNotes.some((c) => c.products.has(id)))
      problems.push(
        `this branch changes ${id} but adds no change file for it; run \`charlotte add\` (\`${id}: none\` when users won’t notice)`,
      );
  }

  for (const [id, conditions] of input.conditions) {
    const bump = pendingBump(valid, id);
    for (const c of unmetConditions(conditions, bump)) {
      // Nothing is pending and this branch leaves the product alone, or nothing
      // is known to have changed: only a release that's too small is at risk.
      if (bump === undefined && (!c.baseline || !touched.includes(id))) continue;
      problems.push(
        `${id} needs a pending ${c.bump} change file: ${c.reasons[0] ?? c.name}`,
        ...c.reasons.slice(1),
      );
    }
  }
  return { problems, touched };
};

const matchesProduct = (file: string, product: Product): boolean => matchesAny(file, product.paths);

const prereleaseProblems = (id: string, product: Product): string[] => {
  const prerelease = product.prerelease;
  if (!prerelease) return [];
  const problems: string[] = [];
  const { stages, stage } = prerelease;
  // Stages start with a letter, so SemVer orders them by ASCII.
  for (let i = 1; i < stages.length; i++) {
    const before = stages[i - 1] ?? '';
    const after = stages[i] ?? '';
    if (!(before < after))
      problems.push(
        `${id}: pre-release stages must each sort after the one before; "${after}" doesn't sort after "${before}"`,
      );
  }
  if (stage !== undefined && !stages.includes(stage))
    problems.push(
      `${id}: pre-release stage "${stage}" is not one of its stages (${stages.join(', ')})`,
    );
  for (const file of product.versionFiles)
    if (file.format === 'cmake')
      problems.push(
        `${id} ${file.file}: CMake's project(VERSION) takes only numbers, so it can't hold a pre-release`,
      );
  return problems;
};

/** Problems with the release parts of a config (version files, bump conditions), for the loader. */
export const releaseConfigProblems = (config: CharlotteConfig): string[] => {
  const problems: string[] = [];
  for (const [id, product] of Object.entries(config.products)) {
    const [first] = product.versionFiles;
    if (first && isDerived(first))
      problems.push(`${id}: the first version file holds the version, so it can’t have a value`);
    for (const file of product.versionFiles) {
      if (file.format !== 'json') continue;
      if (file.value === undefined) {
        if (file.inputs !== undefined || file.increasing !== undefined)
          problems.push(`${id} ${file.file}: inputs and increasing go with a value`);
        continue;
      }
      const known = [...VERSION_PLACEHOLDERS, ...Object.keys(file.inputs ?? {})];
      for (const name of placeholdersOf(file.value))
        if (!known.includes(name))
          problems.push(
            `${id} ${file.file}: {${name}} in "${file.value}" is not a known placeholder`,
          );
    }
    if (product.paths.every(isNegated))
      problems.push(`${id}: paths has only !patterns, so it covers no file`);
    problems.push(...prereleaseProblems(id, product));
    for (const dep of product.releaseAfter ?? [])
      if (dep === id || !config.products[dep])
        problems.push(`${id}: releaseAfter names "${dep}", which is not another product`);
    const names = new Set<string>();
    for (const condition of product.bumpConditions ?? []) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(condition.name))
        problems.push(
          `${id}: bump condition "${condition.name}" must be lowercase letters, digits and dashes`,
        );
      if (names.has(condition.name))
        problems.push(`${id}: two bump conditions are named "${condition.name}"`);
      names.add(condition.name);
    }
  }
  return problems;
};
