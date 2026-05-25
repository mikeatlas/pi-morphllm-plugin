import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProxyAgent } from "undici";
export const DEFAULT_PROXY_STATE_PATH = path.resolve(os.homedir(), ".pi/morph/morph-proxies.json");
export const DEFAULT_PROXY_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
function nowMs() {
    return Date.now();
}
function normalizeProxyState(raw) {
    return raw && typeof raw === "object" && raw.proxies && typeof raw.proxies === "object"
        ? raw
        : { version: 1, proxies: {} };
}
function proxyStateKey(proxyUrl) {
    return normalizeProxyUrl(proxyUrl) || null;
}
export function normalizeProxyUrl(value) {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.startsWith("#"))
        return null;
    try {
        const url = new URL(trimmed);
        if (!["http:", "https:"].includes(url.protocol))
            return null;
        return url.toString();
    }
    catch {
        return null;
    }
}
export function loadProxyUrlsFromFile(proxyFilePath) {
    if (!proxyFilePath || !existsSync(proxyFilePath))
        return [];
    return readFileSync(proxyFilePath, "utf8")
        .split(/\r?\n/)
        .map(normalizeProxyUrl)
        .filter(Boolean);
}
export function getMaskedProxyUrl(proxyUrl) {
    const normalized = normalizeProxyUrl(proxyUrl);
    if (!normalized)
        return null;
    try {
        const url = new URL(normalized);
        if (url.username)
            url.username = "***";
        if (url.password)
            url.password = "***";
        return url.toString();
    }
    catch {
        return null;
    }
}
export function readProxyState(statePath = DEFAULT_PROXY_STATE_PATH) {
    try {
        if (!existsSync(statePath))
            return { version: 1, proxies: {} };
        return normalizeProxyState(JSON.parse(readFileSync(statePath, "utf8")));
    }
    catch {
        return { version: 1, proxies: {} };
    }
}
export function writeProxyState(state, statePath = DEFAULT_PROXY_STATE_PATH) {
    mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify(normalizeProxyState(state), null, 2)}\n`, "utf8");
}
export function isProxyError(error) {
    const message = error instanceof Error ? error.message : String(error || "");
    const code = error?.code || error?.cause?.code || error?.error?.code;
    const status = error?.status || error?.statusCode || error?.response?.status;
    const normalized = message.toLowerCase();
    return status === 407 || ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(String(code || "")) || normalized.includes("proxy") || normalized.includes("socket hang up") || normalized.includes("connect timeout") || normalized.includes("connection refused") || normalized.includes("tunneling socket") || normalized.includes("unexpected token") && normalized.includes("not valid json") || normalized.includes("407");
}
export function markProxyFailed(proxyUrl, error, options = {}) {
    const key = proxyStateKey(proxyUrl);
    if (!key)
        return null;
    const statePath = options.statePath || DEFAULT_PROXY_STATE_PATH;
    const cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : DEFAULT_PROXY_FAILURE_COOLDOWN_MS;
    const blockedUntil = nowMs() + cooldownMs;
    const state = readProxyState(statePath);
    state.proxies[key] = {
        ...(state.proxies[key] || {}),
        status: "failed",
        reason: error instanceof Error ? error.message : String(error || "proxy failure"),
        lastFailedAt: new Date(nowMs()).toISOString(),
        blockedUntil,
        blockedUntilIso: new Date(blockedUntil).toISOString(),
    };
    writeProxyState(state, statePath);
    return state.proxies[key];
}
export function clearProxyFailure(proxyUrl, options = {}) {
    const key = proxyStateKey(proxyUrl);
    if (!key)
        return null;
    const statePath = options.statePath || DEFAULT_PROXY_STATE_PATH;
    const state = readProxyState(statePath);
    state.proxies[key] = {
        ...(state.proxies[key] || {}),
        status: "ok",
        lastOkAt: new Date(nowMs()).toISOString(),
        blockedUntil: 0,
        blockedUntilIso: null,
        reason: null,
    };
    writeProxyState(state, statePath);
    return state.proxies[key];
}
export function isProxyBlocked(proxyUrl, options = {}) {
    const key = proxyStateKey(proxyUrl);
    if (!key)
        return false;
    const entry = readProxyState(options.statePath || DEFAULT_PROXY_STATE_PATH).proxies[key];
    return entry?.status === "failed" && Number(entry.blockedUntil || 0) > nowMs();
}
export function createProxyDispatcher(proxyUrl) {
    const normalized = normalizeProxyUrl(proxyUrl);
    return normalized ? new ProxyAgent(normalized) : null;
}
export function createProxiedFetch(proxyUrl, baseFetch = globalThis.fetch) {
    const dispatcher = createProxyDispatcher(proxyUrl);
    if (!dispatcher)
        return baseFetch;
    return (input, init = {}) => baseFetch(input, { ...init, dispatcher });
}
export async function withProxyEnvironment(proxyUrl, callback) {
    const normalized = normalizeProxyUrl(proxyUrl);
    if (!normalized)
        return callback();
    const previousFetch = globalThis.fetch;
    const previousHttpProxy = process.env.HTTP_PROXY;
    const previousHttpsProxy = process.env.HTTPS_PROXY;
    const previousAllProxy = process.env.ALL_PROXY;
    globalThis.fetch = createProxiedFetch(normalized, previousFetch);
    process.env.HTTP_PROXY = normalized;
    process.env.HTTPS_PROXY = normalized;
    process.env.ALL_PROXY = normalized;
    try {
        return await callback();
    }
    finally {
        globalThis.fetch = previousFetch;
        restoreEnv("HTTP_PROXY", previousHttpProxy);
        restoreEnv("HTTPS_PROXY", previousHttpsProxy);
        restoreEnv("ALL_PROXY", previousAllProxy);
    }
}
function restoreEnv(name, value) {
    if (value === undefined)
        delete process.env[name];
    else
        process.env[name] = value;
}
