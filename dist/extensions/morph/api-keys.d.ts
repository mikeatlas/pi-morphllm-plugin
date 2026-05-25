export declare const DEFAULT_INVALID_API_KEY_COOLDOWN_MS: number;
export declare const DEFAULT_RATE_LIMIT_COOLDOWN_MS: number;
export declare const DEFAULT_GLOBAL_RATE_LIMIT_COOLDOWN_MS: number;
export declare const DEFAULT_API_KEY_STATE_PATH: string;
export declare const DEFAULT_INVALID_API_KEY_FILE: string;
export declare const DEFAULT_RATE_LIMITED_API_KEY_FILE: string;
export declare function isAuthError(error: any): boolean;
export declare function isRateLimitError(error: any): boolean;
export declare function moveApiKeyToInvalidFile(apiKey: any, apiKeyFilePath: any, invalidApiKeyFilePath?: string, reason?: any): {
    removedFromKeyFile: boolean;
    movedToInvalidFile: boolean;
    invalidApiKeyFile: string;
};
export declare function moveApiKeyToRateLimitedFile(apiKey: any, apiKeyFilePath: any, rateLimitedApiKeyFilePath?: string, reason?: any): {
    removedFromKeyFile: boolean;
    movedToRateLimitedFile: boolean;
    rateLimitedApiKeyFile: string;
};
export declare function restoreApiKeyFromRateLimitedFile(apiKey: any, apiKeyFilePath: any, rateLimitedApiKeyFilePath?: string): {
    removedFromRateLimitedFile: boolean;
    restoredToKeyFile: boolean;
    restoredLine: any;
};
export declare function readApiKeyState(statePath?: string): any;
export declare function writeApiKeyState(state: any, statePath?: string): void;
export declare function markApiKeyInvalid(apiKey: any, reason: any, options?: any): any;
export declare function markApiKeyRateLimited(apiKey: any, error: any, options?: any): any;
export declare function clearApiKeyInvalid(apiKey: any, options?: any): any;
export declare function isApiKeyBlocked(apiKey: any, options?: any): boolean;
export declare function getApiKeyBlockEntry(apiKey: any, options?: any): any;
export declare function loadApiKeysFromArchive(filePath: any): any[];
export declare function summarizeApiKeys(apiKeys: any, options?: any): any;
export declare function summarizeApiKeyPool(config: any, options?: any): {
    knownCount: any;
    activeCount: any;
    blockedInvalid: any;
    blockedRateLimited: any;
    archivedInvalidCount: number;
    archivedRateLimitedCount: number;
    globalCooldownMs: number;
    globallyRateLimited: boolean;
};
export declare function readGlobalRateLimitState(statePath?: string): any;
export declare function isGloballyRateLimited(options?: any): boolean;
export declare function getGlobalRateLimitCooldownMs(options?: any): number;
export declare function markGlobalRateLimited(error: any, options?: any): any;
export declare function clearGlobalRateLimit(options?: any): any;
export declare function waitForGlobalRateLimit(options?: any): Promise<number>;
/**
 * Purge invalid API keys from the active key file.
 * Reads the state file and removes any key marked as permanently invalid
 * that still exists in the active morph.env file.
 * Returns a summary of purged keys.
 */
export declare function purgeInvalidKeysFromFile(options?: any): {
    purged: any[];
    skipped: boolean;
    reason: string;
} | {
    purged: any[];
    skipped: boolean;
    reason: any;
};
/**
 * Cross-check active keys against state file and remove any that are
 * marked invalid. Called during config load to ensure morph.env stays clean.
 * This is a lighter version of purgeInvalidKeysFromFile that only checks
 * without archiving (for use in hot paths like config reload).
 */
export declare function getInvalidKeysStillInFile(options?: any): any[];
