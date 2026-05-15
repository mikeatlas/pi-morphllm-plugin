export declare function formatProactiveAutoCompactStatus(state: any): "inactive (no active session state)" | "running" | "cooldown / waiting to re-arm" | "armed";
export declare function formatProactiveAutoCompactDetails(state: any): string;
export declare function formatFooterStatus(config: any, autoCompactStatus?: string): string;
export declare function buildStatusLines(config: any, clients: any, configFile: any, apiProbeStatus?: string, proactiveAutoCompactStatus?: string, pluginVersion?: string): string[];
export declare function formatStatusMessage(lines: string[]): string;
export declare function formatSelfTestMessage(results: string[]): string;
