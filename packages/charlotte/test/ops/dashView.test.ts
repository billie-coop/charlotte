// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { DashProduct, DashSnapshot } from '../../src/ops/dash';
import { renderDashBody, renderDashError, renderDashPage } from '../../src/ops/dashView';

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

const snapshot: DashSnapshot = {
  environments: [
    { name: 'staging', record: 'ref' },
    { name: 'production', record: 'file' },
  ],
  remote: 'origin',
  branch: 'main',
  labels: ['launched', 'web', 'brewing'],
  invalidChanges: [],
  products: [
    product({
      id: 'site',
      name: 'Demo <Site>',
      group: 'Demo',
      labels: ['launched', 'web'],
      pending: [
        {
          name: 'a.md',
          kind: 'patch',
          note: 'Fix "quotes" & <tags>',
          commit: 'fedcba9876543210',
          url: 'https://forge.example/commit/fedcba9876543210',
        },
        { name: 'b.md', kind: 'none', note: '' },
      ],
      next: { _tag: 'Release', version: '1.0.1', bump: 'patch' },
      unchecked: true,
      targets: [
        {
          name: 'site',
          deploys: [
            {
              environment: 'staging',
              from: 'anywhere',
              ref: {
                _tag: 'Compared',
                commit: 'abcdef1234567890',
                onMain: false,
                branches: ['feature'],
                behind: 2,
              },
            },
            {
              environment: 'production',
              from: 'ci',
              live: {
                version: '1.0.0',
                commit: 'abcdef1234567890',
                deployedAt: '2026-12-01T10:00:00.000Z',
                by: 'someone',
                run: 'https://ci.example/runs/1',
                rollback: false,
              },
            },
          ],
          dependsOn: [],
        },
      ],
    }),
    product({
      id: 'lib',
      labels: ['brewing'],
      version: undefined,
      problems: ['versions disagree'],
    }),
  ],
};

const db = product({
  id: 'db',
  labels: ['launched'],
  targets: [
    {
      name: 'migrations',
      deploys: [
        {
          environment: 'staging',
          from: 'anywhere',
          ref: { _tag: 'NotCompared', commit: '1111111aaaaaaa' },
        },
      ],
      dependsOn: [],
    },
    {
      name: 'functions',
      deploys: [
        {
          environment: 'staging',
          from: 'anywhere',
          ref: {
            _tag: 'Compared',
            commit: '2222222bbbbbbb',
            onMain: true,
            branches: ['main'],
            behind: 0,
          },
        },
      ],
      dependsOn: [],
    },
    {
      name: 'config',
      deploys: [
        {
          environment: 'staging',
          from: 'anywhere',
          ref: {
            _tag: 'Compared',
            commit: '3333333ccccccc',
            onMain: true,
            branches: ['main'],
            behind: 4,
          },
        },
      ],
      dependsOn: [],
    },
    {
      name: 'email-templates',
      deploys: [{ environment: 'staging', from: 'anywhere', ref: { _tag: 'NoDeploy' } }],
      dependsOn: [],
    },
  ],
});

const needs = (...ids: string[]) =>
  ids.map((id) => ({ product: id, deploys: [{ from: 'site' }], releaseAfter: false }));

/** In Demo, site needs db; app needs db and site. lib is ungrouped. */
const linked: DashSnapshot = {
  ...snapshot,
  products: [
    { ...(snapshot.products[0] ?? product({ id: 'site' })), needs: needs('db') },
    snapshot.products[1] ?? product({ id: 'lib' }),
    { ...db, group: 'Demo' },
    product({
      id: 'app',
      name: 'App',
      group: 'Demo',
      labels: ['brewing'],
      needs: needs('db', 'site'),
    }),
  ],
};

/** The cell under a column, in the product's row. */
const cell = (html: string, id: string, column: string) => {
  document.body.innerHTML = html;
  const index = [...document.querySelectorAll('thead th')].findIndex(
    (th) => th.textContent === column,
  );
  return document.querySelector(`tr.product[data-id="${id}"]`)?.children[index]?.innerHTML;
};

