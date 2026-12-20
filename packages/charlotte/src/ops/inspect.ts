/** `status`, `check` and `add`: what's pending, whether a branch is ready, and writing a change file. */
import { Effect, Option, Schema } from "effect";
import {
	type CharlotteConfig,
	CHANGES_DIR,
	DEPLOY_REFS,
	deployRecordPath,
	nameOf,
	type Product,
	requiresPath,
	stepOf,
	tagPrefixOf,
} from "../config";
import {
	type ChangeFile,
	type ChangeKind,
	type DeployAfter,
	formatChangeFile,
	parseChangeFile,
	slugFromNote,
} from "../core/changes";
import { DeployFile } from "../core/deploy";
import { checkDeployOrder } from "../core/order";
import { RequiresFile } from "../core/requires";
import { versionDrift } from "../core/drift";
import { matchesAny } from "../core/glob";
import { sameIgnoringKeys } from "../core/ignore";
import {
	type ConditionOutcome,
	checkBranch,
	decideRelease,
} from "../core/policy";
import type { Bump } from "../core/semver";
import { CheckFailed, ConfigError, FileError } from "../errors";
import { Repo } from "../ports/Repo";
import { evaluateConditions } from "./conditions";
import { readCurrentVersion } from "./version";
import {
	loadConfig,
	readChanges,
	readFileIfExists,
	writeFile,
} from "./workspace";

/** What would release next. */
export type NextRelease =
	| { readonly _tag: "Release"; readonly version: string; readonly bump: Bump }
	| { readonly _tag: "Refused"; readonly reason: string }
	| { readonly _tag: "Nothing" };

/** Where a deploy ref's commit sits against the main branch on the remote. */
export type RefStatus =
	| { readonly _tag: "NoDeploy" }
	| { readonly _tag: "NotCompared"; readonly commit: string }
	| {
			readonly _tag: "Compared";
			readonly commit: string;
			/** The main branch holds the commit. */
			readonly onMain: boolean;
			/** Every remote branch that holds it. */
			readonly branches: readonly string[];
			/** Commits on main since the commit's merge base. */
			readonly behind: number;
	  };

/** What one deploy target's ref in one environment (`record: "ref"`) points at. */
export interface TargetRef {
	readonly environment: string;
	readonly target: string;
	readonly status: RefStatus;
}

export interface ProductStatus {
	readonly id: string;
	readonly name: string;
	readonly labels: readonly string[];
	readonly group?: string;
	readonly current: string;
	readonly pending: number;
	/** From the change files and `minimumBump`; bump conditions are left to `version` and `check`. */
	readonly next: NextRelease;
	/** Each target's ref in each environment kept by a ref, by environment then target in config order; left out when there's none. */
	readonly refs?: readonly TargetRef[];
	/** The version file disagrees with the newest release tag (`versionDrift`). */
	readonly drift?: string;
}

const noDeploy: RefStatus = { _tag: "NoDeploy" };

export const refStatusOf = Effect.fnUntraced(function* (options: {
	readonly commit: string | undefined;
	readonly main: string;
	readonly remote: string;
	readonly branch: string;
}) {
	const { commit } = options;
	if (commit === undefined) return noDeploy;
	const compared = yield* (yield* Repo)
		.compare({ commit, base: options.main, remote: options.remote })
		.pipe(Effect.option);
	return Option.match(compared, {
		onNone: (): RefStatus => ({ _tag: "NotCompared", commit }),
		onSome: ({ behind, branches }): RefStatus => ({
			_tag: "Compared",
			commit,
			onMain: branches.includes(options.branch),
			branches,
			behind,
		}),
	});
});

/**
 * The product's deploy refs: each environment kept by a ref, then each target
 * with a step there, from the local copies of the refs (`refsUnder(DEPLOY_REFS)`).
 */
export const refsByTarget = Effect.fnUntraced(function* (options: {
	readonly config: CharlotteConfig;
	readonly id: string;
	readonly product: Product;
	readonly refs: ReadonlyMap<string, string>;
	readonly main: string;
	readonly remote: string;
	readonly branch: string;
}) {
	const out: TargetRef[] = [];
	for (const [environment, env] of Object.entries(
		options.config.environments ?? {},
	)) {
		if (env.record !== "ref") continue;
		for (const [target, deployTarget] of Object.entries(
			options.product.deploy ?? {},
		)) {
			if (!stepOf(deployTarget, environment)) continue;
			out.push({
				environment,
				target,
				status: yield* refStatusOf({
					commit: options.refs.get(`${environment}/${options.id}/${target}`),
					main: options.main,
					remote: options.remote,
					branch: options.branch,
				}),
			});
		}
	}
	return out;
});

