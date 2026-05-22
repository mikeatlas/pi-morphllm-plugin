import { isApiKeyBlocked, isAuthError, isRateLimitError, markApiKeyInvalid, markApiKeyRateLimited } from "./api-keys.js";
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
export function getBlockedApiKeyMessage(toolLabel) {
    return `${toolLabel} unavailable: all configured API keys are currently blocked after authentication failures or rate limits. Run /morph_test_keys to re-test invalid keys, or wait for rate-limit cooldowns to expire.`;
}
function getExhaustedApiKeyMessage(toolLabel, authFailureCount, rateLimitCount) {
    const parts = [];
    if (authFailureCount > 0)
        parts.push(`${authFailureCount} auth failure(s)`);
    if (rateLimitCount > 0)
        parts.push(`${rateLimitCount} rate-limit failure(s)`);
    const detail = parts.length ? ` after ${parts.join(" and ")}` : "";
    return `${toolLabel} unavailable: no configured API key succeeded${detail}. Invalid/rate-limited keys were blocked automatically. Run /morph_test_keys to refresh key status or add a valid Morph API key.`;
}
export async function withApiKeyFailover(config, clients, clientName, options, operation) {
    const preferredApiKey = options?.preferredApiKey || null;
    const orderedApiKeys = buildOrderedApiKeys(config, preferredApiKey);
    const maxAttempts = Number.isFinite(options?.maxAttempts) ? Math.max(1, Math.floor(options.maxAttempts)) : orderedApiKeys.length;
    const stopOnAuthError = options?.stopOnAuthError === true;
    const stopOnRateLimit = options?.stopOnRateLimit === true;
    const attempted = [];
    let lastError = null;
    let authFailureCount = 0;
    let rateLimitCount = 0;
    for (const apiKey of orderedApiKeys.slice(0, maxAttempts)) {
        const selected = clients?.[clientName]?.withSelectedApiKey?.(apiKey);
        const client = selected?.client || null;
        if (!client)
            continue;
        attempted.push(selected.apiKey || apiKey);
        try {
            const result = await operation({ client, apiKey: selected.apiKey || apiKey, attempt: attempted.length });
            return {
                ok: true,
                result,
                apiKey: selected.apiKey || apiKey,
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
                });
                if (stopOnRateLimit)
                    break;
                continue;
            }
            throw error;
        }
    }
    if (lastError && (authFailureCount > 0 || rateLimitCount > 0)) {
        const exhaustedError = new Error(getExhaustedApiKeyMessage(options?.toolLabel || clientName, authFailureCount, rateLimitCount));
        exhaustedError.allKeysBlocked = true;
        exhaustedError.attemptedApiKeys = attempted;
        exhaustedError.authFailureCount = authFailureCount;
        exhaustedError.rateLimitCount = rateLimitCount;
        throw exhaustedError;
    }
    const noKeysError = new Error(getBlockedApiKeyMessage(options?.toolLabel || clientName));
    noKeysError.allKeysBlocked = true;
    noKeysError.attemptedApiKeys = attempted;
    throw noKeysError;
}
