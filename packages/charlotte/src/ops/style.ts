/** Terminal colour for charlotte's text views: ANSI codes on a terminal, plain text otherwise. */
export type Style = 'bold' | 'dim' | 'green' | 'yellow' | 'red' | 'cyan';

const CODES: Record<Style, string> = {
  bold: '1',
  dim: '2',
  green: '32',
  yellow: '33',
  red: '31',
  cyan: '36',
};

export const paint = (text: string, style: Style | undefined, color: boolean): string =>
  color && style && text ? `\u001b[${CODES[style]}m${text}\u001b[0m` : text;

/** Colour only on a terminal, and never when NO_COLOR is set. */
export const colorOn = (stream: { readonly isTTY?: boolean }): boolean =>
  stream.isTTY === true && !process.env.NO_COLOR;

/**
 * The emoji `deploy` and `status` mark lines with, so a line reads without its
 * colour. One per line at most. Each is two columns wide in a terminal and two
 * UTF-16 units long, so `padEnd` still aligns cells that start with one.
 */
export const EMOJI = {
  deploy: '🚀',
  commit: '📌',
  passed: '✅',
  failed: '❌',
  skipped: '⏭️',
  start: '▶️',
  end: '⏹️',
  ref: '🏷️',
  record: '📝',
  link: '🔗',
  release: '⬆️',
  refused: '🚫',
  broke: '💥',
} as const;
