/**
 * Changes that don't count: a structured file whose only changes are to keys a
 * product ignores (`devDependencies` in a package.json).
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Removes a dot path (`a.b.c`) from parsed JSON, in place. */
const removeKey = (value: unknown, path: readonly string[]): void => {
  const [head, ...rest] = path;
  if (head === undefined || !isObject(value)) return;
  if (rest.length === 0) delete value[head];
  else removeKey(value[head], rest);
};

/** Equal as data: objects by their keys in any order, arrays in order. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
    );
  }
  return Object.is(a, b);
};

const parsed = (text: string): { readonly value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
};

/**
 * Whether a JSON file is the same at the base and the head once `keys` are
 * removed from both. A file added, deleted or that won't parse has changed.
 */
export const sameIgnoringKeys = (
  before: string | undefined,
  after: string | undefined,
  keys: readonly string[],
): boolean => {
  if (before === undefined || after === undefined) return false;
  const a = parsed(before);
  const b = parsed(after);
  if (!a || !b) return false;
  for (const key of keys) {
    removeKey(a.value, key.split('.'));
    removeKey(b.value, key.split('.'));
  }
  return sameValue(a.value, b.value);
};
