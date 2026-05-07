import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
	buildStatsEvent,
	cleanupExpiredStats,
	summarizeStats,
} from "../extensions/morph/stats.js";
import { trimMessagesForCompaction } from "../extensions/morph/index.js";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { createServer as createNetServer } from "node:net";
import {
	AuthStorage,
	createAgentSession,
	DefaultResourceLoader,
	ModelRegistry,
	SessionManager,
	SettingsManager,
} from "@mariozechner/pi-coding-agent";

async function loadExtension() {
	const module = await import(
		`../extensions/morph/index.js?test=${Date.now()}-${Math.random()}`
	);
	return module.default;
}

function createFakePi() {
	const tools = [];
	const commands = new Map();
	const handlers = new Map();

	return {
		tools,
		commands,
		handlers,
		registerTool(tool) {
			tools.push(tool);
		},
		registerCommand(name, command) {
			commands.set(name, command);
		},
		on(event, handler) {
			handlers.set(event, handler);
		},
	};
}

function testPort() {
	return 48000 + Math.floor(Math.random() * 1000);
}

async function reserveTestPort() {
	const server = createNetServer();
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	return port;
}

test("before_agent_start does not duplicate Morph routing hints", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const handler = pi.handlers.get("before_agent_start");
		assert.ok(handler);

		const withHint = [
			"Base system prompt",
			"Morph plugin routing hints:",
			"- Morph remote tools are unavailable because MORPH_API_KEY is not configured.",
			"- Use native Pi tools until Morph credentials are configured.",
			"- If morph_fastapply is unavailable, fall back to native edit for exact replacements or write for new files.",
		].join("\n");

		const result = await handler({
			systemPrompt: withHint,
			prompt: "hi",
			systemPromptOptions: {},
		});

		assert.equal(result, undefined);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("session_before_compact reads messages from branchEntries", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const handler = pi.handlers.get("session_before_compact");
	assert.ok(handler);

	const result = await handler(
		{
			branchEntries: [
				{
					type: "message",
					message: {
						role: "user",
						content: [{ type: "text", text: "hello" }],
					},
				},
			],
			preparation: {
				firstKeptEntryId: "abc",
				tokensBefore: 100,
			},
		},
		{
			hasUI: false,
			ui: { notify() {} },
		},
	);

	assert.equal(result, undefined);
});

test("extension auto-creates global config on load when none exists", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const configPath = path.join(tempHome, ".pi", "agent", "morph.json");
		const raw = await readFile(configPath, "utf8");
		const json = JSON.parse(raw);
		assert.equal("baseUrl" in json, false);
		const command = pi.commands.get("morph_status");
		await assert.doesNotReject(() =>
			command.handler("", {
				hasUI: false,
				ui: {
					notify() {
						throw new Error("should not notify without UI");
					},
				},
			}),
		);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("extension writes Morph AGENTS block only when fastApply force mode is active", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", editEnabled: false }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await assert.doesNotReject(() => extension(pi));

		const agentsPath = path.join(tempHome, ".pi", "agent", "AGENTS.md");
		await assert.rejects(() => readFile(agentsPath, "utf8"), /ENOENT/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_fastapply tool exposes dry_run parameter", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const tool = pi.tools.find((item) => item.name === "morph_fastapply");
	assert.ok(tool);
	assert.ok(tool.parameters.properties.dry_run);
});

test("morph_fastapply missing marker error gives actionable next steps", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	await mkdir(path.join(tempHome, ".pi", "agent"), { recursive: true });
	await writeFile(
		path.join(tempHome, ".pi", "agent", "morph.json"),
		`${JSON.stringify({ apiKey: "test-key" }, null, 2)}\n`,
		"utf8",
	);
	await writeFile(
		path.join(tempCwd, "example.ts"),
		Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"),
		"utf8",
	);

	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const tool = pi.tools.find((item) => item.name === "morph_fastapply");
		assert.ok(tool);
		const result = await tool.execute(
			"tool-call-id",
			{
				target_filepath: "example.ts",
				instructions: "I am making a small change.",
				code_edit: "const x = 1;",
			},
			null,
			null,
			{ cwd: tempCwd, sessionManager: { getSessionName: () => "" } },
		);

		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /Next step: read the file/);
		assert.match(result.content[0].text, /copy 1-3 exact anchor snippets/);
		assert.match(result.content[0].text, /use native edit instead/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_fastapply readonly error gives actionable fallback", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const tool = pi.tools.find((item) => item.name === "morph_fastapply");
	assert.ok(tool);
	const result = await tool.execute(
		"tool-call-id",
		{
			target_filepath: "example.ts",
			instructions: "I am making a small change.",
			code_edit: "// ... existing code ...\nconst x = 1;",
		},
		null,
		null,
		{ cwd: process.cwd(), sessionManager: { getSessionName: () => "plan" } },
	);

	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /read the target file and use native edit/);
});

