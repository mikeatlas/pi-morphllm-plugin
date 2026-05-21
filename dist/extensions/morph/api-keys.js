import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fingerprintApiKey } from "./profiles.js";
export const DEFAULT_INVALID_API_KEY_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_API_KEY_STATE_PATH = path.resolve(os.homedir(), ".pi/agent/morph-api-keys.json");
export const DEFAULT_INVALID_API_KEY_FILE = path.resolve(os.homedir(), ".pi/agent/morph-invalid.env");
function nowMs() {
    return Date.now();
}
function normalizeState(raw) {
    return raw && typeof raw === "object" && raw.keys && typeof raw.keys === "object"
        ? raw
        : { version: 1, keys: {} };
}
export function isAuthError(error) {
    const message = error instanceof Error ? error.message : String(error || "");
    const status = error?.status || error?.statusCode || error?.response?.status;
    const normalized = message.toLowerCase();
    return status === 401 || status === 403 || normalized.includes("401") || normalized.includes("403") || normalized.includes("unauthorized") || normalized.includes("forbidden") || normalized.includes("invalid api key") || normalized.includes("authentication");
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
    const parts = trimmed.split("|");
    return parts.length >= 3 ? parts[2].trim() || null : trimmed;
}
function removeApiKeyLineFromFile(apiKey, apiKeyFilePath) {
    if (!apiKey || !apiKeyFilePath || !existsSync(apiKeyFilePath))
        return null;
    const raw = readFileSync(apiKeyFilePath, "utf8");
    const lines = raw.split(/\r?\n/);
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
function appendInvalidApiKey(apiKey, invalidApiKeyFile, removedLine = null, reason = null) {
    if (!apiKey || !invalidApiKeyFile)
        return false;
    const existing = existsSync(invalidApiKeyFile) ? readFileSync(invalidApiKeyFile, "utf8") : "";
    if (existing.split(/\r?\n/).some((line) => apiKeyFromLine(line) === apiKey))
        return false;
    mkdirSync(path.dirname(invalidApiKeyFile), { recursive: true });
    const timestamp = new Date(nowMs()).toISOString();
    const source = removedLine && removedLine !== apiKey ? removedLine : apiKey;
    const suffix = reason ? ` # invalid ${timestamp} ${String(reason).replace(/\s+/g, " ")}` : ` # invalid ${timestamp}`;
    writeFileSync(invalidApiKeyFile, `${existing.replace(/\n*$/, "")}${existing.trim() ? "\n" : ""}${source}${suffix}\n`, "utf8");
    return true;
}
export function moveApiKeyToInvalidFile(apiKey, apiKeyFilePath, invalidApiKeyFilePath = DEFAULT_INVALID_API_KEY_FILE, reason = null) {
    const removedLine = removeApiKeyLineFromFile(apiKey, apiKeyFilePath);
    const appended = appendInvalidApiKey(apiKey, invalidApiKeyFilePath, removedLine, reason);
    return { removedFromKeyFile: Boolean(removedLine), movedToInvalidFile: appended, invalidApiKeyFile: invalidApiKeyFilePath };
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
    const cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : DEFAULT_INVALID_API_KEY_COOLDOWN_MS;
    const blockedUntil = nowMs() + cooldownMs;
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "invalid",
        reason: String(reason || "authentication error"),
        lastFailedAt: new Date(nowMs()).toISOString(),
        blockedUntil,
        blockedUntilIso: new Date(blockedUntil).toISOString(),
        ...moveApiKeyToInvalidFile(apiKey, options.apiKeyFile, options.invalidApiKeyFile, reason),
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
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "rate_limited",
        reason: error instanceof Error ? error.message : String(error || "rate limit"),
        lastRateLimitedAt: new Date(nowMs()).toISOString(),
        blockedUntil,
        blockedUntilIso: new Date(blockedUntil).toISOString(),
    };
    writeApiKeyState(state, statePath);
    return state.keys[fingerprint];
}
export function clearApiKeyInvalid(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    const statePath = options.statePath || DEFAULT_API_KEY_STATE_PATH;
    const state = readApiKeyState(statePath);
    state.keys[fingerprint] = {
        ...(state.keys[fingerprint] || {}),
        status: "ok",
        lastOkAt: new Date(nowMs()).toISOString(),
        blockedUntil: 0,
        blockedUntilIso: null,
        reason: null,
    };
    writeApiKeyState(state, statePath);
    return state.keys[fingerprint];
}
export function isApiKeyBlocked(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return false;
    const entry = readApiKeyState(options.statePath || DEFAULT_API_KEY_STATE_PATH).keys[fingerprint];
    return ["invalid", "rate_limited"].includes(entry?.status) && Number(entry.blockedUntil || 0) > nowMs();
}
export function getApiKeyBlockEntry(apiKey, options = {}) {
    const fingerprint = fingerprintApiKey(apiKey);
    if (!fingerprint)
        return null;
    return readApiKeyState(options.statePath || DEFAULT_API_KEY_STATE_PATH).keys[fingerprint] || null;
}
export function summarizeApiKeys(apiKeys, options = {}) {
    return (apiKeys || []).map((apiKey) => {
        const fingerprint = fingerprintApiKey(apiKey) || "unknown";
        const entry = getApiKeyBlockEntry(apiKey, options);
        const blocked = ["invalid", "rate_limited"].includes(entry?.status) && Number(entry.blockedUntil || 0) > nowMs();
        return { apiKey, fingerprint, blocked, entry };
    });
}
