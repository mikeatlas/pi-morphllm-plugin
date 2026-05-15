import { Type } from "typebox";
export declare function buildMorphFastApplyTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        target_filepath: Type.TString;
        instructions: Type.TString;
        code_edit: Type.TString;
        dry_run: Type.TOptional<Type.TBoolean>;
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
