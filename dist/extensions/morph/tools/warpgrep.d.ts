import { Type } from "typebox";
export declare function isMorphSdkNoise(args: any): boolean;
export declare function suppressMorphSdkNoise<T>(operation: () => Promise<T>, matcher?: typeof isMorphSdkNoise): Promise<T>;
export declare function buildWarpGrepTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        search_term: Type.TString;
    }>;
    renderCall(args: any, theme: any): import("@earendil-works/pi-tui").Text;
    renderResult(result: any, options: any, theme: any): import("@earendil-works/pi-tui").Text;
    execute(_toolCallId: any, params: any, _signal: any, _onUpdate: any, ctx: any): Promise<{
        content: {
            type: string;
            text: any;
        }[];
        details: any;
    }>;
};
export declare function buildWarpGrepGithubTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        search_term: Type.TString;
        owner_repo: Type.TOptional<Type.TString>;
        github_url: Type.TOptional<Type.TString>;
        branch: Type.TOptional<Type.TString>;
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
