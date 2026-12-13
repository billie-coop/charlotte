/**
 * The pull-request check for the deploy order change files ask for (their
 * `after` lines; see `requires.ts`): what each line names exists and can be
 * waited for, a change another product waits for can release, no order is
 * circular, and what each new line means right now.
 */
import type { CharlotteConfig, DeployTarget, Product } from '../config';
import { type ChangeFile, type DeployAfter, formatTargetRef, type TargetRef } from './changes';
import { type DeployFile, resolveTarget } from './deploy';
import { pendingBump } from './policy';
import { describeNeed, meetsNeed, type RequiresFile, resolveNeed } from './requires';
import { compareVersions, parseVersion } from './semver';

export interface OrderInput {
  readonly config: CharlotteConfig;
  readonly changesDir: string;
  /** Every valid change file at the branch head. */
  readonly changes: readonly ChangeFile[];
  /** Names of the change files this branch added or edited. */
  readonly touched: readonly string[];
  /** Each product's version now. */
  readonly versions: ReadonlyMap<string, string>;
  /** `.charlotte/deploys/<product>.json`, by product. */
  readonly records: ReadonlyMap<string, DeployFile>;
  /** `.charlotte/requires/<product>.json`, by product. */
  readonly requires: ReadonlyMap<string, RequiresFile>;
}

export interface OrderResult {
  readonly problems: readonly string[];
  /** What each `after` line this branch adds means now, for people. */
  readonly lines: readonly string[];
}

/** The names of a product's targets with a production deploy. */
export const productionTargets = (product: Product): string[] =>
  Object.entries(product.deploy ?? {}).flatMap(([name, t]) => (t.production ? [name] : []));

/** The one production target a needed ref means, or why it means none. */
export const neededTarget = (
  config: CharlotteConfig,
  ref: TargetRef,
): { readonly name: string; readonly target: DeployTarget } | { readonly refused: string } => {
  const product = config.products[ref.product];
  if (!product) return { refused: `"${ref.product}" is not a product` };
  const names = productionTargets(product);
  if (ref.target === undefined) {
    const [only] = names;
    if (names.length === 0) return { refused: `${ref.product} has no production deploy` };
    if (names.length > 1 || only === undefined)
      return {
        refused: `${ref.product} deploys ${names.join(', ')} to production: name the one to wait for, as ${ref.product}/${names[0]}`,
      };
    return { name: only, target: product.deploy?.[only] ?? {} };
  }
  const resolved = resolveTarget({ id: ref.product, product, target: ref.target });
  if ('refused' in resolved) return resolved;
  if (!resolved.target.production)
    return { refused: `${ref.product} ${resolved.name} has no production deploy` };
  return resolved;
};

/** The production targets a waiting ref holds: the one named, or every one. */
const waitingTargets = (product: Product, ref: TargetRef): string[] =>
  ref.target === undefined ? productionTargets(product) : [ref.target];

const node = (product: string, target: string) => `${product}/${target}`;

