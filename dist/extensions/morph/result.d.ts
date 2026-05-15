import { Text } from "@earendil-works/pi-tui";
export declare function renderMorphCall(label: any, args: any, theme: any): Text;
export declare function summarizeResultText(result: any): any;
export declare function renderMorphResult(result: any, options: any, theme: any): Text;
export declare function textResult(text: any, details?: any): {
    content: {
        type: string;
        text: any;
    }[];
    details: any;
};
export declare function errorResult(text: any, details?: any): {
    content: {
        type: string;
        text: any;
    }[];
    details: any;
    isError: boolean;
};
