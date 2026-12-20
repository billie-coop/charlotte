/**
 * `charlotte deploy`: check, run the target's deploy command, wait, record.
 *
 * The environment's settings say what's checked and where the deploy is kept.
 * `record: "file"` reads the records from the newest main (not from the
 * checked-out tag, whose copy is stale), and writes this product's record back
 * there: in CI as a file a later job pushes, locally by committing and pushing
 * it here. `record: "ref"` moves `refs/deploys/<environment>/<product>/<target>`
 * to the deployed commit, the same two ways.
 */
import { Clock, Effect, Schema } from "effect";
import {
	type CharlotteConfig,
	deployRecordPath,
	deployRef,
	nameOf,
	type Product,
	requiresPath,
	stepOf,
	tagPrefixOf,
} from "../config";
import {
	type DeployCheck,
	deployDecision,
	DeployFile,
	type DeployRecord,
	type Dependent,
	environmentList,
	formatDeployFile,
	type RequirementFacts,
	resolveTarget,
	settingsFor,
	withRecord,
} from "../core/deploy";
import { RequiresFile } from "../core/requires";
import { parseVersion } from "../core/semver";
import { ConfigError, DeployRefused, FileError, RepoError } from "../errors";
import { jsonIndentOf } from "../formats/formats";
import { Deployer } from "../ports/Deployer";
import { Repo } from "../ports/Repo";
import { loadConfig, productOf, writeFile } from "./workspace";

/** What `--record-out` writes, for a job that holds the write token and installs nothing. */
export const PendingRecord = Schema.Struct({
	path: Schema.String,
	/** The file's blob id on main when the deploy started; `null` when it didn't exist. */
	before: Schema.NullOr(Schema.String),
	contents: Schema.String,
	message: Schema.String,
});
export type PendingRecord = typeof PendingRecord.Type;

/** What `--record-out` writes for a deploy recorded by a ref: the ref to move and where to. */
export const PendingRef = Schema.Struct({
	ref: Schema.String,
	commit: Schema.String,
});
export type PendingRef = typeof PendingRef.Type;

export interface DeployContext {
	readonly inCi: boolean;
	/** The CI actor; the local git user when left out. */
	readonly actor?: string | undefined;
	readonly runUrl?: string | undefined;
}

/** What a deploy is about to do, once its checks have passed or failed. */
export interface DeployPlan {
	readonly product: string;
	readonly name: string;
	readonly target: string;
	readonly environment: string;
	readonly commit: string;
	/** The branch checked out; `undefined` when HEAD is detached. */
	readonly branch: string | undefined;
	readonly command: readonly string[];
	readonly dryRun: boolean;
	/** The command is skipped and the deploy only recorded (`--record-only`). */
	readonly recordOnly?: boolean;
	/** A dry run of a step with `"dryRun": "command"`: the command runs with `CHARLOTTE_DRY_RUN=1`. */
	readonly runsOnDryRun?: boolean;
	/** Every rule checked, in order; none for a deploy of any commit with nothing to check. */
	readonly checks: readonly DeployCheck[];
	/** A deploy of a release tag. */
	readonly tag?: string;
	readonly version?: string;
	/** `record: "file"`: where the record goes. */
	readonly recordPath?: string;
	readonly recordBranch?: string;
	readonly record?: DeployRecord;
	/** `record: "ref"`: the ref that will point at `commit`, and where it points now (`null`: nowhere, left out: unknown). */
	readonly ref?: string;
	readonly previous?: string | null;
}

export interface DeployOutcome extends DeployPlan {
	/** How the record or ref was kept: pushed, or written to `recordOut` for a later job. */
	readonly recorded?: "pushed" | "written";
	readonly recordOut?: string;
	/** `record: "file"`, pushed: the commit on the branch that holds the record. */
	readonly recordCommit?: string;
	readonly durationMs?: number;
}

