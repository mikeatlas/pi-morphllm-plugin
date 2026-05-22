import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadConfig(cwd = process.cwd()) {
	const mod = await import(
		`../extensions/morph/config.js?${Date.now()}-${Math.random()}`
	);
	return mod.getMorphConfig(cwd);
}

async function loadConfigModule() {
	return import(`../extensions/morph/config.js?${Date.now()}-${Math.random()}`);
}

test("defaults to public Morph API URL", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.baseUrl, "https://api.morphllm.com");
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("supports baseUrl from JSON config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({ baseUrl: "https://proxy.example.com/" }),
		"utf8",
	);
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.baseUrl, "https://proxy.example.com");
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("supports baseApi alias from JSON config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({ baseApi: "https://alias.example.com/base/" }),
		"utf8",
	);
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.baseUrl, "https://alias.example.com/base");
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("prefers global ~/.pi/agent/morph.json over project files", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	await mkdir(path.join(tempHome, ".pi", "agent"), { recursive: true });
	await mkdir(path.join(tempDir, ".pi"), { recursive: true });
	await writeFile(
		path.join(tempHome, ".pi", "agent", "morph.json"),
		JSON.stringify({
			apiKey: "global-key",
			baseUrl: "https://global.example.com/",
			autoCompactEnabled: false,
		}),
		"utf8",
	);
	await writeFile(
		path.join(tempDir, ".pi", "morph.json"),
		JSON.stringify({
			apiKey: "project-key",
			baseUrl: "https://project.example.com/",
			autoCompactEnabled: true,
			warpGrepTimeoutMs: 12345,
		}),
		"utf8",
	);

	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.apiKey, "global-key");
		assert.equal(config.baseUrl, "https://global.example.com");
		assert.equal(config.autoCompactEnabled, false);
		assert.equal(config.previewPrEnabled, true);
		assert.equal(config.browserTimeoutMs, 300000);
		assert.equal(config.browserRecordingTimeoutMs, 300000);
		assert.equal(config.previewBrowserTimeoutMs, 300000);
		assert.equal(config.profileRegistryPath, path.join(tempHome, ".pi", "agent", "morph-profiles.json"));
		assert.equal(config.routing.editMode, "force");
		assert.equal(config.routing.codebaseSearchMode, "force");
		assert.equal(config.routing.githubSearchMode, "force");
		assert.equal(config.routing.fallbackToNativeTools, true);
		assert.equal(config.statsDashboard.enabled, false);
		assert.equal(config.statsDashboard.host, "127.0.0.1");
		assert.equal(config.statsDashboard.port, 47631);
		assert.equal(config.statsDashboard.autoOpen, true);
		assert.equal(config.invalidApiKeyCooldownMs, 14 * 24 * 60 * 60 * 1000);
		assert.ok(config.apiKeyStatePath.endsWith(path.join(".pi", "agent", "morph-api-keys.json")) || config.apiKeyStatePath.includes("pi-morph-api-keys-"));
		assert.equal(config.statsDashboard.retentionDays, 30);
		assert.equal(config.fastModel.enabled, true);
		assert.equal(config.fastModel.model, "morph-qwen36-27b");
		assert.deepEqual(config.fastModel.fallbackModels, ["morph-qwen35-397b"]);
		assert.equal(config.fastModel.timeoutMs, 30000);
		assert.equal(config.fastModel.errorClassifierEnabled, true);
		assert.equal(config.fastModel.smartContinuationEnabled, true);
		assert.equal(config.fastModel.repairSuggestionsEnabled, true);
		assert.equal(config.contextResearchEnabled, true);
		assert.equal(config.contextResearchMaxContexts, 12);
		assert.equal(config.contextResearchMaxInputChars, 80000);
		assert.equal(config.contextResearchMaxOutputChars, 6000);
		assert.equal(config.warpGrepMaxKeyAttempts, 5);
		assert.equal(typeof config.compactQuery, "string");
		assert.equal(config.compactIncludeMarkers, true);
		assert.equal(config.compactIncludeLineRanges, true);
		assert.equal(
			config.configPath,
			path.join(tempHome, ".pi", "agent", "morph.json"),
		);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("loads config from .pi/morph.json when global config is absent", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	await mkdir(path.join(tempDir, ".pi"), { recursive: true });
	await writeFile(
		path.join(tempDir, ".pi", "morph.json"),
		JSON.stringify({
			apiKey: "json-key",
			baseUrl: "https://json.example.com/",
			autoCompactEnabled: false,
			warpGrepTimeoutMs: 12345,
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.apiKey, "json-key");
		assert.equal(config.baseUrl, "https://json.example.com");
		assert.equal(config.autoCompactEnabled, false);
		assert.equal(config.previewPrEnabled, true);
		assert.equal(config.browserTimeoutMs, 300000);
		assert.equal(config.browserRecordingTimeoutMs, 300000);
		assert.equal(config.previewBrowserTimeoutMs, 300000);
		assert.equal(config.profileRegistryPath, path.join(tempHome, ".pi", "agent", "morph-profiles.json"));
		assert.equal(config.warpGrepTimeoutMs, 12345);
		assert.equal(config.warpGrepMaxKeyAttempts, 5);
		assert.equal(config.routing.editMode, "force");
		assert.equal(config.routing.codebaseSearchMode, "force");
		assert.equal(config.routing.githubSearchMode, "force");
		assert.equal(config.statsDashboard.enabled, false);
		assert.equal(typeof config.compactQuery, "string");
		assert.equal(config.compactIncludeMarkers, true);
		assert.equal(config.compactIncludeLineRanges, true);
		assert.equal(config.configPath, path.join(tempDir, ".pi", "morph.json"));
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("json config is the only source of truth", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			baseUrl: "https://json-priority.example.com/",
			autoCompactEnabled: false,
			routing: {
				editMode: "force",
				fallbackToNativeTools: false,
			},
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.baseUrl, "https://json-priority.example.com");
		assert.equal(config.autoCompactEnabled, false);
		assert.equal(config.routing.editMode, "force");
		assert.equal(config.routing.fallbackToNativeTools, false);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("ensureMorphConfigFile creates global config by default", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const mod = await import(
		`../extensions/morph/config.js?${Date.now()}-${Math.random()}`
	);
	const targetPath = path.join(tempHome, ".pi", "agent", "morph.json");

	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const result = mod.ensureMorphConfigFile(tempDir);
		assert.equal(result.created, true);
		assert.equal(result.path, targetPath);
		const raw = await readFile(targetPath, "utf8");
		const json = JSON.parse(raw);
		assert.equal("baseUrl" in json, false);
		assert.equal(json.routing.editMode, "force");
		assert.equal(json.routing.codebaseSearchMode, "force");
		assert.equal(json.routing.githubSearchMode, "force");
		assert.equal(json.previewPrEnabled, true);
		assert.equal(json.browserTimeoutMs, 300000);
		assert.equal(json.browserRecordingTimeoutMs, 300000);
		assert.equal(json.previewBrowserTimeoutMs, 300000);
		assert.equal(json.contextResearchEnabled, true);
		assert.equal(json.contextResearchMaxContexts, 12);
		assert.equal(json.contextResearchMaxInputChars, 80000);
		assert.equal(json.contextResearchMaxOutputChars, 6000);
		assert.equal(json.profileRegistryPath, path.join(tempHome, ".pi", "agent", "morph-profiles.json"));
		assert.equal(json.statsDashboard.enabled, false);
		assert.equal(json.statsDashboard.port, 47631);
		assert.equal(json.statsDashboard.autoOpen, true);
		assert.equal(json.statsDashboard.retentionDays, 30);
		assert.equal(typeof json.compactQuery, "string");
		assert.equal(json.compactIncludeMarkers, true);
		assert.equal(json.compactIncludeLineRanges, true);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("parses browser, preview browser timeouts, and profile registry path from config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			browserUrlEnabled: false,
			browserTimeoutMs: 30000,
			browserRecordingTimeoutMs: 50000,
			previewPrEnabled: false,
			previewBrowserTimeoutMs: 45000,
			profileRegistryPath: "./state/profiles.json",
		}),
		"utf8",
	);
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.browserUrlEnabled, false);
		assert.equal(config.browserTimeoutMs, 30000);
		assert.equal(config.browserRecordingTimeoutMs, 50000);
		assert.equal(config.previewPrEnabled, false);
		assert.equal(config.previewBrowserTimeoutMs, 45000);
		assert.equal(config.profileRegistryPath, path.join(tempDir, "state", "profiles.json"));
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("parses compact query and marker toggles from config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			compactQuery: "Keep auth and current task only",
			compactIncludeMarkers: false,
			compactIncludeLineRanges: false,
		}),
		"utf8",
	);
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.compactQuery, "Keep auth and current task only");
		assert.equal(config.compactIncludeMarkers, false);
		assert.equal(config.compactIncludeLineRanges, false);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("ensureGlobalMorphAgentInstruction creates a dedicated AGENTS.md block once", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const mod = await import(
		`../extensions/morph/config.js?${Date.now()}-${Math.random()}`
	);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const first = mod.ensureGlobalMorphAgentInstruction();
		assert.equal(first.updated, true);

		const agentsPath = path.join(tempHome, ".pi", "agent", "AGENTS.md");
		const firstRaw = await readFile(agentsPath, "utf8");
		assert.match(firstRaw, /<!-- pi-morphllm-plugin:tools:start -->/);
		assert.match(firstRaw, /Morph plugin (global fallback|automatic tool routing) guidance:/);
		assert.doesNotMatch(firstRaw, /Morph plugin routing hints:/);
		assert.match(firstRaw, /morph_context_research( automatically)? for broad local codebase understanding/);
		assert.match(firstRaw, /warpgrep_codebase_search for quick local codebase discovery/);
		assert.match(firstRaw, /morph_fastapply for non-trivial existing-file edits/);
		assert.match(firstRaw, /morph_browser_test_url for direct URL/);
		assert.match(firstRaw, /<!-- pi-morphllm-plugin:tools:end -->/);

		const second = mod.ensureGlobalMorphAgentInstruction();
		assert.equal(second.updated, false);
		const secondRaw = await readFile(agentsPath, "utf8");
		assert.equal(secondRaw, firstRaw);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
	}
});

