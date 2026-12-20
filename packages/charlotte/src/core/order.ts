/**
 * The pull-request check for the deploy order change files ask for (their
 * `after` lines; see `requires.ts`): what each line names exists and can be
 * waited for, a change another product waits for can release, no order is
 * circular, and what each new line means right now.
 */
import {
	type CharlotteConfig,
	type DeployTarget,
	type Product,
	stepOf,
} from "../config";
import {
	type ChangeFile,
	type DeployAfter,
	formatTargetRef,
	type ProductTarget,
} from "./changes";
import { type DeployFile, resolveTarget, settingsFor } from "./deploy";
import { pendingBump } from "./policy";
import {
	describeNeed,
	meetsNeed,
	type RequiresFile,
	resolveNeed,
} from "./requires";
import { compareVersions, parseVersion } from "./semver";

export interface OrderInput {
	readonly config: CharlotteConfig;
	readonly changesDir: string;
	/** Every valid change file at the branch head. */
	readonly changes: readonly ChangeFile[];
	/** Names of the change files this branch added or edited. */
	readonly touched: readonly string[];
	/** Each product's version now. */
	readonly versions: ReadonlyMap<string, string>;
	/** `.charlotte/deploys/<product>.json`, by product. */
	readonly records: ReadonlyMap<string, DeployFile>;
	/** `.charlotte/requires/<product>.json`, by product. */
	readonly requires: ReadonlyMap<string, RequiresFile>;
}

export interface OrderResult {
	readonly problems: readonly string[];
	/** What each `after` line this branch adds means now, for people. */
	readonly lines: readonly string[];
}

/**
 * The environments where a target's deploys keep to the order: each it has a
 * step in that checks dependencies (`checkDependencies`) and deploys a release
 * or main's newest commit, in config order.
 */
export const orderEnvironments = (
	config: CharlotteConfig,
	target: DeployTarget,
): string[] =>
	Object.entries(config.environments ?? {}).flatMap(([name, env]) => {
		const step = stepOf(target, name);
		return step &&
			env.checkDependencies &&
			settingsFor(env, step).deploys !== "any-commit"
			? [name]
			: [];
	});

/** The names of a product's targets that keep to the order somewhere. */
export const orderedTargets = (
	config: CharlotteConfig,
	product: Product,
): string[] =>
	Object.entries(product.deploy ?? {}).flatMap(([name, t]) =>
		orderEnvironments(config, t).length > 0 ? [name] : [],
	);

const NO_ORDER =
	"no deploy to an environment that checks dependencies (checkDependencies)";

/** The one ordered target a needed ref means, or why it means none. */
export const neededTarget = (
	config: CharlotteConfig,
	ref: ProductTarget,
):
	| { readonly name: string; readonly target: DeployTarget }
	| { readonly refused: string } => {
	const product = config.products[ref.product];
	if (!product) return { refused: `"${ref.product}" is not a product` };
	const names = orderedTargets(config, product);
	if (ref.target === undefined) {
		const [only] = names;
		if (names.length === 0)
			return { refused: `${ref.product} has ${NO_ORDER}` };
		if (names.length > 1 || only === undefined)
			return {
				refused: `${ref.product} deploys ${names.join(", ")}: name the one to wait for, as ${ref.product}/${names[0]}`,
			};
		return { name: only, target: product.deploy?.[only] ?? {} };
	}
	const resolved = resolveTarget({
		id: ref.product,
		product,
		target: ref.target,
	});
	if ("refused" in resolved) return resolved;
	if (orderEnvironments(config, resolved.target).length === 0)
		return { refused: `${ref.product} ${resolved.name} has ${NO_ORDER}` };
	return resolved;
};

/** The targets a waiting ref holds in an environment: the one named, or every one, if it keeps to the order there. */
const waitingTargets = (
	config: CharlotteConfig,
	product: Product,
	ref: ProductTarget,
	environment: string,
): string[] =>
	(ref.target === undefined
		? Object.keys(product.deploy ?? {})
		: [ref.target]
	).filter((t) => {
		const target = product.deploy?.[t];
		return (
			target !== undefined &&
			orderEnvironments(config, target).includes(environment)
		);
	});