/** What `deploy` tells its caller as it goes, so the deploy command's own output sits between them. */
export type DeployEvent =
	| { readonly _tag: "Planned"; readonly plan: DeployPlan }
	| { readonly _tag: "Started"; readonly command: readonly string[] }
	| {
			readonly _tag: "Finished";
			readonly command: readonly string[];
			readonly durationMs: number;
			/** Why the command failed; left out when it succeeded. */
			readonly failure?: string;
	  };

const decodeDeployFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(DeployFile),
);

const readDeployFile = Effect.fnUntraced(function* (
	commit: string,
	id: string,
) {
	const path = deployRecordPath(id);
	const found = yield* (yield* Repo).fileAt({ commit, path });
	if (!found) return { blob: null, file: undefined, text: undefined };
	const file = yield* decodeDeployFile(found.text).pipe(
		Effect.mapError((e) => new FileError({ path, message: e.message })),
	);
	return { blob: found.blob, file, text: found.text };
});

const decodeRequiresFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(RequiresFile),
);

/** `.charlotte/requires/<product>.json` at a commit; `undefined` when there's none. */
export const readRequiresFile = Effect.fnUntraced(function* (
	commit: string,
	id: string,
) {
	const path = requiresPath(id);
	const found = yield* (yield* Repo).fileAt({ commit, path });
	if (!found) return undefined;
	return yield* decodeRequiresFile(found.text).pipe(
		Effect.mapError((e) => new FileError({ path, message: e.message })),
	);
});

/**
 * What's live in an environment and needs this product's target, for a
 * rollback: every product's recorded requirements on it, and every config
 * `dependsOn` on it with a version (`atLeast`, `match`), each with what's live
 * there where it waits.
 */
const dependentsOf = Effect.fnUntraced(function* (options: {
	readonly config: CharlotteConfig;
	readonly main: string;
	readonly environment: string;
	readonly product: string;
	readonly target: string;
}) {
	const out: Dependent[] = [];
	for (const [id, product] of Object.entries(options.config.products)) {
		const records = (yield* readDeployFile(options.main, id)).file;
		const requires = yield* readRequiresFile(options.main, id);
		for (const requirement of requires?.requires ?? []) {
			const { needs } = requirement;
			if (needs.product !== options.product || needs.target !== options.target)
				continue;
			const waiting =
				requirement.target === undefined
					? Object.keys(product.deploy ?? {})
					: [requirement.target];
			out.push({
				_tag: "Requirement",
				product: id,
				requirement,
				live: waiting.flatMap((target) => {
					const record = records?.targets[target]?.[options.environment];
					return record ? [{ target, record }] : [];
				}),
			});
		}
		for (const [name, target] of Object.entries(product.deploy ?? {})) {
			for (const dependency of target.dependsOn ?? []) {
				if (dependency.atLeast === undefined && dependency.match === undefined)
					continue;
				const depId = dependency.product ?? id;
				if (depId !== options.product) continue;
				const other = options.config.products[depId];
				if (!other) continue;
				const resolved = resolveTarget({
					id: depId,
					product: other,
					target: dependency.target,
				});
				if ("refused" in resolved || resolved.name !== options.target) continue;
				out.push({
					_tag: "DependsOn",
					product: id,
					target: name,
					dependency,
					live: records?.targets[name]?.[options.environment],
				});
			}
		}
	}
	return out;
});

/**
 * The indent a record is written with, so it passes the repo's formatter: the
 * record's own, else the product's first JSON version file's (tabs under
 * Biome's defaults), else two spaces.
 */
const recordIndent = Effect.fnUntraced(function* (
	commit: string,
	recordText: string | undefined,
	product: Product,
) {
	const own = recordText === undefined ? undefined : jsonIndentOf(recordText);
	if (own !== undefined) return own;
	const json = product.versionFiles.find(
		(f) => f.format === "json" || f.format === "expo-app",
	);
	if (json) {
		const found = yield* (yield* Repo).fileAt({ commit, path: json.file });
		const indent = found ? jsonIndentOf(found.text) : undefined;
		if (indent !== undefined) return indent;
	}
	return "  ";
});

