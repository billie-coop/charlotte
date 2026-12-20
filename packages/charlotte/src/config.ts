import { Schema } from "effect";

/**
 * `.charlotte/config.json`: the products in this repository, where their
 * versions live, and which adapter fills each port. Paths are relative to the
 * repository root.
 */

const NonEmpty = Schema.String.check(Schema.isNonEmpty());

/** A value read from a JSON file, for a derived field's template. */
const TemplateInput = Schema.Struct({
	file: NonEmpty,
	/** Dot path to the value. */
	key: NonEmpty,
	/** Take one part of a version there (a leading `^` or `~` is ignored); the whole value when left out. */
	part: Schema.optionalKey(Schema.Literals(["major", "minor", "patch"])),
});

const JsonVersionFile = Schema.Struct({
	file: NonEmpty,
	format: Schema.Literal("json"),
	/** Dot path to the version string; `version` when left out. */
	key: Schema.optionalKey(NonEmpty),
	/**
	 * A derived field: writes this template instead of the version, e.g.
	 * `{major}.{minor}`. Placeholders are `{version}`, `{major}`, `{minor}`,
	 * `{patch}` and the `inputs`; `{minor:2}` pads with zeros to 2 digits. A
	 * number in the file stays a number.
	 */
	value: Schema.optionalKey(NonEmpty),
	inputs: Schema.optionalKey(Schema.Record(Schema.String, TemplateInput)),
	/** The derived value must be a whole number larger than the one it replaces, like a store build number. */
	increasing: Schema.optionalKey(Schema.Boolean),
});

const ZonVersionFile = Schema.Struct({
	file: NonEmpty,
	format: Schema.Literal("zon"),
});

const CmakeVersionFile = Schema.Struct({
	file: NonEmpty,
	format: Schema.Literal("cmake"),
});

/** An Expo `app.json`: `expo.version`. */
const ExpoAppVersionFile = Schema.Struct({
	file: NonEmpty,
	format: Schema.Literal("expo-app"),
});

export const VersionFile = Schema.Union([
	JsonVersionFile,
	ZonVersionFile,
	CmakeVersionFile,
	ExpoAppVersionFile,
]);
export type VersionFile = typeof VersionFile.Type;
export type JsonVersionFile = typeof JsonVersionFile.Type;

/** A field that holds a value made from the version rather than the version itself. */
export const isDerived = (
	file: VersionFile,
): file is JsonVersionFile & { readonly value: string } =>
	file.format === "json" && file.value !== undefined;

/** A pre-release stage: one SemVer identifier that starts with a letter (`alpha`, `beta`, `rc`, `preview`). */
export const PrereleaseStage = Schema.String.check(
	Schema.isPattern(/^[A-Za-z][0-9A-Za-z-]*$/),
);

const Prerelease = Schema.Struct({
	/** The stages this product may use, in SemVer order (each sorts after the one before). */
	stages: Schema.Array(PrereleaseStage).check(Schema.isMinLength(1)),
	/** The stage releases are cut in now: `<x.y.z>-<stage>.<n>`. Full releases when left out. */
	stage: Schema.optionalKey(PrereleaseStage),
});
export type Prerelease = typeof Prerelease.Type;

const Command = Schema.Array(NonEmpty).check(Schema.isMinLength(1));
const Bump = Schema.Literals(["patch", "minor", "major"]);

/**
 * A script that says a release must be at least `bump`. It runs from the
 * repository root with `CHARLOTTE_PRODUCT` and `CHARLOTTE_LAST_TAG` (the
 * product's newest release tag) set.
 */
const ExitCodeCondition = Schema.Struct({
	/** Names the condition in messages; for an `outputChanged` one, also its stored file. */
	name: NonEmpty,
	bump: Bump,
	/** Exit 0: the release needs at least `bump`. Exit 1: it doesn't. Anything else is an error. */
	exitCode: Command,
});

