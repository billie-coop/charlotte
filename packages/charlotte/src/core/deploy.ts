/**
 * The deploy rules and the record of what's live, as pure functions over what
 * the ports found.
 *
 * Each environment names its rules (`Environment` in the config): what it may
 * deploy (any commit, a release tag, or main's newest commit), where from,
 * whether it rolls back, and whether it checks dependencies. The record file
 * holds, for each target and environment with `record: "file"`, the last
 * successful deploy.
 */
import { Schema } from "effect";
import {
	type CharlotteConfig,
	type DeployStep,
	type DeployTarget,
	ENVIRONMENT_NAME,
	type Environment,
	type Product,
	stepOf,
	stepsOf,
} from "../config";
import {
	describeNeed,
	meetsNeed,
	type Requirement,
	requirementsFor,
} from "./requires";
import {
	compareVersions,
	formatVersion,
	parseVersion,
	type Version,
} from "./semver";
import {
	placeholdersOf,
	renderTemplate,
	VERSION_PLACEHOLDERS,
	versionValues,
} from "./template";

/** Made from a product's own stages, so they mean nothing compared across products. */
const STAGE_PLACEHOLDERS: readonly string[] = ["preStage", "preNumber"];

/** An environment's rules for one step: the step's overrides over the environment's own. */
export interface DeploySettings {
	readonly deploys: Environment["deploys"];
	readonly record: Environment["record"];
	readonly from: Environment["from"];
	/** Set when `deploys` is `release`. */
	readonly rollback?: "redeploy" | "refuse";
	readonly recordOnly: boolean;
	readonly checkDependencies: boolean;
}

export const settingsFor = (
	environment: Environment,
	step: DeployStep,
): DeploySettings => {
	const deploys = step.deploys ?? environment.deploys;
	const rollback = step.rollback ?? environment.rollback;
	return {
		deploys,
		record: environment.record,
		from: step.from ?? environment.from,
		...(deploys === "release" && rollback ? { rollback } : {}),
		recordOnly: environment.recordOnly ?? false,
		checkDependencies: environment.checkDependencies ?? false,
	};
};