/** How many times a local record is retried when main moves under it. */
const PUSH_ATTEMPTS = 5;

export const deploy = Effect.fn("Charlotte.deploy")(function* (options: {
	readonly product: string;
	readonly environment: string;
	readonly target?: string | undefined;
	readonly rollback: boolean;
	readonly dryRun: boolean;
	/** Check and record what's already live, without running the command (`recordOnly` environments). */
	readonly recordOnly?: boolean | undefined;
	/** Added to the end of the deploy command. */
	readonly extraArgs?: readonly string[] | undefined;
	readonly remote: string;
	readonly branch: string;
	/** Write the record, or the ref to move, here instead of pushing it (CI). */
	readonly recordOut?: string | undefined;
	/** Trust the checkout's copy of the remote branch and its tags (a CI checkout with full history). */
	readonly noFetch?: boolean | undefined;
	readonly context: DeployContext;
	readonly onEvent?: ((event: DeployEvent) => Effect.Effect<void>) | undefined;
}) {
	const repo = yield* Repo;
	const done = (outcome: DeployOutcome): DeployOutcome => outcome;
	const tell = (event: DeployEvent) => options.onEvent?.(event) ?? Effect.void;
	/** Runs the deploy command between a Started and a Finished event; returns how long it took. */
	const runCommand = Effect.fnUntraced(function* (
		command: readonly string[],
		env: Record<string, string>,
	) {
		yield* tell({ _tag: "Started", command });
		const started = yield* Clock.currentTimeMillis;
		const elapsed = Effect.map(Clock.currentTimeMillis, (now) => now - started);
		yield* (yield* Deployer)
			.run({ product: options.product, command, env })
			.pipe(
				Effect.tapError((e) =>
					Effect.flatMap(elapsed, (durationMs) =>
						tell({ _tag: "Finished", command, durationMs, failure: e.message }),
					),
				),
			);
		const durationMs = yield* elapsed;
		yield* tell({ _tag: "Finished", command, durationMs });
		return durationMs;
	});
	const config = yield* loadConfig();
	const environment = config.environments?.[options.environment];
	if (!environment)
		return yield* new ConfigError({
			message: `"${options.environment}" is not an environment: ${environmentList(config)}`,
		});
	const product = yield* productOf(config, options.product);
	const resolved = resolveTarget({
		id: options.product,
		product,
		target: options.target,
	});
	if ("refused" in resolved)
		return yield* new DeployRefused({ reasons: [resolved.refused] });
	const step = stepOf(resolved.target, options.environment);
	if (!step)
		return yield* new DeployRefused({
			reasons: [
				`${options.product} ${resolved.name} has no ${options.environment} deploy`,
			],
		});
	const settings = settingsFor(environment, step);
	if (options.recordOnly && !settings.recordOnly)
		return yield* new DeployRefused({
			reasons: [
				`${options.environment} doesn't allow --record-only (its recordOnly is off)`,
			],
		});
	if (options.rollback && settings.deploys === "any-commit")
		return yield* new DeployRefused({
			reasons: [
				`--rollback is for a deploy of a release; ${options.environment} deploys any commit`,
			],
		});
	const commit = yield* repo.head;
	const branch = yield* repo.currentBranch;
	const withExtra = (command: readonly string[]) => [
		...command,
		...(options.extraArgs ?? []),
	];

	const byFile = settings.record === "file";
	const dependsOn = settings.checkDependencies
		? (resolved.target.dependsOn ?? [])
		: [];
	// A deploy of any commit kept by a ref with nothing to check needs nothing from the remote.
	const main =
		settings.deploys !== "any-commit" || byFile || dependsOn.length > 0
			? yield* repo.fetchBranch({
					remote: options.remote,
					branch: options.branch,
					skipFetch: options.noFetch ?? false,
				})
			: undefined;
	const noFile = { blob: null, file: undefined, text: undefined };
	const own =
		main === undefined ? noFile : yield* readDeployFile(main, options.product);
	const dependencies: (DeployRecord | undefined)[] = [];
	for (const dep of dependsOn) {
		const depId = dep.product ?? options.product;
		const other = yield* productOf(config, depId);
		const depTarget = resolveTarget({
			id: depId,
			product: other,
			target: dep.target,
		});
		const { file } =
			depId === options.product || main === undefined
				? own
				: yield* readDeployFile(main, depId);
		dependencies.push(
			"name" in depTarget
				? file?.targets[depTarget.name]?.[options.environment]
				: undefined,
		);
	}
	// The deploy order this product's releases asked for, each with what's live in this environment where it waits.
	const ordered =
		settings.checkDependencies && settings.deploys !== "any-commit"
			? main
			: undefined;
	const requirements: RequirementFacts[] = [];
	if (ordered !== undefined)
		for (const requirement of (yield* readRequiresFile(
			ordered,
			options.product,
		))?.requires ?? []) {
			const { needs } = requirement;
			const { file } =
				needs.product === options.product
					? own
					: yield* readDeployFile(ordered, needs.product);
			requirements.push({
				requirement,
				live: file?.targets[needs.target]?.[options.environment],
			});
		}
	const dependents =
		ordered !== undefined && options.rollback
			? yield* dependentsOf({
					config,
					main: ordered,
					environment: options.environment,
					product: options.product,
					target: resolved.name,
				})
			: undefined;
	const tagPrefix = tagPrefixOf(options.product, product);
	const decision = deployDecision({
		id: options.product,
		environment: options.environment,
		settings,
		tagPrefix,
		dependsOn,
		targetName: resolved.name,
		requirements,
		...(dependents ? { dependents } : {}),
		head: commit,
		mainHead: main,
		tagsAtHead: settings.deploys === "release" ? yield* repo.tagsAtHead : [],
		productTags:
			settings.deploys === "release"
				? yield* repo.tagsWithPrefix(tagPrefix)
				: [],
		inCi: options.context.inCi,
		rollback: options.rollback,
		recordOnly: options.recordOnly ?? false,
		dependencies,
	});

	const ref = deployRef(options.environment, options.product, resolved.name);
	// Only to say where the ref moves from, so not knowing is no reason to stop.
	const previous = byFile
		? undefined
		: yield* repo.remoteRef({ remote: options.remote, ref }).pipe(
				Effect.map((found) => found ?? null),
				Effect.orElseSucceed(() => undefined),
			);
	const path = deployRecordPath(options.product);
	const checked = {
		product: options.product,
		name: nameOf(options.product, product),
		target: resolved.name,
		environment: options.environment,
		commit,
		branch,
		dryRun: options.dryRun,
		command: withExtra(step.command),
		checks: decision.checks,
		...(byFile
			? { recordPath: path, recordBranch: options.branch }
			: { ref, ...(previous === undefined ? {} : { previous }) }),
		...(options.recordOnly ? { recordOnly: true } : {}),
	} satisfies DeployPlan;
	if (decision._tag === "Refused") {
		yield* tell({ _tag: "Planned", plan: checked });
		return yield* new DeployRefused({ reasons: decision.reasons });
	}

	const record: DeployRecord | undefined = byFile
		? {
				...(decision.version
					? { version: decision.version, tag: decision.tag }
					: {}),
				commit,
				deployedAt: new Date().toISOString(),
				by: options.context.actor ?? (yield* repo.userName),
				...(options.context.runUrl ? { run: options.context.runUrl } : {}),
				rollback: options.rollback,
				...(options.recordOnly ? { recordOnly: true as const } : {}),
			}
		: undefined;
	const plan = {
		...checked,
		...(decision.tag && decision.version
			? { tag: decision.tag, version: decision.version }
			: {}),
		...(record ? { record } : {}),
		...(options.dryRun && step.dryRun === "command" && !options.recordOnly
			? { runsOnDryRun: true }
			: {}),
	} satisfies DeployPlan;
	yield* tell({ _tag: "Planned", plan });
	const env = {
		CHARLOTTE_PRODUCT: options.product,
		CHARLOTTE_TARGET: resolved.name,
		CHARLOTTE_ENVIRONMENT: options.environment,
		CHARLOTTE_COMMIT: commit,
		// Empty on a real deploy, so a value inherited from the caller can't turn it into a dry run that gets recorded.
		CHARLOTTE_DRY_RUN: options.dryRun ? "1" : "",
		...(decision.tag && decision.version
			? {
					CHARLOTTE_TAG: decision.tag,
					CHARLOTTE_VERSION: decision.version,
					CHARLOTTE_PRERELEASE:
						parseVersion(decision.version)?.prerelease.join(".") ?? "",
				}
			: {}),
		...(settings.deploys === "any-commit"
			? {}
			: { CHARLOTTE_ROLLBACK: String(options.rollback) }),
	};
	// A dry run: the command runs only when the step says it honours CHARLOTTE_DRY_RUN; nothing is recorded.
	if (options.dryRun) {
		if (!plan.runsOnDryRun) return done(plan);
		const durationMs = yield* runCommand(plan.command, env);
		return done({ ...plan, durationMs });
	}

	const durationMs = options.recordOnly
		? undefined
		: yield* runCommand(plan.command, env);
	const outcome = {
		...plan,
		...(durationMs === undefined ? {} : { durationMs }),
	} satisfies DeployOutcome;

	if (record === undefined) {
		if (options.recordOut !== undefined) {
			const pending: PendingRef = { ref, commit };
			yield* writeFile(
				options.recordOut,
				`${JSON.stringify(pending, null, 2)}\n`,
			);
			return done({
				...outcome,
				recorded: "written" as const,
				recordOut: options.recordOut,
			});
		}
		yield* repo.pushRef({ remote: options.remote, ref, commit }).pipe(
			Effect.mapError(
				(e) =>
					new RepoError({
						message: `Deployed, but ${ref} was not moved: ${e.message}`,
					}),
			),
		);
		return done({ ...outcome, recorded: "pushed" as const });
	}

	// `record: "file"` always fetched main above.
	const base = main ?? commit;
	const contents = formatDeployFile(
		withRecord({
			file: own.file,
			product: options.product,
			target: resolved.name,
			environment: options.environment,
			record,
		}),
		yield* recordIndent(base, own.text, product),
	);
	const message = `deploy: ${options.product} ${decision.version ?? commit.slice(0, 12)} to ${options.environment} (${resolved.name}${options.rollback ? ", rollback" : ""}${options.recordOnly ? ", record only" : ""})`;

	if (options.recordOut !== undefined) {
		const pending: PendingRecord = {
			path,
			before: own.blob,
			contents,
			message,
		};
		yield* writeFile(
			options.recordOut,
			`${JSON.stringify(pending, null, 2)}\n`,
		);
		return done({
			...outcome,
			recorded: "written" as const,
			recordOut: options.recordOut,
		});
	}

	let parent = base;
	for (let attempt = 1; ; attempt++) {
		const next = yield* repo.commitFile({ parent, path, contents, message });
		if (
			(yield* repo.pushCommit({
				remote: options.remote,
				branch: options.branch,
				commit: next,
			})) === "pushed"
		)
			return done({
				...outcome,
				recorded: "pushed" as const,
				recordCommit: next,
			});
		parent = yield* repo.fetchBranch({
			remote: options.remote,
			branch: options.branch,
		});
		const now = yield* repo.fileAt({ commit: parent, path });
		const notRecorded = `Deployed, but not recorded. Add this as ${path} on ${options.branch}:\n${contents}`;
		if ((now?.blob ?? null) !== own.blob)
			return yield* new RepoError({
				message: `${path} changed on ${options.branch} since this deploy started, so it was left alone. ${notRecorded}`,
			});
		if (attempt >= PUSH_ATTEMPTS)
			return yield* new RepoError({
				message: `${options.branch} kept moving; gave up after ${attempt} tries. ${notRecorded}`,
			});
	}
});
