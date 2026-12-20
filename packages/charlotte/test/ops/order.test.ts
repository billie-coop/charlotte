import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Effect, Exit, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { commandDeployerLayer } from "../../src/adapters/commandDeployer";
import { processCommandsLayer } from "../../src/adapters/commands";
import { gitRepoLayer } from "../../src/adapters/git";
import { dashSnapshot } from "../../src/ops/dash";
import { deploy } from "../../src/ops/deploy";
import { add, check } from "../../src/ops/inspect";
import { commit } from "../../src/ops/publish";
import { version } from "../../src/ops/version";
import { forgeLayer } from "../../src/adapters/forge";
import { environments } from "../environments";

// Deploy order from change files: `api/functions after: viewer` holds api's
// functions deploy until a viewer release with the change is live, from the
// release that carries the line on, and refuses a viewer rollback below it.

let root = "";
let dir = "";
let remote = "";
let log = "";

const logCommand = () => [
	"node",
	"-e",
	`require('fs').appendFileSync(${JSON.stringify(log)}, process.env.CHARLOTTE_PRODUCT + ' ' + process.env.CHARLOTTE_TARGET + ' ' + process.env.CHARLOTTE_VERSION + '\\n')`,
];
const production = (extra: Record<string, unknown> = {}) => ({
	production: {
		adapter: "command",
		command: logCommand(),
		from: "anywhere",
		...extra,
	},
});

const config = () => ({
	environments,
	products: {
		api: {
			paths: ["apps/api/**"],
			versionFiles: [{ file: "apps/api/package.json", format: "json" }],
			changelog: "apps/api/CHANGELOG.md",
			deploy: {
				migrations: production({ rollback: "refuse" }),
				functions: { ...production(), dependsOn: [{ target: "migrations" }] },
			},
		},
		viewer: {
			paths: ["apps/viewer/**"],
			versionFiles: [{ file: "apps/viewer/package.json", format: "json" }],
			changelog: "apps/viewer/CHANGELOG.md",
			deploy: {
				site: {
					...production(),
					dependsOn: [{ product: "api", target: "functions" }],
				},
			},
		},
		app: {
			paths: ["apps/app/**"],
			versionFiles: [{ file: "apps/app/package.json", format: "json" }],
			changelog: "apps/app/CHANGELOG.md",
			deploy: {
				ota: { ...production(), adoption: "gradual" },
				web: {
					...production(),
					dependsOn: [
						{ product: "api", target: "functions", atLeast: "1.0.0" },
					],
				},
			},
		},
	},
});

const gitIn = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => gitIn(dir, ...args);
const write = (path: string, text: string) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};
const read = (path: string) => readFileSync(join(dir, path), "utf8");
const commitAll = (message: string) => {
	git("add", "-A");
	git("commit", "-q", "-m", message);
};
const deployed = () =>
	existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];

const layer = () =>
	forgeLayer().pipe(
		Layer.provideMerge(commandDeployerLayer),
		Layer.provideMerge(processCommandsLayer),
		Layer.provideMerge(gitRepoLayer(dir)),
		Layer.provideMerge(NodeServices.layer),
	);
type Env = Layer.Success<ReturnType<typeof layer>>;
const runOk = async <A, E>(effect: Effect.Effect<A, E, Env>) => {
	const exit = await Effect.runPromiseExit(
		effect.pipe(Effect.provide(layer())),
	);
	if (!Exit.isSuccess(exit)) throw Cause.squash(exit.cause);
	return exit.value;
};
const runExit = <A, E>(effect: Effect.Effect<A, E, Env>) =>
	Effect.runPromiseExit(effect.pipe(Effect.provide(layer())));
const refusal = (exit: Exit.Exit<unknown, unknown>) =>
	Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "succeeded";

/** Cuts the product's release on the newest main, as the Release workflow does, and pushes it. */
const release = async (product: string) => {
	git("checkout", "-q", "main");
	git("pull", "-q", "--ff-only", "origin", "main");
	const plan = await runOk(
		version({ product, allowMajor: false, dryRun: false }),
	);
	await runOk(commit({ plan }));
	git("push", "-q", "origin", "main", "--tags");
	return plan;
};

/** A production deploy from the product's release tag. */
const deployAt = (
	tag: string,
	product: string,
	target: string,
	rollback = false,
) => {
	git("fetch", "-q", "origin");
	git("checkout", "-q", tag);
	return runExit(
		deploy({
			product,
			environment: "production",
			target,
			rollback,
			dryRun: false,
			remote: "origin",
			branch: "main",
			context: { inCi: false },
		}),
	);
};

