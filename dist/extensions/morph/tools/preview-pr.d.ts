import { Type } from "typebox";
export declare function buildMorphGlancePrTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        owner: Type.TString;
        repo: Type.TString;
        prNumber: Type.TNumber;
        installationId: Type.TOptional<Type.TString>;
        task: Type.TOptional<Type.TString>;
        preferredEnvironment: Type.TOptional<Type.TString>;
        updateCheckRun: Type.TOptional<Type.TBoolean>;
        postComment: Type.TOptional<Type.TBoolean>;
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
