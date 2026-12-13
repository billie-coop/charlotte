/**
 * Change files, in the Changesets format: a front matter of `product: bump`
 * lines, then the note users read.
 *
 * ```md
 * ---
 * calendar: minor
 * clock: minor
 * ---
 *
 * Times follow your time zone when you travel.
 * ```
 *
 * `none` says a change touches a product with nothing to tell its users; it
 * satisfies the check and never causes a release.
 *
 * A line `api/functions after: viewer` says a deploy target of one of the
 * file's products deploys only once another product's release is live (see
 * `requires.ts`). The waiting product has a bump in the same file: its release
 * carries the requirement.
 */
import { BUMPS, type Bump } from './semver';

export type ChangeKind = Bump | 'none';

/** A product, or one of its deploy targets: `viewer`, `api/functions`. */
export interface TargetRef {
  readonly product: string;
  readonly target?: string;
}

/** `waits after: needs`, one pair per needed product of a line. */
export interface DeployAfter {
  readonly waits: TargetRef;
  readonly needs: TargetRef;
}

export interface ChangeFile {
  /** File name inside the changes folder, e.g. `quiet-sync-times.md`. */
  readonly name: string;
  readonly products: ReadonlyMap<string, ChangeKind>;
  readonly note: string;
  /** Deploy order this change asks for; empty or left out when none. */
  readonly after?: readonly DeployAfter[];
}

const REF = /^([a-z0-9][a-z0-9-]*)(?:\/([A-Za-z0-9._-]+))?$/;

/** `viewer` or `api/functions`; `undefined` when it's neither. */
export const parseTargetRef = (text: string): TargetRef | undefined => {
  const match = REF.exec(text.trim());
  if (!match) return undefined;
  const [, product = '', target] = match;
  return target === undefined ? { product } : { product, target };
};

export const formatTargetRef = (ref: TargetRef): string =>
  ref.target === undefined ? ref.product : `${ref.product}/${ref.target}`;

export const sameRef = (a: TargetRef, b: TargetRef): boolean =>
  a.product === b.product && a.target === b.target;

export type ParseResult =
  | { readonly _tag: 'Parsed'; readonly change: ChangeFile }
  | { readonly _tag: 'Invalid'; readonly name: string; readonly reason: string };

const KINDS: readonly string[] = [...BUMPS, 'none'];
const isKind = (value: string): value is ChangeKind => KINDS.includes(value);

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const LINE = /^\s*["']?([A-Za-z0-9@/._-]+)["']?\s*:\s*["']?([a-z]+)["']?\s*$/;
const AFTER = /^\s*(\S+)\s+after\s*:\s*(.*?)\s*$/;

export const parseChangeFile = (name: string, text: string): ParseResult => {
  const invalid = (reason: string): ParseResult => ({ _tag: 'Invalid', name, reason });
  const match = FRONT_MATTER.exec(text);
  if (!match) return invalid('has no front matter between --- lines');
  const products = new Map<string, ChangeKind>();
  const after: DeployAfter[] = [];
  for (const raw of (match[1] ?? '').split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const order = AFTER.exec(raw);
    if (order) {
      const [, waitsText = '', needsText = ''] = order;
      const waits = parseTargetRef(waitsText);
      if (!waits)
        return invalid(
          `can't read "${waitsText}" in "${raw.trim()}"; expected product or product/target`,
        );
      const needed = needsText.split(',').map((t) => t.trim());
      if (needed.length === 0 || needed.some((t) => t === ''))
        return invalid(`"${raw.trim()}" names nothing to deploy after`);
      for (const text of needed) {
        const needs = parseTargetRef(text);
        if (!needs)
          return invalid(
            `can't read "${text}" in "${raw.trim()}"; expected product or product/target`,
          );
        if (
          sameRef(needs, waits) ||
          (needs.product === waits.product &&
            (needs.target === undefined || waits.target === undefined))
        )
          return invalid(
            `"${raw.trim()}": ${formatTargetRef(waits)} can't wait for itself; name two targets of ${waits.product}`,
          );
        after.push({ waits, needs });
      }
      continue;
    }
    const line = LINE.exec(raw);
    if (!line) return invalid(`can't read "${raw.trim()}"; expected "product: minor"`);
    const [, product = '', kind = ''] = line;
    if (!isKind(kind)) return invalid(`"${kind}" for ${product} is not one of ${KINDS.join(', ')}`);
    if (products.has(product)) return invalid(`names ${product} twice`);
    products.set(product, kind);
  }
  if (products.size === 0) return invalid('names no products');
  const note = (match[2] ?? '').trim();
  const releases = [...products.values()].some((kind) => kind !== 'none');
  if (releases && note === '') return invalid('has no note for users below the front matter');
  for (const { waits } of after) {
    const kind = products.get(waits.product);
    if (kind === undefined || kind === 'none')
      return invalid(
        `says ${formatTargetRef(waits)} deploys after another product, but has no bump for ${waits.product}: its release carries the order`,
      );
  }
  return {
    _tag: 'Parsed',
    change: after.length > 0 ? { name, products, note, after } : { name, products, note },
  };
};

/** The `after` lines, one per waiting product or target, as `formatChangeFile` writes them. */
const afterLines = (after: readonly DeployAfter[]): string[] => {
  const byWaits = new Map<string, string[]>();
  for (const { waits, needs } of after) {
    const key = formatTargetRef(waits);
    byWaits.set(key, [...(byWaits.get(key) ?? []), formatTargetRef(needs)]);
  }
  return [...byWaits].map(([waits, needs]) => `${waits} after: ${needs.join(', ')}`);
};

/**
 * A change file as Markdown formatters (Oxfmt, Prettier) leave it: a blank
 * line between the front matter and the note, and one trailing newline.
 */
export const formatChangeFile = (
  products: ReadonlyMap<string, ChangeKind>,
  note: string,
  after: readonly DeployAfter[] = [],
): string => {
  const lines = [
    ...[...products].map(([product, kind]) => `${product}: ${kind}`),
    ...afterLines(after),
  ];
  const body = note.trim() === '' ? '' : `\n${note.trim()}\n`;
  return `---\n${lines.join('\n')}\n---\n${body}`;
};

/**
 * The change file with one product taken out, or `undefined` when none is left.
 * Its `after` lines go with it: that product's release carried them.
 */
export const withoutProduct = (change: ChangeFile, product: string): ChangeFile | undefined => {
  const products = new Map(change.products);
  products.delete(product);
  if (products.size === 0) return undefined;
  const after = (change.after ?? []).filter((a) => a.waits.product !== product);
  const { after: _, ...rest } = change;
  return after.length > 0 ? { ...rest, products, after } : { ...rest, products };
};

/** A short kebab-case file name from a note, e.g. "Times follow your…" → `times-follow-your`. */
export const slugFromNote = (note: string): string => {
  const words = note
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .slice(0, 5);
  return words.length === 0 ? 'change' : words.join('-');
};
