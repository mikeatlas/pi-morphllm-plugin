import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
export declare function buildMorphContextResearchTool(config: any, clients: any): {
    name: string;
    label: string;
    description: any;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Type.TObject<{
        question: Type.TString;
        scope: Type.TOptional<Type.TUnion<[Type.TLiteral<"local">, Type.TLiteral<"github">]>>;
        owner_repo: Type.TOptional<Type.TString>;
        github_url: Type.TOptional<Type.TString>;
        branch: Type.TOptional<Type.TString>;
        mode: Type.TOptional<Type.TString>;
        maxContexts: Type.TOptional<Type.TNumber>;
        maxInputChars: Type.TOptional<Type.TNumber>;
        maxOutputChars: Type.TOptional<Type.TNumber>;
        includeRawContexts: Type.TOptional<Type.TBoolean>;
        includeTests: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"true">, Type.TLiteral<"false">, Type.TBoolean]>>;
    }>;
    renderCall(args: any, theme: any): Text;
    renderResult(result: any, options: any, theme: any): Text;
    execute(_toolCallId: any, params: any, _signal: any, onUpdate: any, ctx: any): Promise<{
        content: {
            type: string;
            text: any;
        }[];
        details: any;
    }>;
};
