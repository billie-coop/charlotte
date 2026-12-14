/**
 * `charlotte dash` as HTML: the page, and the products table the server sends
 * again over server-sent events whenever it changes. One row per product,
 * by group and then id, with its labels as badges and filters; a click on a row
 * opens its details, which give each deploy target's environments; the row
 * shows a column per environment, for one kept by a ref the newest of the
 * product's targets. A product shows when it has any filter that's on, or every
 * product when none is; the page keeps the filters in its URL
 * (`?labels=launched,brewing`). Three views, also in the URL: the flat table;
 * `?view=nested`, a row per group that opens into its products as a tree by
 * what they need, one level at a time, a click on a row opening it and its
 * info button its details; and `?view=graph`. Plain HTML and SVG
 * with a little inline script; no framework, nothing to build.
 */
import { type Nest, nestByNeeds } from '../core/dependencies';
import { groupProducts } from '../core/groups';
import type { Bump } from '../core/semver';
import type {
  DashChange,
  DashDeploy,
  DashEnvironment,
  DashProduct,
  DashSnapshot,
  DashTarget,
} from './dash';
import { renderDashGraph } from './dashGraph';
import { escapeHtml } from './html';
import type { NextRelease, RefStatus } from './inspect';

export { escapeHtml };

const short = (commit: string) => commit.slice(0, 7);
const dim = (html: string) => `<span class="dim">${html}</span>`;

/** A UTC time the page's script shows in the reader's own zone; `long` adds the time of day. */
const time = (iso: string, style: 'short' | 'long') =>
  `<time datetime="${escapeHtml(iso)}" data-style="${style}">${escapeHtml(iso.slice(0, 10))}</time>`;

/** What every row needs from the snapshot: the branch refs are compared with, and the environments. */
interface View {
  readonly branch: string;
  readonly environments: readonly DashEnvironment[];
}

