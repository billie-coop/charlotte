import { Marked } from 'marked';

/** One docs page: an h2 section of the README, or the text above the first h2. */
export interface DocPage {
  /** The hash route, as in `#deploys`. */
  readonly id: string;
  readonly title: string;
  /** The section's Markdown, without its h2. */
  readonly markdown: string;
}

export interface TocEntry {
  readonly id: string;
  readonly text: string;
}

export interface RenderedPage {
  readonly html: string;
  /** The page's h3 sections. */
  readonly toc: ReadonlyArray<TocEntry>;
}

/** The README's pages, and where each of its `#anchor` links lands on the site. */
export interface Docs {
  readonly pages: ReadonlyArray<DocPage>;
  /** GitHub's anchor for every heading → its route on the site (`deploys/whats-on-staging`). */
  readonly anchors: ReadonlyMap<string, string>;
}

/** Same slugs GitHub generates, so section links read the same in both places. */
export const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

/** Heading text as GitHub slugs it: no inline Markdown. */
const plainHeading = (text: string): string =>
  text.replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

const INTRODUCTION = 'Introduction';

/**
 * Split a README into docs pages, one per h2, with the text above the first h2
 * as the introduction. The h1 and the repo's metadata header (`> **Purpose:**`…)
 * are left out.
 */
export const splitReadme = (readme: string): Docs => {
  const pages: Array<{ title: string; lines: string[] }> = [{ title: INTRODUCTION, lines: [] }];
  const anchors = new Map<string, string>();
  const seen = new Map<string, number>();
  let fence: string | undefined;

  for (const line of readme.split('\n')) {
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1] && (fence === undefined || fenceMatch[1].startsWith(fence))) {
      fence = fence === undefined ? fenceMatch[1] : undefined;
    }
    const heading = fence === undefined ? /^(#{1,6}) (.+)$/.exec(line) : null;
    const current = pages[pages.length - 1];
    if (!current) continue;

    if (heading?.[1] && heading[2]) {
      const depth = heading[1].length;
      const text = plainHeading(heading[2].trim());
      if (depth === 1) continue;
      // GitHub numbers repeated slugs: the second `the-rules` is `the-rules-1`.
      const slug = slugify(text);
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      const githubAnchor = count === 0 ? slug : `${slug}-${count}`;
      if (depth === 2) {
        pages.push({ title: text, lines: [] });
        anchors.set(githubAnchor, slug);
        continue;
      }
      anchors.set(githubAnchor, `${slugify(current.title)}/${slug}`);
    }

    if (fence === undefined && /^> \*\*(Purpose|Last updated|Status):\*\*/.test(line)) continue;
    current.lines.push(line);
  }

  return {
    pages: pages
      .map((page) => ({
        id: slugify(page.title),
        title: page.title,
        markdown: page.lines.join('\n').trim(),
      }))
      .filter((page) => page.markdown.length > 0),
    anchors,
  };
};

const escapeAttribute = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Undo marked's escaping, for heading text used in the TOC and slugs. */
const unescapeHtml = (html: string): string =>
  html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/**
 * Render one docs page with section ids prefixed by the page id
 * (`#deploys/whats-on-staging`), so every section has a link of its own, and
 * the README's `#anchor` links pointed at the page that now holds them.
 */
export const renderPage = (page: DocPage, anchors: ReadonlyMap<string, string>): RenderedPage => {
  const toc: TocEntry[] = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const inline = this.parser.parseInline(tokens);
        const text = unescapeHtml(inline.replace(/<[^>]+>/g, ''));
        const id = `${page.id}/${slugify(text)}`;
        if (depth === 3) toc.push({ id, text });
        return `<h${depth} id="${id}">${inline}</h${depth}>\n`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        if (/^https?:/.test(href)) {
          return `<a href="${escapeAttribute(href)}" target="_blank" rel="noreferrer">${text}</a>`;
        }
        const route = href.startsWith('#') ? anchors.get(href.slice(1)) : undefined;
        return `<a href="${escapeAttribute(route ? `#${route}` : href)}">${text}</a>`;
      },
    },
  });
  return { html: marked.parse(page.markdown, { async: false }), toc };
};
