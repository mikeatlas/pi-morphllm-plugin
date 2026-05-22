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

test("invalid API key is archived without writing invalid state", async () => {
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
			cooldownMs: 14 * 24 * 60 * 60 * 1000,
		});
		assert.equal(entry.status, "invalid");
		assert.equal(mod.isApiKeyBlocked(apiKey, { statePath }), false);
		assert.equal(mod.getApiKeyBlockEntry(apiKey, { statePath }), null);
		assert.equal(await pathExists(statePath), false);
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
	assert.equal(mod.isAuthError(new Error("network timeout")), false);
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

test("rate-limited API key is temporarily blocked", async () => {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-api-keys-"));
	const statePath = path.join(tempDir, "state.json");
	const mod = await loadApiKeysModule();

	try {
		const error: any = new Error("429 rate limit");
		error.status = 429;
		const entry = mod.markApiKeyRateLimited("busy-key", error, { statePath, cooldownMs: 60_000 });
		assert.equal(entry.status, "rate_limited");
		assert.equal(mod.isApiKeyBlocked("busy-key", { statePath }), true);
		assert.equal(mod.isRateLimitError(error), true);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});
