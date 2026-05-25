export declare function getBlockedApiKeyMessage(toolLabel: any): string;
export declare function getExhaustedApiKeyMessage(toolLabel: any, authFailureCount: any, rateLimitCount: any, scopeHint?: any, proxyFailureCount?: number): string;
export declare function withApiKeyFailover(config: any, clients: any, clientName: any, options: any, operation: any): Promise<{
    ok: boolean;
    result: any;
    apiKey: any;
    proxyUrl: any;
    attempted: any[];
    authFailureCount: number;
    rateLimitCount: number;
}>;