/** "dev, staging or production". */
export const environmentList = (config: CharlotteConfig): string => {
	const names = Object.keys(config.environments ?? {});
	return names.length <= 1
		? (names[0] ?? "none")
		: `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

const NonEmpty = Schema.String.check(Schema.isNonEmpty());

/** One successful deploy to an environment with `record: "file"`. Field names follow GitHub Deployments and CDEvents. */
export const DeployRecord = Schema.Struct({
	/** Left out for a deploy identified by its commit. */
	version: Schema.optionalKey(NonEmpty),
	tag: Schema.optionalKey(NonEmpty),
	commit: NonEmpty,
	/** ISO 8601, UTC. */
	deployedAt: NonEmpty,
	/** The CI actor, or the local git user. */
	by: NonEmpty,
	/** The CI run's URL, when it ran in CI. */
	run: Schema.optionalKey(NonEmpty),
	/** A deploy of a tag older than the product's newest. */
	rollback: Schema.Boolean,
	/** Recorded with `--record-only`: already live when charlotte was adopted, not deployed by charlotte. */
	recordOnly: Schema.optionalKey(Schema.Literal(true)),
});
export type DeployRecord = typeof DeployRecord.Type;

/** `.charlotte/deploys/<product>.json`. charlotte writes it; nobody edits it by hand. */
export const DeployFile = Schema.Struct({
	schemaVersion: Schema.Literal(1),
	product: NonEmpty,
	/** By target, then by environment. */
	targets: Schema.Record(
		Schema.String,
		Schema.Record(Schema.String, DeployRecord),
	),
});
export type DeployFile = typeof DeployFile.Type;

/** `indent` follows the repo: the record's own, or its product's JSON version file (see `deploy`). */
export const formatDeployFile = (file: DeployFile, indent = "  "): string => {
	const targets = Object.fromEntries(
		Object.keys(file.targets)
			.sort()
			.map((name) => [name, file.targets[name]]),
	);
	return `${JSON.stringify({ ...file, targets }, null, indent)}\n`;
};

export const withRecord = (options: {
	readonly file: DeployFile | undefined;
	readonly product: string;
	readonly target: string;
	readonly environment: string;
	readonly record: DeployRecord;
}): DeployFile => ({
	schemaVersion: 1,
	product: options.product,
	targets: {
		...options.file?.targets,
		[options.target]: {
			...options.file?.targets[options.target],
			[options.environment]: options.record,
		},
	},
});

/** The one target, or the named one. */
export const resolveTarget = (options: {
	readonly id: string;
	readonly product: Product;
	readonly target: string | undefined;
}):
	| { readonly name: string; readonly target: DeployTarget }
	| { readonly refused: string } => {
	const targets = options.product.deploy ?? {};
	const names = Object.keys(targets);
	if (names.length === 0)
		return { refused: `${options.id} has no deploy in the config` };
	const name = options.target ?? (names.length === 1 ? names[0] : undefined);
	if (name === undefined)
		return {
			refused: `${options.id} deploys ${names.join(", ")}: name one with --target`,
		};
	const target = targets[name];
	if (!target)
		return {
			refused: `${options.id} has no "${name}" target; it has ${names.join(", ")}`,
		};
	return { name, target };
};

/** Problems with the `environments` and `deploy` sections of a config, for the loader. */
export const deployConfigProblems = (config: CharlotteConfig): string[] => {
	const problems: string[] = [];
	const environments = config.environments ?? {};
	for (const [name, env] of Object.entries(environments)) {
		if (!ENVIRONMENT_NAME.test(name))
			problems.push(
				`environment "${name}": a name is lower-case letters, digits and dashes, starting with a letter or digit`,
			);
		if (name === "adoption")
			problems.push(
				`environment "adoption": the name is taken by a deploy target's adoption field`,
			);
		if (env.deploys === "release" && env.rollback === undefined)
			problems.push(
				`environment ${name} deploys releases, so it needs rollback`,
			);
		if (env.deploys !== "release" && env.rollback !== undefined)
			problems.push(
				`environment ${name}: rollback is for an environment that deploys releases`,
			);
		if (env.record !== "file" && env.recordOnly)
			problems.push(`environment ${name}: recordOnly needs record "file"`);
		if (env.record !== "file" && env.checkDependencies)
			problems.push(
				`environment ${name}: checkDependencies needs record "file"`,
			);
	}
	const deploying = Object.values(config.products).some(
		(p) => Object.keys(p.deploy ?? {}).length > 0,
	);
	if (deploying && config.environments === undefined) {
		problems.push(
			'products deploy, but the config declares no environments: add "environments" (see Deploys in the docs)',
		);
		return problems;
	}
	const declared = environmentList(config);
	for (const [id, product] of Object.entries(config.products)) {
		for (const [name, target] of Object.entries(product.deploy ?? {})) {
			const steps = stepsOf(target);
			if (steps.length === 0)
				problems.push(
					`${id} ${name}: a deploy target needs a step for an environment (${declared})`,
				);
			for (const [envName, step] of steps) {
				const env = environments[envName];
				if (!env) {
					problems.push(
						`${id} ${name}: "${envName}" is not an environment; the config declares ${declared}`,
					);
					continue;
				}
				const deploys = step.deploys ?? env.deploys;
				if (
					deploys === "release" &&
					(step.rollback ?? env.rollback) === undefined
				)
					problems.push(
						`${id} ${name} ${envName} deploys releases, so it needs rollback`,
					);
				if (deploys !== "release" && step.rollback !== undefined)
					problems.push(
						`${id} ${name} ${envName}: rollback is for a step that deploys releases`,
					);
			}
			for (const dep of target.dependsOn ?? []) {
				const depId = dep.product ?? id;
				if (
					dep.product === undefined &&
					(dep.target === undefined || dep.target === name)
				) {
					problems.push(
						`${id} ${name}: a dependency on another of its own targets names it`,
					);
					continue;
				}
				const other = config.products[depId];
				if (!other) {
					problems.push(
						`${id} ${name} depends on "${depId}", which is not a product`,
					);
					continue;
				}
				const resolved = resolveTarget({
					id: depId,
					product: other,
					target: dep.target,
				});
				if ("refused" in resolved)
					problems.push(`${id} ${name} depends on ${resolved.refused}`);
				if (
					dep.atLeast !== undefined &&
					parseVersion(dep.atLeast) === undefined
				)
					problems.push(
						`${id} ${name}: atLeast "${dep.atLeast}" is not a SemVer version`,
					);
				for (const [envName, step] of steps) {
					const env = environments[envName];
					if (!env?.checkDependencies) continue;
					if ("target" in resolved && !stepOf(resolved.target, envName))
						problems.push(
							`${id} ${name} depends on ${depId}, which has no ${envName} deploy`,
						);
					if (
						dep.match !== undefined &&
						(step.deploys ?? env.deploys) !== "release"
					)
						problems.push(
							`${id} ${name}: match needs a deploy of a release tag in ${envName}`,
						);
				}
				if (dep.match !== undefined) {
					for (const placeholder of placeholdersOf(dep.match))
						if (!VERSION_PLACEHOLDERS.includes(placeholder))
							problems.push(
								`${id} ${name}: {${placeholder}} in match "${dep.match}" is not a version placeholder`,
							);
						else if (STAGE_PLACEHOLDERS.includes(placeholder))
							problems.push(
								`${id} ${name}: {${placeholder}} in match "${dep.match}" is for derived fields; match the version, its parts or {prerelease}`,
							);
				}
			}
		}
	}
	return problems;
};

