/** Product changelogs: newest release first, one bullet per change file. */
import { DateTime, Option } from 'effect';
import type { ChangeFile } from './changes';
import { BUMPS } from './semver';

/**
 * A release section's date, `YYYY-MM-DD`: the day it is in the config's
 * `timeZone` (an IANA name), else on the machine's clock. A CI runner's clock
 * is UTC, so a repo released from CI sets `timeZone`.
 */
export const releaseDate = (now: DateTime.DateTime, timeZone: string | undefined): string => {
  const zone =
    timeZone === undefined
      ? DateTime.zoneMakeLocal()
      : Option.getOrElse(DateTime.zoneMakeNamed(timeZone), DateTime.zoneMakeLocal);
  return DateTime.formatIsoDate(DateTime.setZone(now, zone));
};

/** Whether `timeZone` names a zone (`America/Vancouver`), for the config check. */
export const isTimeZone = (timeZone: string): boolean =>
  Option.isSome(DateTime.zoneMakeNamed(timeZone));

const bullet = (note: string): string => {
  const [first = '', ...rest] = note.trim().split(/\r?\n/);
  return [`- ${first}`, ...rest.map((line) => (line.trim() === '' ? '' : `  ${line}`))].join('\n');
};

/**
 * A release's notes in reading order: the product's biggest bump first, then
 * the change file added first, then by name, so the order is stable.
 * `added` ranks change files by when they were added, lower first; one it
 * doesn't rank (not committed yet) counts as the newest.
 */
export const orderNotes = (options: {
  readonly product: string;
  readonly changes: readonly ChangeFile[];
  readonly added?: ReadonlyMap<string, number>;
}): ChangeFile[] => {
  const size = (c: ChangeFile) => {
    const kind = c.products.get(options.product);
    return kind === undefined || kind === 'none' ? -1 : BUMPS.indexOf(kind);
  };
  const when = (c: ChangeFile) => options.added?.get(c.name) ?? Number.POSITIVE_INFINITY;
  return [...options.changes].sort(
    (a, b) =>
      size(b) - size(a) ||
      (when(a) === when(b) ? 0 : when(a) < when(b) ? -1 : 1) ||
      a.name.localeCompare(b.name),
  );
};

/** `date` is `YYYY-MM-DD`. Notes keep the order given (`orderNotes`). */
export const renderSection = (options: {
  readonly version: string;
  readonly date: string;
  readonly changes: readonly ChangeFile[];
}): string => {
  // A note of several paragraphs or a list is followed by a blank line, as Markdown
  // formatters (Oxfmt, Prettier) write it, so the changelog passes a format check.
  const notes = options.changes.map((c, i) => {
    const text = bullet(c.note);
    return i < options.changes.length - 1 && text.includes('\n\n') ? `${text}\n` : text;
  });
  return `## ${options.version} (${options.date})\n\n${notes.join('\n')}\n`;
};

/** charlotte's own section heading: `## 1.2.0 (2026-12-12)`. Other styles aren't parsed. */
const OWN_HEADING = /^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(\d{4}-\d{2}-\d{2}\)$/m;

/** The note under the divider; charlotte finds the divider by it. */
export const DIVIDER_NOTE =
  'Releases above this line come from charlotte; those below are from before it, as they were.';

const DIVIDER = `---\n\n_${DIVIDER_NOTE}_`;

/** Where the divider starts (its `---` line), or `undefined` when the file has none. */
const dividerAt = (text: string): number | undefined => {
  const note = text.search(new RegExp(`^[_*]?${DIVIDER_NOTE.replaceAll('.', '\\.')}`, 'm'));
  if (note === -1) return undefined;
  // The rule is the last line before the note, blank lines apart; a formatter may have written it as *** or ___.
  const before = text.slice(0, note).trimEnd();
  const lastLine = before.slice(before.lastIndexOf('\n') + 1);
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(lastLine.trim()) ? before.length - lastLine.length : note;
};

/** The part of a changelog charlotte reads: above the divider, or all of it. */
const ownPart = (changelog: string): string => changelog.slice(0, dividerAt(changelog));

/**
 * Puts a section under the file's title, creating the file's text when it is
 * empty. A changelog charlotte didn't write (its first `##` heading isn't in
 * charlotte's style) gets a divider: charlotte's sections go above it, and
 * everything below is left as it was, unparsed.
 */
export const prependSection = (options: {
  readonly existing: string | undefined;
  readonly title: string;
  readonly section: string;
}): string => {
  const existing = options.existing?.trim() ?? '';
  if (existing === '') return `# ${options.title}\n\n${options.section}`;
  const divider = dividerAt(existing);
  const own = existing.slice(0, divider);
  const firstSection = own.search(/^## /m);
  if (divider === undefined && firstSection !== -1 && own.search(OWN_HEADING) !== firstSection) {
    // Adopting: keep the title line on top, and put everything after it below the divider.
    const title = /^# .*$/m.exec(existing);
    const head = title && title.index === 0 ? title[0] : '';
    const old = existing.slice(head.length).trim();
    return `${head ? `${head}\n\n` : ''}${options.section}\n${DIVIDER}\n\n${old}\n`;
  }
  if (firstSection === -1) {
    if (divider === undefined) return `${existing}\n\n${options.section}`;
    const head = own.trimEnd();
    return `${head ? `${head}\n\n` : ''}${options.section}\n${existing.slice(divider)}\n`;
  }
  const head = existing.slice(0, firstSection).trimEnd();
  const rest = existing.slice(firstSection);
  return `${head}\n\n${options.section}\n${rest}\n`;
};

/** The body of one version's section, for release notes; `undefined` when absent. Reads above the divider only. */
export const sectionFor = (changelog: string, version: string): string | undefined => {
  const lines = ownPart(changelog).trimEnd().split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start === -1) return undefined;
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim();
};

/**
 * The sections of `version`'s pre-releases, newest first, as `### <version>`
 * blocks: a full release's notes carry its whole cycle. Empty for a pre-release.
 */
export const prereleaseSections = (changelog: string, version: string): string[] => {
  if (version.includes('-')) return [];
  const heading = new RegExp(`^## (${version.replaceAll('.', '\\.')}-\\S+)`);
  return ownPart(changelog)
    .split(/\r?\n/)
    .flatMap((line) => {
      const pre = heading.exec(line)?.[1];
      const body = pre === undefined ? undefined : sectionFor(changelog, pre);
      return pre === undefined || body === undefined ? [] : [`### ${pre}\n\n${body}`];
    });
};
