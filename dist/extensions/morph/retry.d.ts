export declare function getBlockedApiKeyMessage(toolLabel: any): string;
export declare function withApiKeyFailover(config: any, clients: any, clientName: any, options: any, operation: any): Promise<{
    ok: boolean;
    result: any;
    apiKey: any;
    attempted: any[];
    authFailureCount: number;
    rateLimitCount: number;
}>;