const OutputChangedCondition = Schema.Struct({
	name: NonEmpty,
	bump: Bump,
	/**
	 * Prints a value; each release stores it. The release needs at least `bump`
	 * when the value differs from the last release's, or none is stored.
	 */
	outputChanged: Command,
});

export const BumpCondition = Schema.Union([
	ExitCodeCondition,
	OutputChangedCondition,
]);
export type BumpCondition = typeof BumpCondition.Type;

/** What an environment may deploy. */
export const Deploys = Schema.Literals(["any-commit", "release", "main"]);
/** Where a deploy may run from. */
const From = Schema.Literals(["anywhere", "ci"]);
/** Whether `--rollback` may deploy an older release tag. */
const Rollback = Schema.Literals(["redeploy", "refuse"]);

/** A name for an environment: lower case, so it is safe in a git ref. */
export const ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * An environment a deploy goes to (`dev`, `staging`, `production`), and how it
 * behaves. Every behaviour is named here: nothing follows from the name.
 */
export const Environment = Schema.Struct({
	/**
	 * What may be deployed. `any-commit`: whatever is checked out, a branch too.
	 * `release`: only the product's newest release tag, or an older one with
	 * `--rollback`. `main`: only the newest commit on the main branch, for data
	 * that changes between releases. A step may override it.
	 */
	deploys: Deploys,
	/**
	 * Where the deploy is recorded. `ref`: `refs/deploys/<environment>/<product>/<target>`
	 * on the remote points at the deployed commit. `file`: the target's entry for
	 * this environment in `.charlotte/deploys/<product>.json`, committed on the
	 * main branch.
	 */
	record: Schema.Literals(["ref", "file"]),
	/**
	 * `ci`: refused unless `CI` is set, a speed bump; the real lock is keeping the
	 * credentials only in CI. `anywhere`: a laptop too, for deploys that are by
	 * hand (stores, databases). A step may override it.
	 */
	from: From,
	/**
	 * Needed when `deploys` is `release`, and only then. `redeploy`: `--rollback`
	 * runs the same command at an older tag. `refuse`: no rollback, for store
	 * releases and forward-only migrations. A step may override it.
	 */
	rollback: Schema.optionalKey(Rollback),
	/** `--record-only` may record what's already live without running the command (adopting charlotte). Needs `record: "file"`. */
	recordOnly: Schema.optionalKey(Schema.Boolean),
	/**
	 * A target's `dependsOn`, and the deploy order its product's change files
	 * asked for (`.charlotte/requires`), are checked before a deploy here, each
	 * against the needed target's record in this same environment; a rollback
	 * here is checked against what's live that needs it. Needs `record: "file"`.
	 */
	checkDependencies: Schema.optionalKey(Schema.Boolean),
});
export type Environment = typeof Environment.Type;

/**
 * A deploy step: run from the repository root, it deploys the checked-out code
 * and exits 0 on success. It may override its environment's `deploys`, `from`
 * and `rollback`.
 */
export const DeployStep = Schema.Struct({
	adapter: Schema.Literal("command"),
	command: Command,
	/**
	 * `command`: the command honours `CHARLOTTE_DRY_RUN=1` (as `npm publish
	 * --dry-run` would), so `deploy --dry-run` runs it with that set and records
	 * nothing. Left out: a dry run only shows the checks and runs nothing.
	 */
	dryRun: Schema.optionalKey(Schema.Literal("command")),
	deploys: Schema.optionalKey(Deploys),
	from: Schema.optionalKey(From),
	rollback: Schema.optionalKey(Rollback),
});
export type DeployStep = typeof DeployStep.Type;

/** A deploy that must be live first, in the same environment: another product's, or another target of this one. */
const Dependency = Schema.Struct({
	/** This product when left out; then `target` names one of its other targets. */
	product: Schema.optionalKey(NonEmpty),
	/** Needed when that product deploys more than one target. */
	target: Schema.optionalKey(NonEmpty),
	/** The live version must be this or newer. */
	atLeast: Schema.optionalKey(NonEmpty),
	/**
	 * A template, as for a derived field (`{major}.{minor}`): the live version
	 * must render to the same text as the version being deployed.
	 */
	match: Schema.optionalKey(NonEmpty),
});

