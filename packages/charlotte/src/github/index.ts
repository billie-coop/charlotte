/**
 * `@billie-coop/charlotte/github`: charlotte's GitHub adapters, loaded only when
 * a config names `github` (`"forge": { "adapter": "github" }`).
 */
import type { CiContext, ForgeAdapter } from '../ports/Adapter';
import { githubForgeLayer } from './forge';

export { githubForgeLayer, githubRepoUrl } from './forge';

/** A GitHub Actions run: its actor and its page. */
export const githubCiContext = (env: Readonly<Record<string, string | undefined>>): CiContext => ({
  actor: env.GITHUB_ACTOR,
  runUrl:
    env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : undefined,
});

export const forge: ForgeAdapter = {
  layer: ({ remote }) => githubForgeLayer({ remote }),
  ciContext: githubCiContext,
};
