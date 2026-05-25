import { getGlobalRateLimitCooldownMs, isApiKeyBlocked, isAuthError, isGloballyRateLimited, isRateLimitError, markApiKeyInvalid, markApiKeyRateLimited, markGlobalRateLimited, waitForGlobalRateLimit, } from "./api-keys.js";
import { isProxyError, markProxyFailed } from "./proxy.js";
function uniqueApiKeys(apiKeys) {
    return [...new Set((apiKeys || []).filter(Boolean))];
}
function buildOrderedApiKeys(config, preferredApiKey = null) {
    const keys = uniqueApiKeys(config.apiKeys).filter((apiKey) => !isApiKeyBlocked(apiKey, { statePath: config.apiKeyStatePath }));
    if (!preferredApiKey || !keys.includes(preferredApiKey))
        return keys;
    const remaining = keys.filter((apiKey) => apiKey !== preferredApiKey);
    return [preferredApiKey, ...remaining];
}
function getProxyAttemptLimit(config, orderedApiKeys, options = {}) {
    if (Number.isFinite(options?.maxAttempts))
        return Math.max(1, Math.floor(options.maxAttempts));
    if (!config.proxyEnabled)
        return orderedApiKeys.length;
    const proxyCount = Math.max(1, (config.proxyUrls || []).length || 1);
    return Math.max(orderedApiKeys.length, orderedApiKeys.length * proxyCount);
}
export function getBlockedApiKeyMessage(toolLabel) {
    return `${toolLabel} unavailable: all configured API keys are currently blocked after authentication failures or rate limits. Invalid keys are permanently disabled; use /morph_test_keys to review current key health and wait for rate-limit cooldowns to expire.`;
}
export function getExhaustedApiKeyMessage(toolLabel, authFailureCount, rateLimitCount, scopeHint = null, proxyFailureCount = 0) {
    const parts = [];
    if (authFailureCount > 0)
        parts.push(`${authFailureCount} auth failure(s)`);
    if (rateLimitCount > 0)
        parts.push(`${rateLimitCount} rate-limit failure(s)`);
    if (proxyFailureCount > 0)
        parts.push(`${proxyFailureCount} proxy failure(s)`);
    const detail = parts.length ? ` after ${parts.join(" and ")}` : "";
    const hint = scopeHint ? ` Scope hint: ${scopeHint}.` : "";
    return `${toolLabel} unavailable: no configured API key/proxy combination succeeded${detail}.${hint} Invalid/rate-limited keys and failed proxies were blocked automatically. Run /morph_test_keys to refresh key status, wait for cooldowns, or add a valid Morph API key/proxy.`;
}
function buildRateLimitScopeHint(rateLimitCount, attemptedCount, hadGlobalCooldown) {
    if (rateLimitCount <= 0)
        return null;
    if (hadGlobalCooldown)
        return "likely global/provider-level limit";
    if (attemptedCount <= 1)
        return "likely per-key limit";
    if (rateLimitCount >= Math.max(2, attemptedCount))
        return "likely global or account-tier limit";
    return "likely mixed limit (key + provider throttling)";
}
export async function withApiKeyFailover(config, clients, clientName, options, operation) {
    let hadGlobalCooldown = false;
    if (isGloballyRateLimited({ statePath: config.apiKeyStatePath })) {
        hadGlobalCooldown = true;
        await waitForGlobalRateLimit({ statePath: config.apiKeyStatePath });
    }
    const preferredApiKey = options?.preferredApiKey || null;
    const orderedApiKeys = buildOrderedApiKeys(config, preferredApiKey);
    if (orderedApiKeys.length === 0) {
        const noKeysError = new Error(getBlockedApiKeyMessage(options?.toolLabel || clientName));
        noKeysError.allKeysBlocked = true;
        noKeysError.attemptedApiKeys = [];
        throw noKeysError;
    }
    const maxAttempts = getProxyAttemptLimit(config, orderedApiKeys, options);
    const stopOnAuthError = options?.stopOnAuthError === true;
    const stopOnRateLimit = options?.stopOnRateLimit === true;
    const attempted = [];
    let lastError = null;
    let authFailureCount = 0;
    let rateLimitCount = 0;
    let proxyFailureCount = 0;
    for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
        const apiKey = orderedApiKeys[attemptIndex % orderedApiKeys.length];
        const selected = clients?.[clientName]?.withSelectedApiKey?.(apiKey);
        const client = selected?.client || null;
        if (!client)
            continue;
        attempted.push(selected.apiKey || apiKey);
        try {
            const result = await operation({ client, apiKey: selected.apiKey || apiKey, proxyUrl: selected.proxyUrl || null, attempt: attempted.length });
            return {
                ok: true,
                result,
                apiKey: selected.apiKey || apiKey,
                proxyUrl: selected.proxyUrl || null,
                attempted,
                authFailureCount,
                rateLimitCount,
            };
        }
        catch (error) {
            lastError = error;
            if (isAuthError(error)) {
                authFailureCount += 1;
                markApiKeyInvalid(selected.apiKey || apiKey, error instanceof Error ? error.message : String(error), {
                    statePath: config.apiKeyStatePath,
                    cooldownMs: config.invalidApiKeyCooldownMs,
                    apiKeyFile: config.apiKeyFile,
                    invalidApiKeyFile: config.invalidApiKeyFile,
                });
                if (stopOnAuthError)
                    break;
                continue;
            }
            if (isRateLimitError(error)) {
                rateLimitCount += 1;
                markApiKeyRateLimited(selected.apiKey || apiKey, error, {
                    statePath: config.apiKeyStatePath,
                    cooldownMs: config.rateLimitCooldownMs,
                    apiKeyFile: config.apiKeyFile,
                    rateLimitedApiKeyFile: config.rateLimitedApiKeyFile,
                });
                markGlobalRateLimited(error, {
                    statePath: config.apiKeyStatePath,
                    cooldownMs: config.rateLimitCooldownMs,
                });
                if (stopOnRateLimit)
                    break;
                continue;
            }
            if (selected.proxyUrl && isProxyError(error)) {
                proxyFailureCount += 1;
                markProxyFailed(selected.proxyUrl, error, {
                    statePath: config.proxyStatePath,
                    cooldownMs: config.proxyFailureCooldownMs,
                });
                continue;
            }
            throw error;
        }
    }
    if (lastError && (authFailureCount > 0 || rateLimitCount > 0 || proxyFailureCount > 0)) {
        const scopeHint = buildRateLimitScopeHint(rateLimitCount, attempted.length, hadGlobalCooldown);
        const exhaustedError = new Error(getExhaustedApiKeyMessage(options?.toolLabel || clientName, authFailureCount, rateLimitCount, scopeHint, proxyFailureCount));
        exhaustedError.allKeysBlocked = true;
        exhaustedError.attemptedApiKeys = attempted;
        exhaustedError.authFailureCount = authFailureCount;
        exhaustedError.rateLimitCount = rateLimitCount;
        exhaustedError.proxyFailureCount = proxyFailureCount;
        exhaustedError.rateLimitScopeHint = scopeHint;
        exhaustedError.hadGlobalCooldown = hadGlobalCooldown;
        exhaustedError.globalCooldownMs = getGlobalRateLimitCooldownMs({ statePath: config.apiKeyStatePath });
        throw exhaustedError;
    }
    const noKeysError = new Error(getBlockedApiKeyMessage(options?.toolLabel || clientName));
    noKeysError.allKeysBlocked = true;
    noKeysError.attemptedApiKeys = attempted;
    throw noKeysError;
}
