import { DateTime, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { Product } from "../../src/config";
import {
	DIVIDER_NOTE,
	isTimeZone,
	orderNotes,
	prependSection,
	prereleaseSections,
	releaseDate,
	renderSection,
	sectionFor,
} from "../../src/core/changelog";
import {
	type ChangeFile,
	type ChangeKind,
	formatChangeFile,
	parseChangeFile,
	slugFromNote,
	withoutProduct,
} from "../../src/core/changes";
import { diffLines, newestTag } from "../../src/core/conditions";
import { versionDrift } from "../../src/core/drift";
import {
	type DeployFacts,
	deployConfigProblems,
	deployDecision,
	settingsFor,
	withRecord,
} from "../../src/core/deploy";
import { environments } from "../environments";
import { matchesAny } from "../../src/core/glob";
import { sameIgnoringKeys } from "../../src/core/ignore";
import { groupProducts } from "../../src/core/groups";
import {
	type ConditionOutcome,
	checkBranch,
	decideRelease,
	releaseConfigProblems,
} from "../../src/core/policy";
import {
	bumpVersion,
	compareVersions,
	formatVersion,
	maxBump,
	nextVersion,
	parseVersion,
	type Version,
} from "../../src/core/semver";
import { renderTemplate, versionValues } from "../../src/core/template";
import {
	meetsNeed,
	type Need,
	requirementsFor,
	resolveNeed,
} from "../../src/core/requires";

const change = (
	name: string,
	products: Record<string, ChangeKind>,
	note = "A note",
): ChangeFile => ({
	name,
	products: new Map(Object.entries(products)),
	note,
});

const plain: Product = {
	paths: ["apps/calendar/**"],
	versionFiles: [{ file: "apps/calendar/build.zig.zon", format: "zon" }],
	changelog: "apps/calendar/CHANGELOG.md",
};
const storeOnly: Product = { ...plain, minimumBump: "minor" };
const gated: Product = {
	...plain,
	bumpConditions: [{ name: "native", bump: "minor", outputChanged: ["true"] }],
};
const unchanged: ConditionOutcome = {
	_tag: "NotMet",
	name: "native",
	bump: "minor",
};
const changed: ConditionOutcome = {
	_tag: "Met",
	name: "native",
	bump: "minor",
	reasons: ["native changed since the last release:", "  - a 1", "  + a 2"],
	baseline: true,
};
const noBaseline: ConditionOutcome = {
	_tag: "Met",
	name: "native",
	bump: "minor",
	reasons: ["native: no value is stored"],
	baseline: false,
};

describe("semver", () => {
	const v = (text: string): Version => {
		const parsed = parseVersion(text);
		if (!parsed) throw new Error(`${text} doesn't parse`);
		return parsed;
	};
	const bumped = (text: string, bump: "patch" | "minor" | "major") =>
		formatVersion(bumpVersion(v(text), bump));
	const next = (
		text: string,
		bump: "patch" | "minor" | "major",
		stage?: string,
	) => formatVersion(nextVersion({ current: v(text), bump, stage }));

	it("parses and bumps", () => {
		expect(parseVersion("1.20.3")).toEqual({
			major: 1,
			minor: 20,
			patch: 3,
			prerelease: [],
		});
		expect(bumped("1.20.3", "patch")).toBe("1.20.4");
		expect(bumped("1.20.3", "minor")).toBe("1.21.0");
		expect(bumped("1.20.3", "major")).toBe("2.0.0");
	});
	it("parses pre-releases, numbers as numbers", () => {
		expect(parseVersion("1.0.0-rc.2")?.prerelease).toEqual(["rc", 2]);
		expect(parseVersion("1.0.0-x-y.0a.10")?.prerelease).toEqual([
			"x-y",
			"0a",
			10,
		]);
		expect(formatVersion(v("1.0.0-alpha.beta.3"))).toBe("1.0.0-alpha.beta.3");
	});
	it("rejects anything but SemVer, and build metadata", () => {
		expect(parseVersion("1.2")).toBeUndefined();
		expect(parseVersion("01.2.3")).toBeUndefined();
		expect(parseVersion("1.2.3-")).toBeUndefined();
		expect(parseVersion("1.2.3-beta..1")).toBeUndefined();
		expect(parseVersion("1.2.3-beta.01")).toBeUndefined();
		expect(parseVersion("1.2.3+build.5")).toBeUndefined();
	});
	it("orders by SemVer precedence", () => {
		const chain = [
			"1.0.0-alpha",
			"1.0.0-alpha.1",
			"1.0.0-alpha.beta",
			"1.0.0-beta",
			"1.0.0-beta.2",
			"1.0.0-beta.11",
			"1.0.0-rc.1",
			"1.0.0",
			"1.0.1-alpha.0",
			"1.1.0",
		];
		for (let i = 1; i < chain.length; i++) {
			expect(
				compareVersions(v(chain[i - 1] ?? ""), v(chain[i] ?? "")),
			).toBeLessThan(0);
			expect(
				compareVersions(v(chain[i] ?? ""), v(chain[i - 1] ?? "")),
			).toBeGreaterThan(0);
		}
		expect(compareVersions(v("1.0.0-rc.1"), v("1.0.0-rc.1"))).toBe(0);
	});
	it("bumps a pre-release onto its base when the base already holds the bump", () => {
		expect(bumped("1.2.3-beta.1", "patch")).toBe("1.2.3");
		expect(bumped("1.2.3-beta.1", "minor")).toBe("1.3.0");
		expect(bumped("1.2.0-beta.1", "minor")).toBe("1.2.0");
		expect(bumped("1.2.0-beta.1", "major")).toBe("2.0.0");
		expect(bumped("2.0.0-beta.1", "major")).toBe("2.0.0");
	});
	it("works out the next version in and out of a stage", () => {
		expect(next("0.1.0", "minor", "alpha")).toBe("0.2.0-alpha.0");
		expect(next("0.2.0-alpha.0", "patch", "alpha")).toBe("0.2.0-alpha.1");
		expect(next("0.2.0-alpha.1", "minor", "alpha")).toBe("0.2.0-alpha.2");
		expect(next("0.2.0-alpha.1", "major", "alpha")).toBe("1.0.0-alpha.0");
		expect(next("0.2.0-alpha.1", "minor", "beta")).toBe("0.2.0-beta.0");
		expect(next("0.2.0-beta.4", "patch")).toBe("0.2.0");
		expect(next("0.2.0-beta.4", "major")).toBe("1.0.0");
		expect(next("0.2.0", "patch", "alpha")).toBe("0.2.1-alpha.0");
		// Not <stage>.<n>: starts the stage again, which the caller refuses when it goes down.
		expect(next("1.0.0-beta", "patch", "beta")).toBe("1.0.0-beta.0");
		expect(next("1.0.0-rc.1.2", "patch", "rc")).toBe("1.0.0-rc.0");
	});
	it("takes the larger bump", () => {
		expect(maxBump("patch", "minor")).toBe("minor");
		expect(maxBump(undefined, "patch")).toBe("patch");
		expect(maxBump("major", "minor")).toBe("major");
	});
});

describe("change files", () => {
	it("parses front matter and note", () => {
		const result = parseChangeFile(
			"a.md",
			'---\ncalendar: minor\n"clock": none\n---\nTimes follow you.\n',
		);
		expect(result._tag).toBe("Parsed");
		if (result._tag !== "Parsed") return;
		expect([...result.change.products]).toEqual([
			["calendar", "minor"],
			["clock", "none"],
		]);
		expect(result.change.note).toBe("Times follow you.");
	});
	it("allows no note when nothing releases", () => {
		expect(parseChangeFile("a.md", "---\nnotes: none\n---\n")._tag).toBe(
			"Parsed",
		);
	});
	it.each([
		["no front matter", "Just text"],
		["unknown kind", "---\ncalendar: big\n---\nNote"],
		["no products", "---\n---\nNote"],
		["missing note", "---\ncalendar: minor\n---\n"],
		["duplicate product", "---\ncalendar: minor\ncalendar: patch\n---\nNote"],
	])("rejects %s", (_, text) => {
		expect(parseChangeFile("a.md", text)._tag).toBe("Invalid");
	});
	it("writes what Markdown formatters leave alone", () => {
		expect(
			formatChangeFile(new Map([["notes", "minor"]]), "  Better search\n"),
		).toBe("---\nnotes: minor\n---\n\nBetter search\n");
		expect(formatChangeFile(new Map([["notes", "none"]]), "")).toBe(
			"---\nnotes: none\n---\n",
		);
	});
	it("round-trips through formatChangeFile", () => {
		const text = formatChangeFile(
			new Map([["notes", "minor"]]),
			"Better search",
		);
		const result = parseChangeFile("a.md", text);
		expect(result._tag === "Parsed" && result.change.note).toBe(
			"Better search",
		);
	});
	it("takes one product out", () => {
		const c = change("a.md", { calendar: "minor", clock: "minor" });
		expect([...(withoutProduct(c, "calendar")?.products.keys() ?? [])]).toEqual(
			["clock"],
		);
		expect(
			withoutProduct(change("b.md", { calendar: "minor" }), "calendar"),
		).toBeUndefined();
	});
	it("parses deploy order: one pair per needed product", () => {
		const result = parseChangeFile(
			"a.md",
			"---\napi: patch\napi/functions after: viewer, app/web\n---\nDrops ids.\n",
		);
		expect(result._tag === "Parsed" && result.change.after).toEqual([
			{
				waits: { product: "api", target: "functions" },
				needs: { product: "viewer" },
			},
			{
				waits: { product: "api", target: "functions" },
				needs: { product: "app", target: "web" },
			},
		]);
	});
	it.each([
		[
			"a waiting product with no bump in the file",
			"---\napi: none\napi after: viewer\n---\n",
		],
		[
			"a waiting product not in the file",
			"---\nviewer: patch\napi after: viewer\n---\nNote",
		],
		["nothing to wait for", "---\napi: patch\napi after:\n---\nNote"],
		[
			"a product waiting for itself",
			"---\napi: patch\napi after: api/migrations\n---\nNote",
		],
		[
			"a target waiting for itself",
			"---\napi: patch\napi/x after: api/x\n---\nNote",
		],
		[
			"a name that is no product",
			"---\napi: patch\napi after: Viewer!\n---\nNote",
		],
	])("rejects deploy order with %s", (_, text) => {
		expect(parseChangeFile("a.md", text)._tag).toBe("Invalid");
	});
	it("writes deploy order a line per waiting target, and reads it back", () => {
		const after = [
			{
				waits: { product: "api", target: "functions" },
				needs: { product: "viewer" },
			},
			{
				waits: { product: "api", target: "functions" },
				needs: { product: "app", target: "web" },
			},
		];
		const text = formatChangeFile(
			new Map([["api", "patch"]]),
			"Drops ids.",
			after,
		);
		expect(text).toBe(
			"---\napi: patch\napi/functions after: viewer, app/web\n---\n\nDrops ids.\n",
		);
		const result = parseChangeFile("a.md", text);
		expect(result._tag === "Parsed" && result.change.after).toEqual(after);
	});
	it("takes a product out with its deploy order, and keeps the rest", () => {
		const result = parseChangeFile(
			"a.md",
			"---\napi: patch\nviewer: patch\napi after: viewer/site\nviewer after: api/migrations\n---\nBoth.\n",
		);
		if (result._tag !== "Parsed") throw new Error(result.reason);
		expect(withoutProduct(result.change, "api")?.after).toEqual([
			{
				waits: { product: "viewer" },
				needs: { product: "api", target: "migrations" },
			},
		]);
		expect(
			withoutProduct(withoutProduct(result.change, "api")!, "viewer"),
		).toBeUndefined();
	});
	it("makes a slug", () => {
		expect(slugFromNote("Times follow your time zone when you travel.")).toBe(
			"times-follow-your-time-zone",
		);
	});
});

describe("globs", () => {
	it("matches folders, ** and *", () => {
		expect(matchesAny("apps/calendar/src/main.zig", ["apps/calendar"])).toBe(
			true,
		);
		expect(matchesAny("apps/calendar-mobile/app.json", ["apps/calendar"])).toBe(
			false,
		);
		expect(
			matchesAny("apps/calendar-mobile/app.json", ["apps/calendar-mobile/**"]),
		).toBe(true);
		expect(
			matchesAny("packages/time-core/apple/Shell/x.swift", [
				"packages/time-core/**/*.swift",
			]),
		).toBe(true);
		expect(
			matchesAny("packages/time-core/x.swift", [
				"packages/time-core/**/*.swift",
			]),
		).toBe(true);
		expect(matchesAny("apps/a/b.ts", ["apps/*/b.ts"])).toBe(true);
		expect(matchesAny("apps/a/c/b.ts", ["apps/*/b.ts"])).toBe(false);
	});

	it("leaves out what a !pattern matches, wherever it is in the list", () => {
		const paths = [
			"!packages/x/**/*.test.ts",
			"packages/x/**",
			"!packages/x/README.md",
		];
		expect(matchesAny("packages/x/src/a.ts", paths)).toBe(true);
		expect(matchesAny("packages/x/src/a.test.ts", paths)).toBe(false);
		expect(matchesAny("packages/x/README.md", paths)).toBe(false);
		expect(matchesAny("packages/x/src/a.ts", ["!packages/y/**"])).toBe(false);
	});
});

describe("ignored keys", () => {
	const pkg = (o: Record<string, unknown>) =>
		JSON.stringify({ name: "x", version: "1.0.0", ...o });
	it("counts a JSON file the same once the keys are removed, in any key order", () => {
		const keys = ["devDependencies", "scripts.lint"];
		expect(
			sameIgnoringKeys(
				pkg({
					devDependencies: { a: "1" },
					scripts: { lint: "a", build: "b" },
				}),
				JSON.stringify({
					scripts: { build: "b", lint: "c" },
					version: "1.0.0",
					name: "x",
				}),
				keys,
			),
		).toBe(true);
		expect(
			sameIgnoringKeys(pkg({}), pkg({ dependencies: { a: "1" } }), keys),
		).toBe(false);
		expect(
			sameIgnoringKeys(
				pkg({ scripts: { build: "b" } }),
				pkg({ scripts: { build: "c" } }),
				keys,
			),
		).toBe(false);
	});

	it("counts a file added, deleted or that will not parse as changed", () => {
		expect(sameIgnoringKeys(undefined, pkg({}), ["devDependencies"])).toBe(
			false,
		);
		expect(sameIgnoringKeys(pkg({}), undefined, ["devDependencies"])).toBe(
			false,
		);
		expect(sameIgnoringKeys("{", pkg({}), ["devDependencies"])).toBe(false);
	});
});

describe("changelog", () => {
	const section = renderSection({
		version: "1.2.0",
		date: "2026-12-09",
		changes: [
			change("a.md", { t: "minor" }, "First\nmore"),
			change("b.md", { t: "minor" }, "Second"),
		],
	});
	it("renders bullets in the order given", () => {
		expect(section).toBe(
			"## 1.2.0 (2026-12-09)\n\n- First\n  more\n- Second\n",
		);
	});
	it("puts a blank line after a note of several paragraphs or a list, as formatters do", () => {
		const long = renderSection({
			version: "1.2.0",
			date: "2026-12-09",
			changes: [
				change("a.md", { t: "minor" }, "One."),
				change("b.md", { t: "minor" }, "Two:\n\n- a\n- b"),
				change("c.md", { t: "minor" }, "Three."),
				change("d.md", { t: "minor" }, "Four.\n\nMore."),
			],
		});
		expect(long).toBe(
			"## 1.2.0 (2026-12-09)\n\n- One.\n- Two:\n\n  - a\n  - b\n\n- Three.\n- Four.\n\n  More.\n",
		);
	});
	it("creates, then prepends", () => {
		const first = prependSection({
			existing: undefined,
			title: "Calendar changelog",
			section,
		});
		expect(first).toBe(`# Calendar changelog\n\n${section}`);
		const next = renderSection({
			version: "1.3.0",
			date: "2026-12-10",
			changes: [change("c.md", { t: "minor" }, "Third")],
		});
		const both = prependSection({ existing: first, title: "x", section: next });
		expect(both.indexOf("## 1.3.0")).toBeLessThan(both.indexOf("## 1.2.0"));
		expect(sectionFor(both, "1.2.0")).toBe("- First\n  more\n- Second");
		expect(sectionFor(both, "9.9.9")).toBeUndefined();
	});
	it("adopts a changelog it did not write: its sections above a divider, the rest left as it was", () => {
		const before = [
			"# Changelog",
			"",
			"All notable changes to this project are documented here.",
			"",
			"## [Unreleased]",
			"",
			"- Pending work.",
			"",
			"## [0.1.1] - 2026-11-03",
			"",
			"- An old fix.",
			"",
		].join("\n");
		const section = (version: string, note: string) =>
			renderSection({
				version,
				date: "2026-12-12",
				changes: [change("a.md", { t: "patch" }, note)],
			});
		const adopted = prependSection({
			existing: before,
			title: "x",
			section: section("0.2.0", "First from charlotte."),
		});
		expect(adopted).toBe(
			[
				"# Changelog",
				"",
				"## 0.2.0 (2026-12-12)",
				"",
				"- First from charlotte.",
				"",
				"---",
				"",
				`_${DIVIDER_NOTE}_`,
				"",
				before.slice("# Changelog\n\n".length),
			].join("\n"),
		);
		const next = prependSection({
			existing: adopted,
			title: "x",
			section: section("0.2.1", "Second."),
		});
		expect(next.indexOf("## 0.2.1")).toBeLessThan(next.indexOf("## 0.2.0"));
		expect(next.split(DIVIDER_NOTE)).toHaveLength(2);
		expect(next.endsWith(before.slice("# Changelog\n\n".length))).toBe(true);
		// Only charlotte's part is read: the last section stops at the divider, and old headings aren't found.
		expect(sectionFor(next, "0.2.0")).toBe("- First from charlotte.");
		expect(
			sectionFor(`${next}\n## 0.1.0\n\n- Older.\n`, "0.1.0"),
		).toBeUndefined();
	});
	it("finds the divider after a formatter rewrote its rule and emphasis", () => {
		const formatted = `# C\n\n## 0.2.0 (2026-12-12)\n\n- One.\n\n***\n\n*${DIVIDER_NOTE}*\n\n## 0.1.0\n`;
		expect(sectionFor(formatted, "0.2.0")).toBe("- One.");
		const next = prependSection({
			existing: formatted,
			title: "x",
			section: "## 0.3.0 (2026-12-13)\n\n- Two.\n",
		});
		expect(next.indexOf("## 0.3.0")).toBeLessThan(next.indexOf("## 0.2.0"));
		expect(next.split(DIVIDER_NOTE)).toHaveLength(2);
	});
	it("orders notes by bump, biggest first, then by when the file was added, then by name", () => {
		const names = orderNotes({
			product: "t",
			changes: [
				change("a-fix.md", { t: "patch" }),
				change("z-feature.md", { t: "minor", other: "major" }),
				change("m-fix.md", { t: "patch" }),
				change("uncommitted.md", { t: "patch" }),
				change("b-fix.md", { t: "patch" }),
				change("break.md", { t: "major" }),
			],
			// m-fix was added first; a-fix and b-fix in the same commit.
			added: new Map([
				["m-fix.md", 1],
				["a-fix.md", 2],
				["b-fix.md", 2],
				["z-feature.md", 3],
				["break.md", 4],
			]),
		}).map((c) => c.name);
		expect(names).toEqual([
			"break.md",
			"z-feature.md",
			"m-fix.md",
			"a-fix.md",
			"b-fix.md",
			"uncommitted.md",
		]);
	});
	it("keeps a release and its pre-releases apart, and gathers the pre-releases for its notes", () => {
		const log = [
			"# x",
			"",
			"## 1.0.0 (2026-12-12)",
			"",
			"- Final",
			"",
			"## 1.0.0-rc.1 (2026-12-11)",
			"",
			"- Second",
			"",
			"## 1.0.0-rc.0 (2026-12-10)",
			"",
			"- First",
			"",
			"## 0.9.0 (2026-12-01)",
			"",
			"- Older",
		].join("\n");
		expect(sectionFor(log, "1.0.0")).toBe("- Final");
		expect(sectionFor(log, "1.0.0-rc.1")).toBe("- Second");
		expect(prereleaseSections(log, "1.0.0")).toEqual([
			"### 1.0.0-rc.1\n\n- Second",
			"### 1.0.0-rc.0\n\n- First",
		]);
		expect(prereleaseSections(log, "0.9.0")).toEqual([]);
		expect(prereleaseSections(log, "1.0.0-rc.1")).toEqual([]);
	});
});

describe("conditions", () => {
	it("diffs stored and new output by line", () => {
		expect(diffLines("h1\na 1\nb 2\n", "h2\na 1\nc 3\n")).toEqual([
			"- h1",
			"- b 2",
			"+ h2",
			"+ c 3",
		]);
	});
	it("finds the newest release tag by version", () => {
		expect(
			newestTag("app-v", [
				"app-v1.9.0",
				"app-v1.10.0",
				"app-vx",
				"other-v9.0.0",
			]),
		).toBe("app-v1.10.0");
		expect(
			newestTag("app-v", ["app-v1.0.0-rc.2", "app-v1.0.0", "app-v1.0.0-rc.10"]),
		).toBe("app-v1.0.0");
		expect(newestTag("app-v", ["app-v1.0.0-rc.2", "app-v1.0.0-rc.10"])).toBe(
			"app-v1.0.0-rc.10",
		);
		expect(newestTag("app-v", [])).toBeUndefined();
	});
});

describe("templates", () => {
	const v = { major: 1, minor: 38, patch: 7, prerelease: [] };
	it("renders version parts, inputs and padding", () => {
		expect(renderTemplate("{major}.{minor}.0", versionValues(v))).toEqual({
			_tag: "Rendered",
			text: "1.38.0",
		});
		expect(
			renderTemplate("{sdk}{major:3}{minor:2}{patch:2}", {
				...versionValues(v),
				sdk: "58",
			}),
		).toEqual({ _tag: "Rendered", text: "580013807" });
	});
	it("refuses unknown placeholders and values wider than their slot", () => {
		expect(renderTemplate("{nope}", versionValues(v))._tag).toBe("Invalid");
		expect(renderTemplate("{minor:1}", versionValues(v))._tag).toBe("Invalid");
	});
	const stages = ["alpha", "beta", "rc"];
	const pre = (prerelease: (string | number)[]) => ({
		major: 0,
		minor: 2,
		patch: 0,
		prerelease,
	});
	const store = "{major:2}{minor:2}{patch:2}{preStage:1}{preNumber:2}";
	it("gives pre-release placeholders, with the base as major, minor and patch", () => {
		expect(versionValues(pre(["beta", 3]), stages)).toMatchObject({
			version: "0.2.0-beta.3",
			major: "0",
			minor: "2",
			patch: "0",
			prerelease: "beta.3",
			preStage: "2",
			preNumber: "3",
		});
		expect(versionValues(pre([]), stages)).toMatchObject({
			prerelease: "",
			preStage: "4",
			preNumber: "0",
		});
		expect(versionValues(pre(["nope", 1]), stages)).not.toHaveProperty(
			"preStage",
		);
	});
	it("makes store numbers that go up through a cycle", () => {
		const cycle = [
			pre(["alpha", 5]),
			pre(["beta", 0]),
			pre(["rc", 2]),
			pre([]),
		].map((p) => {
			const r = renderTemplate(store, versionValues(p, stages));
			return r._tag === "Rendered" ? Number(r.text) : Number.NaN;
		});
		expect(cycle).toEqual([200105, 200200, 200302, 200400]);
		expect(
			renderTemplate(store, versionValues(pre(["rc", 100]), stages))._tag,
		).toBe("Invalid");
	});
});

describe("decideRelease", () => {
	const base = {
		id: "calendar",
		currentVersion: "1.1.0",
		allowMajor: false,
		conditions: [],
	};
	it("takes the largest bump and uses none-only files too", () => {
		const d = decideRelease({
			...base,
			product: storeOnly,
			changes: [
				change("a.md", { calendar: "minor" }),
				change("b.md", { calendar: "none" }),
				change("c.md", { other: "major" }),
			],
		});
		expect(d._tag).toBe("Release");
		if (d._tag !== "Release") return;
		expect(d.version).toBe("1.2.0");
		expect(d.changes.map((c) => c.name)).toEqual(["a.md"]);
		expect(d.used.map((c) => c.name)).toEqual(["a.md", "b.md"]);
	});
	it("has nothing to do with only none", () => {
		expect(
			decideRelease({
				...base,
				product: storeOnly,
				changes: [change("b.md", { calendar: "none" })],
			})._tag,
		).toBe("Nothing");
	});
	it("refuses a release below the minimum bump", () => {
		const d = decideRelease({
			...base,
			product: storeOnly,
			changes: [change("a.md", { calendar: "patch" })],
		});
		expect(d._tag).toBe("Refused");
	});
	it("allows a patch when no condition needs more", () => {
		const d = decideRelease({
			...base,
			conditions: [unchanged],
			product: gated,
			changes: [change("a.md", { calendar: "patch" })],
		});
		expect(d._tag === "Release" && d.version).toBe("1.1.1");
	});
	it.each([changed, noBaseline])(
		"refuses a patch when a condition needs a minor",
		(c) => {
			const d = decideRelease({
				...base,
				conditions: [c],
				product: gated,
				changes: [change("a.md", { calendar: "patch" })],
			});
			expect(d._tag === "Refused" && d.reasons).toEqual([
				"a patch for calendar can’t ship:",
				...c.reasons.map((r) => `  ${r}`),
				"Mark one of its change files minor, then release again.",
			]);
		},
	);
	it("releases a minor whatever the condition says, without raising a patch", () => {
		const d = decideRelease({
			...base,
			conditions: [changed],
			product: gated,
			changes: [change("a.md", { calendar: "minor" })],
		});
		expect(d._tag === "Release" && d.version).toBe("1.2.0");
	});
	it("allows a patch with no minimum and no conditions", () => {
		const d = decideRelease({
			...base,
			product: plain,
			changes: [change("a.md", { calendar: "patch" })],
		});
		expect(d._tag === "Release" && d.version).toBe("1.1.1");
	});
	it("waits for the products it releases after", () => {
		const after: Product = { ...plain, releaseAfter: ["core"] };
		const d = decideRelease({
			...base,
			product: after,
			changes: [
				change("a.md", { calendar: "minor" }),
				change("b.md", { core: "patch" }),
			],
		});
		expect(d._tag === "Refused" && d.reasons).toEqual([
			"release core first: it has pending change files (releaseAfter)",
		]);
		const ready = decideRelease({
			...base,
			product: after,
			changes: [change("a.md", { calendar: "minor", core: "none" })],
		});
		expect(ready._tag === "Release" && ready.version).toBe("1.2.0");
	});
	it("cuts pre-releases in the product’s stage and graduates without one", () => {
		const staged = (stage?: string): Product => ({
			...plain,
			prerelease: {
				stages: ["alpha", "beta", "rc"],
				...(stage ? { stage } : {}),
			},
		});
		const decide = (
			currentVersion: string,
			product: Product,
			kind: ChangeKind = "patch",
		) =>
			decideRelease({
				...base,
				product,
				currentVersion,
				changes: [change("a.md", { calendar: kind })],
			});
		expect(decide("0.1.0", staged("alpha"), "minor")).toMatchObject({
			version: "0.2.0-alpha.0",
		});
		expect(decide("0.2.0-alpha.0", staged("alpha"))).toMatchObject({
			version: "0.2.0-alpha.1",
		});
		expect(decide("0.2.0-alpha.1", staged("rc"))).toMatchObject({
			version: "0.2.0-rc.0",
		});
		expect(decide("0.2.0-rc.3", staged())).toMatchObject({ version: "0.2.0" });
		expect(decide("0.2.0-rc.3", staged("beta"))).toEqual({
			_tag: "Refused",
			reasons: [
				"0.2.0-beta.0 would sort before 0.2.0-rc.3: a release must go up. Use a later pre-release stage, or a bigger bump.",
			],
		});
		expect(decide("0.2.0-rc.3", staged("beta"), "minor")._tag).toBe("Refused");
		expect(decide("0.2.0-rc.3", staged("alpha"), "major")._tag).toBe("Refused");
		expect(
			decideRelease({
				...base,
				allowMajor: true,
				product: staged("alpha"),
				currentVersion: "0.2.0-rc.3",
				changes: [change("a.md", { calendar: "major" })],
			}),
		).toMatchObject({ version: "1.0.0-alpha.0" });
	});

	it("needs --major for a major", () => {
		const changes = [change("a.md", { calendar: "major" })];
		expect(decideRelease({ ...base, product: storeOnly, changes })._tag).toBe(
			"Refused",
		);
		const d = decideRelease({
			...base,
			allowMajor: true,
			product: storeOnly,
			changes,
		});
		expect(d._tag === "Release" && d.version).toBe("2.0.0");
	});
});

describe("checkBranch", () => {
	const config = {
		products: {
			calendar: storeOnly,
			gated: { ...gated, paths: ["apps/gated/**"] },
		},
	};
	const parsed = (...changes: ChangeFile[]) =>
		changes.map((c) => ({ _tag: "Parsed" as const, change: c }));
	const run = (input: Partial<Parameters<typeof checkBranch>[0]>) =>
		checkBranch({
			config,
			changedFiles: [],
			parsed: [],
			touchedChangeFiles: [],
			conditions: new Map(),
			changesDir: ".charlotte/changes",
			...input,
		});

	it("passes a branch that touches nothing", () => {
		expect(run({ changedFiles: ["README.md"] }).problems).toEqual([]);
	});
	it("fails a product change with no change file", () => {
		const result = run({ changedFiles: ["apps/calendar/src/main.zig"] });
		expect(result.touched).toEqual(["calendar"]);
		expect(result.problems).toHaveLength(1);
	});
	it("passes with a change file added on the branch, none included", () => {
		const result = run({
			changedFiles: ["apps/calendar/src/main.zig", ".charlotte/changes/a.md"],
			parsed: parsed(change("a.md", { calendar: "none" })),
			touchedChangeFiles: ["a.md"],
		});
		expect(result.problems).toEqual([]);
	});
	it("lets a product with optional change files change without one", () => {
		const result = checkBranch({
			config: {
				products: {
					site: {
						...storeOnly,
						paths: ["apps/site/**"],
						changeFiles: "optional",
					},
				},
			},
			changedFiles: ["apps/site/index.html"],
			parsed: [],
			touchedChangeFiles: [],
			conditions: new Map(),
			changesDir: ".charlotte/changes",
		});
		expect(result).toEqual({ problems: [], touched: ["site"] });
	});
	it("does not count a change file from an earlier branch", () => {
		const result = run({
			changedFiles: ["apps/calendar/x.zig"],
			parsed: parsed(change("old.md", { calendar: "minor" })),
		});
		expect(result.problems).toHaveLength(1);
	});
	it("fails unknown products, invalid files and bumps below the minimum", () => {
		const result = run({
			parsed: [
				...parsed(
					change("a.md", { nope: "minor" }),
					change("b.md", { calendar: "patch" }),
				),
				{ _tag: "Invalid", name: "c.md", reason: "has no front matter" },
			],
		});
		expect(result.problems).toHaveLength(3);
	});
	it("lets a branch touch a product with no baseline, unless it asks for a patch", () => {
		const conditions = new Map([["gated", [noBaseline]]]);
		const none = run({
			changedFiles: ["apps/gated/a.ts", ".charlotte/changes/a.md"],
			parsed: parsed(change("a.md", { gated: "none" })),
			touchedChangeFiles: ["a.md"],
			conditions,
		});
		expect(none.problems).toEqual([]);
		const patch = run({
			changedFiles: ["apps/gated/a.ts", ".charlotte/changes/a.md"],
			parsed: parsed(change("a.md", { gated: "patch" })),
			touchedChangeFiles: ["a.md"],
			conditions,
		});
		expect(patch.problems.length).toBeGreaterThan(0);
	});
	it("needs a pending minor when a condition says so", () => {
		const conditions = new Map([["gated", [changed]]]);
		const patch = run({
			changedFiles: ["apps/gated/a.ts", ".charlotte/changes/a.md"],
			parsed: parsed(change("a.md", { gated: "patch" })),
			touchedChangeFiles: ["a.md"],
			conditions,
		});
		expect(patch.problems.length).toBeGreaterThan(0);
		const minor = run({
			changedFiles: ["apps/gated/a.ts", ".charlotte/changes/a.md"],
			parsed: parsed(
				change("a.md", { gated: "patch" }),
				change("b.md", { gated: "minor" }),
			),
			touchedChangeFiles: ["a.md"],
			conditions,
		});
		expect(minor.problems).toEqual([]);
	});
	it("leaves an unrelated branch alone when a condition is met", () => {
		const conditions = new Map([["gated", [noBaseline]]]);
		expect(run({ changedFiles: ["README.md"], conditions }).problems).toEqual(
			[],
		);
	});
});

describe("deploy config", () => {
	const site = (deploy: Record<string, unknown>) =>
		({
			paths: ["apps/site/**"],
			versionFiles: [{ file: "apps/site/package.json", format: "json" }],
			changelog: "apps/site/CHANGELOG.md",
			deploy,
		}) as const;
	const step = { adapter: "command", command: ["true"] } as const;

	it("names unknown dependencies, targets without a step, and bad versions", () => {
		const problems = deployConfigProblems({
			environments,
			products: {
				a: site({ web: { staging: step, dependsOn: [{ product: "nope" }] } }),
				b: site({ web: {} }),
				c: site({
					web: {
						production: { ...step, from: "ci" },
						dependsOn: [{ product: "d", atLeast: "one" }],
					},
				}),
				d: site({ x: { staging: step }, y: { staging: step } }),
			},
		} as never);
		expect(problems).toEqual([
			'a web depends on "nope", which is not a product',
			"b web: a deploy target needs a step for an environment (staging or production)",
			"c web depends on d deploys x, y: name one with --target",
			'c web: atLeast "one" is not a SemVer version',
		]);
	});

	it("checks dependencies on its own targets and match templates", () => {
		const problems = deployConfigProblems({
			environments,
			products: {
				a: site({
					update: {
						production: { ...step, from: "ci" },
						dependsOn: [
							{ target: "stores", match: "{major}.{minor}" },
							{ match: "{sdk}" },
						],
					},
					stores: { production: { ...step, from: "anywhere" } },
				}),
			},
		} as never);
		expect(problems).toEqual([
			"a update: a dependency on another of its own targets names it",
		]);
		expect(
			deployConfigProblems({
				environments,
				products: {
					a: site({
						update: {
							production: { ...step, from: "ci" },
							dependsOn: [{ target: "stores", match: "{sdk}" }],
						},
						stores: { production: { ...step, from: "anywhere" } },
					}),
				},
			} as never),
		).toEqual([
			'a update: {sdk} in match "{sdk}" is not a version placeholder',
		]);
		expect(
			deployConfigProblems({
				environments,
				products: {
					a: site({
						update: {
							production: { ...step, from: "ci" },
							dependsOn: [
								{
									target: "stores",
									match: "{major}.{preStage}",
									atLeast: "1.0.0-rc.1",
								},
							],
						},
						stores: { production: { ...step, from: "anywhere" } },
					}),
				},
			} as never),
		).toEqual([
			'a update: {preStage} in match "{major}.{preStage}" is for derived fields; match the version, its parts or {prerelease}',
		]);
	});

	it("checks derived fields and bump conditions", () => {
		const problems = releaseConfigProblems({
			products: {
				a: {
					...plain,
					versionFiles: [
						{ file: "a.json", format: "json", value: "{major}" },
						{ file: "b.json", format: "json", key: "x", value: "{nope}" },
						{ file: "c.json", format: "json", increasing: true },
					],
					releaseAfter: ["a", "nope"],
					bumpConditions: [
						{ name: "Native", bump: "minor", exitCode: ["true"] },
						{ name: "ok", bump: "minor", exitCode: ["true"] },
						{ name: "ok", bump: "major", exitCode: ["true"] },
					],
				},
			},
		});
		expect(problems).toEqual([
			"a: the first version file holds the version, so it can’t have a value",
			'a b.json: {nope} in "{nope}" is not a known placeholder',
			"a c.json: inputs and increasing go with a value",
			'a: releaseAfter names "a", which is not another product',
			'a: releaseAfter names "nope", which is not another product',
			'a: bump condition "Native" must be lowercase letters, digits and dashes',
			'a: two bump conditions are named "ok"',
		]);
	});

	it("takes only stages that are one SemVer word starting with a letter", () => {
		const decodes = (stages: string[]) =>
			Schema.is(Product)({
				...plain,
				prerelease: { stages, stage: stages[0] },
			});
		expect(decodes(["alpha", "beta", "rc", "pre-view2"])).toBe(true);
		expect(decodes(["1beta"])).toBe(false);
		expect(decodes(["beta.1"])).toBe(false);
		expect(decodes(["be ta"])).toBe(false);
		expect(decodes([])).toBe(false);
	});

	it("checks pre-release stages", () => {
		const problems = releaseConfigProblems({
			products: {
				a: {
					...plain,
					prerelease: { stages: ["beta", "alpha", "alpha"], stage: "rc" },
				},
				b: {
					...plain,
					versionFiles: [{ file: "CMakeLists.txt", format: "cmake" }],
					prerelease: { stages: ["alpha", "beta", "rc"], stage: "beta" },
				},
				c: {
					...plain,
					versionFiles: [
						{ file: "package.json", format: "json" },
						{
							file: "app.json",
							format: "json",
							key: "code",
							value: "{preStage}{preNumber:2}",
						},
					],
					prerelease: { stages: ["alpha", "beta", "rc"] },
				},
			},
		});
		expect(problems).toEqual([
			'a: pre-release stages must each sort after the one before; "alpha" doesn\'t sort after "beta"',
			'a: pre-release stages must each sort after the one before; "alpha" doesn\'t sort after "alpha"',
			'a: pre-release stage "rc" is not one of its stages (beta, alpha, alpha)',
			"b CMakeLists.txt: CMake's project(VERSION) takes only numbers, so it can't hold a pre-release",
		]);
	});

	it("needs environments once a product deploys, each named and each behaviour consistent", () => {
		expect(
			deployConfigProblems({
				products: { a: site({ web: { staging: step } }) },
			} as never),
		).toEqual([
			'products deploy, but the config declares no environments: add "environments" (see Deploys in the docs)',
		]);
		expect(
			deployConfigProblems({ products: { a: site({}) } } as never),
		).toEqual([]);
		expect(
			deployConfigProblems({
				environments: {
					Dev: { deploys: "any-commit", record: "ref", from: "anywhere" },
					preview: {
						deploys: "any-commit",
						record: "ref",
						from: "anywhere",
						rollback: "redeploy",
					},
					beta: {
						deploys: "release",
						record: "ref",
						from: "ci",
						recordOnly: true,
					},
					data: {
						deploys: "main",
						record: "ref",
						from: "ci",
						checkDependencies: true,
					},
				},
				products: {},
			} as never),
		).toEqual([
			'environment "Dev": a name is lower-case letters, digits and dashes, starting with a letter or digit',
			"environment preview: rollback is for an environment that deploys releases",
			"environment beta deploys releases, so it needs rollback",
			'environment beta: recordOnly needs record "file"',
			'environment data: checkDependencies needs record "file"',
		]);
	});

	it("refuses a step under an undeclared environment, and checks each step’s overrides", () => {
		expect(
			deployConfigProblems({
				environments: {
					...environments,
					data: { deploys: "main", record: "file", from: "ci" },
				},
				products: {
					a: site({
						web: { stagin: step, staging: { ...step, rollback: "refuse" } },
						feeds: {
							data: { ...step, deploys: "release" },
							production: { ...step, deploys: "main" },
						},
					}),
				},
			} as never),
		).toEqual([
			'a web: "stagin" is not an environment; the config declares staging, production or data',
			"a web staging: rollback is for a step that deploys releases",
			"a feeds data deploys releases, so it needs rollback",
		]);
	});

	it("needs each dependency to deploy to every environment that checks it", () => {
		expect(
			deployConfigProblems({
				environments,
				products: {
					a: site({
						web: {
							staging: step,
							production: step,
							dependsOn: [{ product: "b" }],
						},
					}),
					b: site({ db: { staging: step } }),
				},
			} as never),
		).toEqual(["a web depends on b, which has no production deploy"]);
	});

	it("merges a step’s overrides over its environment", () => {
		expect(
			settingsFor(environments.production, { ...step, from: "anywhere" }),
		).toEqual({
			deploys: "release",
			record: "file",
			from: "anywhere",
			rollback: "redeploy",
			recordOnly: true,
			checkDependencies: true,
		});
		expect(
			settingsFor(environments.production, { ...step, deploys: "main" }),
		).toEqual({
			deploys: "main",
			record: "file",
			from: "ci",
			recordOnly: true,
			checkDependencies: true,
		});
		expect(settingsFor(environments.staging, step)).toEqual({
			deploys: "any-commit",
			record: "ref",
			from: "anywhere",
			recordOnly: false,
			checkDependencies: false,
		});
	});

	it("keeps other targets when recording one", () => {
		const record = {
			version: "1.0.0",
			tag: "a-v1.0.0",
			commit: "abc",
			deployedAt: "2026-12-09T00:00:00.000Z",
			by: "me",
			rollback: false,
		};
		const first = withRecord({
			file: undefined,
			product: "a",
			target: "update",
			environment: "production",
			record,
		});
		const second = withRecord({
			file: first,
			product: "a",
			target: "stores",
			environment: "production",
			record,
		});
		const third = withRecord({
			file: second,
			product: "a",
			target: "stores",
			environment: "beta",
			record,
		});
		expect(Object.keys(third.targets)).toEqual(["update", "stores"]);
		expect(Object.keys(third.targets.stores ?? {})).toEqual([
			"production",
			"beta",
		]);
	});
});

describe("deployDecision with pre-releases", () => {
	const facts = (overrides: Partial<DeployFacts>): DeployFacts => ({
		id: "a",
		environment: "production",
		settings: settingsFor(environments.production, {
			adapter: "command",
			command: ["true"],
			from: "anywhere",
		}),
		tagPrefix: "a-v",
		dependsOn: [],
		head: "h",
		mainHead: "h",
		tagsAtHead: [],
		productTags: ["a-v0.2.0-rc.3", "a-v0.2.0", "a-v0.2.0-rc.10"],
		inCi: false,
		rollback: false,
		dependencies: [],
		...overrides,
	});
	const live = (version: string) => ({
		version,
		tag: `b-v${version}`,
		commit: "c",
		deployedAt: "2026-12-11T00:00:00.000Z",
		by: "me",
		rollback: false,
	});

	it("takes the full release as newer than its pre-releases", () => {
		expect(deployDecision(facts({ tagsAtHead: ["a-v0.2.0"] }))).toMatchObject({
			_tag: "Deploy",
			version: "0.2.0",
		});
		expect(deployDecision(facts({ tagsAtHead: ["a-v0.2.0-rc.10"] }))._tag).toBe(
			"Refused",
		);
		expect(
			deployDecision(facts({ tagsAtHead: ["a-v0.2.0-rc.10"], rollback: true })),
		).toMatchObject({ _tag: "Deploy", version: "0.2.0-rc.10" });
	});

	it("deploys a pre-release that is the newest tag", () => {
		expect(
			deployDecision(
				facts({
					tagsAtHead: ["a-v0.3.0-alpha.0"],
					productTags: ["a-v0.2.0", "a-v0.3.0-alpha.0"],
				}),
			),
		).toMatchObject({ _tag: "Deploy", version: "0.3.0-alpha.0" });
	});

	it("checks nothing for a deploy of any commit unless the environment limits where it runs", () => {
		const anyCommit = (from: "anywhere" | "ci", inCi: boolean) =>
			deployDecision(
				facts({
					environment: "dev",
					settings: settingsFor(
						{ deploys: "any-commit", record: "ref", from },
						{ adapter: "command", command: ["true"] },
					),
					inCi,
				}),
			);
		expect(anyCommit("anywhere", false)).toEqual({
			_tag: "Deploy",
			checks: [],
		});
		expect(anyCommit("ci", true)).toMatchObject({
			_tag: "Deploy",
			checks: [{ name: "from" }],
		});
		expect(anyCommit("ci", false)).toMatchObject({
			_tag: "Refused",
			reasons: ["a deploys to dev only from CI"],
		});
	});

	it("compares atLeast by precedence", () => {
		const needing = (atLeast: string, version: string) =>
			deployDecision(
				facts({
					tagsAtHead: ["a-v0.2.0"],
					dependsOn: [{ product: "b", atLeast }],
					dependencies: [live(version)],
				}),
			)._tag;
		expect(needing("1.0.0", "1.0.0-rc.3")).toBe("Refused");
		expect(needing("1.0.0-rc.1", "1.0.0-rc.3")).toBe("Deploy");
		expect(needing("1.0.0-rc.1", "1.0.0")).toBe("Deploy");
	});
});

describe("groupProducts", () => {
	it("keeps the order groups first appear in, puts the ungrouped last, and sorts by id", () => {
		const groups = groupProducts([
			{ id: "notes-mobile", group: "Notes" },
			{ id: "loose" },
			{ id: "shop-web", group: "Shop" },
			{ id: "notes-core", group: "Notes" },
			{ id: "shop-mobile", group: "Shop" },
		]);
		expect(
			[...groups].map(([group, ps]) => [group, ps.map((p) => p.id)]),
		).toEqual([
			["Notes", ["notes-core", "notes-mobile"]],
			["Shop", ["shop-mobile", "shop-web"]],
			["Other", ["loose"]],
		]);
	});
});

describe("releaseDate", () => {
	// 03:00 UTC on 12 December is still the evening of the 11th in Vancouver.
	const evening = DateTime.makeUnsafe("2026-12-12T03:00:00Z");
	it("dates a release by the config's time zone", () => {
		expect(releaseDate(evening, "America/Vancouver")).toBe("2026-12-11");
		expect(releaseDate(evening, "UTC")).toBe("2026-12-12");
		expect(releaseDate(evening, "Pacific/Auckland")).toBe("2026-12-12");
	});
	it("uses the machine's time zone when the config has none", () => {
		const local = new Date("2026-12-12T03:00:00Z");
		const expected = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(local.getDate()).padStart(2, "0")}`;
		expect(releaseDate(evening, undefined)).toBe(expected);
	});
	it("knows a time zone name", () => {
		expect(isTimeZone("America/Vancouver")).toBe(true);
		expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
	});
});

describe("versionDrift", () => {
	const drift = (current: string, tags: string[]) =>
		versionDrift({ id: "app", current, tagPrefix: "v", tags });
	it("says nothing before the first tag, or when the file matches the newest tag", () => {
		expect(drift("0.5.0", [])).toBeUndefined();
		expect(drift("0.5.0", ["v0.4.0", "v0.5.0"])).toBeUndefined();
		expect(drift("1.1.0-rc.2", ["v1.0.0", "v1.1.0-rc.2"])).toBeUndefined();
	});
	it("warns when the file is ahead of the newest tag, or behind it", () => {
		expect(drift("0.5.0", ["v0.3.0", "v0.4.0"])).toBe(
			"app: the version file says 0.5.0, but the newest tag is v0.4.0. The next release bumps from 0.5.0, so 0.5.0 itself is never released; set the file back to 0.4.0, or tag the commit that released 0.5.0.",
		);
		expect(drift("0.3.0", ["v0.4.0"])).toBe(
			"app: the version file says 0.3.0, behind the newest tag, v0.4.0.",
		);
	});
});

describe("deploy order requirements", () => {
	const need = (extra: Partial<Need>): Need => ({
		product: "viewer",
		target: "site",
		...extra,
	});
	const live = (version: string) => ({
		version,
		tag: `x-v${version}`,
		commit: "c",
		deployedAt: "2026-12-11T00:00:00.000Z",
		by: "me",
		rollback: false,
	});
	const facts = (overrides: Partial<DeployFacts>): DeployFacts => ({
		id: "a",
		environment: "production",
		settings: settingsFor(environments.production, {
			adapter: "command",
			command: ["true"],
			from: "anywhere",
		}),
		tagPrefix: "a-v",
		dependsOn: [],
		targetName: "functions",
		head: "h",
		mainHead: "h",
		tagsAtHead: ["a-v1.2.0"],
		productTags: ["a-v1.0.0", "a-v1.1.0", "a-v1.2.0"],
		inCi: false,
		rollback: false,
		dependencies: [],
		...overrides,
	});
	const requirement = (from: string, target?: string) => ({
		from,
		...(target ? { target } : {}),
		change: "drop-ids.md",
		needs: need({ newerThan: "1.0.1" }),
	});

	it("meets a need by SemVer order, a pre-release included", () => {
		expect(meetsNeed(need({ newerThan: "1.0.1" }), "1.0.2-rc.0")).toBe(true);
		expect(meetsNeed(need({ newerThan: "1.0.1" }), "1.0.1")).toBe(false);
		expect(meetsNeed(need({ atLeast: "1.0.1" }), "1.0.1")).toBe(true);
		expect(meetsNeed(need({ atLeast: "1.0.1" }), undefined)).toBe(false);
	});

	it("settles a need as newer than now when a release is pending", () => {
		expect(
			resolveNeed({
				product: "v",
				target: "s",
				current: "1.0.1",
				pending: true,
			}),
		).toEqual({
			product: "v",
			target: "s",
			newerThan: "1.0.1",
		});
		expect(
			resolveNeed({
				product: "v",
				target: "s",
				current: "1.0.1",
				pending: false,
			}),
		).toEqual({
			product: "v",
			target: "s",
			atLeast: "1.0.1",
		});
	});

	it("applies from its release on, to its target or every target", () => {
		const all = [
			requirement("1.1.0"),
			requirement("1.3.0"),
			requirement("1.0.0", "migrations"),
		];
		expect(requirementsFor(all, "functions", parseVersion("1.2.0"))).toEqual([
			all[0],
		]);
		expect(requirementsFor(all, "functions", undefined)).toEqual([
			all[0],
			all[1],
		]);
	});

	it("holds a deploy until the need is live", () => {
		const decision = deployDecision(
			facts({
				requirements: [
					{ requirement: requirement("1.1.0"), live: live("1.0.1") },
				],
			}),
		);
		expect(decision._tag === "Refused" && decision.reasons).toEqual([
			"needs viewer site newer than 1.0.1 live in production first (a 1.1.0, drop-ids.md); 1.0.1 is live: deploy viewer first",
		]);
		expect(
			deployDecision(
				facts({
					requirements: [
						{ requirement: requirement("1.1.0"), live: live("1.0.2") },
					],
				}),
			)._tag,
		).toBe("Deploy");
	});

	it("checks the order only where the environment checks dependencies", () => {
		const unmet = {
			requirements: [
				{ requirement: requirement("1.1.0"), live: live("1.0.1") },
			],
		};
		expect(
			deployDecision(
				facts({
					...unmet,
					settings: settingsFor(
						{ ...environments.production, checkDependencies: false },
						{ adapter: "command", command: ["true"], from: "anywhere" },
					),
				}),
			)._tag,
		).toBe("Deploy");
	});

	it("refuses a rollback below what a live dependsOn match needs", () => {
		const rollback = facts({
			tagsAtHead: ["a-v1.1.0"],
			rollback: true,
			dependents: [
				{
					_tag: "DependsOn",
					product: "a",
					target: "ota",
					dependency: { target: "stores", match: "{major}.{minor}" },
					live: live("1.2.3"),
				},
			],
		});
		const decision = deployDecision(rollback);
		expect(decision._tag === "Refused" && decision.reasons).toEqual([
			"a ota 1.2.3 is live and needs 1.2 ({major}.{minor}); a-v1.1.0 doesn't match",
		]);
	});
});
