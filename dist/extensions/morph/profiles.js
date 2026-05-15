import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
function sanitizeProfileText(value) {
    return typeof value === "string" ? value.trim() : "";
}
function getDefaultProfileRegistryPath() {
    return path.resolve(os.homedir(), ".pi/agent/morph-profiles.json");
}
function normalizeProfileEntry(entry) {
    if (!entry || typeof entry !== "object")
        return null;
    const profileId = sanitizeProfileText(entry.profileId);
    if (!profileId)
        return null;
    const alias = sanitizeProfileText(entry.alias);
    const hostPattern = sanitizeProfileText(entry.hostPattern);
    const repoFullName = sanitizeProfileText(entry.repoFullName);
    const repoId = sanitizeProfileText(entry.repoId);
    const name = sanitizeProfileText(entry.name);
    const createdWithApiKeyFingerprint = sanitizeProfileText(entry.createdWithApiKeyFingerprint);
    const preferredModel = sanitizeProfileText(entry.preferredModel);
    const notes = sanitizeProfileText(entry.notes);
    return {
        profileId,
        alias: alias || null,
        hostPattern: hostPattern || null,
        repoFullName: repoFullName || null,
        repoId: repoId || null,
        name: name || null,
        createdWithApiKeyFingerprint: createdWithApiKeyFingerprint || null,
        preferredModel: preferredModel || null,
        notes: notes || null,
    };
}
export function fingerprintApiKey(apiKey) {
    const normalized = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!normalized)
        return null;
    return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}