describe('renderDashBody', () => {
  const html = renderDashBody(snapshot);

  it('escapes what comes from files', () => {
    expect(html).toContain('Demo &lt;Site&gt;');
    expect(html).toContain('Fix &quot;quotes&quot; &amp; &lt;tags&gt;');
    expect(html).not.toContain('<tags>');
  });

  it('offers a filter for every label, with counts', () => {
    expect(html).toContain('data-filter="">all <small>2</small>');
    expect(html).toContain('data-filter="web">web <small>1</small>');
    expect(html).toContain('data-labels="launched web"');
  });

  it('groups rows by group, the ungrouped last, with labels as badges', () => {
    expect(html.indexOf('<th colspan="7">Demo</th>')).toBeLessThan(
      html.indexOf('<th colspan="7">Other</th>'),
    );
    expect(html.match(/<tr class="product"/g)).toHaveLength(2);
    expect(html).toContain('<span class="label">launched</span> <span class="label">web</span>');
  });

  it('links a change file to the commit that added it', () => {
    expect(html).toContain(
      '<a href="https://forge.example/commit/fedcba9876543210" target="_blank" rel="noreferrer"><code>fedcba9</code></a>',
    );
    expect(html).toContain('b.md</span> <span class="dim">uncommitted</span>');
  });

  it('shows the next release, staging and what is live in a row, the rest in its details', () => {
    expect(html).toContain('<span class="ok">1.0.1</span>');
    expect(html).toContain('unchecked');
    expect(html).toContain(
      '<code>abcdef1</code> <span class="branch">feature</span> <span class="warn">−2</span>',
    );
    expect(html).toContain('1.0.0 <span class="dim"><time datetime="2026-12-01T10:00:00.000Z"');
    expect(html).toContain('href="https://ci.example/runs/1"');
    expect(html).toContain('<tr class="detail" data-for="site"');
    expect(html).toContain('<p class="bad">versions disagree</p>');
  });

  it("shows the newest of a product's staging targets in its row, named, and every target in its details", () => {
    const html = renderDashBody({ ...snapshot, products: [...snapshot.products, db] });
    expect(cell(html, 'db', 'Staging')).toBe(
      '<span class="dim">functions</span> <code>2222222</code> <span class="dim">main</span>',
    );
    expect(cell(html, 'site', 'Staging')).toBe(
      '<code>abcdef1</code> <span class="branch">feature</span> <span class="warn">−2</span>',
    );
    const detail = html.slice(html.indexOf('<tr class="detail" data-for="db"'));
    expect(detail).toContain(
      '<strong>migrations</strong> <span class="dim">staging <code>1111111</code>',
    );
    expect(detail).toContain(
      '<strong>config</strong> <span class="dim">staging <code>3333333</code>',
    );
    expect(detail).toContain(
      '<strong>email-templates</strong> <span class="dim">staging <span class="dim">none yet</span>',
    );
  });

  it('gives each environment a column, in config order, and names it in the details', () => {
    const html = renderDashBody({
      ...snapshot,
      environments: [{ name: 'dev', record: 'ref' }, ...snapshot.environments],
      products: [
        product({
          id: 'app',
          targets: [
            {
              name: 'client',
              deploys: [
                {
                  environment: 'dev',
                  from: 'anywhere',
                  ref: {
                    _tag: 'Compared',
                    commit: '4444444ddddddd',
                    onMain: true,
                    branches: ['main'],
                    behind: 0,
                  },
                },
                { environment: 'production', from: 'anywhere' },
              ],
              dependsOn: [],
            },
          ],
        }),
      ],
    });
    expect(html).toContain(
      '<thead><tr><th>Product</th><th>Version</th><th>Pending</th><th>Next</th><th>Dev</th><th>Staging</th><th>Production</th><th>Deploys</th></tr></thead>',
    );
    expect(cell(html, 'app', 'Dev')).toBe('<code>4444444</code> <span class="dim">main</span>');
    expect(cell(html, 'app', 'Staging')).toBe('');
    expect(cell(html, 'app', 'Production')).toBe('<span class="dim">—</span>');
    expect(html).toContain(
      '<strong>client</strong> <span class="dim">dev <code>4444444</code> <span class="dim">main</span>, production from anywhere · no production deploy recorded',
    );
  });
});

