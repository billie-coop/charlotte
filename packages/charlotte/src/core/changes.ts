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
 */
import { BUMPS, type Bump } from './semver';

export type ChangeKind = Bump | 'none';

export interface ChangeFile {
  /** File name inside the changes folder, e.g. `quiet-sync-times.md`. */
  readonly name: string;
  readonly products: ReadonlyMap<string, ChangeKind>;
  readonly note: string;
}

export type ParseResult =
  | { readonly _tag: 'Parsed'; readonly change: ChangeFile }
  | { readonly _tag: 'Invalid'; readonly name: string; readonly reason: string };

const KINDS: readonly string[] = [...BUMPS, 'none'];
const isKind = (value: string): value is ChangeKind => KINDS.includes(value);

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const LINE = /^\s*["']?([A-Za-z0-9@/._-]+)["']?\s*:\s*["']?([a-z]+)["']?\s*$/;

export const parseChangeFile = (name: string, text: string): ParseResult => {
  const invalid = (reason: string): ParseResult => ({ _tag: 'Invalid', name, reason });
  const match = FRONT_MATTER.exec(text);
  if (!match) return invalid('has no front matter between --- lines');
  const products = new Map<string, ChangeKind>();
  for (const raw of (match[1] ?? '').split(/\r?\n/)) {
    if (raw.trim() === '') continue;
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
  return { _tag: 'Parsed', change: { name, products, note } };
};

/**
 * A change file as Markdown formatters (Oxfmt, Prettier) leave it: a blank
 * line between the front matter and the note, and one trailing newline.
 */
export const formatChangeFile = (
  products: ReadonlyMap<string, ChangeKind>,
  note: string,
): string => {
  const lines = [...products].map(([product, kind]) => `${product}: ${kind}`);
  const body = note.trim() === '' ? '' : `\n${note.trim()}\n`;
  return `---\n${lines.join('\n')}\n---\n${body}`;
};

/** The change file with one product taken out, or `undefined` when none is left. */
export const withoutProduct = (change: ChangeFile, product: string): ChangeFile | undefined => {
  const products = new Map(change.products);
  products.delete(product);
  return products.size === 0 ? undefined : { ...change, products };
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