test("morph_status command is safe without UI", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const command = pi.commands.get("morph_status");
	assert.ok(command);

	await assert.doesNotReject(() =>
		command.handler("", {
			hasUI: false,
			ui: {
				notify() {
					throw new Error("should not notify without UI");
				},
			},
		}),
	);
});

test("morph_status reports live API probe result", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	await mkdir(path.join(tempHome, ".pi", "agent"), { recursive: true });
	await writeFile(
		path.join(tempHome, ".pi", "agent", "morph.json"),
		`${JSON.stringify({ apiKey: "test-key" }, null, 2)}\n`,
		"utf8",
	);

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ output: "ok" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});

	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const command = pi.commands.get("morph_status");
		assert.ok(sessionStart);
		assert.ok(command);

		const notifications = [];
		const ctx = {
			hasUI: true,
			cwd: tempCwd,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
			},
			ui: {
				notify(message, level) {
					notifications.push({ message, level });
				},
				setStatus() {},
			},
		};
		await sessionStart({}, ctx);
		await command.handler("", ctx);

		assert.equal(notifications[0].message, "Running Morph API live test...");
		assert.match(notifications[1].message, /Morph plugin version: 0\.1\.9/);
		assert.match(notifications[1].message, /Morph API live test: ok/);
		assert.match(notifications[1].message, /Proactive auto compact: armed/);
	} finally {
		globalThis.fetch = originalFetch;
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_status classifies authentication probe failures", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	await mkdir(path.join(tempHome, ".pi", "agent"), { recursive: true });
	await writeFile(
		path.join(tempHome, ".pi", "agent", "morph.json"),
		`${JSON.stringify({ apiKey: "bad-key" }, null, 2)}\n`,
		"utf8",
	);

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () =>
		new Response("unauthorized", {
			status: 401,
			headers: { "Content-Type": "text/plain" },
		});

	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const command = pi.commands.get("morph_status");
		assert.ok(command);

		const notifications = [];
		await command.handler("", {
			hasUI: true,
			ui: {
				notify(message, level) {
					notifications.push({ message, level });
				},
			},
		});

		assert.match(
			notifications[1].message,
			/Morph API live test: failed \(authentication error:/,
		);
	} finally {
		globalThis.fetch = originalFetch;
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_status classifies network probe failures", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	await mkdir(path.join(tempHome, ".pi", "agent"), { recursive: true });
	await writeFile(
		path.join(tempHome, ".pi", "agent", "morph.json"),
		`${JSON.stringify({ apiKey: "test-key" }, null, 2)}\n`,
		"utf8",
	);

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => {
		throw new Error("fetch failed");
	};

	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const command = pi.commands.get("morph_status");
		assert.ok(command);

		const notifications = [];
		await command.handler("", {
			hasUI: true,
			ui: {
				notify(message, level) {
					notifications.push({ message, level });
				},
			},
		});

		assert.match(
			notifications[1].message,
			/Morph API live test: failed \(network\/base URL error:/,
		);
	} finally {
		globalThis.fetch = originalFetch;
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("extension still registers Morph tools without API key", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		assert.deepEqual(pi.tools.map((tool) => tool.name).sort(), [
			"morph_fastapply",
			"warpgrep_codebase_search",
			"warpgrep_github_search",
		]);
		assert.ok(pi.commands.has("morph_status"));
		assert.ok(pi.commands.has("morph_settings"));
		assert.ok(pi.commands.has("morph_selftest"));
		assert.ok(pi.commands.has("morph-compact"));
		assert.equal(pi.commands.has("morph_stats"), false);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_stats command is registered only when stats dashboard is enabled", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		assert.ok(pi.commands.has("morph_stats"));
		const raw = await readFile(path.join(tempCwd, "morph.config.json"), "utf8");
		const json = JSON.parse(raw);
		assert.match(json.statsDashboard.token, /^[a-f0-9]{36}$/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph tool results are appended to JSONL stats and dry runs are skipped", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key-1234567890", statsDashboard: { enabled: true, storagePath: "./stats.jsonl", token: "stable-token", port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const handler = pi.handlers.get("tool_result");
		assert.ok(handler);

		await handler(
			{
				toolName: "morph_fastapply",
				details: { path: "src/demo.ts", dryRun: true },
				isError: false,
				content: [{ type: "text", text: "preview" }],
			},
			{ cwd: tempCwd },
		);
		await handler(
			{
				toolName: "morph_fastapply",
				details: { path: "src/demo.ts", linesAdded: 2, linesRemoved: 1 },
				isError: false,
				content: [{ type: "text", text: "applied" }],
			},
			{ cwd: tempCwd },
		);

		const raw = await readFile(path.join(tempCwd, "stats.jsonl"), "utf8");
		const lines = raw.trim().split(/\r?\n/).map((line) => JSON.parse(line));
		assert.equal(lines.length, 1);
		assert.equal(lines[0].file, "src/demo.ts");
		assert.equal(lines[0].project, path.basename(tempCwd));
		assert.equal(lines[0].apiKeyId, "...1234567890");
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("stats cleanup removes events older than retention window", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const oldTs = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
	await writeFile(
		path.join(tempCwd, "stats.jsonl"),
		`${JSON.stringify({ ts: oldTs, kind: "tool", tool: "morph_fastapply", status: "ok", project: "old", root: "/tmp/old", apiKeyId: "...abcdefghij" })}\n`,
		"utf8",
	);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, storagePath: "./stats.jsonl", token: "stable-token", retentionDays: 30, port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		await cleanupExpiredStats(path.join(tempCwd, "stats.jsonl"), 30);
		const raw = await readFile(path.join(tempCwd, "stats.jsonl"), "utf8");
		assert.equal(raw.trim(), "");
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("createAgentSession loads Morph tools and Morph prompt guidance", async () => {
	const authStorage = AuthStorage.create();
	const modelRegistry = ModelRegistry.inMemory(authStorage);
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: true },
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd: process.cwd(),
		agentDir: process.cwd(),
		noSkills: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: process.cwd(),
		agentDir: process.cwd(),
		resourceLoader,
		sessionManager: SessionManager.inMemory(),
		settingsManager,
		authStorage,
		modelRegistry,
	});

	try {
		assert.ok(session.getAllTools().some((tool) => tool.name === "morph_fastapply"));
		assert.ok(
			session
				.getAllTools()
				.some((tool) => tool.name === "warpgrep_codebase_search"),
		);
		assert.match(
			session.systemPrompt,
			/morph_fastapply: Fast apply for large or scattered edits using lazy existing-code markers\./,
		);
		assert.match(
			session.systemPrompt,
			/Read the target file before choosing between native edit and morph_fastapply\./,
		);
		assert.match(
			session.systemPrompt,
			/Use warpgrep_github_search for public GitHub source questions about external libraries or SDKs\./,
		);
	} finally {
		session.dispose();
	}
});

test("morph-compact command triggers ctx.compact", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const command = pi.commands.get("morph-compact");
	assert.ok(command);

	let called = 0;
	const ctx = {
		hasUI: false,
		async compact(options) {
			called += 1;
			assert.equal(typeof options?.onComplete, "function");
			assert.equal(typeof options?.onError, "function");
		},
		ui: { notify() {} },
	};

	await command.handler("", ctx);

	assert.equal(called, 1);
});

test("morph-compact command reports compact errors without throwing", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const command = pi.commands.get("morph-compact");
	assert.ok(command);

	const notifications = [];
	await assert.doesNotReject(() =>
		command.handler("", {
			hasUI: true,
			async compact() {
				throw new Error(
					"There are no older messages available to compact after preserving recent context.",
				);
			},
			ui: {
				notify(message, level) {
					notifications.push({ message, level });
				},
			},
		}),
	);

	assert.deepEqual(notifications, [
		{
			message:
				"Morph compact skipped: There are no older messages available to compact after preserving recent context.",
			level: "warning",
		},
	]);
});

test("morph-compact keeps strict/manual Morph behavior wired through ctx.compact", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const compactCommand = pi.commands.get("morph-compact");
	assert.ok(compactCommand);

	let receivedOptions = null;
	await compactCommand.handler("", {
		hasUI: false,
		compact(options) {
			receivedOptions = options;
		},
		ui: { notify() {} },
	});

	assert.equal(typeof receivedOptions?.onComplete, "function");
	assert.equal(typeof receivedOptions?.onError, "function");
});

test("trimMessagesForCompaction returns all messages as older when compactPreserveRecent is 0", () => {
	const messages = [
		{ role: "user", content: [{ type: "text", text: "first message" }] },
		{ role: "assistant", content: [{ type: "text", text: "second message" }] },
	];

	const split = trimMessagesForCompaction(messages, 0);
	assert.deepEqual(split?.older, messages);
	assert.deepEqual(split?.recent, []);
});

test("morph-compact still invokes ctx.compact when auto compaction is disabled", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", autoCompactEnabled: false }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const compactCommand = pi.commands.get("morph-compact");
		assert.ok(compactCommand);

		let called = 0;
		await compactCommand.handler("", {
			hasUI: false,
			compact() {
				called += 1;
			},
			ui: { notify() {} },
		});

		assert.equal(called, 1);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("auto compaction skips Morph when auto compaction is disabled", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", autoCompactEnabled: false }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const compactHandler = pi.handlers.get("session_before_compact");
		assert.ok(compactHandler);

		const result = await compactHandler(
			{
				branchEntries: [
					{
						type: "message",
						message: {
							role: "user",
							content: [{ type: "text", text: "hello".repeat(5000) }],
						},
					},
				],
				preparation: {
					firstKeptEntryId: "abc",
					tokensBefore: 100,
				},
			},
			{
				hasUI: false,
				ui: { notify() {} },
			},
		);

		assert.equal(result, undefined);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("message_end schedules internal proactive auto compact after threshold is crossed", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		const sentMessages = [];
		pi.sendUserMessage = (content, options) => {
			sentMessages.push({ content, options });
		};
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		const branchEntries = [
			{
				type: "message",
				message: {
					role: "user",
					content: [{ type: "text", text: "x".repeat(6000) }],
				},
			},
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "y".repeat(6000) }],
				},
			},
		];
		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			hasPendingMessages: () => false,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => branchEntries,
			},
			ui: { notify() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd(
			{
				message: {
					role: "assistant",
					content: [{ type: "text", text: "trigger" }],
				},
			},
			ctx,
		);

		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(sentMessages, []);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("proactive auto compact compacts and queues resume follow-up internally", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		const sentMessages = [];
		pi.sendUserMessage = (content, options) => {
			sentMessages.push({ content, options });
		};
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		let compactCalls = 0;
		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			hasPendingMessages: () => false,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => [
					{
						type: "message",
						message: { role: "user", content: [{ type: "text", text: "x".repeat(6000) }] },
					},
				],
			},
			compact(options) {
				compactCalls += 1;
				options?.onComplete?.({ summary: "done" });
			},
			ui: { notify() {}, setStatus() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd({ message: { role: "assistant" } }, ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));

		assert.equal(compactCalls, 1);
		assert.deepEqual(sentMessages, [
			{ content: "continue the previous task", options: { deliverAs: "followUp", triggerTurn: true } },
		]);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("proactive auto compact does not queue continue when pending messages already exist", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		const followUps = [];
		pi.sendUserMessage = (content, options) => {
			followUps.push({ content, options });
		};
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			hasPendingMessages: () => true,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => [
					{
						type: "message",
						message: { role: "user", content: [{ type: "text", text: "x".repeat(6000) }] },
					},
				],
			},
			compact(options) {
				options?.onComplete?.({ summary: "done" });
			},
			ui: { notify() {}, setStatus() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd({ message: { role: "assistant" } }, ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));

		assert.deepEqual(followUps, []);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("message_end ignores non-assistant messages for proactive compaction", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		let compactCalls = 0;
		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => [
					{
						type: "message",
						message: {
							role: "user",
							content: [{ type: "text", text: "x".repeat(6000) }],
						},
					},
				],
			},
			async compact() {
				compactCalls += 1;
			},
			ui: { notify() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd(
			{
				message: {
					role: "user",
					content: [{ type: "text", text: "trigger" }],
				},
			},
			ctx,
		);

		assert.equal(compactCalls, 0);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("message_end does not re-enter proactive auto compact scheduling while one is already scheduled", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		const sentMessages = [];
		pi.sendUserMessage = (content, options) => {
			sentMessages.push({ content, options });
		};
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		const branchEntries = [
			{
				type: "message",
				message: {
					role: "user",
					content: [{ type: "text", text: "x".repeat(6000) }],
				},
			},
		];
		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => branchEntries,
			},
			ui: { notify() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd(
			{ message: { role: "assistant", content: [{ type: "text", text: "first" }] } },
			ctx,
		);
		await messageEnd(
			{ message: { role: "assistant", content: [{ type: "text", text: "second" }] } },
			ctx,
		);

		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(sentMessages, []);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("proactive auto compact recovers if ctx.compact resolves without callbacks", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.chdir(tempCwd);
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", compactContextThreshold: 0.01, compactPreserveRecent: 0 }, null, 2)}\n`,
		"utf8",
	);
	process.env.HOME = tempHome;
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		const sentMessages = [];
		pi.sendUserMessage = (content, options) => {
			sentMessages.push({ content, options });
		};
		await extension(pi);

		const sessionStart = pi.handlers.get("session_start");
		const messageEnd = pi.handlers.get("message_end");
		assert.ok(sessionStart);
		assert.ok(messageEnd);

		let compactCalls = 0;
		const branchEntries = [
			{
				type: "message",
				message: {
					role: "user",
					content: [{ type: "text", text: "x".repeat(6000) }],
				},
			},
			{
				type: "message",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "y".repeat(6000) }],
				},
			},
		];
		const ctx = {
			hasUI: false,
			cwd: tempCwd,
			hasPendingMessages: () => false,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
				getBranch: () => branchEntries,
			},
			compact() {
				compactCalls += 1;
			},
			ui: { notify() {}, setStatus() {} },
		};

		await sessionStart({}, ctx);
		await messageEnd({ message: { role: "assistant" } }, ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(compactCalls, 1);
		assert.deepEqual(sentMessages, []);

		const originalNow = Date.now;
		Date.now = () => originalNow() + 6000;
		try {
			await messageEnd(
				{ message: { role: "assistant", content: [{ type: "text", text: "second" }] } },
				ctx,
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
		} finally {
			Date.now = originalNow;
		}

		assert.deepEqual(sentMessages, []);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("force edit mode keeps native edit and write available", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-edit-"));
	const previousCwd = process.cwd();
	process.chdir(tempDir);
	try {
		await writeFile(path.join(tempDir, "existing.txt"), "hello", "utf8");

		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const toolCallHandler = pi.handlers.get("tool_call");
		assert.ok(toolCallHandler);

		const nativeEdit = await toolCallHandler(
			{ toolName: "edit", input: { path: "existing.txt" } },
			{ cwd: tempDir, hasUI: false, ui: { notify() {} } },
		);
		assert.equal(nativeEdit, undefined);

		const nativeWrite = await toolCallHandler(
			{ toolName: "write", input: { path: "existing.txt" } },
			{ cwd: tempDir, hasUI: false, ui: { notify() {} } },
		);
		assert.equal(nativeWrite, undefined);
	} finally {
		process.chdir(previousCwd);
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("force search modes keep native search tools available", async () => {
	const extension = await loadExtension();
	const pi = createFakePi();
	await extension(pi);

	const toolCallHandler = pi.handlers.get("tool_call");
	assert.ok(toolCallHandler);

	const nativeLocalSearch = await toolCallHandler(
		{ toolName: "bash", input: { command: "rg TODO src" } },
		{ cwd: process.cwd(), hasUI: false, ui: { notify() {} } },
	);
	assert.equal(nativeLocalSearch, undefined);

	const nativeGithubSearch = await toolCallHandler(
		{ toolName: "github_search_code", input: { query: "repo:foo/bar thing" } },
		{ cwd: process.cwd(), hasUI: false, ui: { notify() {} } },
	);
	assert.equal(nativeGithubSearch, undefined);
});

test("morph_selftest reports skipped checks without API key", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const command = pi.commands.get("morph_selftest");
		assert.ok(command);

		const notifications = [];
		await command.handler("", {
			hasUI: true,
			ui: {
				notify(message, level) {
					notifications.push({ message, level });
				},
			},
		});

		assert.equal(notifications[0].message, "Running Morph self-test...");
		assert.match(notifications[1].message, /^Morph self-test/m);
		assert.match(notifications[1].message, /Morph plugin version:/);
		assert.match(notifications[1].message, /API probe:/);
		assert.match(notifications[1].message, /FastApply:/);
		assert.match(notifications[1].message, /WarpGrep local:/);
		assert.match(notifications[1].message, /WarpGrep GitHub:/);
		assert.match(notifications[1].message, /Compact:/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_stats command reports dashboard URL and summary", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "stable-token", autoOpen: false, storagePath: "./stats.jsonl", port } }, null, 2)}\n`,
		"utf8",
	);
	await writeFile(
		path.join(tempCwd, "stats.jsonl"),
		`${JSON.stringify({ ts: new Date().toISOString(), kind: "tool", tool: "morph_fastapply", status: "ok", project: path.basename(tempCwd), root: tempCwd, file: "src/demo.ts", folder: "src", apiKeyId: "...1234567890" })}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const command = pi.commands.get("morph_stats");
		assert.ok(command);
		const notifications = [];
		await command.handler("", {
			hasUI: true,
			ui: { notify(message, level) { notifications.push({ message, level }); } },
		});
		assert.match(notifications[0].message, /Morph stats dashboard/);
		assert.match(notifications[0].message, /\?token=stable-token/);
		assert.match(notifications[0].message, /Total calls: 1/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_stats command returns text in non-UI mode", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "stable-token", autoOpen: false, storagePath: "./stats.jsonl", port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const command = pi.commands.get("morph_stats");
		assert.ok(command);
		const result = await command.handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(result.content[0].text, /Morph stats dashboard/);
		assert.match(result.content[0].text, /\?token=stable-token/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("summarizeStats keeps full recent event history in descending order", () => {
	const base = Date.parse("2026-05-05T12:00:00.000Z");
	const events = Array.from({ length: 25 }, (_, index) => ({
		ts: new Date(base + index * 1000).toISOString(),
		kind: "tool",
		tool: "morph_fastapply",
		status: index % 2 === 0 ? "ok" : "error",
		project: "demo-project",
		root: "/tmp/demo-project",
		file: `src/file-${index}.ts`,
		folder: "src",
		apiKeyId: "...1234567890",
	}));

	const summary = summarizeStats(events);
	assert.equal(summary.recentEvents.length, 25);
	assert.equal(summary.recentEvents[0].file, "src/file-24.ts");
	assert.equal(summary.recentEvents.at(-1).file, "src/file-0.ts");
});

test("stats dashboard port collision is non-fatal and morph_stats reports unavailable status", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwdA = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-a-"));
	const tempCwdB = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-b-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	const port = testPort();
	try {
		process.chdir(tempCwdA);
		await writeFile(
			path.join(tempCwdA, "morph.config.json"),
			`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "token-a", autoOpen: false, storagePath: "./stats-a.jsonl", port } }, null, 2)}\n`,
			"utf8",
		);
		const extensionA = await loadExtension();
		const piA = createFakePi();
		await extensionA(piA);

		process.chdir(tempCwdB);
		await writeFile(
			path.join(tempCwdB, "morph.config.json"),
			`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "token-b", autoOpen: false, storagePath: "./stats-b.jsonl", port } }, null, 2)}\n`,
			"utf8",
		);
		const extensionB = await loadExtension();
		const piB = createFakePi();
		await extensionB(piB);
		assert.ok(piB.commands.has("morph_stats"));
		const result = await piB.commands.get("morph_stats").handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(result.content[0].text, /Status: unavailable/);
		assert.match(result.content[0].text, /failed to start/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwdA, { recursive: true, force: true });
		await rm(tempCwdB, { recursive: true, force: true });
	}
});

test("stats dashboard port collision reuses an existing dashboard when the token matches", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwdA = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-a-"));
	const tempCwdB = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-b-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	const port = await reserveTestPort();
	try {
		process.chdir(tempCwdA);
		await writeFile(
			path.join(tempCwdA, "morph.config.json"),
			`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "shared-token", autoOpen: false, storagePath: "./stats-a.jsonl", port } }, null, 2)}\n`,
			"utf8",
		);
		const extensionA = await loadExtension();
		const piA = createFakePi();
		await extensionA(piA);

		process.chdir(tempCwdB);
		await writeFile(
			path.join(tempCwdB, "morph.config.json"),
			`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "shared-token", autoOpen: false, storagePath: "./stats-b.jsonl", port } }, null, 2)}\n`,
			"utf8",
		);
		const extensionB = await loadExtension();
		const piB = createFakePi();
		await extensionB(piB);
		const result = await piB.commands.get("morph_stats").handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(result.content[0].text, /http:\/\/127\.0\.0\.1:/);
		assert.match(result.content[0].text, /\?token=shared-token/);
		assert.doesNotMatch(result.content[0].text, /Status: unavailable/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwdA, { recursive: true, force: true });
		await rm(tempCwdB, { recursive: true, force: true });
	}
});

test("stats dashboard stays up until the last session shuts down", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = await reserveTestPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "stable-token", autoOpen: false, storagePath: "./stats.jsonl", port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const start = pi.handlers.get("session_start");
		const shutdown = pi.handlers.get("session_shutdown");
		assert.ok(start);
		assert.ok(shutdown);

		const statusUpdates = [];
		const uiCtx = {
			hasUI: true,
			cwd: tempCwd,
			sessionManager: {
				getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
				getLeafId: () => "leaf-1",
			},
			ui: {
				setStatus(key, value) {
					statusUpdates.push({ key, value });
				},
				notify() {},
			},
		};
		await start({}, uiCtx);
		await start({}, uiCtx);
		await shutdown({}, uiCtx);

		const resultWhileOneSessionRemains = await pi.commands.get("morph_stats").handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(resultWhileOneSessionRemains.content[0].text, /http:\/\/127\.0\.0\.1:/);
		assert.doesNotMatch(resultWhileOneSessionRemains.content[0].text, /Status: unavailable/);
		assert.match(statusUpdates[0].value, /MorphLLM \(1 key\) \| auto: armed/);

		await shutdown({}, uiCtx);
		const resultAfterLastShutdown = await pi.commands.get("morph_stats").handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(resultAfterLastShutdown.content[0].text, /Status: unavailable/);

		await start({}, uiCtx);
		const resultAfterRestart = await pi.commands.get("morph_stats").handler("", { hasUI: false, ui: { notify() {} } });
		assert.match(resultAfterRestart.content[0].text, /http:\/\/127\.0\.0\.1:/);
		assert.doesNotMatch(resultAfterRestart.content[0].text, /Status: unavailable/);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("stats dashboard snapshot includes proactive auto compact runtime status", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = await reserveTestPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "test-key", statsDashboard: { enabled: true, token: "stable-token", autoOpen: false, storagePath: "./stats.jsonl", port } }, null, 2)}\n`,
		"utf8",
	);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const start = pi.handlers.get("session_start");
		assert.ok(start);
		await start(
			{},
			{
				hasUI: false,
				cwd: tempCwd,
				sessionManager: {
					getSessionFile: () => path.join(tempCwd, ".pi-session.json"),
					getLeafId: () => "leaf-1",
				},
				ui: { notify() {} },
			},
		);

		const response = await fetch(`http://127.0.0.1:${port}/snapshot?token=stable-token`);
		assert.equal(response.status, 200);
		const payload = await response.json();
		assert.equal(payload.options.runtimeStatus.proactiveAutoCompact, "armed");
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("cleanupExpiredStats clears stale lock files", async () => {
	const tempStatsDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-stats-"));
	const storagePath = path.join(tempStatsDir, "stats.jsonl");
	const lockPath = `${storagePath}.lock`;
	const staleEvent = buildStatsEvent({
		kind: "tool",
		tool: "morph_fastapply",
		status: "ok",
		cwd: tempStatsDir,
		apiKey: "stale-key-1234567890",
		details: { path: "src/demo.ts" },
	});
	try {
		await writeFile(storagePath, `${JSON.stringify(staleEvent)}\n`, "utf8");
		await writeFile(lockPath, JSON.stringify({ pid: 999999, createdAt: Date.now() - 60000 }), "utf8");
		const result = await cleanupExpiredStats(storagePath, 30);
		assert.equal(result.kept, 1);
		await assert.rejects(() => readFile(lockPath, "utf8"), /ENOENT/);
	} finally {
		await rm(tempStatsDir, { recursive: true, force: true });
	}
});

