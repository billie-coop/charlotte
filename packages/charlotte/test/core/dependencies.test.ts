import { describe, expect, it } from 'vite-plus/test';
import type { Product } from '../../src/config';
import {
  describeNeed,
  type Nest,
  nestByNeeds,
  pathsOverlap,
  productLinks,
} from '../../src/core/dependencies';

const product = (overrides: Partial<Product> & Pick<Product, 'paths'>): Product => ({
  versionFiles: [{ file: 'package.json', format: 'json' }],
  changelog: 'CHANGELOG.md',
  ...overrides,
});

describe('pathsOverlap', () => {
  it('matches the same pattern, and a folder inside one covered whole', () => {
    expect(pathsOverlap('packages/core/**', 'packages/core/**')).toBe(true);
    expect(pathsOverlap('packages/**', 'packages/core/src/**')).toBe(true);
    expect(pathsOverlap('packages/core/src/*.ts', 'packages/core')).toBe(true);
    expect(pathsOverlap('packages/core/**', 'packages/core-ui/**')).toBe(false);
    expect(pathsOverlap('apps/*.json', 'apps/site/**')).toBe(false);
  });
});

describe('productLinks', () => {
  const links = productLinks({
    db: product({
      paths: ['apps/db/**'],
      deploy: {
        migrations: {},
        functions: { dependsOn: [{ target: 'migrations' }] },
      },
    }),
    core: product({ paths: ['packages/core/**'] }),
    app: product({
      paths: ['apps/app/**', 'packages/core/**'],
      releaseAfter: ['core', 'gone'],
      deploy: {
        ota: { dependsOn: [{ product: 'db', target: 'migrations' }, { product: 'gone' }] },
        stores: {
          dependsOn: [
            { product: 'db', target: 'migrations' },
            { product: 'db', target: 'functions', atLeast: '1.0.0' },
          ],
        },
      },
    }),
  });

  it("lists another product's deploys and releases a product waits on, not its own targets", () => {
    expect(links.get('db')?.needs).toEqual([]);
    expect(links.get('app')?.needs).toEqual([
      {
        product: 'db',
        deploys: [
          { from: 'ota', to: 'migrations' },
          { from: 'stores', to: 'migrations' },
          { from: 'stores', to: 'functions' },
        ],
        releaseAfter: false,
      },
      { product: 'core', deploys: [], releaseAfter: true },
    ]);
  });

  it('links products sharing paths both ways', () => {
    expect(links.get('app')?.sharesPaths).toEqual([
      { product: 'core', paths: ['packages/core/**'] },
    ]);
    expect(links.get('core')?.sharesPaths).toEqual([
      { product: 'app', paths: ['packages/core/**'] },
    ]);
    expect(links.get('db')?.sharesPaths).toEqual([]);
  });
});

describe('describeNeed', () => {
  it('puts targets with the same needs on one line', () => {
    expect(
      describeNeed({
        deploys: [
          { from: 'ota', to: 'migrations' },
          { from: 'ota', to: 'functions' },
          { from: 'stores', to: 'migrations' },
          { from: 'stores', to: 'functions' },
          { from: 'site' },
        ],
        releaseAfter: true,
      }),
    ).toBe('ota, stores → migrations, functions; site; releases after');
  });
});

describe('nestByNeeds', () => {
  const p = (id: string, ...needs: string[]) => ({
    id,
    needs: needs.map((product) => ({ product })),
  });
  const shape = (nests: readonly Nest<{ id: string }>[]): unknown =>
    nests.map((n) =>
      n.children.length > 0 ? { [n.product.id]: shape(n.children) } : n.product.id,
    );

  it('puts what nothing else is needed by at the top, each product once under its deepest need', () => {
    const nests = nestByNeeds([
      p('site'),
      p('mobile', 'db', 'viewer'),
      p('viewer', 'db'),
      p('web', 'db'),
      p('db'),
    ]);
    expect(shape(nests)).toEqual([{ db: [{ viewer: ['mobile'] }, 'web'] }, 'site']);
    expect(nests[0]?.children[0]?.children[0]?.parent).toBe('viewer');
  });

  it('leaves out needs of products not given, and ends a cycle', () => {
    expect(shape(nestByNeeds([p('app', 'elsewhere'), p('lib')]))).toEqual(['app', 'lib']);
    expect(shape(nestByNeeds([p('a', 'b'), p('b', 'a')]))).toEqual([{ b: ['a'] }]);
  });
});
