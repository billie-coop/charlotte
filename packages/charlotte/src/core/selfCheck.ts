/**
 * Checks a release's own diff before it is committed: every version file says
 * the new version, every derived field says what its template made, an
 * `increasing` field went up, and nothing outside the planned files changed.
 */
import { isDerived, type VersionFile } from '../config';
import { formatFor, readJsonKey } from '../formats/formats';

export interface FileVersions {
  readonly file: VersionFile;
  readonly before: string;
  readonly after: string;
  /** The version, or a derived field's rendered value. */
  readonly expected: string;
}

const fieldOf = (file: VersionFile): string =>
  `${file.file}${file.format === 'json' ? ` ${file.key ?? 'version'}` : ''}`;

export const selfCheck = (options: {
  readonly files: readonly FileVersions[];
  readonly changedFiles: readonly string[];
  readonly plannedFiles: readonly string[];
}): string[] => {
  const problems: string[] = [];
  for (const { file, before, after, expected } of options.files) {
    if (!isDerived(file)) {
      const now = formatFor(file).read(after);
      if (now !== expected) problems.push(`${file.file} says ${now}, not ${expected}`);
      continue;
    }
    const key = file.key ?? 'version';
    const now = readJsonKey(after, key);
    // A number in the file drops a template's leading zeros: 000200105 is 200105.
    const same = typeof now === 'number' ? now === Number(expected) : String(now) === expected;
    if (!same) problems.push(`${fieldOf(file)} is ${String(now)}, not ${expected}`);
    if (file.increasing) {
      const previous = readJsonKey(before, key);
      const value = Number(now);
      if (!Number.isSafeInteger(value)) problems.push(`${fieldOf(file)} is not a whole number`);
      else if (previous !== undefined && value <= Number(previous))
        problems.push(`${fieldOf(file)} went from ${String(previous)} to ${value}; it must go up`);
    }
  }
  const planned = new Set(options.plannedFiles);
  for (const changed of options.changedFiles) {
    if (!planned.has(changed)) problems.push(`${changed} changed but is not part of the release`);
  }
  return problems;
};