export function buildDefaultProfileRegistry() {
    return { profiles: [] };
}
export function loadMorphProfileRegistry(registryPath = getDefaultProfileRegistryPath()) {
    if (!registryPath || !existsSync(registryPath)) {
        return buildDefaultProfileRegistry();
    }
    const raw = readFileSync(registryPath, "utf8");
    const parsed = JSON.parse(raw);
    const profiles = Array.isArray(parsed?.profiles)
        ? parsed.profiles.map(normalizeProfileEntry).filter(Boolean)
        : [];
    return { profiles };
}
export function ensureMorphProfileRegistryFile(registryPath = getDefaultProfileRegistryPath()) {
    if (existsSync(registryPath)) {
        return { created: false, path: registryPath };
    }
    mkdirSync(path.dirname(registryPath), { recursive: true });
    writeFileSync(registryPath, `${JSON.stringify(buildDefaultProfileRegistry(), null, 2)}\n`, "utf8");
    return { created: true, path: registryPath };
}
export function saveMorphProfileRegistry(registry, registryPath = getDefaultProfileRegistryPath()) {
    mkdirSync(path.dirname(registryPath), { recursive: true });
    const next = {
        profiles: Array.isArray(registry?.profiles)
            ? registry.profiles.map(normalizeProfileEntry).filter(Boolean)
            : [],
    };
    writeFileSync(registryPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    return registryPath;
}
export function upsertProfileRegistryEntry(registry, entryInput) {
    const entry = normalizeProfileEntry(entryInput);
    if (!entry) {
        throw new Error("profile entry must include a non-empty profileId");
    }
    const profiles = Array.isArray(registry?.profiles) ? [...registry.profiles] : [];
    const byProfileIdIndex = profiles.findIndex((item) => item.profileId === entry.profileId);
    const byAliasIndex = entry.alias
        ? profiles.findIndex((item) => item.alias && item.alias === entry.alias)
        : -1;
    const targetIndex = byProfileIdIndex >= 0 ? byProfileIdIndex : byAliasIndex;
    if (targetIndex >= 0) {
        profiles[targetIndex] = entry;
    }
    else {
        profiles.push(entry);
    }
    return { profiles };
}
export function listMorphProfileRegistryEntries(registry) {
    return Array.isArray(registry?.profiles) ? [...registry.profiles] : [];
}
export function removeProfileRegistryEntry(registry, { profileId, profileAlias } = {}) {
    const profiles = Array.isArray(registry?.profiles) ? [...registry.profiles] : [];
    const nextProfiles = profiles.filter((entry) => {
        if (profileId && entry.profileId === sanitizeProfileText(profileId))
            return false;
        if (profileAlias && entry.alias === sanitizeProfileText(profileAlias))
            return false;
        return true;
    });
    return {
        profiles: nextProfiles,
        removedCount: profiles.length - nextProfiles.length,
    };
}
export function findProfileRegistryEntry(registry, { profileId, profileAlias } = {}) {
    const profiles = Array.isArray(registry?.profiles) ? registry.profiles : [];
    if (typeof profileId === "string" && profileId.trim()) {
        return profiles.find((entry) => entry.profileId === profileId.trim()) || null;
    }
    if (typeof profileAlias === "string" && profileAlias.trim()) {
        return profiles.find((entry) => entry.alias === profileAlias.trim()) || null;
    }
    return null;
}
export function resolveProfileApiKey(config, entry) {
    const fingerprint = entry?.createdWithApiKeyFingerprint;
    if (!fingerprint) {
        return { ok: false, reason: "profile registry entry is missing createdWithApiKeyFingerprint" };
    }
    const apiKeys = Array.isArray(config?.apiKeys) ? config.apiKeys : [];
    const matchedApiKey = apiKeys.find((apiKey) => fingerprintApiKey(apiKey) === fingerprint) || null;
    if (!matchedApiKey) {
        return {
            ok: false,
            reason: `no active Morph API key matches fingerprint ${fingerprint}`,
            fingerprint,
        };
    }
    return { ok: true, apiKey: matchedApiKey, fingerprint };
}
export function resolveProfileExecution(config, params = {}) {
    const wantsProfile = Boolean((typeof params.profileId === "string" && params.profileId.trim()) ||
        (typeof params.profileAlias === "string" && params.profileAlias.trim()));
    if (!wantsProfile) {
        return { ok: true, profile: null, selectedApiKey: null };
    }
    const registry = loadMorphProfileRegistry(config?.profileRegistryPath);
    const entry = findProfileRegistryEntry(registry, params);
    if (!entry) {
        return {
            ok: false,
            reason: params.profileId
                ? `profileId ${params.profileId} was not found in ${config?.profileRegistryPath}`
                : `profileAlias ${params.profileAlias} was not found in ${config?.profileRegistryPath}`,
        };
    }
    const resolved = resolveProfileApiKey(config, entry);
    if (!resolved.ok) {
        return {
            ok: false,
            reason: `profile ${entry.alias || entry.profileId} cannot be used: ${resolved.reason}`,
            profile: entry,
        };
    }
    return {
        ok: true,
        profile: entry,
        selectedApiKey: resolved.apiKey,
        apiKeyFingerprint: resolved.fingerprint,
    };
}
export async function listRemoteMorphRepos(morphClient) {
    const repos = await morphClient.browser.profiles.listRepos();
    return Array.isArray(repos) ? repos : [];
}
export async function listRemoteMorphProfiles(morphClient, repoId) {
    const profiles = await morphClient.browser.profiles.listProfiles(repoId);
    return Array.isArray(profiles) ? profiles : [];
}
export async function createRemoteMorphProfile(morphClient, input) {
    const setup = await morphClient.browser.profiles.createProfile(input);
    return setup;
}
export async function updateRemoteMorphProfile(morphClient, profileId) {
    const editSession = await morphClient.browser.profiles.updateProfile(profileId);
    return editSession;
}
export async function deleteRemoteMorphProfile(morphClient, profileId) {
    return await morphClient.browser.profiles.deleteProfile(profileId);
}
export function buildRegistryEntryFromRemoteProfile({ profile, alias, hostPattern, repoFullName, repoId, preferredModel, notes, createdWithApiKeyFingerprint, }) {
    return normalizeProfileEntry({
        profileId: profile?.id,
        name: profile?.name,
        alias,
        hostPattern,
        repoFullName,
        repoId,
        preferredModel,
        notes,
        createdWithApiKeyFingerprint,
    });
}
export function mergeRemoteProfilesIntoRegistry(registry, profiles, defaults = {}) {
    let nextRegistry = { profiles: Array.isArray(registry?.profiles) ? [...registry.profiles] : [] };
    for (const profile of Array.isArray(profiles) ? profiles : []) {
        const existing = findProfileRegistryEntry(nextRegistry, { profileId: profile?.id });
        const entry = buildRegistryEntryFromRemoteProfile({
            profile,
            alias: existing?.alias || null,
            hostPattern: existing?.hostPattern || defaults.hostPattern,
            repoFullName: existing?.repoFullName || defaults.repoFullName,
            repoId: existing?.repoId || defaults.repoId,
            preferredModel: existing?.preferredModel || defaults.preferredModel,
            notes: existing?.notes || defaults.notes,
            createdWithApiKeyFingerprint: existing?.createdWithApiKeyFingerprint || defaults.createdWithApiKeyFingerprint,
        });
        nextRegistry = upsertProfileRegistryEntry(nextRegistry, entry);
    }
    return nextRegistry;
}
export { getDefaultProfileRegistryPath };