const node = (product: string, target: string) => `${product}/${target}`;

export const checkDeployOrder = (input: OrderInput): OrderResult => {
	const { config } = input;
	const problems: string[] = [];
	const lines: string[] = [];
	const where = (change: ChangeFile) => `${input.changesDir}/${change.name}`;
	/** Each line whose two ends are valid, with the target it needs. */
	const valid: { change: ChangeFile; after: DeployAfter; needs: string }[] = [];

	for (const change of input.changes) {
		for (const after of change.after ?? []) {
			const { waits, needs } = after;
			const waiting = config.products[waits.product];
			if (!waiting) continue; // the change file check says it's not a product
			const line = `${formatTargetRef(waits)} after: ${formatTargetRef(needs)}`;
			let ok = true;
			if (waits.target !== undefined) {
				const resolved = resolveTarget({
					id: waits.product,
					product: waiting,
					target: waits.target,
				});
				if ("refused" in resolved) {
					problems.push(`${where(change)} "${line}": ${resolved.refused}`);
					ok = false;
				} else if (orderEnvironments(config, resolved.target).length === 0) {
					problems.push(
						`${where(change)} "${line}": ${waits.product} ${waits.target} has ${NO_ORDER}`,
					);
					ok = false;
				}
			} else if (orderedTargets(config, waiting).length === 0) {
				problems.push(
					`${where(change)} "${line}": ${waits.product} has ${NO_ORDER} to hold back`,
				);
				ok = false;
			}
			const resolved = neededTarget(config, needs);
			if ("refused" in resolved) {
				problems.push(`${where(change)} "${line}": ${resolved.refused}`);
				continue;
			}
			const step = resolved.target;
			// Each environment the waiting deploys keep to the order in needs a release of the needed target there.
			const waitsIn = new Set(
				Object.entries(waiting.deploy ?? {}).flatMap(([t, target]) =>
					waits.target === undefined || waits.target === t
						? orderEnvironments(config, target)
						: [],
				),
			);
			const unmet = [...waitsIn].flatMap((environment) => {
				const env = config.environments?.[environment];
				const needed = stepOf(step, environment);
				if (!env || !needed)
					return [
						`${needs.product} ${resolved.name} has no ${environment} deploy, and ${formatTargetRef(waits)} waits for it there`,
					];
				return settingsFor(env, needed).deploys === "release"
					? []
					: [
							`${needs.product} ${resolved.name} deploys main's newest commit to ${environment}, so it has no release to wait for`,
						];
			});
			if (unmet.length > 0) {
				for (const reason of unmet)
					problems.push(`${where(change)} "${line}": ${reason}`);
				continue;
			}
			if (step.adoption === "gradual") {
				problems.push(
					`${where(change)} "${line}": ${needs.product} ${resolved.name} reaches people gradually, so it being live doesn't mean they run it; keep ${waits.product} working with the versions they have (expand, then contract)`,
				);
				continue;
			}
			if (ok) valid.push({ change, after, needs: resolved.name });
		}
	}

	// A change another product waits for has to release; a `none` never does.
	const touched = input.changes.filter((c) => input.touched.includes(c.name));
	for (const change of touched) {
		for (const { needs } of change.after ?? []) {
			const kinds = touched.flatMap((c) => {
				const kind = c.products.get(needs.product);
				return kind === undefined ? [] : [kind];
			});
			if (kinds.length > 0 && kinds.every((k) => k === "none"))
				problems.push(
					`${where(change)} waits for ${needs.product}, but this branch's change to ${needs.product} is none, which never releases: give it a bump`,
				);
		}
	}

	// Every wait there is now, in each environment: the lines pending, the
	// recorded requirements not met, and the config's dependsOn not met. A
	// cycle through a pending line means no order works.
	const reported = new Set<string>();
	for (const [environment, env] of Object.entries(config.environments ?? {})) {
		if (!env.checkDependencies) continue;
		const edges = new Map<string, Set<string>>();
		const edge = (from: string, to: string) =>
			edges.set(from, (edges.get(from) ?? new Set()).add(to));
		const recordOf = (product: string, target: string) =>
			input.records.get(product)?.targets[target]?.[environment];
		for (const { after, needs } of valid) {
			const product = config.products[after.waits.product];
			if (!product) continue;
			for (const t of waitingTargets(config, product, after.waits, environment))
				edge(node(after.waits.product, t), node(after.needs.product, needs));
		}
		for (const [id, file] of input.requires) {
			const product = config.products[id];
			if (!product) continue;
			for (const r of file.requires) {
				if (
					meetsNeed(r.needs, recordOf(r.needs.product, r.needs.target)?.version)
				)
					continue;
				const ref =
					r.target === undefined
						? { product: id }
						: { product: id, target: r.target };
				for (const t of waitingTargets(config, product, ref, environment))
					edge(node(id, t), node(r.needs.product, r.needs.target));
			}
		}
		for (const [id, product] of Object.entries(config.products)) {
			for (const [name, target] of Object.entries(product.deploy ?? {})) {
				if (!stepOf(target, environment)) continue;
				for (const dep of target.dependsOn ?? []) {
					const depId = dep.product ?? id;
					const other = config.products[depId];
					if (!other) continue;
					const resolved = resolveTarget({
						id: depId,
						product: other,
						target: dep.target,
					});
					if ("refused" in resolved) continue;
					const record = recordOf(depId, resolved.name);
					const least =
						dep.atLeast === undefined ? undefined : parseVersion(dep.atLeast);
					const have =
						record?.version === undefined
							? undefined
							: parseVersion(record.version);
					const met =
						record !== undefined &&
						(least === undefined ||
							(have !== undefined && compareVersions(have, least) >= 0));
					if (!met) edge(node(id, name), node(depId, resolved.name));
				}
			}
		}
		const path = (from: string, to: string): string[] | undefined => {
			const seen = new Set([from]);
			const queue: string[][] = [[from]];
			for (let walk = queue.shift(); walk; walk = queue.shift()) {
				const last = walk[walk.length - 1] ?? "";
				if (last === to) return walk;
				for (const next of edges.get(last) ?? [])
					if (!seen.has(next)) {
						seen.add(next);
						queue.push([...walk, next]);
					}
			}
			return undefined;
		};
		for (const { change, after, needs } of valid) {
			const product = config.products[after.waits.product];
			if (!product) continue;
			const to = node(after.needs.product, needs);
			for (const t of waitingTargets(
				config,
				product,
				after.waits,
				environment,
			)) {
				const from = node(after.waits.product, t);
				const back = path(to, from);
				const key = [from, to].sort().join(" ");
				if (!back || reported.has(key)) continue;
				reported.add(key);
				problems.push(
					`${where(change)}: ${from} waits for ${to}, and ${back.join(" waits for ")} in ${environment}: no order works; split the change (expand, then contract)`,
				);
			}
		}
	}

	// What each new line means now.
	for (const change of touched) {
		for (const after of change.after ?? []) {
			const found = valid.find((v) => v.change === change && v.after === after);
			if (!found) continue;
			const neededProduct = config.products[after.needs.product];
			const current = input.versions.get(after.needs.product);
			if (!neededProduct || current === undefined) continue;
			const pending =
				after.needs.product === after.waits.product ||
				neededProduct.changeFiles === "optional" ||
				pendingBump(input.changes, after.needs.product) !== undefined;
			const need = resolveNeed({
				product: after.needs.product,
				target: found.needs,
				current,
				pending,
			});
			lines.push(
				`${where(change)}: ${formatTargetRef(after.waits)} deploys after ${describeNeed(need)}${
					pending
						? ` (${after.needs.product}'s next release)`
						: ` (nothing is pending for ${after.needs.product}, so its current release)`
				}`,
			);
		}
	}
	return { problems, lines };
};
