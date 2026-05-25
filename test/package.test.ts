import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);

async function readJson(path) {
	return JSON.parse(await readFile(path, "utf8"));
}

test("package manifest exposes Pi extension entry, prompt, and bundled skills", async () => {
	const pkg = await readJson(new URL("../../package.json", import.meta.url));
	assert.equal(pkg.main, "./dist/extensions/morph/index.js");
	assert.deepEqual(pkg.pi.extensions, ["./dist/extensions/morph/index.js"]);
	assert.deepEqual(pkg.pi.prompts, ["./prompts/morph-tools.md"]);
	assert.deepEqual(pkg.pi.skills, [
		"./skills/morph-power-user",
		"./skills/morph-reviewer",
		"./skills/morph-preview-pr",
		"./skills/morph-production-tester",
		"./skills/morph-autotest",
	]);
});

test("package manifest publishes compiled dist only for runtime code", async () => {
	const pkg = await readJson(new URL("../../package.json", import.meta.url));
	assert.ok(pkg.files.includes("dist"));
	assert.ok(!pkg.files.includes("extensions"));
	assert.ok(!pkg.files.includes("extensions/morph/index.js"));
});

test("packed package can import package entrypoint", async () => {
	const cwd = new URL("../..", import.meta.url);
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-pack-test-"));
	try {
		const npmCache = path.join(tempDir, "npm-cache");
		const { stdout } = await execFileAsync("npm", ["pack", "--pack-destination", tempDir], {
			cwd,
			env: { ...process.env, npm_config_cache: process.env.npm_config_cache || npmCache },
		});
		const tarball =
			stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ||
			(await readdir(tempDir)).find((entry) => entry.endsWith(".tgz"));
		assert.ok(tarball, "npm pack should create a tarball");
		await execFileAsync("tar", ["-xzf", path.join(tempDir, tarball), "-C", tempDir]);
		const { stdout: contents } = await execFileAsync("tar", ["-tzf", path.join(tempDir, tarball)]);
		assert.match(contents, /package\/dist\/extensions\/morph\/index\.js/);
		assert.match(contents, /package\/dist\/extensions\/morph\/runtime-full\.js/);
		assert.doesNotMatch(contents, /package\/extensions\/morph\/index\.js/);
		assert.doesNotMatch(contents, /package\/extensions\/morph\/runtime-full\.ts/);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("package manifest includes publish-facing metadata", async () => {
	const pkg = await readJson(new URL("../../package.json", import.meta.url));
	assert.equal(pkg.peerDependencies["@earendil-works/pi-coding-agent"], ">=0.75.0");
	assert.equal(pkg.author, "rickicode");
	assert.equal(pkg.homepage, "https://github.com/rickicode/pi-morphllm-plugin");
	assert.equal(pkg.bugs.url, "https://github.com/rickicode/pi-morphllm-plugin/issues");
	assert.equal(pkg.repository.type, "git");
	assert.equal(
		pkg.repository.url,
		"git+https://github.com/rickicode/pi-morphllm-plugin.git",
	);
	assert.equal(pkg.engines.node, ">=20.18.1");
});

test("README documents file-based custom Morph base URL support", async () => {
	const readme = await readFile(
		new URL("../../README.md", import.meta.url),
		"utf8",
	);
	assert.match(readme, /baseUrl/);
	assert.match(readme, /baseApi/);
	assert.match(readme, /https:\/\/api\.morphllm\.com/);
	assert.doesNotMatch(readme, /MORPH_BASE_URL/);
	assert.doesNotMatch(readme, /MORPH_BASE_API/);
});

test("README documents package-first Pi usage", async () => {
	const readme = await readFile(
		new URL("../../README.md", import.meta.url),
		"utf8",
	);
	assert.match(readme, /pi -e \./);
	assert.match(readme, /loads the package manifest from `package\.json`/);
	assert.match(readme, /Compiled extension development shortcut/);
	assert.match(
		readme,
		/does not load the package prompt resource from `prompts\/morph-tools\.md`/,
	);
	assert.match(readme, /Tiny exact one-block replacements should use native `edit`/);
	assert.match(readme, /Brand new files should use native `write`/);
	assert.match(readme, /Files over about 80 lines, multi-location edits, block-shape changes, refactors, and brittle exact replacements should use `morph_fastapply`/);
	assert.match(readme, /## Agent-Facing Tool Guide/);
	assert.match(readme, /Existing file, non-trivial edit -> `morph_fastapply`/);
	assert.match(readme, /Local codebase question -> `warpgrep_codebase_search`/);
	assert.match(readme, /Public GitHub source question -> `warpgrep_github_search`/);
	assert.match(readme, /Direct URL or visible UI flow -> `morph_browser_test_url`/);
	assert.match(readme, /PR preview with GitHub context -> `morph_preview_test_pr`/);
	assert.match(readme, /Long session context reduction -> Morph compaction/);
	assert.match(readme, /This package includes five bundled skills/);
	assert.match(readme, /### `morph-autotest`/);
	assert.match(readme, /Preflight guardrails before any run starts/);
	assert.match(readme, /Auth-path selection in this order/);
	assert.match(readme, /Markdown report generation with per-subflow status, code-suspect hints, and next actions/);
	assert.match(readme, /prompt-level Morph-first routing guidance without blocking native Pi tools/i);
	assert.match(readme, /~\/\.pi\/morph\/morph\.json/);
	assert.match(readme, /auto-creates that file on first runtime load/i);
	assert.match(readme, /Installing the package alone does not create it/i);
	assert.match(readme, /routing\.editMode/);
	assert.match(readme, /Morph FastApply-first guidance active: true/);
	assert.match(readme, /Morph-first local search guidance active: true/);
	assert.match(readme, /Morph-first GitHub search guidance active: true/);
	assert.match(readme, /Fallback to native tools: true/);
	assert.match(readme, /not during `pi install`/);
	assert.match(readme, /\/morph_settings/);
	assert.match(readme, /retentionDays/);
	assert.match(readme, /last 10 characters of each key/i);
	assert.match(readme, /## Editing Policy/);
	assert.match(readme, /## Commands/);
	assert.match(readme, /## Stats Dashboard/);
	assert.match(readme, /## Tools/);
	assert.match(readme, /## Hooks And Compaction/);
	assert.match(readme, /@earendil-works\/pi-coding-agent >=0\.75\.0/);
	assert.match(readme, /older Pi cores still run compaction/i);
});