export interface DeployFacts {
	readonly id: string;
	readonly environment: string;
	readonly settings: DeploySettings;
	readonly tagPrefix: string;
	readonly dependsOn: DeployTarget["dependsOn"];
	/** The target's name, for the requirements recorded for one target. */
	readonly targetName?: string;
	/** The commit being deployed, and the tip of the main branch (when it was needed). */
	readonly head: string;
	readonly mainHead: string | undefined;
	/** This product's tags on the commit being deployed. */
	readonly tagsAtHead: readonly string[];
	/** Every tag of this product. */
	readonly productTags: readonly string[];
	readonly inCi: boolean;
	readonly rollback: boolean;
	/** Record what's already live without running the command (adopting charlotte): `from` doesn't apply. */
	readonly recordOnly?: boolean;
	/** Each `dependsOn`'s record in this environment, in order; `undefined` when none. */
	readonly dependencies: readonly (DeployRecord | undefined)[];
	/**
	 * This product's recorded requirements (`.charlotte/requires`), each with the
	 * record in this environment of the target it needs. Only those up to the
	 * version deployed apply, and only where `checkDependencies` is set.
	 */
	readonly requirements?: readonly RequirementFacts[];
	/** On a rollback: what's live in this environment that needs this target, and might need it newer. */
	readonly dependents?: readonly Dependent[];
}

export interface RequirementFacts {
	readonly requirement: Requirement;
	/** The needed target's record in this environment. */
	readonly live: DeployRecord | undefined;
}

type Dependency = NonNullable<DeployTarget["dependsOn"]>[number];

/** Something live that needs the target being rolled back. */
export type Dependent =
	| {
			readonly _tag: "Requirement";
			/** The product whose release recorded it. */
			readonly product: string;
			readonly requirement: Requirement;
			/** The records, in this environment, of the targets that wait on it. */
			readonly live: readonly {
				readonly target: string;
				readonly record: DeployRecord;
			}[];
	  }
	| {
			readonly _tag: "DependsOn";
			readonly product: string;
			readonly target: string;
			readonly dependency: Dependency;
			readonly live: DeployRecord | undefined;
	  };

/** One rule a deploy was checked against, and how it came out. */
export interface DeployCheck {
	readonly name: string;
	readonly ok: boolean;
	/** What was found; for a failed check, the reason the deploy is refused. */
	readonly detail: string;
}

export type DeployDecision =
	| {
			readonly _tag: "Refused";
			readonly reasons: readonly string[];
			readonly checks: readonly DeployCheck[];
	  }
	| {
			readonly _tag: "Deploy";
			readonly tag?: string;
			readonly version?: string;
			readonly checks: readonly DeployCheck[];
	  };

const versionOf = (prefix: string, tag: string) =>
	tag.startsWith(prefix) ? parseVersion(tag.slice(prefix.length)) : undefined;

const rendered = (template: string, version: Version): string | undefined => {
	const result = renderTemplate(template, versionValues(version));
	return result._tag === "Rendered" ? result.text : undefined;
};

const pass = (name: string, detail: string): DeployCheck => ({
	name,
	ok: true,
	detail,
});
const fail = (name: string, detail: string): DeployCheck => ({
	name,
	ok: false,
	detail,
});

