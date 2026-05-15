export declare const ESTIMATED_CHARS_PER_TOKEN = 4;
export declare function getCompactTokenBudget(config: any): number;
export declare function compactMessagesWithBudget(compactClient: any, compactInput: any[], config: any, options?: any): Promise<any>;
export declare function estimateCompactInputChars(compactInput: any[]): any;
export declare function buildEmergencyCompactOptions(config: any): {
    query: string;
    compressionRatio: number;
};
export declare function trimMessagesForCompaction(messages: any[], preserveRecent: number): {
    older: any[];
    recent: any[];
};
