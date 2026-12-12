/**
 * How products depend on each other, as the config says: a deploy target's
 * `dependsOn` another product, `releaseAfter`, and paths two products both
 * cover. For `dash`; charlotte checks the first two where they matter
 * (`deploy`, `version`) and sequences nothing.
 */
import { isNegated } from './glob';
import type { Product } from '../config';

/** A deploy target that waits on one of another product's; `to` is left out when the dependency names none. */
export interface DeployNeed {
  readonly from: string;
  readonly to?: string;
}

/** One product another needs. */
export interface Need {
  readonly product: string;
  readonly deploys: readonly DeployNeed[];
  readonly releaseAfter: boolean;
}

/**
 * Deploy needs in short: own targets with the same needs share a line, as
 * `ota, stores → migrations, functions`; then `releases after`.
 */
export const describeNeed = (need: Pick<Need, 'deploys' | 'releaseAfter'>): string => {
  const byFrom = new Map<string, string[]>();
  for (const d of need.deploys)
    byFrom.set(d.from, [...(byFrom.get(d.from) ?? []), ...(d.to ? [d.to] : [])]);
  const byTo = new Map<string, string[]>();
  for (const [from, to] of byFrom) {
    const key = to.join(', ');
    byTo.set(key, [...(byTo.get(key) ?? []), from]);
  }
  return [
    ...[...byTo].map(([to, from]) => (to ? `${from.join(', ')} → ${to}` : from.join(', '))),
    ...(need.releaseAfter ? ['releases after'] : []),
  ].join('; ');
};

/** Another product that covers some of the same paths. */
export interface SharedPaths {
  readonly product: string;
  /** This product's patterns that overlap the other's. */
  readonly paths: readonly string[];
}

export interface ProductLinks {
  readonly needs: readonly Need[];
  readonly sharesPaths: readonly SharedPaths[];
}

/**
 * The folder a pattern covers whole: `a/b/**` and a plain `a/b` cover `a/b`.
 * Any other glob covers no folder whole.
 */
const coveredFolder = (pattern: string): string | undefined => {
  const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
  if (!/[*?]/.test(clean)) return clean;
  return clean.endsWith('/**') && !/[*?]/.test(clean.slice(0, -3)) ? clean.slice(0, -3) : undefined;
};

/** The folder part of a pattern before its first glob character. */
const literalFolder = (pattern: string): string => {
  const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
  const glob = clean.search(/[*?]/);
  return glob === -1 ? clean : clean.slice(0, Math.max(0, clean.lastIndexOf('/', glob)));
};

const within = (folder: string, outer: string): boolean =>
  folder === outer || folder.startsWith(`${outer}/`);

/**
 * Two patterns overlap when they're the same, or one covers a whole folder the
 * other lies in. Globs that only partly overlap (`a/*.ts`, `a/x.*`) aren't caught.
 */
export const pathsOverlap = (a: string, b: string): boolean => {
  if (a === b) return true;
  const coverA = coveredFolder(a);
  const coverB = coveredFolder(b);
  return (
    (coverA !== undefined && within(literalFolder(b), coverA)) ||
    (coverB !== undefined && within(literalFolder(a), coverB))
  );
};

/** Every product's links, by id. A dependency on a product the config doesn't have is left out. */
export const productLinks = (
  products: Readonly<Record<string, Product>>,
): ReadonlyMap<string, ProductLinks> => {
  const ids = Object.keys(products);
  const links = new Map<string, ProductLinks>();
  for (const [id, product] of Object.entries(products)) {
    const needs = new Map<string, { deploys: DeployNeed[]; releaseAfter: boolean }>();
    const need = (other: string) => {
      const found = needs.get(other) ?? { deploys: [], releaseAfter: false };
      needs.set(other, found);
      return found;
    };
    for (const [target, deploy] of Object.entries(product.deploy ?? {}))
      for (const d of deploy.dependsOn ?? []) {
        if (d.product === undefined || d.product === id || !(d.product in products)) continue;
        need(d.product).deploys.push({ from: target, ...(d.target ? { to: d.target } : {}) });
      }
    for (const other of product.releaseAfter ?? [])
      if (other !== id && other in products) need(other).releaseAfter = true;
    const sharesPaths = ids.flatMap((other) => {
      if (other === id) return [];
      const theirs = products[other]?.paths ?? [];
      // Only what a product covers can overlap; a `!pattern` covers nothing.
      const paths = product.paths.filter(
        (p) => !isNegated(p) && theirs.some((t) => !isNegated(t) && pathsOverlap(p, t)),
      );
      return paths.length > 0 ? [{ product: other, paths }] : [];
    });
    links.set(id, {
      needs: [...needs].map(([other, n]) => ({ product: other, ...n })),
      sharesPaths,
    });
  }
  return links;
};

/** A product in a tree of what needs what, with the products that need it below. */
export interface Nest<T> {
  readonly product: T;
  /** The product it sits under, when it needs one of those given. */
  readonly parent?: string;
  readonly children: readonly Nest<T>[];
}

/**
 * Products as a tree by what they need, among the products given: those that
 * need none of them at the top, and each other product once, under the one it
 * needs that sits deepest. Products with something below them come first, then
 * by id. A product in a cycle goes no deeper than the product it would close it on.
 */
export const nestByNeeds = <
  T extends { readonly id: string; readonly needs: readonly { readonly product: string }[] },
>(
  products: readonly T[],
): readonly Nest<T>[] => {
  const byId = new Map(products.map((p) => [p.id, p]));
  const ups = (p: T) =>
    [...new Set(p.needs.map((n) => n.product))]
      .filter((id) => id !== p.id && byId.has(id))
      .sort((a, b) => a.localeCompare(b));
  const depths = new Map<string, number>();
  const depth = (id: string, path: ReadonlySet<string>): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const p = byId.get(id);
    const above = p ? ups(p).filter((u) => !path.has(u)) : [];
    const own = Math.max(-1, ...above.map((u) => depth(u, new Set([...path, id])))) + 1;
    depths.set(id, own);
    return own;
  };
  const parents = new Map<string, string>();
  for (const p of products) {
    const own = depth(p.id, new Set());
    const parent = ups(p)
      .filter((u) => depth(u, new Set()) < own)
      .reduce<string | undefined>(
        (best, u) =>
          best !== undefined && depth(best, new Set()) >= depth(u, new Set()) ? best : u,
        undefined,
      );
    if (parent !== undefined) parents.set(p.id, parent);
  }
  const below = (parent: string | undefined): Nest<T>[] =>
    products
      .filter((p) => parents.get(p.id) === parent)
      .map((p) => {
        const nested = parents.get(p.id);
        return {
          product: p,
          ...(nested !== undefined ? { parent: nested } : {}),
          children: below(p.id),
        };
      })
      .sort(
        (a, b) =>
          Number(b.children.length > 0) - Number(a.children.length > 0) ||
          a.product.id.localeCompare(b.product.id),
      );
  return below(undefined);
};