/** Each dependency checked against what's live in the same environment. */
const dependencyChecks = (
	facts: DeployFacts,
	deploying: Version | undefined,
): DeployCheck[] =>
	(facts.settings.checkDependencies ? (facts.dependsOn ?? []) : []).flatMap(
		(dep, i) => {
			const live = facts.dependencies[i];
			const product = dep.product ?? facts.id;
			const name = dep.target ? `${product} ${dep.target}` : product;
			if (!live)
				return [
					fail(
						name,
						`needs ${name} live in ${facts.environment} first; it has no ${facts.environment} record`,
					),
				];
			const have =
				live.version === undefined ? undefined : parseVersion(live.version);
			const liveText = live.version ?? "an untagged commit";
			const checks: DeployCheck[] = [];
			const want =
				dep.atLeast === undefined ? undefined : parseVersion(dep.atLeast);
			if (want)
				checks.push(
					have && compareVersions(have, want) >= 0
						? pass(name, `${liveText} live, needs ${dep.atLeast} or newer`)
						: fail(
								name,
								`needs ${name} at ${dep.atLeast} or newer in ${facts.environment}; ${liveText} is live`,
							),
				);
			if (dep.match !== undefined) {
				const wanted = deploying && rendered(dep.match, deploying);
				checks.push(
					have && wanted !== undefined && rendered(dep.match, have) === wanted
						? pass(name, `${liveText} live, matches ${wanted} (${dep.match})`)
						: fail(
								name,
								`needs ${name} live at ${wanted ?? dep.match} (${dep.match}) in ${facts.environment}; ${liveText} is live`,
							),
				);
			}
			return checks.length > 0 ? checks : [pass(name, `${liveText} live`)];
		},
	);

/** Each recorded requirement that applies to this version, checked against what's live in the same environment. */
const requirementChecks = (
	facts: DeployFacts,
	deploying: Version | undefined,
): DeployCheck[] =>
	(facts.settings.checkDependencies ? (facts.requirements ?? []) : []).flatMap(
		({ requirement, live }) => {
			if (
				requirementsFor([requirement], facts.targetName ?? "", deploying)
					.length === 0
			)
				return [];
			const { needs } = requirement;
			const name = `${needs.product} ${needs.target}`;
			const why = `${facts.id} ${requirement.from}, ${requirement.change}`;
			const liveText = live
				? (live.version ?? "an untagged commit")
				: "nothing";
			return [
				meetsNeed(needs, live?.version)
					? pass(
							name,
							`${liveText} live, needs ${describeNeed(needs)} (${why})`,
						)
					: fail(
							name,
							`needs ${describeNeed(needs)} live in ${facts.environment} first (${why}); ${liveText} is live: deploy ${needs.product} first`,
						),
			];
		},
	);

const versionText = (record: DeployRecord): string =>
	record.version ?? "an untagged commit";

/** A rollback to `to`, against everything live in the same environment that needs this target. */
const rollbackChecks = (
	facts: DeployFacts,
	to: Version,
	toTag: string,
): DeployCheck[] => {
	if (!facts.settings.checkDependencies) return [];
	const checks = (facts.dependents ?? []).flatMap((d): DeployCheck[] => {
		if (d._tag === "Requirement") {
			const { requirement } = d;
			const from = parseVersion(requirement.from);
			const holding = d.live.filter((l) => {
				const v =
					l.record.version === undefined
						? undefined
						: parseVersion(l.record.version);
				return (
					from !== undefined && v !== undefined && compareVersions(v, from) >= 0
				);
			});
			const first = holding[0];
			if (!first) return [];
			const name = `${d.product} ${first.target}`;
			return meetsNeed(requirement.needs, formatVersion(to))
				? [
						pass(
							name,
							`${versionText(first.record)} live, needs ${describeNeed(requirement.needs)}`,
						),
					]
				: [
						fail(
							name,
							`${d.product} ${first.target} ${versionText(first.record)} is live and needs ${describeNeed(requirement.needs)} (${requirement.change}); roll ${d.product} back below ${requirement.from} first`,
						),
					];
		}
		const { dependency, live } = d;
		if (!live) return [];
		const name = `${d.product} ${d.target}`;
		const have =
			live.version === undefined ? undefined : parseVersion(live.version);
		const checks: DeployCheck[] = [];
		if (dependency.atLeast !== undefined) {
			const least = parseVersion(dependency.atLeast);
			checks.push(
				least && compareVersions(to, least) >= 0
					? pass(
							name,
							`${versionText(live)} live, needs ${dependency.atLeast} or newer`,
						)
					: fail(
							name,
							`${d.product} ${d.target} ${versionText(live)} is live and needs ${toTag} or newer at ${dependency.atLeast}; ${toTag} is older`,
						),
			);
		}
		if (dependency.match !== undefined && have) {
			const wanted = rendered(dependency.match, have);
			checks.push(
				rendered(dependency.match, to) === wanted
					? pass(
							name,
							`${versionText(live)} live, matches ${wanted} (${dependency.match})`,
						)
					: fail(
							name,
							`${d.product} ${d.target} ${versionText(live)} is live and needs ${wanted} (${dependency.match}); ${toTag} doesn't match`,
						),
			);
		}
		return checks;
	});
	return checks.length > 0
		? checks
		: [pass("dependents", "nothing live needs a newer release")];
};

