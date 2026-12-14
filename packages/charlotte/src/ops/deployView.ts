/**
 * `charlotte deploy` as text: what it checked before the deploy command, a
 * marker either side of the command's own output, and what it recorded after.
 */
import type { DeployEvent, DeployOutcome, DeployPlan } from './deploy';
import { EMOJI, paint, type Style } from './style';

const short = (commit: string) => commit.slice(0, 12);

/** A command as you'd type it in a shell: arguments with spaces or quotes in single quotes. */
export const commandText = (command: readonly string[]): string =>
  command
    .map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`))
    .join(' ');

/** "850 ms", "12 s", "1 min 23 s", "1 h 2 min". */
export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};

const what = (p: DeployPlan) => {
  const product = p.name === p.product ? p.name : `${p.name} (${p.product})`;
  return p.version ? `${product} ${p.version}` : product;
};

interface Row {
  readonly mark: string;
  readonly label: string;
  readonly value: string;
  readonly style?: Style;
}

/** Marks, labels and values in aligned columns, indented under a heading. */
const table = (rows: readonly Row[], color: boolean) => {
  const width = Math.max(0, ...rows.map((r) => r.label.length));
  return rows.map((r) => {
    const label = paint(r.label.padEnd(width), r.style, color);
    const value = r.style === 'dim' ? paint(r.value, 'dim', color) : r.value;
    return `  ${r.mark} ${label}  ${value}`;
  });
};

/** Before the command: what is deployed where, from which commit, and each check with its result. */
export const renderPlan = (plan: DeployPlan, color: boolean): string => {
  const mode = [plan.dryRun ? 'dry run' : '', plan.recordOnly ? 'record only' : '']
    .filter((m) => m !== '')
    .join(', ');
  const heading = `${EMOJI.deploy} ${paint('charlotte deploy', 'bold', color)}${mode ? ` (${mode})` : ''}  ${paint(what(plan), 'bold', color)} → ${plan.environment}, target ${plan.target}`;
  const commit: Row = {
    mark: EMOJI.commit,
    label: 'commit',
    value: `${paint(short(plan.commit), 'cyan', color)} ${plan.branch ? `on ${plan.branch}` : 'detached'}${plan.tag ? `, ${plan.tag}` : ''}`,
  };
  const checks: Row[] =
    plan.checks.length === 0
      ? [
          {
            mark: EMOJI.skipped,
            label: 'checks',
            value: `none: ${plan.environment} deploys any commit`,
            style: 'dim',
          },
        ]
      : plan.checks.map((c) => ({
          mark: c.ok ? EMOJI.passed : EMOJI.failed,
          label: c.name,
          value: c.detail,
          style: c.ok ? 'green' : 'red',
        }));
  const would: Row[] =
    plan.dryRun && plan.checks.every((c) => c.ok)
      ? [
          plan.recordOnly
            ? {
                mark: EMOJI.skipped,
                label: 'skips',
                value: commandText(plan.command),
                style: 'dim',
              }
            : plan.runsOnDryRun
              ? {
                  mark: EMOJI.start,
                  label: 'runs',
                  value: `CHARLOTTE_DRY_RUN=1 ${commandText(plan.command)}`,
                }
              : { mark: EMOJI.start, label: 'would run', value: commandText(plan.command) },
          ...(plan.ref
            ? [{ mark: EMOJI.ref, label: 'would move', value: `${plan.ref}  ${movement(plan)}` }]
            : []),
          ...(plan.recordPath
            ? [
                {
                  mark: EMOJI.record,
                  label: 'would record',
                  value: `${plan.recordPath} on ${plan.recordBranch ?? 'main'}`,
                },
              ]
            : []),
        ]
      : plan.recordOnly && plan.checks.every((c) => c.ok)
        ? [
            {
              mark: EMOJI.skipped,
              label: 'skips',
              value: `${commandText(plan.command)}: record only`,
              style: 'dim',
            },
          ]
        : [];
  return [heading, ...table([commit, ...checks, ...would], color)].join('\n');
};

const movement = (p: DeployPlan) =>
  p.previous === p.commit
    ? `already at ${short(p.commit)}`
    : `${p.previous === undefined ? '?' : p.previous === null ? '(none)' : short(p.previous)} → ${short(p.commit)}`;

const RULE = '━━';

/** The markers either side of the deploy command's own output. */
export const renderEvent = (
  event: Exclude<DeployEvent, { readonly _tag: 'Planned' }>,
  color: boolean,
): string => {
  if (event._tag === 'Started')
    return `\n${paint(`${RULE} ${EMOJI.start} ${commandText(event.command)}`, 'cyan', color)}`;
  const took = formatDuration(event.durationMs);
  return event.failure === undefined
    ? `${paint(`${RULE} ${EMOJI.end} done in ${took}`, 'green', color)}\n`
    : `${paint(`${RULE} ${EMOJI.end} failed after ${took}`, 'red', color)}\n`;
};

/** Links for what was recorded, made by the caller (they need the forge). */
export interface DeployLinks {
  /** The deployed commit's page. */
  readonly commit?: string | undefined;
  /** The page of the commit that recorded a deploy in the record file. */
  readonly record?: string | undefined;
}

/** After a deploy that ran: what it recorded, with links. */
export const renderOutcome = (options: {
  readonly outcome: DeployOutcome;
  readonly links: DeployLinks;
  readonly color: boolean;
}): string => {
  const { outcome: o, links, color } = options;
  if (o.dryRun)
    return `${EMOJI.skipped} ${paint(
      o.runsOnDryRun
        ? 'dry run: the command ran with CHARLOTTE_DRY_RUN=1; nothing was recorded'
        : 'dry run: nothing was run or recorded',
      'dim',
      color,
    )}`;
  const kept = (): string => {
    if (o.ref)
      return o.recorded === 'written'
        ? `${o.ref} → ${short(o.commit)} written to ${o.recordOut}, for the next job to push`
        : `${o.previous === o.commit ? '' : 'moved '}${o.ref}  ${movement(o)}`;
    const where = `${o.recordPath} on ${o.recordBranch ?? 'main'}`;
    return o.recorded === 'written'
      ? `record for ${where} written to ${o.recordOut}, for the next job to push`
      : `recorded in ${where}${o.recordCommit ? ` (${short(o.recordCommit)})` : ''}`;
  };
  const link = (label: string, url: string | undefined) =>
    url ? [`  ${EMOJI.link} ${paint(`${label} ${url}`, 'dim', color)}`] : [];
  return [
    `${EMOJI.passed} ${paint(o.recordOnly ? 'charlotte recorded' : 'charlotte deployed', 'green', color)}  ${paint(what(o), 'bold', color)} → ${o.environment}`,
    `  ${o.ref ? EMOJI.ref : EMOJI.record} ${kept()}`,
    ...link('commit', links.commit),
    ...link('record', links.record),
    ...link('run', o.record?.run),
  ].join('\n');
};

/** The last line when charlotte stopped: nothing was recorded, and why. */
export const renderStopped = (options: {
  readonly why: 'refused' | 'failed';
  /** Shown under it: the reasons when the checks weren't, or the command's failure. */
  readonly details: readonly string[];
  readonly color: boolean;
}): string =>
  [
    options.why === 'refused'
      ? `${EMOJI.refused} ${paint('charlotte refused: nothing was run or recorded', 'red', options.color)}`
      : `${EMOJI.broke} ${paint('charlotte deploy failed: nothing was recorded', 'red', options.color)}`,
    ...options.details.map((d) => `  ${d}`),
  ].join('\n');
