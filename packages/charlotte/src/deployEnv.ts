/**
 * What `charlotte deploy` tells the command it runs, read back from the
 * `CHARLOTTE_*` variables: for a deploy script in JavaScript or TypeScript.
 */
export interface DeployEnv {
  readonly product: string | undefined;
  readonly target: string | undefined;
  readonly environment: string | undefined;
  readonly commit: string | undefined;
  /** Production at a release: its tag and version. */
  readonly tag: string | undefined;
  readonly version: string | undefined;
  /** The version's pre-release part (`rc.2`); empty for a full release. */
  readonly prerelease: string;
  readonly rollback: boolean;
  /** `CHARLOTTE_DRY_RUN=1`: do everything short of deploying. */
  readonly dryRun: boolean;
}

const set = (value: string | undefined) =>
  value === undefined || value === '' ? undefined : value;

export const deployEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): DeployEnv => ({
  product: set(env.CHARLOTTE_PRODUCT),
  target: set(env.CHARLOTTE_TARGET),
  environment: set(env.CHARLOTTE_ENVIRONMENT),
  commit: set(env.CHARLOTTE_COMMIT),
  tag: set(env.CHARLOTTE_TAG),
  version: set(env.CHARLOTTE_VERSION),
  prerelease: env.CHARLOTTE_PRERELEASE ?? '',
  rollback: env.CHARLOTTE_ROLLBACK === '1' || env.CHARLOTTE_ROLLBACK === 'true',
  dryRun: env.CHARLOTTE_DRY_RUN === '1',
});
