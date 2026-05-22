export declare const DEFAULT_INVALID_API_KEY_COOLDOWN_MS: number;
export declare const DEFAULT_RATE_LIMIT_COOLDOWN_MS: number;
export declare const DEFAULT_API_KEY_STATE_PATH: string;
export declare const DEFAULT_INVALID_API_KEY_FILE: string;
export declare function isAuthError(error: any): boolean;
export declare function isRateLimitError(error: any): boolean;
export declare function moveApiKeyToInvalidFile(apiKey: any, apiKeyFilePath: any, invalidApiKeyFilePath?: string, reason?: any): {
    removedFromKeyFile: boolean;
    movedToInvalidFile: boolean;
    invalidApiKeyFile: string;
};
export declare function readApiKeyState(statePath?: string): any;
export declare function writeApiKeyState(state: any, statePath?: string): void;
export declare function markApiKeyInvalid(apiKey: any, reason: any, options?: any): {
    removedFromKeyFile: boolean;
    movedToInvalidFile: boolean;
    invalidApiKeyFile: string;
    status: string;
    reason: string;
    lastFailedAt: string;
    blockedUntil: number;
    blockedUntilIso: any;
};
export declare function markApiKeyRateLimited(apiKey: any, error: any, options?: any): any;
export declare function clearApiKeyInvalid(apiKey: any, options?: any): any;
export declare function isApiKeyBlocked(apiKey: any, options?: any): boolean;
export declare function getApiKeyBlockEntry(apiKey: any, options?: any): any;
export declare function summarizeApiKeys(apiKeys: any, options?: any): any;