/** A pull request's branch with these change files, merged into main. */
const merge = (files: Record<string, string>, code: string[] = []) => {
	git("checkout", "-q", "main");
	git("pull", "-q", "--ff-only", "origin", "main");
	for (const [name, text] of Object.entries(files))
		write(`.charlotte/changes/${name}`, text);
	for (const path of code) write(path, `// ${Math.random()}\n`);
	commitAll("a change");
	git("push", "-q", "origin", "main");
};

const VIEWER_READS_BOTH =
	"---\nviewer: patch\n---\n\nThe page reads invoices with or without ids.\n";
const API_DROPS_IDS =
	"---\napi: patch\napi/functions after: viewer\n---\n\nInvoices no longer carry internal ids.\n";

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "charlotte-order-"));
	dir = join(root, "work");
	remote = join(root, "remote.git");
	log = join(root, "deployed.log");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
	mkdirSync(dir);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	git("config", "commit.gpgsign", "false");
	git("config", "tag.gpgsign", "false");
	git("remote", "add", "origin", remote);
	write(".charlotte/config.json", JSON.stringify(config(), null, 2));
	write("apps/api/package.json", '{\n\t"version": "1.0.0"\n}\n');
	write("apps/viewer/package.json", '{ "version": "1.0.1" }\n');
	write("apps/app/package.json", '{ "version": "3.0.0" }\n');
	commitAll("start");
	for (const t of ["api-v1.0.0", "viewer-v1.0.1", "app-v3.0.0"])
		git("tag", "-a", t, "-m", t);
	git("push", "-q", "origin", "main", "--tags");
	// What's live: api 1.0.0 (both targets) and viewer 1.0.1.
	for (const [t, product, target] of [
		["api-v1.0.0", "api", "migrations"],
		["api-v1.0.0", "api", "functions"],
		["viewer-v1.0.1", "viewer", "site"],
	] as const)
		expect(refusal(await deployAt(t, product, target))).toBe("succeeded");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("deploy order from a change file", () => {
	it("holds the waiting target until the needed release is live, and its rollback after", async () => {
		merge({ "viewer.md": VIEWER_READS_BOTH, "api.md": API_DROPS_IDS }, [
			"apps/api/x.ts",
			"apps/viewer/x.ts",
		]);

		// api releases first: viewer has a release pending, so it needs a newer one.
		const plan = await release("api");
		expect(plan.requires).toEqual([
			"functions waits for viewer site newer than 1.0.1 (api.md)",
		]);
		expect(JSON.parse(read(".charlotte/requires/api.json"))).toEqual({
			schemaVersion: 1,
			product: "api",
			requires: [
				{
					from: "1.0.1",
					target: "functions",
					change: "api.md",
					needs: { product: "viewer", target: "site", newerThan: "1.0.1" },
				},
			],
		});
		// Written with the indent of api's version file.
		expect(read(".charlotte/requires/api.json")).toContain(
			'\n\t"schemaVersion"',
		);
		expect(existsSync(join(dir, ".charlotte/changes/api.md"))).toBe(false);

		// Its other target isn't held; functions is.
		expect(refusal(await deployAt("api-v1.0.1", "api", "migrations"))).toBe(
			"succeeded",
		);
		const held = await deployAt("api-v1.0.1", "api", "functions");
		expect(refusal(held)).toContain(
			"needs viewer site newer than 1.0.1 live in production first (api 1.0.1, api.md); 1.0.1 is live: deploy viewer first",
		);

		await release("viewer");
		expect(refusal(await deployAt("viewer-v1.0.2", "viewer", "site"))).toBe(
			"succeeded",
		);
		expect(refusal(await deployAt("api-v1.0.1", "api", "functions"))).toBe(
			"succeeded",
		);
		expect(deployed().slice(-3)).toEqual([
			"api migrations 1.0.1",
			"viewer site 1.0.2",
			"api functions 1.0.1",
		]);

		// Now viewer can't roll back below it while api's functions need it.
		const rollback = await deployAt("viewer-v1.0.1", "viewer", "site", true);
		expect(refusal(rollback)).toContain(
			"api functions 1.0.1 is live and needs viewer site newer than 1.0.1 (api.md); roll api back below 1.0.1 first",
		);
		// Once api's functions are back below the release that asked, it can.
		expect(
			refusal(await deployAt("api-v1.0.0", "api", "functions", true)),
		).toBe("succeeded");
		expect(
			refusal(await deployAt("viewer-v1.0.1", "viewer", "site", true)),
		).toBe("succeeded");
	});

	it("keeps the requirement for every later release", async () => {
		merge({ "viewer.md": VIEWER_READS_BOTH, "api.md": API_DROPS_IDS }, [
			"apps/api/x.ts",
		]);
		await release("api");
		merge({ "more.md": "---\napi: patch\n---\n\nFaster invoices.\n" }, [
			"apps/api/y.ts",
		]);
		await release("api");
		const exit = await deployAt("api-v1.0.2", "api", "functions");
		expect(refusal(exit)).toContain(
			"needs viewer site newer than 1.0.1 live in production first (api 1.0.1, api.md)",
		);
	});

	it("means the current release when nothing is pending for the needed product", async () => {
		merge({ "api.md": API_DROPS_IDS }, ["apps/api/x.ts"]);
		const plan = await release("api");
		expect(plan.requires).toEqual([
			"functions waits for viewer site 1.0.1 or newer (api.md)",
		]);
		expect(refusal(await deployAt("api-v1.0.1", "api", "migrations"))).toBe(
			"succeeded",
		);
		expect(refusal(await deployAt("api-v1.0.1", "api", "functions"))).toBe(
			"succeeded",
		);
	});

	it("works in either release order, and through a chain within one change", async () => {
		// migrations, then viewer, then functions.
		merge(
			{
				"viewer.md":
					"---\nviewer: patch\nviewer after: api/migrations\n---\n\nShows the new column.\n",
				"api.md": API_DROPS_IDS,
			},
			["apps/api/x.ts", "apps/viewer/x.ts"],
		);
		await release("viewer");
		await release("api");
		expect(
			JSON.parse(read(".charlotte/requires/viewer.json")).requires[0].needs,
		).toEqual({
			product: "api",
			target: "migrations",
			newerThan: "1.0.0",
		});
		expect(
			refusal(await deployAt("viewer-v1.0.2", "viewer", "site")),
		).toContain(
			"needs api migrations newer than 1.0.0 live in production first",
		);
		// viewer released first, so api's release found nothing pending for it: its 1.0.2.
		expect(refusal(await deployAt("api-v1.0.1", "api", "functions"))).toContain(
			"needs viewer site 1.0.2 or newer live in production first",
		);
		expect(refusal(await deployAt("api-v1.0.1", "api", "migrations"))).toBe(
			"succeeded",
		);
		expect(refusal(await deployAt("viewer-v1.0.2", "viewer", "site"))).toBe(
			"succeeded",
		);
		expect(refusal(await deployAt("api-v1.0.1", "api", "functions"))).toBe(
			"succeeded",
		);
	});

	it("refuses a release that waits for a product with no release and nothing pending", async () => {
		write(".charlotte/config.json", JSON.stringify(config(), null, 2));
		git("tag", "-d", "viewer-v1.0.1");
		git("push", "-q", "origin", ":refs/tags/viewer-v1.0.1");
		merge({ "api.md": API_DROPS_IDS }, ["apps/api/x.ts"]);
		const exit = await runExit(
			version({ product: "api", allowMajor: false, dryRun: true }),
		);
		expect(refusal(exit)).toContain(
			"api/functions deploys after viewer, which has no release and nothing pending to release",
		);
	});

	it("shows what a deploy still waits for in dash", async () => {
		merge({ "viewer.md": VIEWER_READS_BOTH, "api.md": API_DROPS_IDS }, [
			"apps/api/x.ts",
		]);
		await release("api");
		git("checkout", "-q", "main");
		const snapshot = await runOk(
			dashSnapshot({ remote: "origin", branch: "main" }),
		);
		const api = snapshot.products.find((p) => p.id === "api");
		const waits = (target: string) =>
			api?.targets
				.find((t) => t.name === target)
				?.deploys.find((d) => d.environment === "production")?.waits;
		expect(waits("functions")).toEqual([
			"viewer site newer than 1.0.1 (api.md)",
		]);
		expect(waits("migrations")).toBeUndefined();
	});
});