describe('the nested rows', () => {
  const html = renderDashBody(linked);

  it('puts each group in a row, its products below by what they need, all hidden', () => {
    document.body.innerHTML = html;
    const rows = [...document.querySelectorAll<HTMLElement>('tr.nest')].map((r) => [
      r.dataset.path,
      r.dataset.parent,
      r.hidden,
    ]);
    expect(rows).toEqual([
      ['g0', undefined, false],
      ['g0>db', 'g0', true],
      ['g0>db>site', 'g0>db', true],
      ['g0>db>site>app', 'g0>db>site', true],
      ['g1', undefined, false],
      ['g1>lib', 'g1', true],
    ]);
    expect(document.querySelector('tr.nest[data-path="g0"]')?.textContent).toBe('Demo 3');
    expect(document.querySelector('tr.nest[data-path="g0>db"] [data-toggle]')).not.toBeNull();
    expect(document.querySelector('tr.nest[data-path="g1>lib"] [data-toggle]')).toBeNull();
  });

  it("names what a product also needs beside the product it's under", () => {
    document.body.innerHTML = html;
    expect(document.querySelector('tr.nest[data-path="g0>db>site>app"] td')?.textContent).toBe(
      'App i brewing also needs db',
    );
  });

  it('offers the three views', () => {
    expect(html).toContain(
      '<span class="views"><button type="button" data-view="">flat</button><button type="button" data-view="nested">nested</button><button type="button" data-view="graph">graph</button></span>',
    );
    expect(html).toContain('<section class="graph">');
  });
});

describe('the page', () => {
  it('wraps a body and listens for updates', () => {
    const page = renderDashPage({ title: 'charlotte', body: renderDashError('bad <json>') });
    expect(page).toMatch(/^<!DOCTYPE html>/);
    expect(page).toContain('bad &lt;json&gt;');
    expect(page).toContain("new EventSource('events')");
  });
});

