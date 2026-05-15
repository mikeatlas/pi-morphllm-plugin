import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function readPackage() {
	const url = new URL("../../package.json", import.meta.url);
	return JSON.parse(await readFile(url, "utf8"));
}

test("Pi package extension entrypoint imports successfully", async () => {
	const loaded = await importPackageEntrypoint();
	assert.equal(typeof loaded.default, "function");
});

test("Pi package extension exposes modular tool builders", async () => {
	const loaded = await importPackageEntrypoint();
	assert.equal(typeof loaded.buildMorphFastApplyTool, "function");
	assert.equal(typeof loaded.buildMorphBrowserUrlTool, "function");
	assert.equal(typeof loaded.buildMorphPreviewPrTool, "function");
	assert.equal(typeof loaded.buildWarpGrepTool, "function");
	assert.equal(typeof loaded.buildWarpGrepGithubTool, "function");
	assert.equal(typeof loaded.compactMessagesWithBudget, "function");
	assert.equal(typeof loaded.trimMessagesForCompaction, "function");
});

async function importPackageEntrypoint() {
	const pkg = await readPackage();
	const [entry] = pkg.pi.extensions;
	assert.equal(entry, pkg.main);
	const moduleUrl = new URL(`../../${entry}`, import.meta.url);
	return await import(moduleUrl.href);
}
