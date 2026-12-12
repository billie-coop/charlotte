import { describe, expect, it } from 'vite-plus/test';
import type { DeployOutcome, DeployPlan } from '../../src/ops/deploy';
import {
  commandText,
  formatDuration,
  renderEvent,
  renderOutcome,
  renderPlan,
  renderStopped,
} from '../../src/ops/deployView';

const ESC = String.fromCharCode(27);
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const staging: DeployPlan = {
  product: 'viewer',
  name: 'Demo viewer',
  target: 'site',
  environment: 'staging',
  commit: A,
  branch: 'feature',
  command: ['yarn', 'deploy:staging'],
  dryRun: false,
  checks: [],
  ref: 'refs/deploys/staging/viewer',
  previous: B,
};

const production: DeployPlan = {
  product: 'site',
  name: 'site',
  target: 'site',
  environment: 'production',
  commit: A,
  branch: undefined,
  command: ['yarn', 'deploy:production'],
  dryRun: false,
  tag: 'site-v2.0.0',
  version: '2.0.0',
  recordPath: '.charlotte/deploys/site.json',
  recordBranch: 'main',
  checks: [
    { name: 'from', ok: true, detail: 'CI only; running in CI' },
    { name: 'release tag', ok: true, detail: 'site-v2.0.0 on this commit' },
    { name: 'db', ok: false, detail: 'needs db at 1.1.0 or newer in production; 1.0.0 is live' },
  ],
};

describe('renderPlan', () => {
  it('staging: product, target, commit and branch, and that nothing is checked', () => {
    expect(renderPlan(staging, false)).toBe(
      [
        '🚀 charlotte deploy  Demo viewer (viewer) → staging, target site',
        '  📌 commit  aaaaaaaaaaaa on feature',
        '  ⏭️ checks  none: staging deploys any commit',
      ].join('\n'),
    );
  });

  it('production: each check with its result, aligned', () => {
    expect(renderPlan(production, false)).toBe(
      [
        '🚀 charlotte deploy  site 2.0.0 → production, target site',
        '  📌 commit       aaaaaaaaaaaa detached, site-v2.0.0',
        '  ✅ from         CI only; running in CI',
        '  ✅ release tag  site-v2.0.0 on this commit',
        '  ❌ db           needs db at 1.1.0 or newer in production; 1.0.0 is live',
      ].join('\n'),
    );
  });

  it('a dry run says what it would run and move', () => {
    expect(renderPlan({ ...staging, dryRun: true, previous: null }, false)).toBe(
      [
        '🚀 charlotte deploy (dry run)  Demo viewer (viewer) → staging, target site',
        '  📌 commit      aaaaaaaaaaaa on feature',
        '  ⏭️ checks      none: staging deploys any commit',
        '  ▶️ would run   yarn deploy:staging',
        '  🏷️ would move  refs/deploys/staging/viewer  (none) → aaaaaaaaaaaa',
      ].join('\n'),
    );
  });

  it('a dry run says where it would record, and nothing it would do once refused', () => {
    const passing = { ...production, dryRun: true, checks: production.checks.slice(0, 2) };
    expect(renderPlan(passing, false)).toContain(
      'would record  .charlotte/deploys/site.json on main',
    );
    expect(renderPlan({ ...production, dryRun: true }, false)).not.toContain('would');
  });

  it('colours only when asked', () => {
    expect(renderPlan(production, false)).not.toContain(ESC);
    expect(renderPlan(production, true)).toContain(`❌ ${ESC}[31mdb`);
    expect(renderPlan(production, true)).toContain(`✅ ${ESC}[32mfrom`);
  });
});

describe('renderEvent', () => {
  it('marks where the command starts, with the command, and where it ends, with how long it took', () => {
    expect(renderEvent({ _tag: 'Started', command: ['yarn', 'deploy:staging'] }, false)).toBe(
      '\n━━ ▶️ yarn deploy:staging',
    );
    expect(renderEvent({ _tag: 'Finished', command: ['yarn'], durationMs: 83_000 }, false)).toBe(
      '━━ ⏹️ done in 1 min 23 s\n',
    );
    expect(
      renderEvent(
        { _tag: 'Finished', command: ['yarn'], durationMs: 12_000, failure: 'yarn exited 1' },
        false,
      ),
    ).toBe('━━ ⏹️ failed after 12 s\n');
  });
});

