/**
 * `charlotte dash`'s data: every product as the working tree and the local git
 * refs have it. It runs no bump condition and fetches nothing, so it
 * is cheap enough to rebuild on every file change.
 */
import { Effect, Schema } from "effect";
import {
	type CharlotteConfig,
	CHANGES_DIR,
	DEPLOY_REFS,
	deployRecordPath,
	nameOf,
	type Product,
	requiresPath,
	stepOf,
} from "../config";
import type { ChangeFile, ChangeKind } from "../core/changes";
import {
	type Need,
	productLinks,
	type SharedPaths,
} from "../core/dependencies";
import { DeployFile, type DeployRecord, settingsFor } from "../core/deploy";
import { decideRelease } from "../core/policy";
import {
	describeNeed,
	meetsNeed,
	type Requirement,
	RequiresFile,
	requirementsFor,
} from "../core/requires";
import { BUMPS, parseVersion } from "../core/semver";
import { FileError } from "../errors";
import { Forge } from "../ports/Forge";
import { Repo } from "../ports/Repo";
import {
	type NextRelease,
	type RefStatus,
	refsByTarget,
	type TargetRef,
} from "./inspect";
import { readCurrentVersion } from "./version";
import { loadConfig, readChanges, readFileIfExists } from "./workspace";

export interface DashChange {
	readonly name: string;
	readonly kind: ChangeKind;
	readonly note: string;
	/** The newest commit that added the file: on the branch's local copy, else on HEAD; left out when uncommitted. */
	readonly commit?: string;
	/** The commit's page on the forge, when the forge adapter can build one from the remote. */
	readonly url?: string;
}

/** An environment, as the page shows it: a column each, in config order. */
export interface DashEnvironment {
	readonly name: string;
	readonly record: "ref" | "file";
}

/** A target's deploy to one environment. */
export interface DashDeploy {
	readonly environment: string;
	readonly from: "ci" | "anywhere";
	/** `record: "ref"`: what the ref points at. */
	readonly ref?: RefStatus;
	/** `record: "file"`: the last deploy, from `.charlotte/deploys/<product>.json`; left out when there's none. */
	readonly live?: DeployRecord;
	/**
	 * What a deploy of the product's newest release here still waits for: its
	 * recorded requirements (`.charlotte/requires`) not yet met in this
	 * environment. Only where the environment checks dependencies.
	 */
	readonly waits?: readonly string[];
}

export interface DashTarget {
	readonly name: string;
	/** Each environment the target has a step in, in config order. */
	readonly deploys: readonly DashDeploy[];
	readonly dependsOn: readonly string[];
}

export interface DashProduct {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly labels: readonly string[];
	readonly group?: string;
	/** Left out when the version files can't be read or disagree; `problems` says why. */
	readonly version?: string;
	readonly pending: readonly DashChange[];
	readonly next: NextRelease;
	/** The next release is below a bump condition's bump: `version` runs the condition and may refuse it. */
	readonly unchecked: boolean;
	readonly targets: readonly DashTarget[];
	/** Other products this one's deploys or releases wait on. */
	readonly needs: readonly Need[];
	readonly sharesPaths: readonly SharedPaths[];
	readonly problems: readonly string[];
}

export interface DashSnapshot {
	readonly environments: readonly DashEnvironment[];
	readonly products: readonly DashProduct[];
	/** Every label, in the order products first use them. */
	readonly labels: readonly string[];
	readonly invalidChanges: readonly {
		readonly name: string;
		readonly reason: string;
	}[];
	readonly remote: string;
	readonly branch: string;
}

const decodeDeployFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(DeployFile),
);

const readDeployRecords = Effect.fnUntraced(function* (id: string) {
	const path = deployRecordPath(id);
	const text = yield* readFileIfExists(path);
	if (text === undefined) return undefined;
	return yield* decodeDeployFile(text).pipe(
		Effect.mapError((e) => new FileError({ path, message: e.message })),
	);
});

const decodeRequiresFile = Schema.decodeUnknownEffect(
	Schema.fromJsonString(RequiresFile),
);