/** Runs the page's script against the rendered body at a URL, as a browser would. */
describe('the filters', () => {
  let updates: ((e: { data: string }) => void) | undefined;
  class FakeEventSource {
    onopen = () => {};
    onerror = () => {};
    addEventListener(type: string, listener: (e: { data: string }) => void) {
      if (type === 'update') updates = listener;
    }
  }

  const load = (url: string, from: DashSnapshot = snapshot) => {
    history.replaceState(null, '', url);
    const body = renderDashBody(from);
    const script =
      renderDashPage({ title: 'charlotte', body }).match(/<script>([\s\S]*)<\/script>/)?.[1] ?? '';
    document.body.innerHTML = `<span id="live"></span><main id="body">${body}</main>`;
    new Function(script)();
  };
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>('tr.product:not([hidden])')].map(
      (r) => r.dataset.id,
    );
  const on = () =>
    [...document.querySelectorAll<HTMLElement>('[data-filter].on')].map((b) => b.dataset.filter);
  const click = (label: string) =>
    document.querySelector<HTMLElement>(`[data-filter="${label}"]`)?.click();

  beforeEach(() => {
    updates = undefined;
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  it('shows every product when none is on', () => {
    load('/');
    expect(shown()).toEqual(['site', 'lib']);
    expect(on()).toEqual(['']);
  });

  it('opens with the labels in the URL', () => {
    load('/?labels=brewing');
    expect(shown()).toEqual(['lib']);
    expect(on()).toEqual(['brewing']);
    expect(document.querySelector<HTMLElement>('tr.group')?.hidden).toBe(true);
  });

  it('toggles labels, shows a product with any of them, and keeps them in the URL', () => {
    load('/');
    click('web');
    expect(location.search).toBe('?labels=web');
    expect(shown()).toEqual(['site']);
    click('brewing');
    expect(location.search).toBe('?labels=web,brewing');
    expect(shown()).toEqual(['site', 'lib']);
    expect(on()).toEqual(['web', 'brewing']);
    click('web');
    expect(location.search).toBe('?labels=brewing');
    expect(shown()).toEqual(['lib']);
    click('');
    expect(location.search).toBe('');
    expect(shown()).toEqual(['site', 'lib']);
  });

  it('keeps the labels through a live update', () => {
    load('/?labels=launched');
    expect(updates).toBeDefined();
    updates?.({ data: JSON.stringify(renderDashBody(snapshot)) });
    expect(shown()).toEqual(['site']);
    expect(on()).toEqual(['launched']);
  });

  const nested = () =>
    [...document.querySelectorAll<HTMLElement>('tr.nest:not([hidden])')].map((r) => r.dataset.path);
  const view = (name: string) =>
    document.querySelector<HTMLElement>(`button[data-view="${name}"]`)?.click();
  const toggle = (path: string) =>
    document.querySelector<HTMLElement>(`tr[data-path="${path}"] [data-toggle]`)?.click();
  const row = (path: string) => document.querySelector<HTMLElement>(`tr[data-path="${path}"] td`);
  const main = () => document.getElementById('body');

  it('switches views and keeps the view in the URL beside the labels', () => {
    load('/?labels=web', linked);
    expect(main()?.dataset.view).toBe('');
    view('graph');
    expect(location.search).toBe('?labels=web&view=graph');
    expect(document.querySelector<HTMLElement>('table.flat')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('.graph')?.hidden).toBe(false);
    view('nested');
    expect(location.search).toBe('?labels=web&view=nested');
    expect(document.querySelector<HTMLElement>('table.nested')?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('.graph')?.hidden).toBe(true);
    view('');
    expect(location.search).toBe('?labels=web');
    expect(document.querySelector<HTMLElement>('table.nested')?.hidden).toBe(true);
  });

  it('opens a group, then a product, one level at a time, on a click anywhere in its row; the info button opens its details', () => {
    load('/?view=nested', linked);
    expect(nested()).toEqual(['g0', 'g1']);
    document.querySelector<HTMLElement>('tr[data-path="g0"] th')?.click();
    expect(nested()).toEqual(['g0', 'g0>db', 'g1']);
    row('g0>db')?.click();
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g1']);
    const detail = () =>
      document.querySelector<HTMLElement>('tr.detail[data-path="g0>db>site"]')?.hidden;
    expect(detail()).toBe(true);
    document.querySelector<HTMLElement>('tr[data-path="g0>db>site"] [data-info]')?.click();
    expect(detail()).toBe(false);
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g1']);
    row('g0>db>site')?.click();
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g0>db>site>app', 'g1']);
    row('g0>db>site>app')?.click();
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g0>db>site>app', 'g1']);
    document.querySelector<HTMLElement>('tr[data-path="g0"] th')?.click();
    expect(nested()).toEqual(['g0', 'g1']);
    expect(document.querySelector<HTMLElement>('tr.detail[data-path="g0>db>site"]')?.hidden).toBe(
      true,
    );
  });

  it("keeps a filtered-in product's parents, dimmed, and what is open through a live update", () => {
    load('/?view=nested', linked);
    toggle('g0');
    toggle('g0>db');
    toggle('g0>db>site');
    click('brewing');
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g0>db>site>app', 'g1']);
    expect(
      [...document.querySelectorAll<HTMLElement>('tr.nest.context')].map((r) => r.dataset.path),
    ).toEqual(['g0>db', 'g0>db>site']);
    click('');
    updates?.({ data: JSON.stringify(renderDashBody(linked)) });
    expect(nested()).toEqual(['g0', 'g0>db', 'g0>db>site', 'g0>db>site>app', 'g1']);
  });

  it('hides graph nodes and their edges with their labels, and opens a node in the nested view', () => {
    load('/?labels=brewing&view=graph', linked);
    const hidden = (selector: string) => document.querySelector(selector)?.hasAttribute('hidden');
    expect(hidden('.graph .node[data-id="site"]')).toBe(true);
    expect(hidden('.graph .node[data-id="app"]')).toBe(false);
    expect(hidden('.graph .edge[data-to="app"]')).toBe(true);
    click('');
    document
      .querySelector('.graph .node[data-id="db"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(location.search).toBe('?view=nested');
    expect(nested()).toEqual(['g0', 'g0>db', 'g1']);
  });
});
