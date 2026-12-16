/**
 * `@billie-coop/charlotte/github`: building blocks for GitHub, for a script
 * to import, and the `charlotte-github` command that runs them. Each returns a
 * promise and rejects with an `Error` that says what's wrong.
 */
import { runBlock } from "../kit/kit";
import * as blocks from "./blocks";

export type { GithubSettings } from "./blocks";

/** From `GITHUB_TOKEN` (or `GH_TOKEN`), `GITHUB_REPOSITORY` and `GITHUB_API_URL`. */
export const githubSettings = (
	env: Readonly<Record<string, string | undefined>> = process.env,
) => runBlock(blocks.githubSettings(env));

/** Creates a GitHub release at an existing tag; resolves with its page. */
export const createRelease = (
	options: Parameters<typeof blocks.createRelease>[0],
) => runBlock(blocks.createRelease(options));

/** A dry run of `createRelease`: checks the token, the repository and that the tag has no release yet; creates nothing. */
export const checkRelease = (
	options: Parameters<typeof blocks.checkRelease>[0],
) => runBlock(blocks.checkRelease(options));

export type { DispatchOptions, RunWorkflowOptions } from "./blocks";

/** The repository's default branch. */
export const defaultBranch = (settings: blocks.GithubSettings) =>
	runBlock(blocks.defaultBranch(settings));

/** Rejects unless the workflow exists and is enabled; resolves with its name. */
export const checkWorkflow = (
	settings: blocks.GithubSettings,
	workflow: string,
) => runBlock(blocks.checkWorkflow(settings, workflow));

/** Starts the workflow; resolves with the run it started, `{ runId, url }`. */
export const dispatchWorkflow = (
	settings: blocks.GithubSettings,
	options: blocks.DispatchOptions,
) => runBlock(blocks.dispatchWorkflow(settings, options));

/** Waits for the run to finish; rejects unless it succeeds. */
export const waitForRun = (
	settings: blocks.GithubSettings,
	options: Parameters<typeof blocks.waitForRun>[1],
) => runBlock(blocks.waitForRun(settings, options));

/** Checks, dispatches and follows a workflow, as `charlotte-github run-workflow` does; a dry run only checks. */
export const runWorkflow = (options: blocks.RunWorkflowOptions) =>
	runBlock(blocks.runWorkflow(options));