const readRequires = Effect.fnUntraced(function* (id: string) {
	const path = requiresPath(id);
	const text = yield* readFileIfExists(path);
	if (text === undefined) return [];
	return (yield* decodeRequiresFile(text).pipe(
		Effect.mapError((e) => new FileError({ path, message: e.message })),
	)).requires;
});

/** Bump conditions are never run here, so a release below one's bump is only a maybe. */
const unchecked = (product: Product, next: NextRelease): boolean =>
	next._tag === "Release" &&
	(product.bumpConditions ?? []).some(
		(c) => BUMPS.indexOf(next.bump) < BUMPS.indexOf(c.bump),
	);

const describe = (
	e: { readonly message: string } & (
		| { readonly path?: string }
		| { readonly reasons: readonly string[] }
	),
): string =>
	"reasons" in e
		? e.reasons.join("\n")
		: e.path === undefined
			? e.message
			: `${e.path}: ${e.message}`;

const nextRelease = (options: {
	readonly id: string;
	readonly product: Product;
	readonly version: string;
	readonly changes: readonly ChangeFile[];
}): NextRelease => {
	const decision = decideRelease({
		...options,
		currentVersion: options.version,
		conditions: [],
		allowMajor: true,
	});
	switch (decision._tag) {
		case "Release":
			return {
				_tag: "Release",
				version: decision.version,
				bump: decision.bump,
			};
		case "Refused":
			return { _tag: "Refused", reason: decision.reasons[0] ?? "" };
		case "Nothing":
			return { _tag: "Nothing" };
	}
};

const targetsOf = (options: {
	readonly config: CharlotteConfig;
	readonly product: Product;
	readonly version: string | undefined;
	readonly records: DeployFile | undefined;
	readonly refs: readonly TargetRef[];
	readonly requires: readonly Requirement[];
	/** Another product's record on a target in an environment. */
	readonly liveOf: (
		product: string,
		target: string,
		environment: string,
	) => DeployRecord | undefined;
}): DashTarget[] =>
	Object.entries(options.product.deploy ?? {}).map(([name, target]) => {
		const newest =
			options.version === undefined ? undefined : parseVersion(options.version);
		const deploys = Object.entries(options.config.environments ?? {}).flatMap(
			([environment, env]): DashDeploy[] => {
				const step = stepOf(target, environment);
				if (!step) return [];
				const settings = settingsFor(env, step);
				const { from } = settings;
				if (env.record === "ref") {
					const ref = options.refs.find(
						(r) => r.environment === environment && r.target === name,
					)?.status;
					return [{ environment, from, ...(ref ? { ref } : {}) }];
				}
				const live = options.records?.targets[name]?.[environment];
				const waits =
					settings.checkDependencies && settings.deploys !== "any-commit"
						? requirementsFor(options.requires, name, newest)
								.filter(
									(r) =>
										!meetsNeed(
											r.needs,
											options.liveOf(
												r.needs.product,
												r.needs.target,
												environment,
											)?.version,
										),
								)
								.map((r) => `${describeNeed(r.needs)} (${r.change})`)
						: [];
				return [
					{
						environment,
						from,
						...(live ? { live } : {}),
						...(waits.length > 0 ? { waits } : {}),
					},
				];
			},
		);
		return {
			name,
			deploys,
			// A dependency with no product is on another target of this one.
			dependsOn: (target.dependsOn ?? []).map(
				(d) =>
					`${[d.product, d.target].filter(Boolean).join(" ")}${d.atLeast ? ` ≥ ${d.atLeast}` : ""}`,
			),
		};
	});