/** The keys of a deploy target that aren't environments. */
const TARGET_FIELDS: readonly string[] = ["dependsOn", "adoption"];

/** Every other key of a deploy target names an environment; the loader checks it's declared. */
const StepKey = Schema.String.check(
	Schema.isPattern(/^(?!(?:dependsOn|adoption)$)/),
);

type Dependency = typeof Dependency.Type;

/** `adoption`: see `DeployTarget`. */
const Adoption = Schema.Literals(["immediate", "gradual"]);

/** One step per environment the target deploys to, by the environment's name, and what it needs live first. */
export interface DeployTarget {
	/** Checked before a deploy to an environment with `checkDependencies`; charlotte sequences nothing. */
	readonly dependsOn?: readonly Dependency[];
	/**
	 * `gradual`: people take this deploy at their own pace (an over-the-air
	 * update, a store or APK build), so it being live doesn't mean they run it.
	 * A change file can't name it as a deploy to wait for. `immediate` when left out.
	 */
	readonly adoption?: typeof Adoption.Type;
	readonly [environment: string]:
		| DeployStep
		| readonly Dependency[]
		| typeof Adoption.Type
		| undefined;
}

// Schema's own type for this intersects the two parts, which no object literal satisfies, so it's stated above.
export const DeployTarget: Schema.Codec<DeployTarget> = Schema.StructWithRest(
	Schema.Struct({
		dependsOn: Schema.optionalKey(Schema.Array(Dependency)),
		adoption: Schema.optionalKey(Adoption),
	}),
	[Schema.Record(StepKey, DeployStep)],
) as unknown as Schema.Codec<DeployTarget>;

/** The target's steps, by environment, in config order. */
export const stepsOf = (target: DeployTarget): [string, DeployStep][] =>
	Object.entries(target).flatMap(([key, value]) =>
		TARGET_FIELDS.includes(key) ||
		value === undefined ||
		typeof value !== "object" ||
		Array.isArray(value)
			? []
			: [[key, value as DeployStep]],
	);

export const stepOf = (
	target: DeployTarget,
	environment: string,
): DeployStep | undefined =>
	TARGET_FIELDS.includes(environment)
		? undefined
		: stepsOf(target).find(([e]) => e === environment)?.[1];

export const Product = Schema.Struct({
	/** For people: "Notes". The product id when left out. */
	name: Schema.optionalKey(NonEmpty),
	/** One line for people on what the product is. */
	description: Schema.optionalKey(NonEmpty),
	/** Free-form, for filtering products (`charlotte status --label`); charlotte gives them no meaning. */
	labels: Schema.optionalKey(Schema.Array(NonEmpty)),
	/** Free-form, for people: products with the same group are listed together ("Shop"). */
	group: Schema.optionalKey(NonEmpty),
	/** `<product id>-v` when left out. */
	tagPrefix: Schema.optionalKey(NonEmpty),
	/** Globs: a change under any of them needs a change file for this product. `!pattern` leaves files out. */
	paths: Schema.Array(NonEmpty).check(Schema.isMinLength(1)),
	/**
	 * Changes that don't count for `check`: in a file matching `files`, a change
	 * only to these `keys` (dot paths) doesn't need a change file.
	 */
	ignore: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				files: NonEmpty,
				format: Schema.Literal("json"),
				keys: Schema.Array(NonEmpty).check(Schema.isMinLength(1)),
			}),
		),
	),
	/** The first file is the source of truth; every file must agree with it. */
	versionFiles: Schema.Array(VersionFile).check(Schema.isMinLength(1)),
	changelog: NonEmpty,
	/** The smallest release: `minor` for an app that ships only through a store. `patch` when left out. */
	minimumBump: Schema.optionalKey(Bump),
	/** Scripts that say a release must be at least a given bump; checked by `version` and `check`. */
	bumpConditions: Schema.optionalKey(Schema.Array(BumpCondition)),
	/** Pre-release stages, and the one releases are cut in now. */
	prerelease: Schema.optionalKey(Prerelease),
	/** Products released before this one: `version` refuses while one of them has a release pending. */
	releaseAfter: Schema.optionalKey(Schema.Array(NonEmpty)),
	/**
	 * `optional`: a branch may change the product without a change file, for one
	 * deployed on every push and released now and then. `required` when left out.
	 */
	changeFiles: Schema.optionalKey(Schema.Literals(["required", "optional"])),
	/**
	 * Files built from the version, outside the version files: `version` runs
	 * `command` once the version files are written, and the changed files that
	 * match `files` go into the release commit. Any other file that changes
	 * stops the release.
	 */
	generate: Schema.optionalKey(
		Schema.Struct({
			command: Command,
			files: Schema.Array(NonEmpty).check(Schema.isMinLength(1)),
		}),
	),
	/** What the product deploys, by target name (`site`, `stores`, `installer`…). */
	deploy: Schema.optionalKey(Schema.Record(Schema.String, DeployTarget)),
});
export type Product = typeof Product.Type;

