import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

// The building blocks (src/npm, src/github) are for deploy scripts and commands; the
// core (everything else) stays general and never imports them.
const SRC = resolve(import.meta.dirname, '../src');
const BLOCKS = ['npm', 'github'].filter((b) => existsSync(join(SRC, b)));
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );

describe('modules', () => {
  it('the core imports no building block', () => {
    const offenders = files(SRC)
      .filter((f) => !BLOCKS.some((b) => relative(SRC, f).startsWith(`${b}/`)))
      .flatMap((f) =>
        [...readFileSync(f, 'utf8').matchAll(/from '([^']+)'/g)]
          .map((m) => m[1] ?? '')
          .filter((spec) => BLOCKS.some((b) => new RegExp(`(^|/)${b}(/|$)`).test(spec)))
          .map((spec) => `${relative(SRC, f)} imports ${spec}`),
      );
    expect(offenders).toEqual([]);
  });
});