/** Where each change file came from: the commit that added it, and its page on the forge. */
const changeOrigins = Effect.fnUntraced(function* (options: {
	readonly names: readonly string[];
	readonly main: string;
}) {
	const repo = yield* Repo;
	const forge = yield* Forge;
	const none = () => Effect.succeed(new Map<string, string>());
	const onMain = yield* repo
		.addedIn({ ref: options.main, dir: CHANGES_DIR })
		.pipe(Effect.catch(none));
	const path = (name: string) => `${CHANGES_DIR}/${name}`;
	// A change file this branch added isn't on the main branch yet.
	const onHead = options.names.every((n) => onMain.has(path(n)))
		? new Map<string, string>()
		: yield* repo
				.addedIn({ ref: "HEAD", dir: CHANGES_DIR })
				.pipe(Effect.catch(none));
	const origins = new Map<
		string,
		{ readonly commit: string; readonly url?: string }
	>();
	for (const name of options.names) {
		const commit = onMain.get(path(name)) ?? onHead.get(path(name));
		if (commit === undefined) continue;
		const url = yield* forge.commitUrl(commit);
		origins.set(name, { commit, ...(url ? { url } : {}) });
	}
	return origins;
});

export const dashSnapshot = Effect.fn("Charlotte.dashSnapshot")(
	function* (options: { readonly remote: string; readonly branch: string }) {
		const repo = yield* Repo;
		const config = yield* loadConfig();
		const parsed = yield* readChanges();
		const changes = parsed.flatMap((r) =>
			r._tag === "Parsed" ? [r.change] : [],
		);
		const deployRefs = yield* repo.refsUnder(DEPLOY_REFS);
		// The local copy of the remote branch, as the last fetch left it.
		const main = `refs/remotes/${options.remote}/${options.branch}`;
		const origins = yield* changeOrigins({
			names: changes.map((c) => c.name),
			main,
		});
		const links = productLinks(config.products);
		const products: DashProduct[] = [];
		// Every product's records first: a requirement waits on another product's.
		const allRecords = new Map<string, DeployFile>();
		for (const id of Object.keys(config.products)) {
			const file = yield* readDeployRecords(id).pipe(
				Effect.orElseSucceed(() => undefined),
			);
			if (file) allRecords.set(id, file);
		}
		const liveOf = (product: string, target: string, environment: string) =>
			allRecords.get(product)?.targets[target]?.[environment];
		for (const [id, product] of Object.entries(config.products)) {
			const problems: string[] = [];
			const version = yield* readCurrentVersion(id, product).pipe(
				Effect.catch((e) => Effect.sync(() => void problems.push(describe(e)))),
			);
			const records = yield* readDeployRecords(id).pipe(
				Effect.catch((e) => Effect.sync(() => void problems.push(describe(e)))),
			);
			const refs = yield* refsByTarget({
				config,
				id,
				product,
				refs: deployRefs,
				main,
				remote: options.remote,
				branch: options.branch,
			});
			const requires = yield* readRequires(id).pipe(
				Effect.catch((e) =>
					Effect.sync(() => (problems.push(describe(e)), [])),
				),
			);
			const targets = targetsOf({
				config,
				product,
				version,
				records: records ?? undefined,
				refs,
				requires,
				liveOf,
			});
			const next: NextRelease =
				version === undefined
					? { _tag: "Nothing" }
					: nextRelease({ id, product, version, changes });
			products.push({
				id,
				name: nameOf(id, product),
				...(product.description ? { description: product.description } : {}),
				labels: product.labels ?? [],
				...(product.group ? { group: product.group } : {}),
				...(version !== undefined ? { version } : {}),
				pending: changes.flatMap((c) => {
					const kind = c.products.get(id);
					return kind === undefined
						? []
						: [{ name: c.name, kind, note: c.note, ...origins.get(c.name) }];
				}),
				next,
				unchecked: unchecked(product, next),
				targets,
				needs: links.get(id)?.needs ?? [],
				sharesPaths: links.get(id)?.sharesPaths ?? [],
				problems,
			});
		}
		const snapshot: DashSnapshot = {
			environments: Object.entries(config.environments ?? {}).map(
				([name, env]) => ({
					name,
					record: env.record,
				}),
			),
			products,
			labels: [...new Set(products.flatMap((p) => p.labels))],
			invalidChanges: parsed.flatMap((r) =>
				r._tag === "Invalid" ? [{ name: r.name, reason: r.reason }] : [],
			),
			remote: options.remote,
			branch: options.branch,
		};
		return snapshot;
	},
);
