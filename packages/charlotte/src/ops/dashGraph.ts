/**
 * `charlotte dash`'s graph view: every product with a dependency, as an inline
 * SVG. Products sit in columns by how deep their needs go, what's needed to the
 * left of what needs it; arrows run from a product to the ones that wait on it.
 * Products with no links are listed under the graph.
 */
import { describeNeed } from '../core/dependencies';
import { groupProducts } from '../core/groups';
import type { DashProduct } from './dash';
import { escapeHtml } from './html';

/** Node size and spacing, in SVG px. */
export const NODE = { width: 210, height: 38, columnGap: 110, rowGap: 14, pad: 16 } as const;
/** Space between clusters of linked products. */
const CLUSTER_GAP = 28;

export interface GraphEdge {
  readonly kind: 'needs' | 'paths';
  /** For `needs`, the product needed; it goes first. */
  readonly from: string;
  readonly to: string;
  /** No deploy dependency, only `releaseAfter`. */
  readonly releaseOnly: boolean;
  readonly title: string;
}

export interface GraphLayout {
  /** Top-left corner of each node, by product id. */
  readonly nodes: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly edges: readonly GraphEdge[];
  readonly width: number;
  readonly height: number;
}

export const graphEdges = (products: readonly DashProduct[]): GraphEdge[] => {
  const ids = new Set(products.map((p) => p.id));
  const edges: GraphEdge[] = [];
  for (const p of products) {
    for (const n of p.needs) {
      if (!ids.has(n.product)) continue;
      edges.push({
        kind: 'needs',
        from: n.product,
        to: p.id,
        releaseOnly: n.deploys.length === 0,
        title: `${p.id} needs ${n.product}: ${describeNeed(n)}`,
      });
    }
    // Shared paths go both ways; one edge per pair.
    for (const s of p.sharesPaths)
      if (ids.has(s.product) && p.id < s.product)
        edges.push({
          kind: 'paths',
          from: p.id,
          to: s.product,
          releaseOnly: false,
          title: `${p.id} and ${s.product} share ${s.paths.join(', ')}`,
        });
  }
  return edges;
};

/** Mean position of a node's neighbours in the given columns, or its own when it has none there. */
const barycenter = (options: {
  readonly id: string;
  readonly own: number;
  readonly neighbours: ReadonlyMap<string, readonly string[]>;
  readonly position: ReadonlyMap<string, number>;
}): number => {
  const at = (options.neighbours.get(options.id) ?? []).flatMap((n) => {
    const p = options.position.get(n);
    return p === undefined ? [] : [p];
  });
  return at.length === 0 ? options.own : at.reduce((a, b) => a + b, 0) / at.length;
};

/** Products linked to each other, directly or through others, in the order `ordered` first has them. */
const clusters = (ordered: readonly string[], edges: readonly GraphEdge[]): string[][] => {
  const root = new Map(ordered.map((id) => [id, id]));
  const find = (id: string): string => {
    const up = root.get(id) ?? id;
    return up === id ? id : find(up);
  };
  for (const e of edges) root.set(find(e.from), find(e.to));
  const byRoot = new Map<string, string[]>();
  for (const id of ordered) byRoot.set(find(id), [...(byRoot.get(find(id)) ?? []), id]);
  return [...byRoot.values()];
};

/** One cluster in columns by rank, each column ordered to cut crossings; positions are column and row. */
const layoutCluster = (
  ids: readonly string[],
  edges: readonly GraphEdge[],
): { readonly columns: readonly (readonly string[])[] } => {
  const needs = new Map<string, string[]>();
  for (const e of edges)
    if (e.kind === 'needs') needs.set(e.to, [...(needs.get(e.to) ?? []), e.from]);
  const rank = new Map<string, number>();
  const rankOf = (id: string, visiting: ReadonlySet<string>): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    // A cycle in the config (which `deploy` would never get past) ends the walk.
    const deps = (needs.get(id) ?? []).filter((d) => !visiting.has(d));
    const r =
      deps.length === 0
        ? 0
        : 1 + Math.max(...deps.map((d) => rankOf(d, new Set([...visiting, id]))));
    rank.set(id, r);
    return r;
  };
  const columns: string[][] = [];
  for (const id of ids) {
    const r = rankOf(id, new Set());
    columns[r] = [...(columns[r] ?? []), id];
  }

  const neighbours = new Map<string, string[]>();
  for (const e of edges) {
    neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to]);
    neighbours.set(e.to, [...(neighbours.get(e.to) ?? []), e.from]);
  }
  const position = new Map<string, number>();
  const place = (column: readonly string[]) => {
    for (const [i, id] of column.entries()) position.set(id, i);
  };
  for (const column of columns) place(column);
  // Order each column by its neighbours in the other columns, left to right and back.
  const sweep = (order: readonly number[]) => {
    for (const c of order) {
      const column = columns[c];
      if (!column) continue;
      const fixed = new Map([...position].filter(([id]) => rank.get(id) !== c));
      const key = new Map(
        column.map((id, i) => [id, barycenter({ id, own: i, neighbours, position: fixed })]),
      );
      column.sort((a, b) => (key.get(a) ?? 0) - (key.get(b) ?? 0));
      place(column);
    }
  };
  const indices = columns.map((_, i) => i);
  sweep(indices);
  sweep([...indices].reverse());
  return { columns };
};

