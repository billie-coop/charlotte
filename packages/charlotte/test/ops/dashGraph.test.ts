import { describe, expect, it } from 'vite-plus/test';
import type { DashProduct } from '../../src/ops/dash';
import { graphEdges, layoutGraph, NODE, renderDashGraph } from '../../src/ops/dashGraph';

const product = (overrides: Partial<DashProduct> & Pick<DashProduct, 'id'>): DashProduct => ({
  name: overrides.id,
  labels: [],
  version: '1.0.0',
  pending: [],
  next: { _tag: 'Nothing' },
  unchecked: false,
  targets: [],
  needs: [],
  sharesPaths: [],
  problems: [],
  ...overrides,
});

const products = [
  product({ id: 'db', group: 'A' }),
  product({ id: 'core', group: 'A', sharesPaths: [{ product: 'app', paths: ['core/**'] }] }),
  product({
    id: 'app',
    group: 'A',
    name: 'App <one>',
    needs: [
      { product: 'db', deploys: [{ from: 'ota', to: 'migrations' }], releaseAfter: false },
      { product: 'core', deploys: [], releaseAfter: true },
    ],
    sharesPaths: [{ product: 'core', paths: ['core/**'] }],
  }),
  product({
    id: 'site',
    group: 'A',
    needs: [{ product: 'app', deploys: [{ from: 'site' }], releaseAfter: false }],
  }),
  product({ id: 'backend', group: 'B' }),
  product({
    id: 'admin',
    group: 'B',
    needs: [{ product: 'backend', deploys: [{ from: 'site' }], releaseAfter: false }],
  }),
  product({ id: 'alone', group: 'B' }),
];

describe('graphEdges', () => {
  it('runs each need from the product needed, and shared paths once a pair', () => {
    expect(graphEdges(products).map((e) => [e.kind, e.from, e.to, e.releaseOnly])).toEqual([
      ['needs', 'db', 'app', false],
      ['needs', 'core', 'app', true],
      ['paths', 'app', 'core', false],
      ['needs', 'app', 'site', false],
      ['needs', 'backend', 'admin', false],
    ]);
  });
});

describe('layoutGraph', () => {
  const layout = layoutGraph(products);
  const column = (id: string) =>
    ((layout.nodes.get(id)?.x ?? 0) - NODE.pad) / (NODE.width + NODE.columnGap);

  it('puts each product a column right of everything it needs', () => {
    expect(['db', 'core', 'app', 'site'].map(column)).toEqual([0, 0, 1, 2]);
    expect(['backend', 'admin'].map(column)).toEqual([0, 1]);
  });

  it('stacks each cluster of linked products in a band of its own, leaving out the unlinked', () => {
    const bottom = (id: string) => (layout.nodes.get(id)?.y ?? 0) + NODE.height;
    const top = (id: string) => layout.nodes.get(id)?.y ?? 0;
    expect(Math.max(...['db', 'core', 'app', 'site'].map(bottom))).toBeLessThan(
      Math.min(top('backend'), top('admin')),
    );
    expect(layout.nodes.has('alone')).toBe(false);
    expect(layout.width).toBe(NODE.pad * 2 + 3 * NODE.width + 2 * NODE.columnGap);
  });

  it('survives a cycle in the config', () => {
    const cycle = layoutGraph([
      product({
        id: 'a',
        needs: [{ product: 'b', deploys: [{ from: 'x' }], releaseAfter: false }],
      }),
      product({
        id: 'b',
        needs: [{ product: 'a', deploys: [{ from: 'x' }], releaseAfter: false }],
      }),
    ]);
    expect(cycle.nodes.size).toBe(2);
  });
});

describe('renderDashGraph', () => {
  const html = renderDashGraph(products);

  it('draws a node per linked product, escaped, and lists the rest', () => {
    expect(html.match(/<g class="node"/g)).toHaveLength(6);
    expect(html).toContain('App &lt;one&gt;');
    expect(html).toContain('<span class="chip" data-id="alone" data-labels="">alone</span>');
  });

  it('styles an edge by what it is, with an arrow for a need', () => {
    expect(html).toContain('<g class="edge release" data-from="core" data-to="app">');
    expect(html).toContain('<g class="edge paths" data-from="app" data-to="core">');
    expect(html).toContain('<title>app needs db: ota → migrations</title>');
    expect(html).toMatch(
      /class="edge deploy" data-from="db"[\s\S]*?marker-end="url\(#arrow-deploy\)"/,
    );
  });

  it('says so when nothing depends on anything', () => {
    expect(renderDashGraph([product({ id: 'x' })])).toContain('No product depends on another.');
  });
});
