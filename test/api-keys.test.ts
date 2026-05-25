import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadApiKeysModule() {
	return import(`../extensions/morph/api-keys.js?${Date.now()}-${Math.random()}`);
}

async function pathExists(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

test("invalid API key is archived and blocked in state for the cooldown window", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const mod = await loadApiKeysModule();
	const apiKey = "test-key-1234567890";
	const profiles = await import(`../extensions/morph/profiles.js?${Date.now()}-${Math.random()}`);
	const fingerprint = profiles.fingerprintApiKey(apiKey);

	try {
		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), false);
		const entry = mod.markApiKeyInvalid(apiKey, "401 unauthorized", {
			statePath,
		});
		assert.equal(entry.status, "invalid");
		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), true);
		assert.equal(mod.getApiKeyBlockEntry(apiKey, { statePath })?.status, "invalid");
		assert.equal(await pathExists(statePath), true);
		// Invalid keys are permanently blocked (blockedUntil = null, permanent = true)
		assert.equal(mod.getApiKeyBlockEntry(apiKey, { statePath })?.blockedUntil, null);
		assert.equal(mod.getApiKeyBlockEntry(apiKey, { statePath })?.permanent, true);
		assert.equal(mod.summarizeApiKeys([apiKey], { statePath })[0].fingerprint, fingerprint);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("auth error detection catches invalid key patterns", async () => {
	const mod = await loadApiKeysModule();
	assert.equal(mod.isAuthError(new Error("401 Unauthorized")), true);
	assert.equal(mod.isAuthError(new Error("403 forbidden")), true);
	assert.equal(mod.isAuthError(new Error("invalid api key")), true);
	assert.equal(mod.isAuthError(new Error("authentication failed: invalid credentials")), true);
	assert.equal(mod.isAuthError(new Error("network timeout")), false);
	assert.equal(mod.isAuthError(new Error("authentication service timeout")), false);
	assert.equal(mod.isAuthError(new Error("authentication provider unavailable")), false);
	assert.equal(mod.isAuthError(new Error("upstream authentication outage")), false);
});