/** Each cluster of linked products is a band of its own, stacked in group order. */
export const layoutGraph = (products: readonly DashProduct[]): GraphLayout => {
  const edges = graphEdges(products);
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  // Group order, then id: a stable start before untangling.
  const ordered = [...groupProducts(products).values()]
    .flat()
    .map((p) => p.id)
    .filter((id) => linked.has(id));
  const step = NODE.height + NODE.rowGap;
  const nodes = new Map<string, { x: number; y: number }>();
  let top = NODE.pad;
  let widest = 0;
  for (const ids of clusters(ordered, edges)) {
    const inCluster = new Set(ids);
    const { columns } = layoutCluster(
      ids,
      edges.filter((e) => inCluster.has(e.from)),
    );
    const rows = Math.max(...columns.map((c) => c.length));
    for (const [c, column] of columns.entries()) {
      // Shorter columns sit in the middle of the band.
      const offset = ((rows - column.length) * step) / 2;
      for (const [i, id] of column.entries())
        nodes.set(id, {
          x: NODE.pad + c * (NODE.width + NODE.columnGap),
          y: top + offset + i * step,
        });
    }
    widest = Math.max(widest, columns.length);
    top += rows * step - NODE.rowGap + CLUSTER_GAP;
  }
  return {
    nodes,
    edges,
    width: NODE.pad * 2 + widest * NODE.width + Math.max(0, widest - 1) * NODE.columnGap,
    height: nodes.size === 0 ? 0 : top - CLUSTER_GAP + NODE.pad,
  };
};

/** A curve from one node to another; one in the same column bows out to the right. */
const edgePath = (
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): string => {
  const ay = a.y + NODE.height / 2;
  const by = b.y + NODE.height / 2;
  if (a.x === b.x) {
    const x = a.x + NODE.width;
    const bow = x + 30 + Math.abs(by - ay) / 6;
    return `M${x} ${ay} C${bow} ${ay} ${bow} ${by} ${x} ${by}`;
  }
  const [l, r, ly, ry] = a.x < b.x ? [a, b, ay, by] : [b, a, by, ay];
  const x1 = l.x + NODE.width;
  const x2 = r.x;
  const dx = Math.min(80, (x2 - x1) / 2);
  return `M${x1} ${ly} C${x1 + dx} ${ly} ${x2 - dx} ${ry} ${x2} ${ry}`;
};

/** Leaves room in a node for a name of about this many characters. */
const NAME_CHARS = 28;
const clip = (text: string) =>
  text.length > NAME_CHARS ? `${text.slice(0, NAME_CHARS - 1)}…` : text;

export const renderDashGraph = (products: readonly DashProduct[]): string => {
  const layout = layoutGraph(products);
  const byId = new Map(products.map((p) => [p.id, p]));
  // An edge past a column would hide behind its nodes, so it's drawn over them.
  const skips = (e: GraphEdge) => {
    const a = layout.nodes.get(e.from);
    const b = layout.nodes.get(e.to);
    return a !== undefined && b !== undefined && Math.abs(a.x - b.x) > NODE.width + NODE.columnGap;
  };
  const drawEdges = (edges: readonly GraphEdge[]) =>
    edges
      .map((e) => {
        const a = layout.nodes.get(e.from);
        const b = layout.nodes.get(e.to);
        if (!a || !b) return '';
        const kind = e.kind === 'paths' ? 'paths' : e.releaseOnly ? 'release' : 'deploy';
        const marker = e.kind === 'needs' ? ` marker-end="url(#arrow-${kind})"` : '';
        const d = edgePath(a, b);
        return `<g class="edge ${kind}" data-from="${escapeHtml(e.from)}" data-to="${escapeHtml(e.to)}"><title>${escapeHtml(e.title)}</title><path class="hit" d="${d}"/><path class="line" d="${d}"${marker}/></g>`;
      })
      .join('');
  const under = drawEdges(layout.edges.filter((e) => !skips(e)));
  const over = drawEdges(layout.edges.filter(skips));
  const nodes = [...layout.nodes]
    .map(([id, { x, y }]) => {
      const p = byId.get(id);
      if (!p) return '';
      const next = p.next._tag === 'Release' ? `, next ${p.next.version}` : '';
      const title = `${p.name} (${p.id})${p.version ? `\n${p.version}${next}` : ''}`;
      return `<g class="node" data-id="${escapeHtml(id)}" data-labels="${escapeHtml(p.labels.join(' '))}" transform="translate(${x} ${y})"><title>${escapeHtml(title)}</title><rect width="${NODE.width}" height="${NODE.height}" rx="6"/><text class="name" x="10" y="16">${escapeHtml(clip(p.name))}</text><text class="sub" x="10" y="30">${escapeHtml(p.version ?? '?')}${p.labels.length > 0 ? ` · ${escapeHtml(p.labels.join(' '))}` : ''}</text></g>`;
    })
    .join('');
  const arrow = (kind: string) =>
    `<marker id="arrow-${kind}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="${kind}" d="M0 0L10 5L0 10z"/></marker>`;
  const alone = products.filter((p) => !layout.nodes.has(p.id));
  const legend = `<p class="dim legend-graph"><span class="key deploy"></span> deploys first <span class="key release"></span> releases first <span class="key paths"></span> shares paths · hover for details, click to open in the nested table</p>`;
  const svg =
    layout.nodes.size === 0
      ? '<p class="dim">No product depends on another.</p>'
      : `<div class="graph-scroll"><svg width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}"><defs>${['deploy', 'release'].map(arrow).join('')}</defs>${under}${nodes}${over}</svg></div>`;
  const rest =
    alone.length > 0
      ? `<p class="alone"><span class="dim">No dependencies:</span> ${alone
          .map(
            (p) =>
              `<span class="chip" data-id="${escapeHtml(p.id)}" data-labels="${escapeHtml(p.labels.join(' '))}">${escapeHtml(p.name)}</span>`,
          )
          .join(' ')}</p>`
      : '';
  return `<section class="graph">${legend}${svg}${rest}</section>`;
};
