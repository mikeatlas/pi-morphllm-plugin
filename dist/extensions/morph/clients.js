import { isApiKeyBlocked } from "./api-keys.js";
import { createProxiedFetch, isProxyBlocked, normalizeProxyUrl } from "./proxy.js";
export function createApiKeySelector(config) {
    const apiKeys = config.apiKeys || [];
    let roundRobinIndex = 0;
    return () => selectApiKey(config, apiKeys, roundRobinIndex++);
}
export function createProxySelector(config) {
    const proxyUrls = config.proxyEnabled ? config.proxyUrls || [] : [];
    let roundRobinIndex = 0;
    return () => selectProxyUrl(config, proxyUrls, roundRobinIndex++);
}
function selectableApiKeys(config, apiKeys) {
    const active = apiKeys.filter((apiKey) => !isApiKeyBlocked(apiKey, { statePath: config.apiKeyStatePath }));
    return active.length ? active : [];
}
function selectApiKey(config, apiKeys, index) {
    const activeApiKeys = selectableApiKeys(config, apiKeys);
    if (activeApiKeys.length === 0)
        return null;
    if (activeApiKeys.length === 1)
        return activeApiKeys[0];
    if (config.apiKeyStrategy === "random")
        return activeApiKeys[Math.floor(Math.random() * activeApiKeys.length)];
    return activeApiKeys[index % activeApiKeys.length];
}
function selectProxyUrl(config, proxyUrls, index) {
    const normalizedProxyUrls = proxyUrls
        .map(normalizeProxyUrl)
        .filter(Boolean)
        .filter((proxyUrl) => !isProxyBlocked(proxyUrl, { statePath: config.proxyStatePath }));
    if (normalizedProxyUrls.length === 0)
        return null;
    if (normalizedProxyUrls.length === 1)
        return normalizedProxyUrls[0];
    if (config.proxyStrategy === "random")
        return normalizedProxyUrls[Math.floor(Math.random() * normalizedProxyUrls.length)];
    return normalizedProxyUrls[index % normalizedProxyUrls.length];
}
export function createRotatingMorphClient(ClientClass, buildOptions, selectApiKey, selectProxyUrl = () => null) {
    return new Proxy({}, { get: (_target, prop) => getClientProperty(ClientClass, buildOptions, selectApiKey, selectProxyUrl, prop) });
}
function getClientProperty(ClientClass, buildOptions, selectApiKey, selectProxyUrl, prop) {
    if (prop === "withSelectedApiKey")
        return (preferredApiKey = null) => createClientSelection(ClientClass, buildOptions, selectApiKey, selectProxyUrl, preferredApiKey);
    const selected = createClientSelection(ClientClass, buildOptions, selectApiKey, selectProxyUrl);
    if (!selected)
        return undefined;
    const value = selected.client[prop];
    return typeof value === "function" ? value.bind(selected.client) : value;
}
function createClientSelection(ClientClass, buildOptions, selectApiKey, selectProxyUrl, preferredApiKey = null) {
    const apiKey = preferredApiKey || selectApiKey();
    if (!apiKey)
        return null;
    const proxyUrl = selectProxyUrl();
    return { apiKey, proxyUrl, client: new ClientClass(buildOptions(apiKey, proxyUrl)) };
}
export async function createClients(config) {
    if (!config.apiKeys?.length)
        return unavailableClients();
    try {
        const { CompactClient, MorphClient, WarpGrepClient } = await loadClientClasses();
        const selectApiKey = createApiKeySelector(config);
        const selectProxyUrl = createProxySelector(config);
        return buildClients(config, { CompactClient, MorphClient, WarpGrepClient }, selectApiKey, selectProxyUrl);
    }
    catch (error) {
        return unavailableClients(error instanceof Error ? error.message : String(error));
    }
}
async function loadClientClasses() {
    return globalThis.__PI_MORPH_TEST_CLIENTS__ || await import("@morphllm/morphsdk");
}
function buildClients(config, classes, selectApiKey, selectProxyUrl) {
    return {
        morph: createRotatingMorphClient(classes.MorphClient, (apiKey, proxyUrl) => addProxyFetch({ apiKey, timeout: config.timeoutMs }, proxyUrl), selectApiKey, selectProxyUrl),
        warpGrep: createRotatingMorphClient(classes.WarpGrepClient, (apiKey, proxyUrl) => addProxyFetch({ morphApiKey: apiKey, morphApiUrl: config.baseUrl, timeout: config.warpGrepTimeoutMs }, proxyUrl), selectApiKey, selectProxyUrl),
        compact: createRotatingMorphClient(classes.CompactClient, (apiKey, proxyUrl) => addProxyFetch({ morphApiKey: apiKey, morphApiUrl: config.baseUrl, timeout: config.compactTimeoutMs }, proxyUrl), selectApiKey, selectProxyUrl),
        loadError: null,
        selectApiKey,
        selectProxyUrl,
    };
}
function addProxyFetch(options, proxyUrl) {
    return proxyUrl ? { ...options, proxyUrl, fetch: createProxiedFetch(proxyUrl) } : options;
}
function unavailableClients(loadError = null) {
    return { morph: null, warpGrep: null, compact: null, loadError, selectApiKey: () => null, selectProxyUrl: () => null };
}
