import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadProxyModule() {
	return import(`../extensions/morph/proxy.js?${Date.now()}-${Math.random()}`);
}

async function loadClientsModule() {
	return import(`../extensions/morph/clients.js?${Date.now()}-${Math.random()}`);
}

test("proxy file supports one proxy per line and ignores invalid lines", async () => {
	const { loadProxyUrlsFromFile } = await loadProxyModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-proxy-"));
	const proxyFile = path.join(tempDir, "morp_proxy.txt");
	await writeFile(
		proxyFile,
		[
			"# comment",
			"http://user:pass@proxy-a.example:8080/",
			"",
			"https://proxy-b.example:8443",
			"socks5://unsupported.example:1080",
			"not-a-url",
		].join("\n"),
		"utf8",
	);

	try {
		assert.deepEqual(loadProxyUrlsFromFile(proxyFile), [
			"http://user:pass@proxy-a.example:8080/",
			"https://proxy-b.example:8443/",
		]);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("proxy state blocks failed proxies during cooldown", async () => {
	const { isProxyBlocked, markProxyFailed, clearProxyFailure } = await loadProxyModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-proxy-state-"));
	const statePath = path.join(tempDir, "morph-proxies.json");
	const proxyUrl = "http://proxy-a.example:8080/";

	try {
		markProxyFailed(proxyUrl, new Error("ECONNREFUSED"), { statePath, cooldownMs: 60_000 });
		assert.equal(isProxyBlocked(proxyUrl, { statePath }), true);
		const raw = JSON.parse(await readFile(statePath, "utf8"));
		assert.equal(raw.proxies[proxyUrl].status, "failed");

		clearProxyFailure(proxyUrl, { statePath });
		assert.equal(isProxyBlocked(proxyUrl, { statePath }), false);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("createClients passes proxy fetch and rotates proxies per client selection", async () => {
	const previousClients = globalThis.__PI_MORPH_TEST_CLIENTS__;
	const seenConfigs: any[] = [];
	class FakeMorphClient {
		constructor(config) {
			seenConfigs.push(config);
		}
	}
	globalThis.__PI_MORPH_TEST_CLIENTS__ = {
		MorphClient: FakeMorphClient,
		WarpGrepClient: FakeMorphClient,
		CompactClient: FakeMorphClient,
	};

	try {
		const { createClients } = await loadClientsModule();
		const clients = await createClients({
			apiKeys: ["key-a"],
			apiKeyStatePath: path.join(os.tmpdir(), "pi-morph-proxy-state.json"),
			apiKeyStrategy: "round-robin",
			proxyEnabled: true,
			proxyStrategy: "round-robin",
			proxyUrls: ["http://proxy-a.example:8080/", "http://proxy-b.example:8080/"],
			timeoutMs: 1000,
			warpGrepTimeoutMs: 1000,
			compactTimeoutMs: 1000,
		});

		clients.morph.withSelectedApiKey("key-a");
		clients.morph.withSelectedApiKey("key-a");

		assert.equal(seenConfigs[0].proxyUrl, "http://proxy-a.example:8080/");
		assert.equal(typeof seenConfigs[0].fetch, "function");
		assert.equal(seenConfigs[1].proxyUrl, "http://proxy-b.example:8080/");
		assert.equal(typeof clients.selectProxyUrl, "function");
	} finally {
		if (previousClients === undefined) delete globalThis.__PI_MORPH_TEST_CLIENTS__;
		else globalThis.__PI_MORPH_TEST_CLIENTS__ = previousClients;
	}
});

test("createClients skips blocked proxies", async () => {
	const previousClients = globalThis.__PI_MORPH_TEST_CLIENTS__;
	const seenConfigs: any[] = [];
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-proxy-state-"));
	const proxyStatePath = path.join(tempDir, "morph-proxies.json");
	class FakeMorphClient {
		constructor(config) {
			seenConfigs.push(config);
		}
	}
	globalThis.__PI_MORPH_TEST_CLIENTS__ = {
		MorphClient: FakeMorphClient,
		WarpGrepClient: FakeMorphClient,
		CompactClient: FakeMorphClient,
	};

	try {
		const { markProxyFailed } = await loadProxyModule();
		markProxyFailed("http://proxy-a.example:8080/", new Error("timeout"), { statePath: proxyStatePath, cooldownMs: 60_000 });
		const { createClients } = await loadClientsModule();
		const clients = await createClients({
			apiKeys: ["key-a"],
			apiKeyStatePath: path.join(tempDir, "api-key-state.json"),
			apiKeyStrategy: "round-robin",
			proxyEnabled: true,
			proxyStrategy: "round-robin",
			proxyStatePath,
			proxyUrls: ["http://proxy-a.example:8080/", "http://proxy-b.example:8080/"],
			timeoutMs: 1000,
			warpGrepTimeoutMs: 1000,
			compactTimeoutMs: 1000,
		});

		clients.morph.withSelectedApiKey("key-a");
		assert.equal(seenConfigs[0].proxyUrl, "http://proxy-b.example:8080/");
	} finally {
		if (previousClients === undefined) delete globalThis.__PI_MORPH_TEST_CLIENTS__;
		else globalThis.__PI_MORPH_TEST_CLIENTS__ = previousClients;
		await rm(tempDir, { recursive: true, force: true });
	}
});
