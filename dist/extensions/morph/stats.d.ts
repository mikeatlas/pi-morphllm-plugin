declare const DEFAULT_STATS_HOST = "127.0.0.1";
declare const DEFAULT_STATS_PORT = 47631;
declare const DEFAULT_STATS_RETENTION_DAYS = 30;
declare const DEFAULT_STATS_STORAGE_PATH: string;
export declare function buildStatsDashboardConfig(raw?: any): {
    enabled: boolean;
    host: any;
    port: any;
    token: any;
    autoOpen: boolean;
    storagePath: any;
    retentionDays: number;
    getRuntimeStatus: any;
};
export declare function buildStableStatsToken(): string;
export declare function buildApiKeyId(apiKey: any): string;
export declare function buildProjectInfo(cwd: any): {
    project: any;
    root: any;
};
export declare function buildStatsEvent({ kind, tool, status, cwd, apiKey, details, error, }: any): any;
export declare function readStatsEvents(storagePath: any): Promise<any[]>;
export declare function writeStatsEvents(storagePath: any, events: any): Promise<void>;
export declare function cleanupExpiredStats(storagePath: any, retentionDays: any): Promise<any>;
export declare function appendStatsEvent(storagePath: any, event: any, retentionDays: any): Promise<any>;
export declare function summarizeStats(events: any): {
    totalCalls: number;
    successCount: number;
    failureCount: number;
    compactSavingsChars: number;
    totalEditedFiles: number;
    lastActivityAt: any;
    projects: any[];
    apiKeys: any[];
    recentEvents: any[];
    browserRecordings: any[];
};
export declare function renderStatsDashboard(summary: any, options: any): string;
export declare function createStatsDashboardServer(config: any): Promise<{
    server: import("http").Server<typeof import("http").IncomingMessage, typeof import("http").ServerResponse>;
    url: string;
    close: () => Promise<unknown>;
}>;
export { DEFAULT_STATS_HOST, DEFAULT_STATS_PORT, DEFAULT_STATS_RETENTION_DAYS, DEFAULT_STATS_STORAGE_PATH, };