test("invalid API key is moved from key file to invalid key file", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const invalidApiKeyFile = path.join(tempDir, "morph-invalid.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "good-key\nowner@example.com|bad-key\nname|label|other-key\n# keep comment\n", "utf8");
		const entry = mod.markApiKeyInvalid("bad-key", "401 unauthorized", { statePath, apiKeyFile, invalidApiKeyFile });
		assert.equal(entry.removedFromKeyFile, true);
		assert.equal(entry.movedToInvalidFile, true);
		assert.equal(await readFile(apiKeyFile, "utf8"), "good-key\nname|label|other-key\n# keep comment\n");
		assert.match(await readFile(invalidApiKeyFile, "utf8"), /^owner@example\.com\|bad-key # invalid /);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("rate-limited API key is temporarily blocked, archived, and restorable", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const rateLimitedApiKeyFile = path.join(tempDir, "morph-rate-limited.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "busy-key\ngood-key\n", "utf8");
		const error: any = new Error("429 rate limit");
		error.status = 429;
		const entry = mod.markApiKeyRateLimited("busy-key", error, {
			statePath,
			cooldownMs: 60_000,
			apiKeyFile,
			rateLimitedApiKeyFile,
		});
		assert.equal(entry.status, "rate_limited");
		assert.equal(entry.removedFromKeyFile, true);
		assert.equal(entry.movedToRateLimitedFile, true);
		assert.equal(mod.isApiKeyBlocked("busy-key", { statePath }), true);
		assert.equal(mod.isRateLimitError(error), true);
		assert.equal(await readFile(apiKeyFile, "utf8"), "good-key\n");
		assert.match(await readFile(rateLimitedApiKeyFile, "utf8"), /^busy-key # rate_limited /);

		const restored = mod.clearApiKeyInvalid("busy-key", {
			statePath,
			apiKeyFile,
			rateLimitedApiKeyFile,
		});
		assert.equal(restored.status, "ok");
		assert.equal(restored.removedFromRateLimitedFile, true);
		assert.equal(restored.restoredToKeyFile, true);
		assert.equal(await readFile(apiKeyFile, "utf8"), "good-key\nbusy-key\n");
		assert.equal(await readFile(rateLimitedApiKeyFile, "utf8"), "\n");
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("summarizeApiKeyPool reports active blocked archived and global cooldown counts", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const invalidApiKeyFile = path.join(tempDir, "morph-invalid.env");
	const rateLimitedApiKeyFile = path.join(tempDir, "morph-rate-limited.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "active-key\nrate-key\n", "utf8");
		await writeFile(invalidApiKeyFile, "archived-invalid # invalid 2026-01-01T00:00:00.000Z\n", "utf8");
		const authError = new Error("401 unauthorized");
		mod.markApiKeyInvalid("rate-key", authError.message, {
			statePath,
			cooldownMs: 60_000,
			apiKeyFile,
			invalidApiKeyFile,
		});
		const rateLimitError: any = new Error("429 rate limit");
		rateLimitError.status = 429;
		mod.markApiKeyRateLimited("rate-key", rateLimitError, {
			statePath,
			cooldownMs: 60_000,
			apiKeyFile,
			rateLimitedApiKeyFile,
		});
		mod.markGlobalRateLimited(rateLimitError, { statePath, cooldownMs: 60_000 });

		const summary = mod.summarizeApiKeyPool({
			apiKeys: ["active-key"],
			allKnownApiKeys: ["active-key", "rate-key"],
			apiKeyStatePath: statePath,
			invalidApiKeyFile,
			rateLimitedApiKeyFile,
		});
		assert.equal(summary.activeCount, 1);
		assert.equal(summary.blockedRateLimited, 1);
		assert.equal(summary.archivedInvalidCount, 1);
		assert.equal(summary.archivedRateLimitedCount, 1);
		assert.equal(summary.globallyRateLimited, true);
		assert.ok(summary.globalCooldownMs > 0);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("purgeInvalidKeysFromFile removes permanently invalid keys from active key file", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const invalidApiKeyFile = path.join(tempDir, "morph-invalid.env");
	const mod = await loadApiKeysModule();

	try {
		// Setup: 3 keys in active file, mark one as invalid
		await writeFile(apiKeyFile, "good-key-1\nbad-key-2\ngood-key-3\n", "utf8");
		mod.markApiKeyInvalid("bad-key-2", "401 unauthorized", {
			statePath,
			apiKeyFile: null, // don't remove yet — simulate stale state
			invalidApiKeyFile,
		});

		// Verify bad-key-2 is still in the active file
		const beforeContent = await readFile(apiKeyFile, "utf8");
		assert.ok(beforeContent.includes("bad-key-2"));

		// Run purge
		const result = mod.purgeInvalidKeysFromFile({
			statePath,
			apiKeyFile,
			invalidApiKeyFile,
		});

		// Verify bad-key-2 was purged
		assert.equal(result.skipped, false);
		assert.equal(result.purged.length, 1);
		assert.equal(result.purged[0].apiKey, "bad-key-2");

		// Verify active file no longer contains bad-key-2
		const afterContent = await readFile(apiKeyFile, "utf8");
		assert.ok(!afterContent.includes("bad-key-2"));
		assert.ok(afterContent.includes("good-key-1"));
		assert.ok(afterContent.includes("good-key-3"));

		// Verify bad-key-2 was archived
		const invalidContent = await readFile(invalidApiKeyFile, "utf8");
		assert.ok(invalidContent.includes("bad-key-2"));
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("purgeInvalidKeysFromFile does not remove rate-limited keys", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const invalidApiKeyFile = path.join(tempDir, "morph-invalid.env");
	const rateLimitedApiKeyFile = path.join(tempDir, "morph-rate-limited.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "rate-key\ngood-key\n", "utf8");
		const error: any = new Error("429 rate limit");
		error.status = 429;
		mod.markApiKeyRateLimited("rate-key", error, {
			statePath,
			cooldownMs: 60_000,
			apiKeyFile: null, // don't remove — simulate stale state
			rateLimitedApiKeyFile,
		});

		// Run purge — should NOT remove rate-limited keys
		const result = mod.purgeInvalidKeysFromFile({
			statePath,
			apiKeyFile,
			invalidApiKeyFile,
		});

		assert.equal(result.purged.length, 0);
		const content = await readFile(apiKeyFile, "utf8");
		assert.ok(content.includes("rate-key"));
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("getInvalidKeysStillInFile detects invalid keys remaining in active file", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "key-a\nkey-b\nkey-c\n", "utf8");
		mod.markApiKeyInvalid("key-b", "forbidden", { statePath });

		const invalidKeys = mod.getInvalidKeysStillInFile({ statePath, apiKeyFile });
		assert.equal(invalidKeys.length, 1);
		assert.equal(invalidKeys[0].apiKey, "key-b");
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("clearApiKeyInvalid resets permanent invalid state", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const mod = await loadApiKeysModule();
	const apiKey = "recoverable-key";

	try {
		mod.markApiKeyInvalid(apiKey, "401 unauthorized", { statePath });
		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), true);
		assert.equal(mod.getApiKeyBlockEntry(apiKey, { statePath })?.permanent, true);

		const cleared = mod.clearApiKeyInvalid(apiKey, { statePath });
		assert.equal(cleared.status, "ok");
		assert.equal(cleared.permanent, false);
		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), false);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("purgeInvalidKeysFromFile removes multiple permanently invalid keys", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const apiKeyFile = path.join(tempDir, "morph.env");
	const invalidApiKeyFile = path.join(tempDir, "morph-invalid.env");
	const mod = await loadApiKeysModule();

	try {
		await writeFile(apiKeyFile, "good-key\nbad-key-1\nbad-key-2\n", "utf8");
		mod.markApiKeyInvalid("bad-key-1", "401 unauthorized", { statePath });
		mod.markApiKeyInvalid("bad-key-2", "403 forbidden", { statePath });

		const result = mod.purgeInvalidKeysFromFile({ statePath, apiKeyFile, invalidApiKeyFile });
		assert.equal(result.purged.length, 2);

		const afterContent = await readFile(apiKeyFile, "utf8");
		assert.equal(afterContent, "good-key\n");
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("legacy invalid state without permanent flag still stays blocked", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const mod = await loadApiKeysModule();
	const profiles = await import(`../extensions/morph/profiles.js?${Date.now()}-${Math.random()}`);
	const apiKey = "legacy-invalid-key";
	const fingerprint = profiles.fingerprintApiKey(apiKey);

	try {
		await writeFile(
			statePath,
			JSON.stringify({
				version: 1,
				keys: {
					[fingerprint]: {
						status: "invalid",
						reason: "legacy invalid state",
						blockedUntil: Date.now() - 1000,
						blockedUntilIso: new Date(Date.now() - 1000).toISOString(),
					},
				},
			}),
			"utf8",
		);

		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), true);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});