export const status = Effect.fn("Charlotte.status")(function* (options: {
	readonly remote: string;
	readonly branch: string;
	/** Only the products with this label. */
	readonly label?: string;
	/** Fetch the deploy refs and the branch first; otherwise use the copies from the last fetch. */
	readonly fetch?: boolean;
}) {
	const repo = yield* Repo;
	const config = yield* loadConfig();
	const local = `refs/remotes/${options.remote}/${options.branch}`;
	// Without the remote, the local copies of the refs and the branch still say something.
	const fetched = options.fetch
		? yield* repo.fetchDeployRefs(options).pipe(
				Effect.map((main) => ({ main, problem: undefined })),
				Effect.catch((e) =>
					Effect.succeed({ main: local, problem: e.message }),
				),
			)
		: { main: local, problem: undefined };
	const lastFetched = yield* repo.lastFetched;
	const refs = yield* repo.refsUnder(DEPLOY_REFS);
	const changes: ChangeFile[] = (yield* readChanges()).flatMap((r) =>
		r._tag === "Parsed" ? [r.change] : [],
	);
	const out: ProductStatus[] = [];
	for (const [id, product] of Object.entries(config.products)) {
		if (options.label !== undefined && !product.labels?.includes(options.label))
			continue;
		const current = yield* readCurrentVersion(id, product);
		const tagPrefix = tagPrefixOf(id, product);
		const drift = versionDrift({
			id,
			current,
			tagPrefix,
			tags: yield* repo.tagsWithPrefix(tagPrefix),
		});
		const decision = decideRelease({
			id,
			product,
			currentVersion: current,
			changes,
			conditions: [],
			allowMajor: true,
		});
		const deployRefs = yield* refsByTarget({
			config,
			id,
			product,
			refs,
			main: fetched.main,
			remote: options.remote,
			branch: options.branch,
		});
		out.push({
			id,
			name: nameOf(id, product),
			labels: product.labels ?? [],
			...(product.group ? { group: product.group } : {}),
			current,
			pending: changes.filter((c) => c.products.has(id)).length,
			next:
				decision._tag === "Release"
					? { _tag: "Release", version: decision.version, bump: decision.bump }
					: decision._tag === "Refused"
						? { _tag: "Refused", reason: decision.reasons[0] ?? "" }
						: { _tag: "Nothing" },
			...(deployRefs.length > 0 ? { refs: deployRefs } : {}),
			...(drift ? { drift } : {}),
		});
	}
	return { products: out, fetchProblem: fetched.problem, lastFetched };
});

const decodeDeployFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(DeployFile),
);
const decodeRequiresFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(RequiresFile),
);

/** Each product's deploy record and recorded requirements, as this checkout has them. */
const readRecords = Effect.fnUntraced(function* (config: CharlotteConfig) {
	const records = new Map<string, DeployFile>();
	const requires = new Map<string, RequiresFile>();
	for (const id of Object.keys(config.products)) {
		const deployPath = deployRecordPath(id);
		const deployText = yield* readFileIfExists(deployPath);
		if (deployText !== undefined)
			records.set(
				id,
				yield* decodeDeployFile(deployText).pipe(
					Effect.mapError(
						(e) => new FileError({ path: deployPath, message: e.message }),
					),
				),
			);
		const requiresText = yield* readFileIfExists(requiresPath(id));
		if (requiresText !== undefined)
			requires.set(
				id,
				yield* decodeRequiresFile(requiresText).pipe(
					Effect.mapError(
						(e) =>
							new FileError({ path: requiresPath(id), message: e.message }),
					),
				),
			);
	}
	return { records, requires };
});