describe('renderOutcome', () => {
  it('staging: the ref moved from → to, with the commit’s link', () => {
    const outcome: DeployOutcome = { ...staging, recorded: 'pushed', durationMs: 5000 };
    expect(
      renderOutcome({ outcome, links: { commit: `https://forge/commit/${A}` }, color: false }),
    ).toBe(
      [
        '✅ charlotte deployed  Demo viewer (viewer) → staging',
        '  🏷️ moved refs/deploys/staging/viewer  bbbbbbbbbbbb → aaaaaaaaaaaa',
        `  🔗 commit https://forge/commit/${A}`,
      ].join('\n'),
    );
  });

  it('staging: says when the ref was already there', () => {
    const outcome: DeployOutcome = { ...staging, previous: A, recorded: 'pushed' };
    expect(renderOutcome({ outcome, links: {}, color: false })).toContain(
      '  🏷️ refs/deploys/staging/viewer  already at aaaaaaaaaaaa',
    );
  });

  it('staging in CI: the ref written for the next job', () => {
    const outcome: DeployOutcome = { ...staging, recorded: 'written', recordOut: '/tmp/ref.json' };
    expect(renderOutcome({ outcome, links: {}, color: false })).toContain(
      'refs/deploys/staging/viewer → aaaaaaaaaaaa written to /tmp/ref.json, for the next job to push',
    );
  });

  it('production: the record and the commit that holds it, with links and the run', () => {
    const outcome: DeployOutcome = {
      ...production,
      checks: [],
      record: {
        version: '2.0.0',
        tag: 'site-v2.0.0',
        commit: A,
        deployedAt: '2026-12-10T00:00:00.000Z',
        by: 'ci-bot',
        run: 'https://ci/run/1',
        rollback: false,
      },
      recorded: 'pushed',
      recordCommit: C,
      durationMs: 400,
    };
    expect(
      renderOutcome({
        outcome,
        links: { commit: 'https://forge/a', record: 'https://forge/c' },
        color: false,
      }),
    ).toBe(
      [
        '✅ charlotte deployed  site 2.0.0 → production',
        '  📝 recorded in .charlotte/deploys/site.json on main (cccccccccccc)',
        '  🔗 commit https://forge/a',
        '  🔗 record https://forge/c',
        '  🔗 run https://ci/run/1',
      ].join('\n'),
    );
  });

  it('record only: says what it skipped, and that it recorded rather than deployed', () => {
    const plan: DeployPlan = {
      ...production,
      recordOnly: true,
      checks: [{ name: 'from', ok: true, detail: 'record only: nothing runs' }],
    };
    expect(renderPlan(plan, false)).toBe(
      [
        '🚀 charlotte deploy (record only)  site 2.0.0 → production, target site',
        '  📌 commit  aaaaaaaaaaaa detached, site-v2.0.0',
        '  ✅ from    record only: nothing runs',
        '  ⏭️ skips   yarn deploy:production: record only',
      ].join('\n'),
    );
    expect(
      renderOutcome({
        outcome: { ...plan, recorded: 'pushed', recordCommit: C },
        links: {},
        color: false,
      }).split('\n')[0],
    ).toBe('✅ charlotte recorded  site 2.0.0 → production');
  });

  it('a dry run ran and recorded nothing', () => {
    expect(renderOutcome({ outcome: { ...staging, dryRun: true }, links: {}, color: false })).toBe(
      '⏭️ dry run: nothing was run or recorded',
    );
  });
});

describe('renderStopped', () => {
  it('says nothing was recorded, and why', () => {
    expect(renderStopped({ why: 'refused', details: [], color: false })).toBe(
      '🚫 charlotte refused: nothing was run or recorded',
    );
    expect(renderStopped({ why: 'failed', details: ['yarn deploy exited 1'], color: false })).toBe(
      '💥 charlotte deploy failed: nothing was recorded\n  yarn deploy exited 1',
    );
  });
});

describe('commandText', () => {
  it('quotes what a shell would split or expand', () => {
    expect(commandText(['node', '-e', "console.log('hi')", 'a.js', '--x=1'])).toBe(
      `node -e 'console.log('\\''hi'\\'')' a.js --x=1`,
    );
  });
});

describe('formatDuration', () => {
  it('reads at a glance', () => {
    expect([850, 12_400, 83_000, 3_720_000].map(formatDuration)).toEqual([
      '850 ms',
      '12 s',
      '1 min 23 s',
      '1 h 2 min',
    ]);
  });
});
