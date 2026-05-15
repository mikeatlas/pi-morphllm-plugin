import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const source = fs.readFileSync(
	path.resolve("dist/extensions/morph/tools/browser-shared.js"),
	"utf8",
);

function extractFunctionSource(name) {
	const markers = [`async function ${name}`, `function ${name}`];
	const start = markers
		.map((marker) => source.indexOf(marker))
		.find((index) => index !== -1);
	assert.notEqual(start, undefined, `missing ${name}`);
	let braceStart = source.indexOf("{", start);
	assert.notEqual(braceStart, -1, `missing opening brace for ${name}`);
	let depth = 0;
	for (let i = braceStart; i < source.length; i += 1) {
		const char = source[i];
		if (char === "{") depth += 1;
		if (char === "}") {
			depth -= 1;
			if (depth === 0) {
				return source.slice(start, i + 1);
			}
		}
	}
	throw new Error(`unterminated function ${name}`);
}

const PRIVATE_HOSTNAME_RE = /(^|\.)localhost$|(^|\.)local$|(^|\.)internal$|(^|\.)home\.arpa$/i;
const exportedFunctionSource = (name) => extractFunctionSource(name).replace(/^export\s+/, "");
const isLocalOrPrivateTarget = eval(`(${exportedFunctionSource("isLocalOrPrivateTarget")})`);
const waitForMorphTaskCompletion = eval(`(${exportedFunctionSource("waitForMorphTaskCompletion")})`);
const buildUrlExternalId = eval(`(${exportedFunctionSource("buildUrlExternalId")})`);
const summarizeMorphTask = eval(`(${exportedFunctionSource("summarizeMorphTask")})`);

function buildPrExternalId(owner, repo, prNumber, headSha) {
	return `PR-${owner}-${repo}-${prNumber}-${String(headSha || "unknown").slice(0, 12)}`;
}

test("isLocalOrPrivateTarget blocks localhost and private IPv4", () => {
	assert.equal(isLocalOrPrivateTarget("http://localhost:3000").blocked, true);
	assert.equal(isLocalOrPrivateTarget("http://127.0.0.1:5173").blocked, true);
	assert.equal(isLocalOrPrivateTarget("http://192.168.1.10:8080").blocked, true);
	assert.equal(isLocalOrPrivateTarget("https://preview.example.com").blocked, false);
});

test("isLocalOrPrivateTarget rejects malformed URL", () => {
	const result = isLocalOrPrivateTarget("not-a-url");
	assert.equal(result.invalid, true);
});

test("waitForMorphTaskCompletion prefers complete when available", async () => {
	const calls = [];
	const taskHandle = {
		async complete(options) {
			calls.push(options);
			return { success: true, result: "done", recordingId: "rec_1" };
		},
	};
	const result = await waitForMorphTaskCompletion(taskHandle, 1234, 99);
	assert.deepEqual(calls, [{ timeout: 1234, pollInterval: 99 }]);
	assert.equal(result.success, true);
});

test("buildUrlExternalId stays stable and avoids prefix collisions", () => {
	const a = "https://example.com/very/long/path/that/keeps/going?query=alpha";
	const b = "https://example.com/very/long/path/that/keeps/going?query=beta";
	const idA1 = buildUrlExternalId(a);
	const idA2 = buildUrlExternalId(a);
	const idB = buildUrlExternalId(b);
	assert.equal(idA1, idA2);
	assert.notEqual(idA1, idB);
	assert.match(idA1, /^URL-[A-Za-z0-9_-]+-[a-z0-9]+$/);
});

test("PR externalId includes short headSha for rerun safety", () => {
	const id1 = buildPrExternalId("acme", "widget", 42, "abcdef1234567890");
	const id2 = buildPrExternalId("acme", "widget", 42, "fedcba9876543210");
	assert.equal(id1, "PR-acme-widget-42-abcdef123456");
	assert.equal(id2, "PR-acme-widget-42-fedcba987654");
	assert.notEqual(id1, id2);
});

test("summarizeMorphTask prefers recording result and error state", () => {
	const result = summarizeMorphTask(
		{ success: true, result: "task ok" },
		{ result: "recording ok" },
	);
	assert.equal(result.summary, "recording ok");
	assert.equal(result.success, true);

	const failed = summarizeMorphTask(
		{ success: true, result: "task ok" },
		{ error: "video processing failed" },
	);
	assert.equal(failed.summary, "video processing failed");
	assert.equal(failed.success, false);
});
