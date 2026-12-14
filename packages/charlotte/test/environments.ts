/**
 * The environments the tests deploy to: staging and production as charlotte
 * had them before environments came from the config, each behaviour written
 * out.
 */
export const environments = {
  staging: { deploys: 'any-commit', record: 'ref', from: 'anywhere' },
  production: {
    deploys: 'release',
    record: 'file',
    from: 'ci',
    rollback: 'redeploy',
    recordOnly: true,
    checkDependencies: true,
  },
} as const;
