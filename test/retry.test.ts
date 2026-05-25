import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadRetryModule() {
	return import(`../extensions/morph/retry.js?${Date.now()}-${Math.random()}`);
}

function makeClients(behaviors) {
	return {
		morph: {
			withSelectedApiKey(apiKey) {
				const behavior = behaviors[apiKey];
				if (!behavior) return null;
				return {
					apiKey,
					proxyUrl: "http://proxy.example:8080/",
					client: {
						run: behavior,
					},
				};
			},
		},
	};
}

function makeProxyClients(selections) {
	let index = 0;
	return {
		morph: {
			withSelectedApiKey(apiKey) {
				const selection = selections[index++];
				if (!selection) return null;
				return {
					apiKey,
					proxyUrl: selection.proxyUrl,
					client: {
						run: selection.run,
					},
				};
			},
		},
	};
}

test("withApiKeyFailover retries next key on auth error in same call", async () => {
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["bad-key", "good-key"],
		apiKeyStatePath: path.join(tempDir, "state.json"),
		invalidApiKeyCooldownMs: Infinity,
	};
	const clients = makeClients({
		"bad-key": async () => {
			throw new Error("401 Unauthorized");
		},
		"good-key": async () => ({ ok: true }),
	});

	try {
		const result = await mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => {
			return client.run();
		});

		assert.deepEqual(result.result, { ok: true });
		assert.equal(result.apiKey, "good-key");
		assert.equal(result.proxyUrl, "http://proxy.example:8080/");
		assert.deepEqual(result.attempted, ["bad-key", "good-key"]);
		assert.equal(result.authFailureCount, 1);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("withApiKeyFailover throws allKeysBlocked when every key auth-fails", async () => {
	const mod = await loadRetryModule();
	const config = {
		apiKeys: ["bad-key-a", "bad-key-b"],
		apiKeyStatePath: "/tmp/unused-state.json",
		invalidApiKeyCooldownMs: Infinity,
	};
	const clients = makeClients({
		"bad-key-a": async () => {
			throw new Error("403 forbidden");
		},
		"bad-key-b": async () => {
			throw new Error("invalid api key");
		},
	});

	await assert.rejects(
		() => mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => client.run()),
		(error: any) => error?.allKeysBlocked === true && Array.isArray(error?.attemptedApiKeys),
	);
});

test("withApiKeyFailover skips rate-limited keys", async () => {
	const apiKeys = await import(`../extensions/morph/api-keys.js?${Date.now()}-${Math.random()}`);
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["blocked-key", "good-key"],
		apiKeyStatePath: path.join(tempDir, "state.json"),
		rateLimitCooldownMs: 60_000,
	};
	const rateLimitError: any = new Error("429 rate limit");
	rateLimitError.status = 429;
	apiKeys.markApiKeyRateLimited("blocked-key", rateLimitError, {
		statePath: config.apiKeyStatePath,
		cooldownMs: config.rateLimitCooldownMs,
	});
	const clients = makeClients({
		"blocked-key": async () => {
			throw new Error("should not be called");
		},
		"good-key": async () => ({ ok: true }),
	});

	try {
		const result = await mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => client.run());
		assert.deepEqual(result.attempted, ["good-key"]);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("withApiKeyFailover can stop after first auth error for fast fallback", async () => {
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["bad-key", "good-key"],
		apiKeyStatePath: path.join(tempDir, "state.json"),
		invalidApiKeyCooldownMs: Infinity,
	};
	const clients = makeClients({
		"bad-key": async () => {
			throw new Error("401 Unauthorized");
		},
		"good-key": async () => ({ ok: true }),
	});

	try {
		await assert.rejects(
			() => mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test", maxAttempts: 1, stopOnAuthError: true }, async ({ client }) => client.run()),
			(error: any) => error?.allKeysBlocked === true && error?.attemptedApiKeys?.length === 1,
		);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("withApiKeyFailover marks rate-limited key and retries next key", async () => {
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["busy-key", "good-key"],
		apiKeyStatePath: path.join(tempDir, "state.json"),
		apiKeyFile: path.join(tempDir, "morph.env"),
		rateLimitedApiKeyFile: path.join(tempDir, "morph-rate-limited.env"),
		rateLimitCooldownMs: 60_000,
	};
	const rateLimitError: any = new Error("429 too many requests");
	rateLimitError.status = 429;
	const clients = makeClients({
		"busy-key": async () => {
			throw rateLimitError;
		},
		"good-key": async () => ({ ok: true }),
	});

	try {
		await import("node:fs/promises").then(({ writeFile }) => writeFile(config.apiKeyFile, "busy-key\ngood-key\n", "utf8"));
		const result = await mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => client.run());
		assert.deepEqual(result.attempted, ["busy-key", "good-key"]);
		assert.equal(result.rateLimitCount, 1);
		assert.equal(await import("node:fs/promises").then(({ readFile }) => readFile(config.apiKeyFile, "utf8")), "good-key\n");
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("withApiKeyFailover exposes rate-limit scope hint when all keys are 429", async () => {
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["busy-key-a", "busy-key-b"],
		apiKeyStatePath: path.join(tempDir, "state.json"),
		rateLimitCooldownMs: 60_000,
	};
	const rateLimitError: any = new Error("429 status code (no body)");
	rateLimitError.status = 429;
	const clients = makeClients({
		"busy-key-a": async () => {
			throw rateLimitError;
		},
		"busy-key-b": async () => {
			throw rateLimitError;
		},
	});

	try {
		await assert.rejects(
			() => mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => client.run()),
			(error: any) => {
				assert.equal(error?.allKeysBlocked, true);
				assert.equal(error?.rateLimitCount, 2);
				assert.equal(error?.rateLimitScopeHint, "likely global or account-tier limit");
				assert.equal(typeof error?.globalCooldownMs, "number");
				return true;
			},
		);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("withApiKeyFailover marks failed proxy and retries another proxy", async () => {
	const mod = await loadRetryModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-retry-"));
	const config = {
		apiKeys: ["good-key"],
		apiKeyStatePath: path.join(tempDir, "api-key-state.json"),
		proxyEnabled: true,
		proxyUrls: ["http://bad-proxy.example:8080/", "http://good-proxy.example:8080/"],
		proxyStatePath: path.join(tempDir, "proxy-state.json"),
		proxyFailureCooldownMs: 60_000,
	};
	const proxyError: any = new Error("connect timeout");
	proxyError.code = "UND_ERR_CONNECT_TIMEOUT";
	const clients = makeProxyClients([
		{ proxyUrl: "http://bad-proxy.example:8080/", run: async () => { throw proxyError; } },
		{ proxyUrl: "http://good-proxy.example:8080/", run: async () => ({ ok: true }) },
	]);

	try {
		const result = await mod.withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph test" }, async ({ client }) => client.run());
		assert.deepEqual(result.result, { ok: true });
		assert.equal(result.proxyUrl, "http://good-proxy.example:8080/");
		assert.deepEqual(result.attempted, ["good-key", "good-key"]);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});
