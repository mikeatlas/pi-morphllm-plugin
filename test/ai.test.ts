import assert from "node:assert/strict";
import test from "node:test";

async function loadAiModule() {
	return import(`../extensions/morph/ai.js?${Date.now()}-${Math.random()}`);
}

test("Fast Model helpers call the OpenAI-compatible chat completions endpoint", async () => {
	const previousFetch = globalThis.fetch;
	const calls: any[] = [];
	globalThis.fetch = (async (url, options) => {
		calls.push({ url: String(url), options });
		const body = JSON.parse(String(options?.body || "{}"));
		assert.equal(body.model, "morph-qwen36-27b");
		assert.equal(body.temperature, 0);
		assert.equal(body.response_format.type, "json_schema");
		assert.equal(body.response_format.json_schema.strict, true);
		assert.equal(options?.headers?.Authorization, "Bearer fast-key");
		assert.equal(options?.headers?.["Content-Type"], "application/json");
		return {
			ok: true,
			async json() {
				return {
					choices: [
						{
							message: {
								content: JSON.stringify({
									directAnswer: "Auth flow lives in auth.ts.",
									mechanism: "The supplied context defines rotateKey.",
									files: [{ path: "src/auth.ts", why: "Owns auth key rotation." }],
									evidence: [{ path: "src/auth.ts", fact: "Defines rotateKey." }],
									risks: ["Read the full file before editing."],
									recommendedReads: [{ path: "src/auth.ts", why: "Verify implementation details." }],
									confidence: 0.92,
								}),
							},
						},
					],
				};
			},
		};
	}) as any;

	try {
		const { distillContextResearchWithFastModel } = await loadAiModule();
		const result = await distillContextResearchWithFastModel(
			{ fastModel: { enabled: true }, apiKeys: ["fast-key"] },
			{ selectApiKey: () => "fast-key" },
			{
				question: "Where is auth key rotation?",
				contexts: [{ file: "src/auth.ts", lines: [[1, 5]], content: "export function rotateKey() { return true; }" }],
			},
		);

		assert.equal(calls.length, 1);
		assert.equal(calls[0].url, "https://api.morphllm.com/v1/chat/completions");
		assert.equal(result.directAnswer, "Auth flow lives in auth.ts.");
		assert.deepEqual(result.evidence, [{ path: "src/auth.ts", fact: "Defines rotateKey." }]);
	} finally {
		globalThis.fetch = previousFetch;
	}
});

test("Fast Model helpers pass dispatcher when proxy is enabled", async () => {
	const previousFetch = globalThis.fetch;
	let dispatcher = null;
	globalThis.fetch = (async (_url, options) => {
		dispatcher = (options as any)?.dispatcher;
		return {
			ok: true,
			async json() {
				return {
					choices: [
						{
							message: {
								content: JSON.stringify({
									category: "context_overflow",
									isContextOverflow: true,
									confidence: 0.95,
									reason: "mentions context window",
								}),
							},
						},
					],
				};
			},
		};
	}) as any;

	try {
		const { classifyAssistantErrorWithFastModel } = await loadAiModule();
		const result = await classifyAssistantErrorWithFastModel(
			{ fastModel: { enabled: true }, apiKeys: ["fast-key"], proxyEnabled: true, proxyUrl: "http://proxy.example:8080/" },
			{ selectApiKey: () => "fast-key", selectProxyUrl: () => "http://proxy.example:8080/" },
			"input exceeded context window",
		);

		assert.equal(typeof dispatcher?.dispatch, "function");
		assert.equal(result.isContextOverflow, true);
	} finally {
		globalThis.fetch = previousFetch;
	}
});

test("Fast Model helpers honor custom baseUrl without duplicating slashes", async () => {
	const previousFetch = globalThis.fetch;
	let calledUrl = null;
	globalThis.fetch = (async (url) => {
		calledUrl = String(url);
		return {
			ok: true,
			async json() {
				return {
					choices: [
						{
							message: {
								content: JSON.stringify({
									category: "context_overflow",
									isContextOverflow: true,
									confidence: 0.95,
									reason: "mentions context window",
								}),
							},
						},
					],
				};
			},
		};
	}) as any;

	try {
		const { classifyAssistantErrorWithFastModel } = await loadAiModule();
		const result = await classifyAssistantErrorWithFastModel(
			{ fastModel: { enabled: true, baseUrl: "https://fast.example.test/v1/" }, apiKeys: ["fast-key"] },
			{ selectApiKey: () => "fast-key" },
			"input exceeded context window",
		);

		assert.equal(calledUrl, "https://fast.example.test/v1/chat/completions");
		assert.equal(result.isContextOverflow, true);
	} finally {
		globalThis.fetch = previousFetch;
	}
});

test("Fast Model helpers retry fallback models on transient model failure", async () => {
	const previousFetch = globalThis.fetch;
	const models: string[] = [];
	globalThis.fetch = (async (_url, options) => {
		const body = JSON.parse(String(options?.body || "{}"));
		models.push(body.model);
		if (body.model === "broken-model") {
			return { ok: false, status: 502, statusText: "Bad Gateway", async json() { return {}; } };
		}
		return {
			ok: true,
			async json() {
				return {
					choices: [
						{
							message: {
								content: JSON.stringify({
									directAnswer: "Use the fallback model result.",
									mechanism: "The first model failed with a transient server error.",
									files: [{ path: "src/auth.ts", why: "Fallback grounded file." }],
									evidence: [{ path: "src/auth.ts", fact: "Defines rotateKey." }],
									risks: [],
									recommendedReads: [{ path: "src/auth.ts", why: "Read before editing." }],
									confidence: 0.86,
								}),
							},
						},
					],
				};
			},
		};
	}) as any;

	try {
		const { distillContextResearchWithFastModel } = await loadAiModule();
		const result = await distillContextResearchWithFastModel(
			{ fastModel: { enabled: true, model: "broken-model", fallbackModels: ["morph-qwen36-27b"] }, apiKeys: ["fast-key"] },
			{ selectApiKey: () => "fast-key" },
			{
				question: "Where is auth key rotation?",
				contexts: [{ file: "src/auth.ts", lines: [[1, 5]], content: "export function rotateKey() { return true; }" }],
			},
		);

		assert.deepEqual(models, ["broken-model", "morph-qwen36-27b"]);
		assert.equal(result.directAnswer, "Use the fallback model result.");
	} finally {
		globalThis.fetch = previousFetch;
	}
});

test("Fast Model context research distillation can be disabled independently", async () => {
	const previousFetch = globalThis.fetch;
	let called = false;
	globalThis.fetch = (async () => {
		called = true;
		throw new Error("should not be called");
	}) as any;

	try {
		const { distillContextResearchWithFastModel } = await loadAiModule();
		const result = await distillContextResearchWithFastModel(
			{
				fastModel: {
					enabled: true,
					contextResearchDistillationEnabled: false,
				},
				apiKeys: ["fast-key"],
			},
			{ selectApiKey: () => "fast-key" },
			{
				question: "Where is auth key rotation?",
				contexts: [{ file: "src/auth.ts", lines: [[1, 5]], content: "export function rotateKey() { return true; }" }],
			},
		);

		assert.equal(result, null);
		assert.equal(called, false);
	} finally {
		globalThis.fetch = previousFetch;
	}
});
