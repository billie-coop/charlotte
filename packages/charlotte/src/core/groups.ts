/**
 * Products by their `group`, for `status` and `dash`. Groups keep the order the
 * config first uses each in, with the ungrouped last under "Other"; within a
 * group products sort by id.
 */
export const OTHER_GROUP = 'Other';

export const groupProducts = <
  T extends { readonly id: string; readonly group?: string | undefined },
>(
  products: readonly T[],
): ReadonlyMap<string, readonly T[]> => {
  const groups = new Map<string, T[]>();
  const other: T[] = [];
  for (const p of products) {
    if (p.group === undefined) other.push(p);
    else groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
  }
  if (other.length > 0) groups.set(OTHER_GROUP, other);
  for (const group of groups.values()) group.sort((a, b) => a.id.localeCompare(b.id));
  return groups;
};
