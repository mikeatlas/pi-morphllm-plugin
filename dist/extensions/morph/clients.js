export function createApiKeySelector(config) {
    const apiKeys = config.apiKeys || [];
    let roundRobinIndex = 0;
    return () => selectApiKey(config, apiKeys, roundRobinIndex++);
}
function selectApiKey(config, apiKeys, index) {
    if (apiKeys.length === 0)
        return null;
    if (apiKeys.length === 1)
        return apiKeys[0];
    if (config.apiKeyStrategy === "random")
        return apiKeys[Math.floor(Math.random() * apiKeys.length)];
    return apiKeys[index % apiKeys.length];
}
export function createRotatingMorphClient(ClientClass, buildOptions, selectApiKey) {
    return new Proxy({}, { get: (_target, prop) => getClientProperty(ClientClass, buildOptions, selectApiKey, prop) });
}
function getClientProperty(ClientClass, buildOptions, selectApiKey, prop) {
    if (prop === "withSelectedApiKey")
        return (preferredApiKey = null) => createClientSelection(ClientClass, buildOptions, selectApiKey, preferredApiKey);
    const selected = createClientSelection(ClientClass, buildOptions, selectApiKey);
    if (!selected)
        return undefined;
    const value = selected.client[prop];
    return typeof value === "function" ? value.bind(selected.client) : value;
}
function createClientSelection(ClientClass, buildOptions, selectApiKey, preferredApiKey = null) {
    const apiKey = preferredApiKey || selectApiKey();
    if (!apiKey)
        return null;
    return { apiKey, client: new ClientClass(buildOptions(apiKey)) };
}
export async function createClients(config) {
    if (!config.apiKeys?.length)
        return unavailableClients();
    try {
        const { CompactClient, MorphClient, WarpGrepClient } = await loadClientClasses();
        const selectApiKey = createApiKeySelector(config);
        return buildClients(config, { CompactClient, MorphClient, WarpGrepClient }, selectApiKey);
    }
    catch (error) {
        return unavailableClients(error instanceof Error ? error.message : String(error));
    }
}
async function loadClientClasses() {
    return globalThis.__PI_MORPH_TEST_CLIENTS__ || await import("@morphllm/morphsdk");
}
function buildClients(config, classes, selectApiKey) {
    return {
        morph: createRotatingMorphClient(classes.MorphClient, (apiKey) => ({ apiKey, timeout: config.timeoutMs }), selectApiKey),
        warpGrep: createRotatingMorphClient(classes.WarpGrepClient, (apiKey) => ({ morphApiKey: apiKey, morphApiUrl: config.baseUrl, timeout: config.warpGrepTimeoutMs }), selectApiKey),
        compact: createRotatingMorphClient(classes.CompactClient, (apiKey) => ({ morphApiKey: apiKey, morphApiUrl: config.baseUrl, timeout: config.compactTimeoutMs }), selectApiKey),
        loadError: null,
        selectApiKey,
    };
}
function unavailableClients(loadError = null) {
    return { morph: null, warpGrep: null, compact: null, loadError, selectApiKey: () => null };
}
