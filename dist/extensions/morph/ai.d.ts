declare const DEFAULT_FAST_MODEL_BASE_URL = "https://api.morphllm.com/v1";
declare const DEFAULT_FAST_MODEL = "morph-dsv4flash";
declare const DEFAULT_FAST_MODEL_TIMEOUT_MS = 8000;
export declare function classifyAssistantErrorWithFastModel(config: any, clients: any, messageText: any): Promise<{
    category: any;
    isContextOverflow: boolean;
    confidence: number;
    reason: any;
}>;
export declare function shouldAcceptFastModelContextOverflow(config: any, classification: any): boolean;
export declare function buildSmartContinuationPrompt(config: any, clients: any, { summary, recentMessages }?: {
    summary?: string;
    recentMessages?: any[];
}): Promise<string>;
export declare function suggestToolRepairWithFastModel(config: any, clients: any, failure: any): Promise<{
    retryable: boolean;
    suggestedTool: string;
    nextAction: string;
    message: string;
    risk: any;
    confidence: number;
}>;
export declare function formatToolRepairSuggestion(suggestion: any): string;
export { DEFAULT_FAST_MODEL, DEFAULT_FAST_MODEL_BASE_URL, DEFAULT_FAST_MODEL_TIMEOUT_MS, };
