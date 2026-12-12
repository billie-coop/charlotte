/**
 * `@billie-coop/charlotte/github`: building blocks for GitHub, for a script
 * to import, and the `charlotte-github` command that runs them. Each returns a
 * promise and rejects with an `Error` that says what's wrong.
 */
import { runBlock } from '../kit/kit';
import * as blocks from './blocks';

export type { GithubSettings } from './blocks';

/** From `GITHUB_TOKEN` (or `GH_TOKEN`), `GITHUB_REPOSITORY` and `GITHUB_API_URL`. */
export const githubSettings = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  runBlock(blocks.githubSettings(env));

/** Creates a GitHub release at an existing tag; resolves with its page. */
export const createRelease = (options: Parameters<typeof blocks.createRelease>[0]) =>
  runBlock(blocks.createRelease(options));