export const CharlotteConfig = Schema.Struct({
	/**
	 * The environments deploys go to, in order from the least live to the most
	 * (status and dash show them in this order). Needed once any product deploys.
	 */
	environments: Schema.optionalKey(Schema.Record(Schema.String, Environment)),
	products: Schema.Record(Schema.String, Product),
	/**
	 * Publishes a release for `charlotte release`, with `CHARLOTTE_TAG`, `CHARLOTTE_VERSION`,
	 * `CHARLOTTE_PRERELEASE`, `CHARLOTTE_TITLE` and `CHARLOTTE_NOTES_FILE` set.
	 * `dryRun: "command"`: the command honours `CHARLOTTE_DRY_RUN=1` and checks
	 * without publishing, so `release --dry-run` runs it with that set; left
	 * out, a dry run only says what it would run.
	 */
	release: Schema.optionalKey(
		Schema.Struct({
			command: Command,
			dryRun: Schema.optionalKey(Schema.Literal("command")),
		}),
	),
	/** A commit's page, with `{commit}`; `<the remote's web URL>/commit/{commit}` when left out. */
	commitUrl: Schema.optionalKey(NonEmpty),
	/**
	 * The IANA time zone that dates release sections (`America/Vancouver`). The
	 * machine's own when left out, which is UTC on a CI runner.
	 */
	timeZone: Schema.optionalKey(NonEmpty),
});
export type CharlotteConfig = typeof CharlotteConfig.Type;

export const CONFIG_PATH = ".charlotte/config.json";
export const CHANGES_DIR = ".charlotte/changes";
export const CONDITIONS_DIR = ".charlotte/conditions";

export const tagPrefixOf = (id: string, product: Product): string =>
	product.tagPrefix ?? `${id}-v`;
export const nameOf = (id: string, product: Product): string =>
	product.name ?? id;
/** Where an `outputChanged` condition's value from the last release is kept. */
export const conditionOutputPath = (id: string, name: string): string =>
	`${CONDITIONS_DIR}/${id}/${name}.txt`;
export const DEPLOYS_DIR = ".charlotte/deploys";
export const deployRecordPath = (id: string): string =>
	`${DEPLOYS_DIR}/${id}.json`;
export const REQUIRES_DIR = ".charlotte/requires";
/** What a product's releases need live before they deploy, from the `after` lines of their change files. */
export const requiresPath = (id: string): string =>
	`${REQUIRES_DIR}/${id}.json`;
/** `<environment>/<product>/<target>` here points at the commit last deployed there, for an environment with `record: "ref"`. */
export const DEPLOY_REFS = "refs/deploys/";
export const deployRef = (
	environment: string,
	id: string,
	target: string,
): string => `${DEPLOY_REFS}${environment}/${id}/${target}`;
