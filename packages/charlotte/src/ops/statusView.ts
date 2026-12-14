/**
 * `charlotte status` as text: products by group, with their labels, in aligned
 * columns. A product with several deploy refs (each target in each environment
 * kept by a ref) takes a line for each, under the last column.
 */
import { groupProducts, OTHER_GROUP } from '../core/groups';
import type { NextRelease, ProductStatus, TargetRef } from './inspect';
import { EMOJI, paint as paintText, type Style } from './style';

/** A cell's text and how to colour it; widths count the text only. */
interface Cell {
  readonly text: string;
  readonly style?: Style;
}

const next = (n: NextRelease): Cell => {
  switch (n._tag) {
    case 'Release':
      return { text: `${EMOJI.release} ${n.version} ${n.bump}`, style: 'green' };
    case 'Refused':
      return { text: `${EMOJI.refused} refused: ${n.reason}`, style: 'red' };
    case 'Nothing':
      return { text: `${EMOJI.skipped} nothing to release`, style: 'dim' };
  }
};

const behindText = (behind: number, branch: string) =>
  behind === 0 ? '' : `, ${behind} behind ${branch}`;

const deployRef = ({ environment, target, status: s }: TargetRef, branch: string): Cell => {
  switch (s._tag) {
    case 'NoDeploy':
      return { text: `○ ${environment} ${target}: no deploy yet`, style: 'dim' };
    case 'NotCompared':
      return {
        text: `? ${environment} ${target}: ${s.commit.slice(0, 7)}, not compared with ${branch}`,
        style: 'yellow',
      };
    case 'Compared':
      return s.onMain
        ? {
            text: `● ${environment} ${target}: ${branch} ${s.commit.slice(0, 7)}${behindText(s.behind, branch)}`,
            style: 'green',
          }
        : {
            text: `◆ ${environment} ${target}: ${s.branches.join(', ') || 'no branch'} ${s.commit.slice(0, 7)}${behindText(s.behind, branch)}`,
            style: 'cyan',
          };
  }
};

/** The product's line, then one more for each deploy ref after the first. */
const productLines = (p: ProductStatus, branch: string): Cell[][] => {
  const [first, ...rest] = (p.refs ?? []).map((r) => deployRef(r, branch));
  const head: Cell[] = [
    { text: p.name, style: 'bold' },
    { text: p.labels.join(' '), style: 'dim' },
    { text: p.current },
    next(p.next),
    p.pending === 0 ? { text: '' } : { text: `${p.pending} pending`, style: 'dim' },
    first ?? { text: '' },
  ];
  return [head, ...rest.map((cell) => [...head.slice(0, -1).map(() => ({ text: '' })), cell])];
};

export const renderStatus = (options: {
  readonly products: readonly ProductStatus[];
  readonly branch: string;
  readonly color: boolean;
}): string => {
  const paint = (cell: Cell, width: number) =>
    cell.text
      ? paintText(cell.text.padEnd(width), cell.style, options.color)
      : cell.text.padEnd(width);
  const groups = new Map(
    [...groupProducts(options.products)].map(([group, products]) => [
      group,
      products.flatMap((p) => productLines(p, options.branch)),
    ]),
  );
  const widths = [...groups.values()]
    .flat()
    .reduce<number[]>((w, cells) => cells.map((c, i) => Math.max(w[i] ?? 0, c.text.length)), []);
  // With no groups in the config there's nothing to head: the products are listed flush.
  const headed = !(groups.size === 1 && groups.has(OTHER_GROUP));
  const indent = headed ? '  ' : '';
  const lines: string[] = [];
  for (const [group, rows] of groups) {
    if (headed) {
      if (lines.length > 0) lines.push('');
      lines.push(paint({ text: group, style: 'bold' }, 0));
    }
    for (const cells of rows) {
      const shown = cells.slice(0, cells.findLastIndex((c) => c.text !== '') + 1);
      // The last cell isn't padded, so no line ends in spaces.
      lines.push(
        `${indent}${shown.map((c, i) => paint(c, i === shown.length - 1 ? 0 : (widths[i] ?? 0))).join('  ')}`,
      );
    }
  }
  return lines.join('\n');
};