describe("rollbacks against dependsOn", () => {
	it("refuses rolling a target back below what a live dependsOn asks", async () => {
		merge({ "api.md": "---\napi: patch\n---\n\nFaster.\n" }, ["apps/api/x.ts"]);
		await release("api");
		expect(refusal(await deployAt("api-v1.0.1", "api", "migrations"))).toBe(
			"succeeded",
		);
		expect(refusal(await deployAt("api-v1.0.1", "api", "functions"))).toBe(
			"succeeded",
		);
		// app web needs api functions at 1.0.0 or newer: rolling back to 1.0.0 is fine.
		expect(refusal(await deployAt("app-v3.0.0", "app", "web"))).toBe(
			"succeeded",
		);
		expect(
			refusal(await deployAt("api-v1.0.0", "api", "functions", true)),
		).toBe("succeeded");
	});
});

describe("check", () => {
	const branch = (files: Record<string, string>, code: string[] = []) => {
		git("checkout", "-q", "main");
		git("pull", "-q", "--ff-only", "origin", "main");
		git("checkout", "-q", "-b", "feature", "main");
		for (const [name, text] of Object.entries(files))
			write(`.charlotte/changes/${name}`, text);
		for (const path of code) write(path, `// ${Math.random()}\n`);
		commitAll("feature");
	};
	const runCheck = () => runExit(check({ base: "main" }));

	it("says what each new line means now", async () => {
		branch({ "viewer.md": VIEWER_READS_BOTH, "api.md": API_DROPS_IDS }, [
			"apps/api/x.ts",
			"apps/viewer/x.ts",
		]);
		const exit = await runCheck();
		expect(Exit.isSuccess(exit) && exit.value.order).toEqual([
			".charlotte/changes/api.md: api/functions deploys after viewer site newer than 1.0.1 (viewer's next release)",
		]);
	});

	it("says when a line means the current release", async () => {
		branch({ "api.md": API_DROPS_IDS }, ["apps/api/x.ts"]);
		const exit = await runCheck();
		expect(Exit.isSuccess(exit) && exit.value.order).toEqual([
			".charlotte/changes/api.md: api/functions deploys after viewer site 1.0.1 or newer (nothing is pending for viewer, so its current release)",
		]);
	});

	it("refuses a needed change marked none in the same branch: it never releases", async () => {
		branch(
			{ "viewer.md": "---\nviewer: none\n---\n", "api.md": API_DROPS_IDS },
			["apps/api/x.ts", "apps/viewer/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"waits for viewer, but this branch's change to viewer is none, which never releases: give it a bump",
		);
	});

	it("refuses waiting for a target people take gradually", async () => {
		branch(
			{
				"api.md":
					"---\napi: patch\napi after: app/ota\n---\n\nDrops a field.\n",
			},
			["apps/api/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"app ota reaches people gradually, so it being live doesn",
		);
	});

	it("refuses waiting for a target that deploys main's newest commit where the waiting one keeps to the order", async () => {
		const cfg = JSON.parse(read(".charlotte/config.json"));
		cfg.products.viewer.deploy.site.production.deploys = "main";
		write(".charlotte/config.json", JSON.stringify(cfg, null, 2));
		branch(
			{ "api.md": "---\napi: patch\napi/functions after: viewer\n---\n\nX.\n" },
			["apps/api/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"viewer site deploys main's newest commit to production, so it has no release to wait for",
		);
	});

	it("refuses a wait where no environment checks dependencies", async () => {
		const cfg = JSON.parse(read(".charlotte/config.json"));
		cfg.environments.production.checkDependencies = false;
		write(".charlotte/config.json", JSON.stringify(cfg, null, 2));
		branch(
			{ "api.md": "---\napi: patch\napi/functions after: viewer\n---\n\nX.\n" },
			["apps/api/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"api functions has no deploy to an environment that checks dependencies (checkDependencies)",
		);
	});

	it("asks which target when the needed product has several", async () => {
		branch(
			{
				"viewer.md":
					"---\nviewer: patch\nviewer after: api\n---\n\nNew column.\n",
			},
			["apps/viewer/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"api deploys migrations, functions: name the one to wait for, as api/migrations",
		);
	});

	it("refuses a cycle: no order works", async () => {
		branch(
			{
				"viewer.md":
					"---\nviewer: patch\nviewer after: api/functions\n---\n\nNew field.\n",
				"api.md": API_DROPS_IDS,
			},
			["apps/api/x.ts", "apps/viewer/x.ts"],
		);
		expect(refusal(await runCheck())).toContain(
			"no order works; split the change",
		);
	});

	it("refuses a line for a product the file has no bump for", async () => {
		branch({ "api.md": "---\napi: none\napi after: viewer\n---\n" }, [
			"apps/api/x.ts",
		]);
		expect(refusal(await runCheck())).toContain(
			"has no bump for api: its release carries the order",
		);
	});
});

describe("add --after", () => {
	it("writes the line", async () => {
		const path = await runOk(
			add({
				products: new Map([["api", "patch"]]),
				note: "Invoices no longer carry internal ids.",
				after: [
					{
						waits: { product: "api", target: "functions" },
						needs: { product: "viewer" },
					},
				],
			}),
		);
		expect(read(path)).toBe(API_DROPS_IDS);
	});
});
