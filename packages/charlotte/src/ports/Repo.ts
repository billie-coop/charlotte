import { Context, type Effect } from 'effect';
import type { RepoError } from '../errors';

/** The version-control port. Paths are relative to the repository root, with forward slashes. */
export class Repo extends Context.Service<
  Repo,
  {
    /** Absolute path of the repository root. */
    readonly root: Effect.Effect<string, RepoError>;
    /** Files changed between the merge base of `base` and HEAD, and HEAD. */
    readonly changedSince: (base: string) => Effect.Effect<readonly string[], RepoError>;
    /** The commit `changedSince(base)` compares HEAD with. */
    readonly mergeBase: (base: string) => Effect.Effect<string, RepoError>;
    /** Files that differ from HEAD in the working tree, untracked ones included. */
    readonly uncommitted: Effect.Effect<readonly string[], RepoError>;
    readonly tagExists: (tag: string) => Effect.Effect<boolean, RepoError>;
    /** Commits exactly these paths (additions, edits and deletions). */
    readonly commit: (options: {
      readonly paths: readonly string[];
      readonly message: string;
    }) => Effect.Effect<void, RepoError>;
    /** An annotated tag on HEAD. */
    readonly tag: (options: {
      readonly name: string;
      readonly message: string;
    }) => Effect.Effect<void, RepoError>;
    /** Pushes HEAD to a branch and the tag together: both land or neither does. */
    readonly push: (options: {
      readonly remote: string;
      readonly branch: string;
      readonly tag: string;
    }) => Effect.Effect<void, RepoError>;
    /** The commit HEAD is at. */
    readonly head: Effect.Effect<string, RepoError>;
    /** The branch checked out; `undefined` when HEAD is detached. */
    readonly currentBranch: Effect.Effect<string | undefined, RepoError>;
    /** Who is running this, for records: the local git user's name. */
    readonly userName: Effect.Effect<string, RepoError>;
    /** Tags pointing at HEAD. */
    readonly tagsAtHead: Effect.Effect<readonly string[], RepoError>;
    /** Every local tag starting with `prefix`. */
    readonly tagsWithPrefix: (prefix: string) => Effect.Effect<readonly string[], RepoError>;
    /**
     * Fetches a branch and every tag; returns the commit the branch is at on the
     * remote. `skipFetch` reads the local copy of the remote branch instead.
     */
    readonly fetchBranch: (options: {
      readonly remote: string;
      readonly branch: string;
      readonly skipFetch?: boolean;
    }) => Effect.Effect<string, RepoError>;
    /** A file as it is at a commit, with its blob id; `undefined` when it isn't there. */
    readonly fileAt: (options: {
      readonly commit: string;
      readonly path: string;
    }) => Effect.Effect<{ readonly blob: string; readonly text: string } | undefined, RepoError>;
    /**
     * A new commit on `parent` that changes only `path`, made without touching
     * the working tree or the index. Returns its id.
     */
    readonly commitFile: (options: {
      readonly parent: string;
      readonly path: string;
      readonly contents: string;
      readonly message: string;
    }) => Effect.Effect<string, RepoError>;
    /** Pushes a commit to a branch as a fast-forward: `rejected` when the branch moved. */
    readonly pushCommit: (options: {
      readonly remote: string;
      readonly branch: string;
      readonly commit: string;
    }) => Effect.Effect<'pushed' | 'rejected', RepoError>;
    /** The commit a ref points at on the remote, asked over the network; `undefined` when it has none. */
    readonly remoteRef: (options: {
      readonly remote: string;
      readonly ref: string;
    }) => Effect.Effect<string | undefined, RepoError>;
    /** Points a ref on the remote at a commit, whatever it pointed at before. */
    readonly pushRef: (options: {
      readonly remote: string;
      readonly ref: string;
      readonly commit: string;
    }) => Effect.Effect<void, RepoError>;
    /**
     * Fetches the remote's `refs/deploys/*` and a branch, by explicit refspec;
     * returns the commit the branch is at on the remote.
     */
    readonly fetchDeployRefs: (options: {
      readonly remote: string;
      readonly branch: string;
    }) => Effect.Effect<string, RepoError>;
    /** When `fetchDeployRefs` last ran here; `undefined` when it never has. */
    readonly lastFetched: Effect.Effect<Date | undefined, RepoError>;
    /** Local refs under `prefix` (e.g. `refs/deploys/staging/`), by the rest of their name, and their commits. */
    readonly refsUnder: (prefix: string) => Effect.Effect<ReadonlyMap<string, string>, RepoError>;
    /** The URL `remote` fetches from; `undefined` when there's no such remote. */
    readonly remoteUrl: (remote: string) => Effect.Effect<string | undefined, RepoError>;
    /** Each file under `dir` that `ref`'s history added, with the newest commit that added it; the file added last comes first. */
    readonly addedIn: (options: {
      readonly ref: string;
      readonly dir: string;
    }) => Effect.Effect<ReadonlyMap<string, string>, RepoError>;
    /** How many commits `base` has that `commit` lacks, and the remote's branches that contain `commit`. */
    readonly compare: (options: {
      readonly commit: string;
      readonly base: string;
      readonly remote: string;
    }) => Effect.Effect<
      { readonly behind: number; readonly branches: readonly string[] },
      RepoError
    >;
  }
>()('@billie-coop/charlotte/Repo') {}