test("tool_result stats prefer apiKey attached to result details", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	const port = testPort();
	await writeFile(
		path.join(tempCwd, "morph.config.json"),
		`${JSON.stringify({ apiKey: "multiple", apiKeyFile: "./morph.env", statsDashboard: { enabled: true, autoOpen: false, storagePath: "./stats.jsonl", token: "stable-token", port } }, null, 2)}\n`,
		"utf8",
	);
	await writeFile(path.join(tempCwd, "morph.env"), "first-key-1111111111\nsecond-key-2222222222\n", "utf8");
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);
		const handler = pi.handlers.get("tool_result");
		await handler(
			{
				toolName: "warpgrep_codebase_search",
				details: { searchTerm: "find thing", apiKey: "second-key-2222222222" },
				isError: false,
				content: [{ type: "text", text: "ok" }],
			},
			{ cwd: tempCwd },
		);
		const raw = await readFile(path.join(tempCwd, "stats.jsonl"), "utf8");
		const line = JSON.parse(raw.trim());
		assert.equal(line.apiKeyId, "...2222222222");
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});

test("morph_settings updates routing config through interactive flow", async () => {
	const tempHome = await mkdtemp(path.join(os.tmpdir(), "pi-morph-home-"));
	const tempCwd = await mkdtemp(path.join(os.tmpdir(), "pi-morph-cwd-"));
	const previousHome = process.env.HOME;
	const previousCwd = process.cwd();
	process.env.HOME = tempHome;
	process.chdir(tempCwd);
	try {
		const extension = await loadExtension();
		const pi = createFakePi();
		await extension(pi);

		const command = pi.commands.get("morph_settings");
		assert.ok(command);

		const notifications = [];
		const selections = ["Routing edit mode", "strong"];
		await command.handler("", {
			hasUI: true,
			ui: {
				async select() {
					return selections.shift() ?? null;
				},
				notify(message, level) {
					notifications.push({ message, level });
				},
			},
		});

		const configPath = path.join(tempHome, ".pi", "agent", "morph.json");
		const raw = await readFile(configPath, "utf8");
		const json = JSON.parse(raw);
		assert.equal(json.routing.editMode, "strong");
		assert.equal(notifications.length, 2);
		assert.match(notifications[0].message, /routing\.editMode = strong/);
		assert.match(
			notifications[1].message,
			/refresh Morph clients if credentials or key files changed/,
		);
	} finally {
		process.chdir(previousCwd);
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		await rm(tempHome, { recursive: true, force: true });
		await rm(tempCwd, { recursive: true, force: true });
	}
});