const decided = (
	checks: readonly DeployCheck[],
	deploying: { readonly tag?: string; readonly version?: string } = {},
): DeployDecision => {
	const reasons = checks.filter((c) => !c.ok).map((c) => c.detail);
	return reasons.length > 0
		? { _tag: "Refused", reasons, checks }
		: { _tag: "Deploy", ...deploying, checks };
};

/**
 * What a deploy would ship (for a release, its tag and version), or why it
 * can't, with every check made. A deploy of any commit with nothing to check
 * has no checks.
 */
export const deployDecision = (facts: DeployFacts): DeployDecision => {
	const { settings, environment } = facts;
	const anyCommit = settings.deploys === "any-commit";
	const from = facts.recordOnly
		? pass("from", "record only: nothing runs")
		: settings.from === "ci"
			? facts.inCi
				? pass("from", "CI only; running in CI")
				: fail("from", `${facts.id} deploys to ${environment} only from CI`)
			: pass("from", "anywhere");
	// A deploy of any commit shows `from` only when it limits something.
	const fromChecks =
		anyCommit && settings.from === "anywhere" && !facts.recordOnly
			? []
			: [from];
	if (!from.ok) return decided(fromChecks);

	if (anyCommit)
		return decided([...fromChecks, ...dependencyChecks(facts, undefined)]);

	if (settings.deploys === "main") {
		const mainHead = facts.mainHead ?? "";
		return decided([
			from,
			facts.rollback
				? fail(
						"rollback",
						`${facts.id} deploys main's newest commit; it has no rollback`,
					)
				: pass("rollback", "no"),
			facts.head === mainHead
				? pass("main", `this commit is the newest main`)
				: fail(
						"main",
						`${facts.id} deploys to ${environment} only from the newest main (${mainHead.slice(0, 12)})`,
					),
			...dependencyChecks(facts, undefined),
			...requirementChecks(facts, undefined),
		]);
	}

	const tagged = facts.tagsAtHead
		.map((tag) => ({ tag, version: versionOf(facts.tagPrefix, tag) }))
		.find((t) => t.version !== undefined);
	if (!tagged?.version)
		return decided([
			from,
			fail(
				"release tag",
				`${environment} deploys only from a release tag (${facts.tagPrefix}<version>); this commit has none`,
			),
		]);

	const newest = facts.productTags
		.map((tag) => versionOf(facts.tagPrefix, tag))
		.filter((v) => v !== undefined)
		.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b), tagged.version);
	const newestTag = `${facts.tagPrefix}${formatVersion(newest)}`;
	const isNewest = compareVersions(tagged.version, newest) === 0;
	const release = facts.rollback
		? settings.rollback !== "redeploy"
			? fail("rollback", `${facts.id} can’t roll back`)
			: isNewest
				? fail(
						"rollback",
						`${tagged.tag} is the newest release; --rollback is for an older one`,
					)
				: pass("rollback", `${tagged.tag} is older than ${newestTag}`)
		: isNewest
			? pass("newest", `${tagged.tag} is the newest release`)
			: fail(
					"newest",
					`${tagged.tag} is not the newest release; deploying it is a rollback (--rollback)`,
				);
	return decided(
		[
			from,
			pass("release tag", `${tagged.tag} on this commit`),
			release,
			...(facts.rollback ? [] : [pass("rollback", "no")]),
			...dependencyChecks(facts, tagged.version),
			...requirementChecks(facts, tagged.version),
			...(facts.rollback
				? rollbackChecks(facts, tagged.version, tagged.tag)
				: []),
		],
		{ tag: tagged.tag, version: tagged.tag.slice(facts.tagPrefix.length) },
	);
};
