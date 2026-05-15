export declare function isPreviewDeployment(deployment: any): boolean;
export declare function selectPreviewDeployment(deployments: any, preferredEnvironment: any): any;
export declare function formatRecordingLinks(recording: any, webp: any): any[];
export declare function buildRecordingSummaryLines(recording: any, webp: any): {
    primaryVideoLine: string;
    recordingLinks: any[];
};
export declare function buildGlanceCommentBody({ previewUrl, summary, webpUrl, recordingId }: {
    previewUrl: any;
    summary: any;
    webpUrl: any;
    recordingId: any;
}): string;
export declare function buildCheckRunText({ pr, previewUrl, summary, recordingLinks, commentPosted }: {
    pr: any;
    previewUrl: any;
    summary: any;
    recordingLinks: any;
    commentPosted: any;
}): string;
export declare function isLocalOrPrivateTarget(rawUrl: any): {
    invalid: boolean;
    reason: string;
    blocked?: undefined;
    parsed?: undefined;
} | {
    blocked: boolean;
    reason: string;
    invalid?: undefined;
    parsed?: undefined;
} | {
    blocked: boolean;
    invalid: boolean;
    parsed: any;
    reason?: undefined;
};
export declare function waitForMorphTaskCompletion(taskHandle: any, timeout: any, pollInterval: any): Promise<any>;
export declare function buildUrlExternalId(rawUrl: any): string;
export declare function summarizeMorphTask(taskResult: any, recording: any): {
    summary: any;
    success: boolean;
};
