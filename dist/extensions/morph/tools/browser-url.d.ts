import { Type } from "typebox";
export declare function buildMorphBrowserUrlTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        url: Type.TString;
        task: Type.TString;
        profileId: Type.TOptional<Type.TString>;
        profileAlias: Type.TOptional<Type.TString>;
        auth: Type.TOptional<Type.TAny>;
        model: Type.TOptional<Type.TString>;
        recordVideo: Type.TOptional<Type.TBoolean>;
        maxSteps: Type.TOptional<Type.TNumber>;
        pollIntervalMs: Type.TOptional<Type.TNumber>;
    }>;
    renderCall(args: any, theme: any): import("@earendil-works/pi-tui").Text;
    renderResult(result: any, options: any, theme: any): import("@earendil-works/pi-tui").Text;
    execute(_toolCallId: any, params: any, _signal: any, _onUpdate: any, _ctx: any): Promise<{
        content: {
            type: string;
            text: any;
        }[];
        details: any;
    }>;
};
