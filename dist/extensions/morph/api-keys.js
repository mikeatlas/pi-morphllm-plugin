import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fingerprintApiKey } from "./profiles.js";
export const DEFAULT_INVALID_API_KEY_COOLDOWN_MS = Infinity;
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_GLOBAL_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_API_KEY_STATE_PATH = path.resolve(os.homedir(), ".pi/morph/morph-api-keys.json");
export const DEFAULT_INVALID_API_KEY_FILE = path.resolve(os.homedir(), ".pi/morph/morph-invalid.env");
export const DEFAULT_RATE_LIMITED_API_KEY_FILE = path.resolve(os.homedir(), ".pi/morph/morph-rate-limited.env");
function nowMs() {
    return Date.now();
}
function normalizeState(raw) {
    return raw && typeof raw === "object" && raw.keys && typeof raw.keys === "object"
        ? raw
        : { version: 1, keys: {}, globalRateLimit: null };
}
function normalizeGlobalRateLimitState(raw) {
    return raw && typeof raw === "object"
        ? raw
        : { version: 1, keys: {}, globalRateLimit: null };
}
export function isAuthError(error) {
    const message = error instanceof Error ? error.message : String(error || "");
    const status = error?.status || error?.statusCode || error?.response?.status;
    const normalized = message.toLowerCase();
    if (status === 401 || status === 403)
        return true;
    if (normalized.includes("unauthorized") || normalized.includes("forbidden") || normalized.includes("invalid api key"))
        return true;
    // Only treat generic authentication wording as auth-related when it is paired
    // with explicit credential/key/token failure language, to avoid permanently
    // invalidating healthy keys during upstream auth-service outages.
    if (normalized.includes("authentication")) {
        return normalized.includes("failed")
            || normalized.includes("failure")
            || normalized.includes("invalid")
            || normalized.includes("missing")
            || normalized.includes("required")
            || normalized.includes("credential")
            || normalized.includes("credentials")
            || normalized.includes("api key")
            || normalized.includes("token");
    }
    return normalized.includes("401") || normalized.includes("403");
}
export function isRateLimitError(error) {
    const message = error instanceof Error ? error.message : String(error || "");
    const status = error?.status || error?.statusCode || error?.response?.status;
    const normalized = message.toLowerCase();
    return status === 429 || normalized.includes("429") || normalized.includes("rate limit") || normalized.includes("ratelimit") || normalized.includes("too many requests") || normalized.includes("quota exceeded");
}
function parseRetryAfterMs(error) {
    const headers = error?.response?.headers || error?.headers || {};
    const retryAfter = headers?.["retry-after"] || headers?.["Retry-After"] || headers?.get?.("retry-after");
    if (!retryAfter)
        return null;
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds))
        return Math.max(0, seconds * 1000);
    const dateMs = Date.parse(String(retryAfter));
    return Number.isFinite(dateMs) ? Math.max(0, dateMs - nowMs()) : null;
}
function apiKeyFromLine(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#"))
        return null;
    const withoutComment = trimmed.split("#")[0].trim();
    if (!withoutComment)
        return null;
    const parts = withoutComment.split("|");
    if (parts.length >= 3)
        return parts[2].trim() || null;
    if (parts.length === 2)
        return parts[1].trim() || null;
    return withoutComment;
}
function readApiKeyLines(filePath) {
    if (!filePath || !existsSync(filePath))
        return [];
    return readFileSync(filePath, "utf8").split(/\r?\n/);
}
function removeApiKeyLineFromFile(apiKey, apiKeyFilePath) {
    if (!apiKey || !apiKeyFilePath || !existsSync(apiKeyFilePath))
        return null;
    const lines = readApiKeyLines(apiKeyFilePath);
    let removedLine = null;
    const kept = lines.filter((line, index) => {
        if (index === lines.length - 1 && line === "")
            return true;
        if (apiKeyFromLine(line) !== apiKey)
            return true;
        removedLine = line;
        return false;
    });
    if (!removedLine)
        return null;
    writeFileSync(apiKeyFilePath, `${kept.join("\n").replace(/\n*$/, "")}\n`, "utf8");
    return removedLine;
}
function appendApiKeyToArchive(apiKey, targetFile, removedLine = null, tag = "archived", reason = null) {
    if (!apiKey || !targetFile)
        return false;
    const existing = existsSync(targetFile) ? readFileSync(targetFile, "utf8") : "";
    if (existing.split(/\r?\n/).some((line) => apiKeyFromLine(line) === apiKey))
        return false;
    mkdirSync(path.dirname(targetFile), { recursive: true });
    const timestamp = new Date(nowMs()).toISOString();
    const source = removedLine && removedLine !== apiKey ? removedLine : apiKey;
    const suffix = reason
        ? ` # ${tag} ${timestamp} ${String(reason).replace(/\s+/g, " ")}`
        : ` # ${tag} ${timestamp}`;
    writeFileSync(targetFile, `${existing.replace(/\n*$/, "")}${existing.trim() ? "\n" : ""}${source}${suffix}\n`, "utf8");
    return true;
}
export function moveApiKeyToInvalidFile(apiKey, apiKeyFilePath, invalidApiKeyFilePath = DEFAULT_INVALID_API_KEY_FILE, reason = null) {
    const removedLine = removeApiKeyLineFromFile(apiKey, apiKeyFilePath);
    const appended = appendApiKeyToArchive(apiKey, invalidApiKeyFilePath, removedLine, "invalid", reason);
    return { removedFromKeyFile: Boolean(removedLine), movedToInvalidFile: appended, invalidApiKeyFile: invalidApiKeyFilePath };
}
export function moveApiKeyToRateLimitedFile(apiKey, apiKeyFilePath, rateLimitedApiKeyFilePath = DEFAULT_RATE_LIMITED_API_KEY_FILE, reason = null) {
    const removedLine = removeApiKeyLineFromFile(apiKey, apiKeyFilePath);
    const appended = appendApiKeyToArchive(apiKey, rateLimitedApiKeyFilePath, removedLine, "rate_limited", reason);
    return { removedFromKeyFile: Boolean(removedLine), movedToRateLimitedFile: appended, rateLimitedApiKeyFile: rateLimitedApiKeyFilePath };
}
export function restoreApiKeyFromRateLimitedFile(apiKey, apiKeyFilePath, rateLimitedApiKeyFilePath = DEFAULT_RATE_LIMITED_API_KEY_FILE) {
    if (!apiKey || !apiKeyFilePath || !rateLimitedApiKeyFilePath || !existsSync(rateLimitedApiKeyFilePath)) {
        return { removedFromRateLimitedFile: false, restoredToKeyFile: false, restoredLine: null };
    }
    const removedLine = removeApiKeyLineFromFile(apiKey, rateLimitedApiKeyFilePath);
    if (!removedLine) {
        return { removedFromRateLimitedFile: false, restoredToKeyFile: false, restoredLine: null };
    }
    const restoredLine = removedLine.split("#")[0].trim() || apiKey;
    const activeLines = readApiKeyLines(apiKeyFilePath);
    const alreadyActive = activeLines.some((line) => apiKeyFromLine(line) === apiKey);
    if (!alreadyActive) {
        mkdirSync(path.dirname(apiKeyFilePath), { recursive: true });
        const existing = existsSync(apiKeyFilePath) ? readFileSync(apiKeyFilePath, "utf8") : "";
        writeFileSync(apiKeyFilePath, `${existing.replace(/\n*$/, "")}${existing.trim() ? "\n" : ""}${restoredLine}\n`, "utf8");
    }
    return {
        removedFromRateLimitedFile: true,
        restoredToKeyFile: !alreadyActive,
        restoredLine,
    };
}
export function readApiKeyState(statePath = DEFAULT_API_KEY_STATE_PATH) {
    try {
        if (!existsSync(statePath))
            return { version: 1, keys: {} };
        return normalizeState(JSON.parse(readFileSync(statePath, "utf8")));
    }
    catch {
        return { version: 1, keys: {} };
    }
}
export function writeApiKeyState(state, statePath = DEFAULT_API_KEY_STATE_PATH) {
    mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify(normalizeState(state), null, 2)}\n`, "utf8");
}
export function markApiKeyInvalid(apiKey, reason, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    // Invalid keys are permanently blocked — no cooldown expiry
    const archived = moveApiKeyToInvalidFile(apiKey, options.apiKeyFile, options.invalidApiKeyFile, reason);
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "invalid",
        reason: String(reason || "authentication error"),
        lastFailedAt: new Date(nowMs()).toISOString(),
        blockedUntil: null,
        blockedUntilIso: "permanent",
        permanent: true,
        ...archived,
    };
    writeApiKeyState(state, statePath);
    return state.keys[fingerprint];
}
export function markApiKeyRateLimited(apiKey, error, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const cooldownMs = parseRetryAfterMs(error) ?? (Number.isFinite(options.cooldownMs) ? options.cooldownMs : DEFAULT_RATE_LIMIT_COOLDOWN_MS);
    const blockedUntil = nowMs() + cooldownMs;
    const reason = error instanceof Error ? error.message : String(error || "rate limit");
    const archived = moveApiKeyToRateLimitedFile(apiKey, options.apiKeyFile, options.rateLimitedApiKeyFile, reason);
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "rate_limited",
        reason,
        lastRateLimitedAt: new Date(nowMs()).toISOString(),
        blockedUntil,
        blockedUntilIso: new Date(blockedUntil).toISOString(),
        ...archived,
    };
    writeApiKeyState(state, statePath);
    return state.keys[fingerprint];
}
export function clearApiKeyInvalid(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    const restored = restoreApiKeyFromRateLimitedFile(apiKey, options.apiKeyFile, options.rateLimitedApiKeyFile);
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "ok",
        lastOkAt: new Date(nowMs()).toISOString(),
        blockedUntil: 0,
        blockedUntilIso: null,
        reason: null,
        permanent: false,
        ...restored,
    };
    writeApiKeyState(state, statePath);
    return state.keys[fingerprint];
}
export function isApiKeyBlocked(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return false;
    const entry = readApiKeyState(options.statePath || DEFAULT_API_KEY_STATE_PATH).keys[fingerprint];
    if (!entry)
        return false;
    // Backward compatibility: any invalid key remains blocked permanently,
    // including legacy state entries created before the permanent flag existed.
    if (entry.status === "invalid") {
        return true;
    }
    return entry.status === "rate_limited" && Number(entry.blockedUntil || 0) > nowMs();
}
export function getApiKeyBlockEntry(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    return readApiKeyState(options.statePath || DEFAULT_API_KEY_STATE_PATH).keys[fingerprint] || null;
}
export function loadApiKeysFromArchive(filePath) {
    return readApiKeyLines(filePath).map(apiKeyFromLine).filter(Boolean);
}
export function summarizeApiKeys(apiKeys, options = {}) {
    return (apiKeys || []).map((apiKey) => {
        const fingerprint = fingerprintApiKey(apiKey) || "unknown";
        const entry = getApiKeyBlockEntry(apiKey, options);
        const blocked = isApiKeyBlocked(apiKey, options);
        return { apiKey, fingerprint, blocked, entry };
    });
}
export function summarizeApiKeyPool(config, options = {}) {
    const statePath = options.statePath || config?.apiKeyStatePath || DEFAULT_API_KEY_STATE_PATH;
    const activeKeys = Array.isArray(config?.apiKeys) ? config.apiKeys : [];
    const knownKeys = Array.isArray(config?.allKnownApiKeys) && config.allKnownApiKeys.length
        ? config.allKnownApiKeys
        : activeKeys;
    const summarized = summarizeApiKeys(knownKeys, { statePath });
    const archivedRateLimitedKeys = loadApiKeysFromArchive(config?.rateLimitedApiKeyFile || DEFAULT_RATE_LIMITED_API_KEY_FILE);
    const archivedInvalidKeys = loadApiKeysFromArchive(config?.invalidApiKeyFile || DEFAULT_INVALID_API_KEY_FILE);
    const archivedRateLimitedSet = new Set(archivedRateLimitedKeys);
    const knownSet = new Set(knownKeys);
    const blockedInvalid = summarized.filter((item) => item.entry?.status === "invalid" && item.blocked).length;
    const blockedRateLimited = summarized.filter((item) => item.entry?.status === "rate_limited" && item.blocked).length;
    const activeCount = activeKeys.filter((apiKey) => !isApiKeyBlocked(apiKey, { statePath })).length;
    const archivedInvalidCount = archivedInvalidKeys.filter((apiKey) => !knownSet.has(apiKey) && !archivedRateLimitedSet.has(apiKey)).length;
    const archivedRateLimitedCount = archivedRateLimitedKeys.length;
    const globalCooldownMs = getGlobalRateLimitCooldownMs({ statePath });
    return {
        knownCount: knownKeys.length,
        activeCount,
        blockedInvalid,
        blockedRateLimited,
        archivedInvalidCount,
        archivedRateLimitedCount,
        globalCooldownMs,
        globallyRateLimited: globalCooldownMs > 0,
    };
}
// Global rate limit handling (for account/IP-level limits)
export function readGlobalRateLimitState(statePath = DEFAULT_API_KEY_STATE_PATH) {
    try {
        if (!existsSync(statePath))
            return { version: 1, keys: {}, globalRateLimit: null };
        return normalizeGlobalRateLimitState(JSON.parse(readFileSync(statePath, "utf8")));
    }
    catch {
        return { version: 1, keys: {}, globalRateLimit: null };
    }
}
export function isGloballyRateLimited(options = {}) {
    const state = readGlobalRateLimitState(options.statePath || DEFAULT_API_KEY_STATE_PATH);
    const global = state.globalRateLimit;
    if (!global)
        return false;
    return Number(global.blockedUntil || 0) > nowMs();
}
export function getGlobalRateLimitCooldownMs(options = {}) {
    const state = readGlobalRateLimitState(options.statePath || DEFAULT_API_KEY_STATE_PATH);
    const global = state.globalRateLimit;
    if (!global || !global.blockedUntil)
        return 0;
    const remaining = global.blockedUntil - nowMs();
    return remaining > 0 ? remaining : 0;
}
export function markGlobalRateLimited(error, options = {}) {
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    // Parse Retry-After from error headers
    const headers = error?.response?.headers || error?.headers || {};
    let retryAfter = headers?.["retry-after"] || headers?.["Retry-After"] || headers?.get?.("retry-after");
    let cooldownMs;
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) {
            cooldownMs = Math.max(0, seconds * 1000);
        }
        else {
            const dateMs = Date.parse(String(retryAfter));
            cooldownMs = Number.isFinite(dateMs) ? Math.max(0, dateMs - nowMs()) : null;
        }
    }
    // Fallback to config or default
    if (cooldownMs === null || cooldownMs === undefined) {
        cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : DEFAULT_GLOBAL_RATE_LIMIT_COOLDOWN_MS;
    }
    const blockedUntil = nowMs() + cooldownMs;
    const state = readGlobalRateLimitState(statePath);
    state.globalRateLimit = {
        status: "rate_limited",
        reason: error instanceof Error ? error.message : String(error || "rate limit"),
        lastRateLimitedAt: new Date(nowMs()).toISOString(),
        blockedUntil,
        blockedUntilIso: new Date(blockedUntil).toISOString(),
    };
    writeApiKeyState(state, statePath);
    return state.globalRateLimit;
}
export function clearGlobalRateLimit(options = {}) {
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const state = readGlobalRateLimitState(statePath);
    if (!state.globalRateLimit)
        return null;
    state.globalRateLimit = {
        status: "ok",
        lastOkAt: new Date(nowMs()).toISOString(),
        blockedUntil: 0,
        blockedUntilIso: null,
    };
    writeApiKeyState(state, statePath);
    return state.globalRateLimit;
}
export async function waitForGlobalRateLimit(options = {}) {
    const cooldownMs = getGlobalRateLimitCooldownMs(options);
    if (cooldownMs <= 0)
        return 0;
    if (options.dryRun) {
        return cooldownMs;
    }
    if (options.signal?.aborted) {
        throw new Error("Aborted while waiting for global rate limit");
    }
    await new Promise((resolve) => setTimeout(resolve, cooldownMs));
    return cooldownMs;
}
/**
 * Purge invalid API keys from the active key file.
 * Reads the state file and removes any key marked as permanently invalid
 * that still exists in the active morph.env file.
 * Returns a summary of purged keys.
 */
export function purgeInvalidKeysFromFile(options = {}) {
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const apiKeyFile = options.apiKeyFile;
    const invalidApiKeyFile = options.invalidApiKeyFile || DEFAULT_INVALID_API_KEY_FILE;
    if (!apiKeyFile || !existsSync(apiKeyFile)) {
        return { purged: [], skipped: true, reason: "no active key file" };
    }
    const state = readApiKeyState(statePath);
    const lines = readApiKeyLines(apiKeyFile);
    const purged = [];
    // Collect all invalid keys first, then remove them in a single pass
    const keysToPurge = [];
    for (const line of lines) {
        const apiKey = apiKeyFromLine(line);
        if (!apiKey)
            continue;
        const fingerprint = fingerprintApiKey(apiKey);
        if (!fingerprint)
            continue;
        const entry = state.keys[fingerprint];
        if (!entry)
            continue;
        // Only purge keys that are permanently invalid
        const isPermanentlyInvalid = entry.status === "invalid" &&
            (entry.permanent === true || !Number.isFinite(entry.blockedUntil) || entry.blockedUntil === null);
        if (isPermanentlyInvalid) {
            keysToPurge.push({ apiKey, fingerprint, reason: entry.reason });
        }
    }
    // Remove collected keys one by one (each call rewrites the file)
    for (const item of keysToPurge) {
        const removedLine = removeApiKeyLineFromFile(item.apiKey, apiKeyFile);
        if (removedLine) {
            appendApiKeyToArchive(item.apiKey, invalidApiKeyFile, removedLine, "invalid", item.reason || "purged at startup");
            purged.push(item);
        }
    }
    return { purged, skipped: false, reason: null };
}
/**
 * Cross-check active keys against state file and remove any that are
 * marked invalid. Called during config load to ensure morph.env stays clean.
 * This is a lighter version of purgeInvalidKeysFromFile that only checks
 * without archiving (for use in hot paths like config reload).
 */
export function getInvalidKeysStillInFile(options = {}) {
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const apiKeyFile = options.apiKeyFile;
    if (!apiKeyFile || !existsSync(apiKeyFile))
        return [];
    const state = readApiKeyState(statePath);
    const lines = readApiKeyLines(apiKeyFile);
    const invalidKeys = [];
    for (const line of lines) {
        const apiKey = apiKeyFromLine(line);
        if (!apiKey)
            continue;
        const fingerprint = fingerprintApiKey(apiKey);
        if (!fingerprint)
            continue;
        const entry = state.keys[fingerprint];
        if (!entry)
            continue;
        const isPermanentlyInvalid = entry.status === "invalid" &&
            (entry.permanent === true || !Number.isFinite(entry.blockedUntil) || entry.blockedUntil === null);
        if (isPermanentlyInvalid) {
            invalidKeys.push({ apiKey, fingerprint, reason: entry.reason });
        }
    }
    return invalidKeys;
}