export const checkDeployOrder = (input: OrderInput): OrderResult => {
  const { config } = input;
  const problems: string[] = [];
  const lines: string[] = [];
  const where = (change: ChangeFile) => `${input.changesDir}/${change.name}`;
  /** Each line whose two ends are valid, with the target it needs. */
  const valid: { change: ChangeFile; after: DeployAfter; needs: string }[] = [];

  for (const change of input.changes) {
    for (const after of change.after ?? []) {
      const { waits, needs } = after;
      const waiting = config.products[waits.product];
      if (!waiting) continue; // the change file check says it's not a product
      const line = `${formatTargetRef(waits)} after: ${formatTargetRef(needs)}`;
      let ok = true;
      if (waits.target !== undefined) {
        const resolved = resolveTarget({
          id: waits.product,
          product: waiting,
          target: waits.target,
        });
        if ('refused' in resolved) {
          problems.push(`${where(change)} "${line}": ${resolved.refused}`);
          ok = false;
        } else if (!resolved.target.production) {
          problems.push(
            `${where(change)} "${line}": ${waits.product} ${waits.target} has no production deploy`,
          );
          ok = false;
        }
      } else if (productionTargets(waiting).length === 0) {
        problems.push(
          `${where(change)} "${line}": ${waits.product} has no production deploy to hold back`,
        );
        ok = false;
      }
      const resolved = neededTarget(config, needs);
      if ('refused' in resolved) {
        problems.push(`${where(change)} "${line}": ${resolved.refused}`);
        continue;
      }
      const step = resolved.target;
      if (step.production?.identity === 'commit') {
        problems.push(
          `${where(change)} "${line}": ${needs.product} ${resolved.name} deploys main's newest commit, so it has no release to wait for`,
        );
        continue;
      }
      if (step.adoption === 'gradual') {
        problems.push(
          `${where(change)} "${line}": ${needs.product} ${resolved.name} reaches people gradually, so it being live doesn't mean they run it; keep ${waits.product} working with the versions they have (expand, then contract)`,
        );
        continue;
      }
      if (ok) valid.push({ change, after, needs: resolved.name });
    }
  }

  // A change another product waits for has to release; a `none` never does.
  const touched = input.changes.filter((c) => input.touched.includes(c.name));
  for (const change of touched) {
    for (const { needs } of change.after ?? []) {
      const kinds = touched.flatMap((c) => {
        const kind = c.products.get(needs.product);
        return kind === undefined ? [] : [kind];
      });
      if (kinds.length > 0 && kinds.every((k) => k === 'none'))
        problems.push(
          `${where(change)} waits for ${needs.product}, but this branch's change to ${needs.product} is none, which never releases: give it a bump`,
        );
    }
  }

  // Every wait there is now: the lines pending, the recorded requirements not
  // met, and the config's dependsOn not met. A cycle through a pending line
  // means no order works.
  const edges = new Map<string, Set<string>>();
  const edge = (from: string, to: string) =>
    edges.set(from, (edges.get(from) ?? new Set()).add(to));
  const liveVersion = (product: string, target: string) =>
    input.records.get(product)?.targets[target]?.production?.version;
  for (const { after, needs } of valid) {
    const product = config.products[after.waits.product];
    if (!product) continue;
    for (const t of waitingTargets(product, after.waits))
      edge(node(after.waits.product, t), node(after.needs.product, needs));
  }
  for (const [id, file] of input.requires) {
    const product = config.products[id];
    if (!product) continue;
    for (const r of file.requires) {
      if (meetsNeed(r.needs, liveVersion(r.needs.product, r.needs.target))) continue;
      const ref = r.target === undefined ? { product: id } : { product: id, target: r.target };
      for (const t of waitingTargets(product, ref))
        edge(node(id, t), node(r.needs.product, r.needs.target));
    }
  }
  for (const [id, product] of Object.entries(config.products)) {
    for (const [name, target] of Object.entries(product.deploy ?? {})) {
      for (const dep of target.dependsOn ?? []) {
        const depId = dep.product ?? id;
        const other = config.products[depId];
        if (!other) continue;
        const resolved = resolveTarget({ id: depId, product: other, target: dep.target });
        if ('refused' in resolved) continue;
        const have = liveVersion(depId, resolved.name);
        const record = input.records.get(depId)?.targets[resolved.name]?.production;
        const least = dep.atLeast === undefined ? undefined : parseVersion(dep.atLeast);
        const haveVersion = have === undefined ? undefined : parseVersion(have);
        const met =
          record !== undefined &&
          (least === undefined ||
            (haveVersion !== undefined && compareVersions(haveVersion, least) >= 0));
        if (!met) edge(node(id, name), node(depId, resolved.name));
      }
    }
  }
  const path = (from: string, to: string): string[] | undefined => {
    const seen = new Set([from]);
    const queue: string[][] = [[from]];
    for (let walk = queue.shift(); walk; walk = queue.shift()) {
      const last = walk[walk.length - 1] ?? '';
      if (last === to) return walk;
      for (const next of edges.get(last) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push([...walk, next]);
        }
    }
    return undefined;
  };
  const reported = new Set<string>();
  for (const { change, after, needs } of valid) {
    const product = config.products[after.waits.product];
    if (!product) continue;
    const to = node(after.needs.product, needs);
    for (const t of waitingTargets(product, after.waits)) {
      const from = node(after.waits.product, t);
      const back = path(to, from);
      const key = [from, to].sort().join(' ');
      if (!back || reported.has(key)) continue;
      reported.add(key);
      problems.push(
        `${where(change)}: ${from} waits for ${to}, and ${back.join(' waits for ')}: no order works; split the change (expand, then contract)`,
      );
    }
  }

  // What each new line means now.
  for (const change of touched) {
    for (const after of change.after ?? []) {
      const found = valid.find((v) => v.change === change && v.after === after);
      if (!found) continue;
      const neededProduct = config.products[after.needs.product];
      const current = input.versions.get(after.needs.product);
      if (!neededProduct || current === undefined) continue;
      const pending =
        after.needs.product === after.waits.product ||
        neededProduct.changeFiles === 'optional' ||
        pendingBump(input.changes, after.needs.product) !== undefined;
      const need = resolveNeed({
        product: after.needs.product,
        target: found.needs,
        current,
        pending,
      });
      lines.push(
        `${where(change)}: ${formatTargetRef(after.waits)} deploys after ${describeNeed(need)}${
          pending
            ? ` (${after.needs.product}'s next release)`
            : ` (nothing is pending for ${after.needs.product}, so its current release)`
        }`,
      );
    }
  }
  return { problems, lines };
};