const capitalized = (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/** A column per environment, between the release and the deploy targets. */
const columns = (view: View): string[] => [
  'Product',
  'Version',
  'Pending',
  'Next',
  ...view.environments.map((e) => capitalized(e.name)),
  'Deploys',
];

const highestBump = (p: DashProduct): Bump | undefined => {
  const kinds = new Set(p.pending.map((c) => c.kind));
  return kinds.has('major')
    ? 'major'
    : kinds.has('minor')
      ? 'minor'
      : kinds.has('patch')
        ? 'patch'
        : undefined;
};

const pendingCell = (p: DashProduct): string => {
  if (p.pending.length === 0) return '';
  const bump = highestBump(p);
  return `${p.pending.length} ${bump ? `<span class="kind ${bump}">${bump}</span>` : dim('none')}`;
};

const nextCell = (n: NextRelease, unchecked: boolean): string => {
  switch (n._tag) {
    case 'Release':
      return `<span class="ok">${escapeHtml(n.version)}</span>${
        unchecked
          ? ` <span class="dim" title="charlotte version runs the product’s bump conditions, which can refuse a ${n.bump}">unchecked</span>`
          : ''
      }`;
    case 'Refused':
      return `<span class="bad" title="${escapeHtml(n.reason)}">refused</span>`;
    case 'Nothing':
      return '';
  }
};

const refText = (s: RefStatus, branch: string): string => {
  switch (s._tag) {
    case 'NoDeploy':
      return dim('none yet');
    case 'NotCompared':
      return `<code>${short(s.commit)}</code> <span class="warn">not compared</span>`;
    case 'Compared': {
      const on = s.onMain ? branch : s.branches.join(', ') || 'no branch';
      const behind = s.behind === 0 ? '' : ` <span class="warn">−${s.behind}</span>`;
      return `<code>${short(s.commit)}</code> <span class="${s.onMain ? 'dim' : 'branch'}">${escapeHtml(on)}</span>${behind}`;
    }
  }
};

/** Higher is newer: a deploy fewer commits behind the branch, then one not compared, then none. */
const freshness = (s: RefStatus): number =>
  s._tag === 'Compared'
    ? -s.behind
    : s._tag === 'NotCompared'
      ? Number.MIN_SAFE_INTEGER
      : Number.NEGATIVE_INFINITY;

/** Each of the product's targets with a step in this environment, and that step. */
const deploysIn = (p: DashProduct, environment: string) =>
  p.targets.flatMap((t) => {
    const deploy = t.deploys.find((d) => d.environment === environment);
    return deploy ? [{ name: t.name, deploy }] : [];
  });

/** An environment kept by a ref: the newest deploy among the targets, named when more than one deploys there. */
const refCell = (p: DashProduct, environment: string, branch: string): string => {
  const refs = deploysIn(p, environment).flatMap(({ name, deploy }) =>
    deploy.ref ? [{ name, ref: deploy.ref }] : [],
  );
  const newest = refs.reduce<(typeof refs)[number] | undefined>(
    (best, t) => (best && freshness(best.ref) >= freshness(t.ref) ? best : t),
    undefined,
  );
  if (!newest) return '';
  const text = refText(newest.ref, branch);
  return refs.length > 1 ? `${dim(escapeHtml(newest.name))} ${text}` : text;
};

const liveShort = (d: DashDeploy): string => {
  if (!d.live) return dim('—');
  const what = d.live.version ? escapeHtml(d.live.version) : `<code>${short(d.live.commit)}</code>`;
  return `${what}${d.live.rollback ? ' <span class="warn">rollback</span>' : ''} ${dim(time(d.live.deployedAt, 'short'))}`;
};

/** An environment kept in the record file: a line per target, named when there's more than one; a dash when none has a record. */
const fileCell = (p: DashProduct, environment: string): string => {
  const targets = deploysIn(p, environment);
  if (targets.length === 0) return '';
  if (!targets.some((t) => t.deploy.live)) return dim('—');
  if (targets.length === 1 && targets[0]) return liveShort(targets[0].deploy);
  return targets
    .map((t) => `<div>${dim(escapeHtml(t.name))} ${liveShort(t.deploy)}</div>`)
    .join('');
};

const targetsCell = (p: DashProduct): string => p.targets.map((t) => escapeHtml(t.name)).join(', ');

/** Opens a nested row's children; a blank of the same width when it has none. */
const twisty = (children: boolean): string =>
  children ? '<span class="twisty" data-toggle></span>' : '<span class="twisty none"></span>';

/** The product's name, then in the nested view its info button, then any problems and its labels. */
const productCell = (options: {
  readonly product: DashProduct;
  readonly info?: boolean;
}): string => {
  const p = options.product;
  const info = options.info
    ? ' <button type="button" class="info" data-info title="Details">i</button>'
    : '';
  const warn =
    p.problems.length > 0
      ? ` <span class="bad" title="${escapeHtml(p.problems.join('\n'))}">⚠</span>`
      : '';
  const labels = p.labels.map((l) => ` <span class="label">${escapeHtml(l)}</span>`).join('');
  return `<span class="name"${p.description ? ` title="${escapeHtml(p.description)}"` : ''}>${escapeHtml(p.name)}</span>${info}${warn}${labels}`;
};

/** A deploy kept in the record file: what's live, or that nothing is recorded. */
const liveDetail = (d: DashDeploy): string =>
  d.live
    ? `live in ${escapeHtml(d.environment)} ${d.live.version ? escapeHtml(d.live.version) : ''} at <code>${short(d.live.commit)}</code>, ${time(d.live.deployedAt, 'long')} by ${
        d.live.run
          ? `<a href="${escapeHtml(d.live.run)}" target="_blank" rel="noreferrer">${escapeHtml(d.live.by)}</a>`
          : escapeHtml(d.live.by)
      }`
    : `no ${escapeHtml(d.environment)} deploy recorded`;

const targetDetail = (t: DashTarget, view: View): string => {
  const kept = (d: DashDeploy) =>
    view.environments.find((e) => e.name === d.environment)?.record === 'ref';
  const envs = t.deploys
    .map((d) =>
      kept(d)
        ? `${escapeHtml(d.environment)} ${d.ref ? refText(d.ref, view.branch) : dim('none yet')}`
        : `${escapeHtml(d.environment)} from ${d.from}`,
    )
    .join(', ');
  const live = t.deploys
    .filter((d) => !kept(d))
    .map(liveDetail)
    .join(' · ');
  const needs = t.dependsOn.length > 0 ? `needs ${t.dependsOn.map(escapeHtml).join(', ')}` : '';
  return `<li><strong>${escapeHtml(t.name)}</strong> ${dim([envs, live, needs].filter(Boolean).join(' · '))}</li>`;
};

/** The commit that added a change file, linked to its forge page when there is one. */
const origin = (c: DashChange): string => {
  if (c.commit === undefined) return ` ${dim('uncommitted')}`;
  const sha = `<code>${short(c.commit)}</code>`;
  return ` ${c.url ? `<a href="${escapeHtml(c.url)}" target="_blank" rel="noreferrer">${sha}</a>` : dim(sha)}`;
};

const details = (p: DashProduct, view: View): string =>
  [
    p.problems.map((m) => `<p class="bad">${escapeHtml(m)}</p>`).join(''),
    `<p>${p.description ? `${escapeHtml(p.description)} · ` : ''}<code>${escapeHtml(p.id)}</code></p>`,
    p.pending.length > 0
      ? `<h4>Pending</h4><ul>${p.pending
          .map(
            (c) =>
              `<li><span class="kind ${c.kind}">${c.kind}</span> ${c.note ? `${escapeHtml(c.note.split('\n')[0] ?? '')} ` : ''}${dim(escapeHtml(c.name))}${origin(c)}</li>`,
          )
          .join('')}</ul>`
      : '',
    p.targets.length > 0
      ? `<h4>Deploys</h4><ul>${p.targets.map((t) => targetDetail(t, view)).join('')}</ul>`
      : '',
  ].join('');

/** Every cell but the product's own. */
const otherCells = (p: DashProduct, view: View): string[] => [
  p.version ? escapeHtml(p.version) : '<span class="bad">?</span>',
  pendingCell(p),
  nextCell(p.next, p.unchecked),
  ...view.environments.map((e) =>
    e.record === 'ref' ? refCell(p, e.name, view.branch) : fileCell(p, e.name),
  ),
  targetsCell(p),
];

/** The flat table's rows for a product: the row and its details. */
const rows = (p: DashProduct, view: View): string => {
  const id = escapeHtml(p.id);
  const labels = escapeHtml(p.labels.join(' '));
  return `<tr class="product" data-id="${id}" data-labels="${labels}">${[
    productCell({ product: p }),
    ...otherCells(p, view),
  ]
    .map((c) => `<td>${c}</td>`)
    .join('')}</tr>
<tr class="detail" data-for="${id}" data-labels="${labels}" hidden><td colspan="${columns(view).length}">${details(p, view)}</td></tr>`;
};

/** Each product's name, for the products a nested row also needs. */
type Names = ReadonlyMap<string, string>;

/**
 * The nested view's rows under a group or product, each with its path (the
 * group's key, then product ids, joined by `>`) and its parent's path, so the
 * page opens one level at a time.
 */
const nestRows = (options: {
  readonly nests: readonly Nest<DashProduct>[];
  readonly parent: string;
  readonly depth: number;
  readonly names: Names;
  readonly view: View;
}): string =>
  options.nests
    .map(({ product: p, parent, children }) => {
      const path = `${options.parent}>${p.id}`;
      const also = p.needs
        .filter((n) => n.product !== parent)
        .map((n) => options.names.get(n.product) ?? n.product);
      const note = also.length > 0 ? ` ${dim(`also needs ${escapeHtml(also.join(', '))}`)}` : '';
      const cell = `<span class="indent" style="width:${options.depth * 20}px"></span>${twisty(children.length > 0)}${productCell({ product: p, info: true })}${note}`;
      const attrs = `data-id="${escapeHtml(p.id)}" data-labels="${escapeHtml(p.labels.join(' '))}" data-path="${escapeHtml(path)}" data-parent="${escapeHtml(options.parent)}"`;
      return `<tr class="nest product" ${attrs} hidden>${[cell, ...otherCells(p, options.view)].map((c) => `<td>${c}</td>`).join('')}</tr>
<tr class="detail" data-for="${escapeHtml(p.id)}" data-path="${escapeHtml(path)}" hidden><td colspan="${columns(options.view).length}">${details(p, options.view)}</td></tr>${nestRows(
        { ...options, nests: children, parent: path, depth: options.depth + 1 },
      )}`;
    })
    .join('');

/** The nested view: a row per group that opens into its products, by what they need. */
const nestedTable = (options: {
  readonly groups: ReadonlyMap<string, readonly DashProduct[]>;
  readonly names: Names;
  readonly view: View;
  readonly head: string;
}): string => {
  const groups = [...options.groups]
    .map(([group, products], index) => {
      const path = `g${index}`;
      return `<tr class="nest group" data-path="${path}"><th colspan="${columns(options.view).length}">${twisty(true)}${escapeHtml(group)} <small>${products.length}</small></th></tr>${nestRows(
        {
          nests: nestByNeeds(products),
          parent: path,
          depth: 1,
          names: options.names,
          view: options.view,
        },
      )}`;
    })
    .join('');
  return `<table class="nested">${options.head}<tbody>${groups}</tbody></table>`;
};

/** The filters and the table: what the server pushes on every change. */
export const renderDashBody = (snapshot: DashSnapshot): string => {
  const groups = groupProducts(snapshot.products);
  const filters = ['', ...snapshot.labels]
    .map((l) => {
      const count = l
        ? snapshot.products.filter((p) => p.labels.includes(l)).length
        : snapshot.products.length;
      return `<button type="button" data-filter="${escapeHtml(l)}">${l ? escapeHtml(l) : 'all'} <small>${count}</small></button>`;
    })
    .join('');
  const invalid =
    snapshot.invalidChanges.length > 0
      ? `<div class="bad">${snapshot.invalidChanges
          .map((c) => `<p>.charlotte/changes/${escapeHtml(c.name)} ${escapeHtml(c.reason)}</p>`)
          .join('')}</div>`
      : '';
  const view: View = { branch: snapshot.branch, environments: snapshot.environments };
  const head = `<thead><tr>${columns(view)
    .map((c) => `<th>${escapeHtml(c)}</th>`)
    .join('')}</tr></thead>`;
  const bodies = [...groups]
    .map(
      ([group, products]) =>
        `<tbody><tr class="group"><th colspan="${columns(view).length}">${escapeHtml(group)}</th></tr>${products
          .map((p) => rows(p, view))
          .join('')}</tbody>`,
    )
    .join('');
  const names = new Map(snapshot.products.map((p) => [p.id, p.name]));
  const views = VIEWS.map(
    ([view, text]) => `<button type="button" data-view="${view}">${text}</button>`,
  ).join('');
  return `<nav class="filters"><span class="views">${views}</span>${filters}<span class="dim legend">−n: commits behind ${escapeHtml(snapshot.branch)} · <span class="hint-flat">click a row for details</span><span class="hint-nested">click a row to open it, ⓘ for details</span></span></nav>${invalid}<table class="flat">${head}${bodies}</table>${nestedTable({ groups, names, view, head })}${renderDashGraph(snapshot.products)}`;
};

/** Each view's value in `?view=`, flat being none, and its button. */
const VIEWS = [
  ['', 'flat'],
  ['nested', 'nested'],
  ['graph', 'graph'],
] as const;

export const renderDashError = (message: string): string =>
  `<div class="bad"><p>${escapeHtml(message)}</p><p class="dim">The page updates once it’s fixed.</p></div>`;

const STYLE = `
:root { color-scheme: light dark; --bg: #fff; --head: #f6f6f4; --line: #e8e8e4; --hover: #f8f8f6; --text: #1d1d1b; --dim: #74746e; --ok: #1d7a3e; --warn: #a15c00; --bad: #b3261e; --accent: #3b5bdb; }
@media (prefers-color-scheme: dark) { :root { --bg: #161615; --head: #1f1f1d; --line: #2c2c29; --hover: #1c1c1a; --text: #ececea; --dim: #95958e; --ok: #5cc27f; --warn: #e0a040; --bad: #f07067; --accent: #8ea6ff; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 13px/1.4 system-ui, -apple-system, sans-serif; }
body > header, main { padding: 12px 20px; }
body > header { display: flex; align-items: baseline; gap: 12px; padding-bottom: 0; }
body > header h1 { font-size: 17px; margin: 0; }
#live { font-size: 12px; color: var(--dim); }
#live::before { content: '●'; margin-right: 4px; color: var(--ok); }
#live.down::before { color: var(--bad); }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 10px; }
.filters button { font: inherit; border: 1px solid var(--line); background: var(--bg); color: var(--text); border-radius: 999px; padding: 2px 10px; cursor: pointer; }
.filters button.on { border-color: var(--accent); color: var(--accent); }
.legend { margin-left: auto; font-size: 12px; }
.dim, small { color: var(--dim); }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 5px 10px; border-bottom: 1px solid var(--line); vertical-align: top; white-space: nowrap; }
thead th { position: sticky; top: 0; z-index: 1; background: var(--head); font-weight: 600; font-size: 12px; color: var(--dim); }
tr.group th { background: var(--head); font-size: 12px; color: var(--dim); padding-top: 10px; }
tr.product { cursor: pointer; }
tr.product:hover, tr.product.open { background: var(--hover); }
.name { font-weight: 600; }
td { font-variant-numeric: tabular-nums; }
tr.detail td { white-space: normal; background: var(--hover); padding: 6px 10px 12px 24px; }
tr.detail p { margin: 0 0 6px; }
tr.detail h4 { margin: 8px 0 2px; font-size: 12px; color: var(--dim); font-weight: 600; }
tr.detail li { margin: 2px 0; }
ul { margin: 0; padding: 0; list-style: none; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.ok { color: var(--ok); }
.warn { color: var(--warn); }
.bad { color: var(--bad); }
.bad p, p.bad { margin: 0 0 4px; white-space: pre-line; }
.branch { color: var(--accent); }
.label { font-size: 11px; color: var(--dim); border: 1px solid var(--line); border-radius: 4px; padding: 0 5px; margin-left: 4px; }
.kind { font-size: 11px; border-radius: 4px; padding: 0 5px; border: 1px solid currentColor; }
.kind.minor, .kind.major { color: var(--ok); }
.kind.patch { color: var(--accent); }
.kind.none { color: var(--dim); border-color: var(--line); }
a { color: var(--accent); }
.views { display: inline-flex; margin-right: 8px; }
.views button { border-radius: 0; margin-left: -1px; }
.views button:first-child { border-radius: 999px 0 0 999px; margin-left: 0; }
.views button:last-child { border-radius: 0 999px 999px 0; }
.views button.on { position: relative; }
.twisty { display: inline-block; width: 22px; color: var(--dim); font-size: 22px; line-height: 14px; vertical-align: -3px; }
.twisty[data-toggle] { cursor: pointer; }
.twisty[data-toggle]::before { content: '▸'; }
tr.expanded > * > .twisty[data-toggle]::before { content: '▾'; }
.indent { display: inline-block; }
main:not([data-view="nested"]) .hint-nested, main[data-view="nested"] .hint-flat { display: none; }
tr.nest.group, tr.nest.product:has([data-toggle]) { cursor: pointer; }
tr.nest.product { cursor: default; }
.info { font: italic 600 11px/14px Georgia, serif; width: 16px; height: 16px; padding: 0; margin-left: 4px; border: 1px solid var(--line); border-radius: 50%; background: var(--bg); color: var(--dim); cursor: pointer; vertical-align: 1px; }
.info:hover, tr.open .info { border-color: var(--accent); color: var(--accent); }
tr.nest.group th { color: var(--text); font-size: 13px; }
tr.nest.group:hover th { background: var(--hover); }
tr.nest.context td { opacity: 0.5; }
.graph-scroll { overflow: auto; border: 1px solid var(--line); border-radius: 6px; }
.graph svg { display: block; }
.graph .node rect { fill: var(--bg); stroke: var(--line); }
.graph .node { cursor: pointer; }
.graph .node:hover rect, .graph .node.hl rect { stroke: var(--accent); }
.graph .node .name { font-weight: 600; font-size: 12px; fill: var(--text); }
.graph .node .sub { font-size: 11px; fill: var(--dim); }
.graph .edge .line { fill: none; stroke-width: 1.5; }
.graph .edge .hit { fill: none; stroke: transparent; stroke-width: 10; }
.graph .edge.deploy .line, path.deploy { stroke: var(--text); fill: var(--text); opacity: 0.55; }
.graph .edge.deploy .line { fill: none; }
.graph .edge.release .line { stroke: var(--accent); stroke-dasharray: 6 4; }
path.release { fill: var(--accent); }
.graph .edge.paths .line { stroke: var(--warn); stroke-dasharray: 2 3; }
.graph.focus .edge, .graph.focus .node { opacity: 0.2; }
.graph.focus .edge.hl, .graph.focus .node.hl { opacity: 1; }
.legend-graph { margin: 0 0 8px; font-size: 12px; }
.key { display: inline-block; width: 22px; height: 0; vertical-align: middle; margin: 0 2px 0 8px; border-top: 2px solid; }
.key.deploy { border-color: var(--text); opacity: 0.55; }
.key.release { border-color: var(--accent); border-top-style: dashed; }
.key.paths { border-color: var(--warn); border-top-style: dotted; }
.alone { margin-top: 10px; line-height: 2; }
.chip { border: 1px solid var(--line); border-radius: 4px; padding: 1px 6px; white-space: nowrap; }
[hidden] { display: none !important; }
`;

const SCRIPT = `
const body = document.getElementById('body');
const live = document.getElementById('live');
const open = new Set();
const tree = new Set();
const params = () => new URLSearchParams(location.search);
const selected = () => new Set((params().get('labels') || '').split(',').filter(Boolean));
const viewOf = () => params().get('view') || '';
const go = (labels, view) => {
  const query = [labels.size ? 'labels=' + [...labels].map(encodeURIComponent).join(',') : '', view ? 'view=' + encodeURIComponent(view) : ''].filter(Boolean).join('&');
  history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash);
};
const apply = () => {
  const labels = selected();
  const view = viewOf();
  body.dataset.view = view;
  const shown = (el) => labels.size === 0 || el.dataset.labels.split(' ').some((l) => labels.has(l));
  for (const b of body.querySelectorAll('[data-filter]')) b.classList.toggle('on', b.dataset.filter ? labels.has(b.dataset.filter) : labels.size === 0);
  for (const b of body.querySelectorAll('button[data-view]')) b.classList.toggle('on', b.dataset.view === view);
  const flat = body.querySelector('table.flat');
  if (flat) flat.hidden = view !== '';
  const nested = body.querySelector('table.nested');
  if (nested) nested.hidden = view !== 'nested';
  const graph = body.querySelector('.graph');
  if (graph) graph.hidden = view !== 'graph';
  for (const r of body.querySelectorAll('table.flat tr.product')) {
    r.hidden = !shown(r);
    r.classList.toggle('open', open.has(r.dataset.id));
  }
  for (const r of body.querySelectorAll('table.flat tr.detail')) r.hidden = !shown(r) || !open.has(r.dataset.for);
  const kept = new Set();
  for (const r of body.querySelectorAll('tr.nest[data-id]')) {
    if (!shown(r)) continue;
    const parts = r.dataset.path.split('>');
    for (let i = 1; i <= parts.length; i++) kept.add(parts.slice(0, i).join('>'));
  }
  const visible = new Set();
  for (const r of body.querySelectorAll('tr.nest')) {
    const parent = r.dataset.parent;
    r.hidden = !kept.has(r.dataset.path) || (parent !== undefined && !(visible.has(parent) && tree.has(parent)));
    if (!r.hidden) visible.add(r.dataset.path);
    r.classList.toggle('expanded', tree.has(r.dataset.path));
    if (r.dataset.id === undefined) continue;
    r.classList.toggle('context', !shown(r));
    r.classList.toggle('open', open.has(r.dataset.id));
  }
  for (const r of body.querySelectorAll('table.nested tr.detail')) r.hidden = !visible.has(r.dataset.path) || !open.has(r.dataset.for);
  const off = new Set();
  for (const n of body.querySelectorAll('.graph [data-labels]')) { const hide = !shown(n); n.toggleAttribute('hidden', hide); if (hide) off.add(n.dataset.id); }
  for (const e of body.querySelectorAll('.graph .edge')) e.toggleAttribute('hidden', off.has(e.dataset.from) || off.has(e.dataset.to));
  for (const g of body.querySelectorAll('table.flat tbody')) { const h = g.querySelector('tr.group'); if (h) h.hidden = !g.querySelector('tr.product:not([hidden])'); }
  for (const t of body.querySelectorAll('time[datetime]')) {
    const d = new Date(t.dateTime);
    t.textContent = t.dataset.style === 'long' ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    t.title = d.toLocaleString();
  }
};
body.addEventListener('click', (e) => {
  if (e.target.closest('a')) return;
  const b = e.target.closest('[data-filter]');
  if (b) {
    const labels = selected();
    const label = b.dataset.filter;
    if (!label) labels.clear(); else if (labels.has(label)) labels.delete(label); else labels.add(label);
    go(labels, viewOf()); apply(); return;
  }
  const v = e.target.closest('button[data-view]');
  if (v) { go(selected(), v.dataset.view); apply(); return; }
  const node = e.target.closest('.graph [data-id]');
  if (node) {
    const id = node.dataset.id;
    const row = [...body.querySelectorAll('tr.nest[data-id]')].find((r) => r.dataset.id === id);
    if (row) { const parts = row.dataset.path.split('>'); for (let i = 1; i < parts.length; i++) tree.add(parts.slice(0, i).join('>')); }
    go(selected(), 'nested'); apply();
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
    return;
  }
  const toggle = (set, key) => { if (set.has(key)) set.delete(key); else set.add(key); apply(); };
  const nest = e.target.closest('tr.nest');
  if (nest) {
    if (e.target.closest('[data-info]')) toggle(open, nest.dataset.id);
    else if (nest.querySelector('[data-toggle]')) toggle(tree, nest.dataset.path);
    return;
  }
  const row = e.target.closest('tr.product');
  if (row) toggle(open, row.dataset.id);
});
const focus = (node) => {
  const graph = body.querySelector('.graph');
  if (!graph) return;
  graph.classList.toggle('focus', !!node);
  for (const el of graph.querySelectorAll('.hl')) el.classList.remove('hl');
  if (!node) return;
  const id = node.dataset.id;
  node.classList.add('hl');
  for (const edge of graph.querySelectorAll('.edge')) {
    if (edge.dataset.from !== id && edge.dataset.to !== id) continue;
    edge.classList.add('hl');
    for (const n of graph.querySelectorAll('.node')) if (n.dataset.id === edge.dataset.from || n.dataset.id === edge.dataset.to) n.classList.add('hl');
  }
};
body.addEventListener('mouseover', (e) => focus(e.target.closest('.graph .node')));
const events = new EventSource('events');
events.addEventListener('update', (e) => { body.innerHTML = JSON.parse(e.data); apply(); });
events.onopen = () => { live.textContent = 'live'; live.classList.remove('down'); };
events.onerror = () => { live.textContent = 'reconnecting…'; live.classList.add('down'); };
apply();
`;

export const renderDashPage = (options: {
  readonly title: string;
  readonly body: string;
}): string =>
  `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<link rel="icon" href="data:,">
<style>${STYLE}</style>
</head>
<body>
<header><h1>${escapeHtml(options.title)}</h1><span id="live">live</span></header>
<main id="body">${options.body}</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
