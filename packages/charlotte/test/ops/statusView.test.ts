import { describe, expect, it } from 'vite-plus/test';
import type { ProductStatus } from '../../src/ops/inspect';
import { renderStatus } from '../../src/ops/statusView';

const product = (overrides: Partial<ProductStatus> & Pick<ProductStatus, 'id'>): ProductStatus => ({
  name: overrides.id,
  labels: [],
  current: '1.0.0',
  pending: 0,
  next: { _tag: 'Nothing' },
  ...overrides,
});

const ESC = String.fromCharCode(27);

const products: ProductStatus[] = [
  product({
    id: 'app',
    name: 'Demo App',
    group: 'Demo',
    labels: ['launched', 'mobile'],
    current: '1.4.0',
    pending: 2,
    next: { _tag: 'Release', version: '1.4.1', bump: 'patch' },
    refs: [
      {
        environment: 'staging',
        target: 'ota',
        status: {
          _tag: 'Compared',
          commit: 'abcdef1234567',
          onMain: true,
          branches: ['main'],
          behind: 3,
        },
      },
      {
        environment: 'staging',
        target: 'adhoc',
        status: { _tag: 'NotCompared', commit: '7654321fedcba' },
      },
    ],
  }),
  product({
    id: 'lab',
    group: 'Lab',
    labels: ['brewing'],
    refs: [{ environment: 'dev', target: 'site', status: { _tag: 'NoDeploy' } }],
  }),
  product({
    id: 'site',
    group: 'Demo',
    labels: ['launched'],
    next: { _tag: 'Refused', reason: 'site releases at least a minor (minimumBump)' },
    refs: [
      {
        environment: 'staging',
        target: 'site',
        status: {
          _tag: 'Compared',
          commit: '1234567abcdef',
          onMain: false,
          branches: ['feature'],
          behind: 0,
        },
      },
    ],
  }),
  product({ id: 'loose' }),
];

describe('renderStatus', () => {
  it('groups by group, aligns the columns, gives each deploy ref a line, named by its environment, and ends no line in spaces', () => {
    expect(renderStatus({ products, branch: 'main', color: false })).toBe(
      [
        'Demo',
        '  Demo App  launched mobile  1.4.0  ⬆️ 1.4.1 patch                                            2 pending  ● staging ota: main abcdef1, 3 behind main',
        '                                                                                                         ? staging adhoc: 7654321, not compared with main',
        '  site      launched         1.0.0  🚫 refused: site releases at least a minor (minimumBump)             ◆ staging site: feature 1234567',
        '',
        'Lab',
        '  lab       brewing          1.0.0  ⏭️ nothing to release                                                ○ dev site: no deploy yet',
        '',
        'Other',
        '  loose                      1.0.0  ⏭️ nothing to release',
      ].join('\n'),
    );
  });

  it('lists products flush, with no heading, when the config has no groups', () => {
    const ungrouped = [product({ id: 'app', pending: 1 }), product({ id: 'site' })];
    expect(renderStatus({ products: ungrouped, branch: 'main', color: false })).toBe(
      [
        'app     1.0.0  ⏭️ nothing to release  1 pending',
        'site    1.0.0  ⏭️ nothing to release',
      ].join('\n'),
    );
  });

  it('colours only when asked', () => {
    const plain = renderStatus({ products, branch: 'main', color: false });
    const coloured = renderStatus({ products, branch: 'main', color: true });
    expect(plain).not.toContain('\u001b[');
    expect(coloured).toContain('\u001b[32m⬆️ 1.4.1 patch');
    expect(coloured.replaceAll(new RegExp(`${ESC}\\[\\d+m`, 'g'), '')).toBe(plain);
  });
});
