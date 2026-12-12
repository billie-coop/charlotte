/**
 * Path globs for product paths: `**` crosses folders, `*` and `?` stay inside
 * one. Paths are repo-relative with forward slashes. A pattern without a glob
 * character matches that file or anything under that folder. A pattern that
 * starts with `!` leaves out what it matches, whatever its place in the list.
 */

const escapeRegExp = (s: string): string => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

const toRegExp = (pattern: string): RegExp => {
  const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
  if (!/[*?]/.test(clean)) return new RegExp(`^${escapeRegExp(clean)}(/.*)?$`);
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i] ?? '';
    if (c === '*' && clean[i + 1] === '*') {
      const slash = clean[i + 2] === '/';
      out += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += escapeRegExp(c);
  }
  return new RegExp(`^${out}$`);
};

export const isNegated = (pattern: string): boolean => pattern.startsWith('!');

/** A path matches when a pattern matches it and no `!pattern` does. */
export const matchesAny = (path: string, patterns: readonly string[]): boolean =>
  patterns.some((p) => !isNegated(p) && toRegExp(p).test(path)) &&
  !patterns.some((p) => isNegated(p) && toRegExp(p.slice(1)).test(path));
