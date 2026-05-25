import assert from "node:assert/strict";
import test from "node:test";
import {
	buildMorphSystemRoutingHint,
	buildToolRuntimeNotes,
	compactThresholdToChars,
	formatWarpGrepResult,
	formatWarpGrepStep,
	normalizeCodeEditInput,
} from "../extensions/morph/utils.js";

test("normalizeCodeEditInput strips fenced code blocks", () => {
	const input = "```ts\nconst x = 1;\n```";
	assert.equal(normalizeCodeEditInput(input), "const x = 1;");
});

test("formatWarpGrepStep renders readable streaming progress", () => {
	const output = formatWarpGrepStep({
		turn: 2,
		toolCalls: [
			{ name: "grep", arguments: { pattern: "auth", path: "src" } },
			{ name: "read", arguments: { path: "src/auth.ts", start: 1, end: 50 } },
			{ name: "finish", arguments: {} },
		],
	});

	assert.match(output, /WarpGrep turn 2/);
	assert.match(output, /Searching src for "auth"/);
	assert.match(output, /Reading src\/auth\.ts \(1-50\)/);
	assert.match(output, /Preparing final result/);
});

test("formatWarpGrepResult renders valid contexts", () => {
	const output = formatWarpGrepResult({
		success: true,
		contexts: [
			{
				file: "src/index.ts",
				content: "export const ok = true;",
				lines: [[1, 1]],
			},
		],
	});

	assert.match(output, /Relevant context found:/);
	assert.match(output, /<file path="src\/index.ts"/);
});

test("formatWarpGrepResult normalizes alternate context shapes", () => {
	const output = formatWarpGrepResult({
		success: true,
		contexts: [
			{ path: "src/one.ts", snippet: "export const one = 1;", lineRange: "7-9" },
			{ filename: "src/two.ts", text: "export const two = 2;", range: { start: 3, end: 4 } },
		],
	});

	assert.match(output, /src\/one\.ts:7-9/);
	assert.match(output, /src\/two\.ts:3-4/);
	assert.match(output, /<file path="src\/one.ts" lines="7-9">/);
	assert.match(output, /<file path="src\/two.ts" lines="3-4">/);
});

test("buildMorphSystemRoutingHint includes routing modes and fallback guidance", () => {
	const hint = buildMorphSystemRoutingHint({
		apiKey: "sk-test",
		fastApplyEnabled: true,
		warpgrepEnabled: true,
		warpgrepGithubEnabled: true,
		contextResearchEnabled: true,
		allowReadonlyAgents: false,
		routing: {
			editMode: "force",
			codebaseSearchMode: "strong",
			githubSearchMode: "prefer",
			fallbackToNativeTools: true,
		},
	});

	assert.match(hint, /This plugin adds Morph-powered tools for existing-file editing, distilled context research, local codebase search, public GitHub source search, browser URL testing, PR preview testing, and session compaction/);
	assert.match(hint, /morph_context_research for broad audits\/explanations\/planning/);
	assert.match(hint, /mode="brief" for quick explanations/);
	assert.match(hint, /mode="evidence" when the user asks for proof/);
	assert.match(hint, /mode="deep" for complex cross-file debugging/);
	assert.match(hint, /morph_fastapply for non-trivial existing-file edits/);
	assert.match(hint, /warpgrep_codebase_search for quick local codebase location questions/);
	assert.match(hint, /warpgrep_github_search for public GitHub source questions/);
	assert.match(hint, /Edit workflow: read the target file first/);
	assert.match(hint, /native edit for tiny exact replacements/);
	assert.match(hint, /morph_fastapply for non-trivial existing-file edits with 1-3 marker-wrapped anchors/);
	assert.match(hint, /strongest morph_fastapply-first guidance/);
	assert.match(hint, /Never call morph_fastapply with feature-level intent alone/);
	assert.match(hint, /Strongly prefer warpgrep_codebase_search/);
	assert.match(hint, /If warpgrep_github_search fails/);
});

test("buildToolRuntimeNotes includes routing mode and fallback guidance", () => {
	const notes = buildToolRuntimeNotes("warpgrep_codebase_search", {
		apiKey: undefined,
		routing: {
			codebaseSearchMode: "force",
			fallbackToNativeTools: true,
		},
	});

	assert.match(notes.join("\n"), /strongest warpgrep_codebase_search guidance/);
	assert.match(notes.join("\n"), /native search tools remain available/);
	assert.match(notes.join("\n"), /Fallback: use semble search if available, then bash with rg/);
});

test("buildToolRuntimeNotes documents context research mode selection", () => {
	const notes = buildToolRuntimeNotes("morph_context_research", {
		apiKey: "sk-test",
		routing: { fallbackToNativeTools: true },
	});
	const joined = notes.join("\n");
	assert.match(joined, /brief for quick explanations/);
	assert.match(joined, /evidence for proof/);
	assert.match(joined, /deep for complex debugging/);
});

test("buildToolRuntimeNotes documents Morph tool selection guidance", () => {
	const fastApplyNotes = buildToolRuntimeNotes("morph_fastapply", {
		apiKey: "sk-test",
		allowReadonlyAgents: false,
		routing: {
			editMode: "force",
			fallbackToNativeTools: true,
		},
	});
	assert.match(fastApplyNotes.join("\n"), /Use this for existing files only/);
	assert.match(fastApplyNotes.join("\n"), /Do not use this for brand new files/);
	assert.match(fastApplyNotes.join("\n"), /Use dry_run first/);

	const githubNotes = buildToolRuntimeNotes("warpgrep_github_search", {
		apiKey: "sk-test",
		routing: {
			githubSearchMode: "force",
			fallbackToNativeTools: true,
		},
	});
	assert.match(githubNotes.join("\n"), /public GitHub source questions/);
	assert.match(githubNotes.join("\n"), /without cloning/);

	const browserNotes = buildToolRuntimeNotes("morph_browser_test_url", {
		apiKey: "sk-test",
		routing: {},
	});
	assert.match(browserNotes.join("\n"), /direct URLs/);
	assert.match(browserNotes.join("\n"), /visible UI validation/);

	const prNotes = buildToolRuntimeNotes("morph_preview_test_pr", {
		apiKey: "sk-test",
		routing: {},
	});
	assert.match(prNotes.join("\n"), /pull request preview validation/);
	assert.match(prNotes.join("\n"), /check-run updates/);
});

test("compactThresholdToChars respects token limit override", () => {
	const threshold = compactThresholdToChars(
		{
			compactTokenLimit: 1000,
			compactContextThreshold: 0.7,
		},
		200000,
	);

	assert.equal(threshold, 3000);
});