test("ensureGlobalMorphAgentInstruction migrates legacy fastapply block to all-tools block", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const mod = await import(
		`../extensions/morph/config.js?${Date.now()}-${Math.random()}`
	);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const agentsPath = path.join(tempHome, ".pi", "agent", "AGENTS.md");
		await mkdir(path.dirname(agentsPath), { recursive: true });
		await writeFile(
			agentsPath,
			[
				"before",
				"<!-- pi-morphllm-plugin:fastapply:start -->",
				"Morph FastApply: For existing-file edits, always use morph_fastapply first.",
				"<!-- pi-morphllm-plugin:fastapply:end -->",
				"after",
			].join("\n"),
			"utf8",
		);

		const result = mod.ensureGlobalMorphAgentInstruction();
		assert.equal(result.updated, true);
		const raw = await readFile(agentsPath, "utf8");
		assert.match(raw, /^before/m);
		assert.match(raw, /morph_context_research( automatically)? for broad local codebase understanding/);
		assert.match(raw, /morph_fastapply for non-trivial existing-file edits/);
		assert.match(raw, /after$/m);
		assert.doesNotMatch(raw, /always use morph_fastapply first/);
		assert.doesNotMatch(raw, /pi-morphllm-plugin:fastapply:start/);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
	}
});

test("context research config is parsed from JSON config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			contextResearchEnabled: false,
			contextResearchMaxContexts: 5,
			contextResearchMaxInputChars: 12000,
			contextResearchMaxOutputChars: 2500,
		}),
		"utf8",
	);

	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.contextResearchEnabled, false);
		assert.equal(config.contextResearchMaxContexts, 5);
		assert.equal(config.contextResearchMaxInputChars, 12000);
		assert.equal(config.contextResearchMaxOutputChars, 2500);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("statsDashboard config is parsed from JSON config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			statsDashboard: {
				enabled: true,
				host: "0.0.0.0",
				port: 49001,
				token: "stable-token",
				autoOpen: false,
				storagePath: "./stats.jsonl",
				retentionDays: 15,
			},
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.statsDashboard.enabled, true);
		assert.equal(config.statsDashboard.host, "0.0.0.0");
		assert.equal(config.statsDashboard.port, 49001);
		assert.equal(config.statsDashboard.token, "stable-token");
		assert.equal(config.statsDashboard.autoOpen, false);
		assert.equal(config.statsDashboard.storagePath, path.join(tempDir, "stats.jsonl"));
		assert.equal(config.statsDashboard.retentionDays, 15);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("fastModel config is parsed from JSON config", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			fastModel: {
				enabled: true,
				model: "morph-qwen35-397b",
				fallbackModels: ["morph-qwen36-27b"],
				baseUrl: "https://api.example.test/v1/",
				timeoutMs: 12000,
				errorClassifierEnabled: false,
				errorClassifierConfidenceThreshold: 0.9,
				smartContinuationEnabled: false,
				smartContinuationMaxChars: 320,
				repairSuggestionsEnabled: false,
			},
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.fastModel.enabled, true);
		assert.equal(config.fastModel.model, "morph-qwen35-397b");
		assert.deepEqual(config.fastModel.fallbackModels, ["morph-qwen36-27b"]);
		assert.equal(config.fastModel.baseUrl, "https://api.example.test/v1");
		assert.equal(config.fastModel.timeoutMs, 12000);
		assert.equal(config.fastModel.errorClassifierEnabled, false);
		assert.equal(config.fastModel.errorClassifierConfidenceThreshold, 0.9);
		assert.equal(config.fastModel.smartContinuationEnabled, false);
		assert.equal(config.fastModel.smartContinuationMaxChars, 320);
		assert.equal(config.fastModel.repairSuggestionsEnabled, false);
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("saveMorphConfig deep-merges fastModel patches", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await mkdir(path.join(tempDir, ".pi"), { recursive: true });
	await writeFile(
		path.join(tempDir, ".pi", "morph.json"),
		JSON.stringify({
			apiKey: "test-key",
			fastModel: {
				enabled: false,
				model: "morph-dsv4flash",
				smartContinuationEnabled: false,
			},
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const { saveMorphConfig } = await loadConfigModule();
		saveMorphConfig({ fastModel: { enabled: true } }, tempDir);
		const raw = JSON.parse(await readFile(path.join(tempDir, ".pi", "morph.json"), "utf8"));
		assert.deepEqual(raw.fastModel, {
			enabled: true,
			model: "morph-dsv4flash",
			smartContinuationEnabled: false,
		});
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("invalid routing modes fall back to safe defaults", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-config-"));
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	await writeFile(
		path.join(tempDir, "morph.config.json"),
		JSON.stringify({
			routing: {
				editMode: "aggressive",
				codebaseSearchMode: "sometimes",
				githubSearchMode: "always",
			},
		}),
		"utf8",
	);

	const previousCwd = process.cwd();
	process.chdir(tempDir);
	const previousHome = process.env.HOME;
	process.env.HOME = tempHome;
	try {
		const config = await loadConfig(tempDir);
		assert.equal(config.routing.editMode, "force");
		assert.equal(config.routing.codebaseSearchMode, "force");
		assert.equal(config.routing.githubSearchMode, "force");
	} finally {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		process.chdir(previousCwd);
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempDir, { recursive: true, force: true });
	}
});
