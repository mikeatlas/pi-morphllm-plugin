import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadProfilesModule() {
	return await import(`../extensions/morph/profiles.js?${Date.now()}-${Math.random()}`);
}

test("fingerprintApiKey is stable and trimmed", async () => {
	const mod = await loadProfilesModule();
	const a = mod.fingerprintApiKey("  secret-key  ");
	const b = mod.fingerprintApiKey("secret-key");
	const c = mod.fingerprintApiKey("other-key");
	assert.equal(a, b);
	assert.notEqual(a, c);
	assert.match(a, /^[a-f0-9]{16}$/);
	assert.equal(mod.fingerprintApiKey("   "), null);
});

test("loadMorphProfileRegistry normalizes valid profiles and drops invalid ones", async () => {
	const mod = await loadProfilesModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-profiles-"));
	const registryPath = path.join(tempDir, "profiles.json");
	await writeFile(
		registryPath,
		`${JSON.stringify({
			profiles: [
				{
					alias: " staging-admin ",
					profileId: " prof_123 ",
					hostPattern: " staging.example.com ",
					createdWithApiKeyFingerprint: " abc123 ",
					preferredModel: " morph-computer-use-v1 ",
					notes: " dashboard profile ",
				},
				{ alias: "bad-no-id" },
			],
		}, null, 2)}\n`,
		"utf8",
	);
	try {
		const registry = mod.loadMorphProfileRegistry(registryPath);
		assert.equal(registry.profiles.length, 1);
		assert.deepEqual(registry.profiles[0], {
			alias: "staging-admin",
			profileId: "prof_123",
			hostPattern: "staging.example.com",
			repoFullName: null,
			repoId: null,
			name: null,
			createdWithApiKeyFingerprint: "abc123",
			preferredModel: "morph-computer-use-v1",
			notes: "dashboard profile",
		});
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("resolveProfileExecution picks sticky API key from profile alias", async () => {
	const mod = await loadProfilesModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-profiles-"));
	const registryPath = path.join(tempDir, "profiles.json");
	const apiKey = "key-b";
	const fingerprint = mod.fingerprintApiKey(apiKey);
	await writeFile(
		registryPath,
		`${JSON.stringify({
			profiles: [
				{
					alias: "staging-dashboard-admin",
					profileId: "prof_123",
					createdWithApiKeyFingerprint: fingerprint,
					preferredModel: "morph-computer-use-v1",
				},
			],
		}, null, 2)}\n`,
		"utf8",
	);
	try {
		const result = mod.resolveProfileExecution(
			{
				apiKeys: ["key-a", apiKey],
				profileRegistryPath: registryPath,
			},
			{ profileAlias: "staging-dashboard-admin" },
		);
		assert.equal(result.ok, true);
		assert.equal(result.selectedApiKey, apiKey);
		assert.equal(result.apiKeyFingerprint, fingerprint);
		assert.equal(result.profile.profileId, "prof_123");
		assert.equal(result.profile.preferredModel, "morph-computer-use-v1");
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("upsertProfileRegistryEntry inserts and updates by alias/profileId", async () => {
	const mod = await loadProfilesModule();
	const first = mod.upsertProfileRegistryEntry(
		{ profiles: [] },
		{
			profileId: "prof_123",
			alias: "staging-dashboard-admin",
			createdWithApiKeyFingerprint: "abc123",
		},
	);
	assert.equal(first.profiles.length, 1);
	assert.equal(first.profiles[0].alias, "staging-dashboard-admin");

	const updated = mod.upsertProfileRegistryEntry(first, {
		profileId: "prof_123",
		alias: "staging-dashboard-admin",
		createdWithApiKeyFingerprint: "abc123",
		preferredModel: "morph-computer-use-v1",
	});
	assert.equal(updated.profiles.length, 1);
	assert.equal(updated.profiles[0].preferredModel, "morph-computer-use-v1");

	const second = mod.upsertProfileRegistryEntry(updated, {
		profileId: "prof_999",
		alias: "another-profile",
		createdWithApiKeyFingerprint: "zzz999",
	});
	assert.equal(second.profiles.length, 2);
});

test("ensureMorphProfileRegistryFile creates default registry file", async () => {
	const mod = await loadProfilesModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-profiles-"));
	const registryPath = path.join(tempDir, "profiles.json");
	try {
		const result = mod.ensureMorphProfileRegistryFile(registryPath);
		assert.equal(result.created, true);
		const registry = mod.loadMorphProfileRegistry(registryPath);
		assert.deepEqual(registry, { profiles: [] });
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

test("buildRegistryEntryFromRemoteProfile maps remote profile into local metadata entry", async () => {
	const mod = await loadProfilesModule();
	const entry = mod.buildRegistryEntryFromRemoteProfile({
		profile: { id: "prof_123", name: "Staging" },
		alias: "staging-dashboard-admin",
		hostPattern: "staging.example.com",
		repoFullName: "owner/repo",
		repoId: "repo_123",
		preferredModel: "morph-computer-use-v1",
		notes: "dashboard auth profile",
		createdWithApiKeyFingerprint: "abc123",
	});
	assert.deepEqual(entry, {
		profileId: "prof_123",
		name: "Staging",
		alias: "staging-dashboard-admin",
		hostPattern: "staging.example.com",
		repoFullName: "owner/repo",
		repoId: "repo_123",
		createdWithApiKeyFingerprint: "abc123",
		preferredModel: "morph-computer-use-v1",
		notes: "dashboard auth profile",
	});
});

test("removeProfileRegistryEntry removes by alias or profileId", async () => {
	const mod = await loadProfilesModule();
	const registry = {
		profiles: [
			{ profileId: "prof_123", alias: "one" },
			{ profileId: "prof_456", alias: "two" },
		],
	};
	const removedByAlias = mod.removeProfileRegistryEntry(registry, { profileAlias: "one" });
	assert.equal(removedByAlias.removedCount, 1);
	assert.equal(removedByAlias.profiles.length, 1);
	assert.equal(removedByAlias.profiles[0].profileId, "prof_456");

	const removedById = mod.removeProfileRegistryEntry(registry, { profileId: "prof_456" });
	assert.equal(removedById.removedCount, 1);
	assert.equal(removedById.profiles.length, 1);
	assert.equal(removedById.profiles[0].profileId, "prof_123");

	const removedMissing = mod.removeProfileRegistryEntry(registry, { profileAlias: "missing" });
	assert.equal(removedMissing.removedCount, 0);
	assert.equal(removedMissing.profiles.length, 2);
});

test("mergeRemoteProfilesIntoRegistry preserves local affinity and fills defaults", async () => {
	const mod = await loadProfilesModule();
	const registry = {
		profiles: [
			{
				profileId: "prof_123",
				alias: "existing-alias",
				hostPattern: "staging.example.com",
				repoFullName: "owner/repo",
				repoId: "repo_123",
				createdWithApiKeyFingerprint: "fp_local",
				preferredModel: "morph-computer-use-v1",
				notes: "keep me",
			},
		],
	};
	const next = mod.mergeRemoteProfilesIntoRegistry(
		registry,
		[
			{ id: "prof_123", name: "Updated Name" },
			{ id: "prof_456", name: "New Profile" },
		],
		{
			repoFullName: "owner/repo",
			repoId: "repo_123",
			hostPattern: "staging.example.com",
			preferredModel: "morph-computer-use-v1",
			notes: "default note",
			createdWithApiKeyFingerprint: "fp_default",
		},
	);
	assert.equal(next.profiles.length, 2);
	assert.deepEqual(next.profiles[0], {
		profileId: "prof_123",
		name: "Updated Name",
		alias: "existing-alias",
		hostPattern: "staging.example.com",
		repoFullName: "owner/repo",
		repoId: "repo_123",
		createdWithApiKeyFingerprint: "fp_local",
		preferredModel: "morph-computer-use-v1",
		notes: "keep me",
	});
	assert.deepEqual(next.profiles[1], {
		profileId: "prof_456",
		name: "New Profile",
		alias: null,
		hostPattern: "staging.example.com",
		repoFullName: "owner/repo",
		repoId: "repo_123",
		createdWithApiKeyFingerprint: "fp_default",
		preferredModel: "morph-computer-use-v1",
		notes: "default note",
	});
});

test("remote profile helper functions delegate to Morph client surfaces", async () => {
	const mod = await loadProfilesModule();
	const calls = [];
	const morphClient = {
		browser: {
			profiles: {
				async listRepos() {
					calls.push(["listRepos"]);
					return [{ repoId: "repo_123", repoFullName: "owner/repo" }];
				},
				async listProfiles(repoId) {
					calls.push(["listProfiles", repoId]);
					return [{ id: "prof_123", name: "Staging" }];
				},
				async createProfile(input) {
					calls.push(["createProfile", input]);
					return { profile: { id: "prof_123", name: input.name }, session: { debugUrl: "https://debug" } };
				},
				async updateProfile(profileId) {
					calls.push(["updateProfile", profileId]);
					return { profile: { id: profileId }, session: { debugUrl: "https://edit" } };
				},
				async deleteProfile(profileId) {
					calls.push(["deleteProfile", profileId]);
					return { deleted: true };
				},
			},
		},
	};
	const repos = await mod.listRemoteMorphRepos(morphClient);
	const profiles = await mod.listRemoteMorphProfiles(morphClient, "repo_123");
	const created = await mod.createRemoteMorphProfile(morphClient, { name: "Staging", repoId: "repo_123" });
	const updated = await mod.updateRemoteMorphProfile(morphClient, "prof_123");
	const deleted = await mod.deleteRemoteMorphProfile(morphClient, "prof_123");
	assert.equal(repos[0].repoId, "repo_123");
	assert.equal(profiles[0].id, "prof_123");
	assert.equal(created.profile.id, "prof_123");
	assert.equal(updated.profile.id, "prof_123");
	assert.deepEqual(deleted, { deleted: true });
	assert.deepEqual(calls, [
		["listRepos"],
		["listProfiles", "repo_123"],
		["createProfile", { name: "Staging", repoId: "repo_123" }],
		["updateProfile", "prof_123"],
		["deleteProfile", "prof_123"],
	]);
});

test("resolveProfileExecution fails fast for unknown profile and missing key affinity", async () => {
	const mod = await loadProfilesModule();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-profiles-"));
	const registryPath = path.join(tempDir, "profiles.json");
	const fingerprint = mod.fingerprintApiKey("key-z");
	await writeFile(
		registryPath,
		`${JSON.stringify({
			profiles: [
				{
					alias: "staging-dashboard-admin",
					profileId: "prof_123",
					createdWithApiKeyFingerprint: fingerprint,
				},
			],
		}, null, 2)}\n`,
		"utf8",
	);
	try {
		const missing = mod.resolveProfileExecution(
			{ apiKeys: ["key-a"], profileRegistryPath: registryPath },
			{ profileAlias: "missing" },
		);
		assert.equal(missing.ok, false);
		assert.match(missing.reason, /profileAlias missing was not found/);

		const wrongKey = mod.resolveProfileExecution(
			{ apiKeys: ["key-a"], profileRegistryPath: registryPath },
			{ profileAlias: "staging-dashboard-admin" },
		);
		assert.equal(wrongKey.ok, false);
		assert.match(wrongKey.reason, /no active Morph API key matches fingerprint/);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});
