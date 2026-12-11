import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { renderPage, splitReadme } from './markdown';

const readme = readFileSync(
  new URL('../../../packages/charlotte/README.md', import.meta.url),
  'utf8',
);

describe('splitReadme', () => {
  it('makes a page of every h2, after the introduction', () => {
    const { pages } = splitReadme(readme);
    const h2s = [...readme.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(pages.map((p) => p.title)).toEqual(['Introduction', ...h2s]);
  });

  it('leaves out the h1 and the metadata header', () => {
    const intro = splitReadme(readme).pages[0]?.markdown ?? '';
    expect(intro).not.toMatch(/^# /m);
    expect(intro).not.toContain('**Purpose:**');
    expect(intro).not.toContain('**Last updated:**');
  });

  it('ignores headings inside code blocks', () => {
    const { pages } = splitReadme('Intro\n\n```md\n## Not a page\n```\n\n## Page\n\nText');
    expect(pages.map((p) => p.title)).toEqual(['Introduction', 'Page']);
  });

  it("numbers a repeated heading's anchor the way GitHub does", () => {
    const { anchors } = splitReadme('## Rules\n\nA\n\n## Deploys\n\n### Rules\n\nB');
    expect(anchors.get('rules')).toBe('rules');
    expect(anchors.get('rules-1')).toBe('deploys/rules');
  });
});

describe('renderPage', () => {
  it('points every #anchor link in the README at a section the site renders', () => {
    const docs = splitReadme(readme);
    const ids = new Set<string>();
    const links: string[] = [];
    for (const page of docs.pages) {
      ids.add(page.id);
      const { html } = renderPage(page, docs.anchors);
      for (const m of html.matchAll(/ id="([^"]+)"/g)) if (m[1]) ids.add(m[1]);
      for (const m of html.matchAll(/href="#([^"]*)"/g)) links.push(m[1] ?? '');
    }
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(ids).toContain(link);
  });
});