export const check = Effect.fn("Charlotte.check")(function* (options: {
	readonly base: string;
}) {
	const repo = yield* Repo;
	const config = yield* loadConfig();
	const changedFiles = yield* repo.changedSince(options.base);
	const parsed = yield* readChanges();
	const touchedChangeFiles = changedFiles
		.filter((f) => f.startsWith(`${CHANGES_DIR}/`))
		.map((f) => f.slice(CHANGES_DIR.length + 1));
	const conditions = new Map<string, readonly ConditionOutcome[]>();
	for (const [id, product] of Object.entries(config.products)) {
		if (product.bumpConditions?.length)
			conditions.set(id, yield* evaluateConditions(id, product));
	}
	// Files whose only changes are to keys a product ignores don't count for it.
	const ignored = new Map<string, Set<string>>();
	const notCounted: {
		product: string;
		file: string;
		keys: readonly string[];
	}[] = [];
	const mergeBase = Effect.cached(repo.mergeBase(options.base));
	const base = yield* mergeBase;
	for (const [id, product] of Object.entries(config.products)) {
		for (const rule of product.ignore ?? []) {
			for (const file of changedFiles) {
				if (ignored.get(id)?.has(file) || !matchesAny(file, [rule.files]))
					continue;
				const before = yield* repo.fileAt({ commit: yield* base, path: file });
				const after = yield* repo.fileAt({ commit: "HEAD", path: file });
				if (!sameIgnoringKeys(before?.text, after?.text, rule.keys)) continue;
				ignored.set(id, (ignored.get(id) ?? new Set()).add(file));
				notCounted.push({ product: id, file, keys: rule.keys });
			}
		}
	}
	const result = checkBranch({
		config,
		changedFiles,
		parsed,
		touchedChangeFiles,
		conditions,
		changesDir: CHANGES_DIR,
		ignored,
	});
	const valid = parsed.flatMap((r) => (r._tag === "Parsed" ? [r.change] : []));
	const versions = new Map<string, string>();
	for (const change of valid)
		for (const { needs } of change.after ?? []) {
			const needed = config.products[needs.product];
			if (needed && !versions.has(needs.product))
				versions.set(
					needs.product,
					yield* readCurrentVersion(needs.product, needed),
				);
		}
	const order = checkDeployOrder({
		config,
		changesDir: CHANGES_DIR,
		changes: valid,
		touched: touchedChangeFiles,
		versions,
		...(yield* readRecords(config)),
	});
	const problems = [...result.problems, ...order.problems];
	if (problems.length > 0) return yield* new CheckFailed({ problems });
	// Warnings only: a checkout without tags (a shallow CI clone) finds none and says nothing.
	const warnings: string[] = [];
	for (const [id, product] of Object.entries(config.products)) {
		const tagPrefix = tagPrefixOf(id, product);
		const drift = versionDrift({
			id,
			current: yield* readCurrentVersion(id, product),
			tagPrefix,
			tags: yield* repo.tagsWithPrefix(tagPrefix),
		});
		if (drift) warnings.push(drift);
	}
	return { ...result, warnings, notCounted, order: order.lines };
});

/** Writes `.charlotte/changes/<slug>.md`, numbering the name if it's taken. */
export const add = Effect.fn("Charlotte.add")(function* (options: {
	readonly products: ReadonlyMap<string, ChangeKind>;
	readonly note: string;
	readonly name?: string | undefined;
	/** Deploy order: `api/functions after: viewer`. */
	readonly after?: readonly DeployAfter[] | undefined;
}) {
	const config = yield* loadConfig();
	for (const id of options.products.keys()) {
		if (!config.products[id])
			return yield* new ConfigError({ message: `"${id}" is not a product` });
	}
	for (const { needs } of options.after ?? [])
		if (!config.products[needs.product])
			return yield* new ConfigError({
				message: `"${needs.product}" is not a product`,
			});
	const text = formatChangeFile(options.products, options.note, options.after);
	const checked = parseChangeFile("new.md", text);
	if (checked._tag === "Invalid")
		return yield* new ConfigError({
			message: `the change file ${checked.reason}`,
		});
	const base = options.name ?? slugFromNote(options.note);
	let path = `${CHANGES_DIR}/${base}.md`;
	for (let n = 2; (yield* readFileIfExists(path)) !== undefined; n++)
		path = `${CHANGES_DIR}/${base}-${n}.md`;
	yield* writeFile(path, text);
	return path;
});
