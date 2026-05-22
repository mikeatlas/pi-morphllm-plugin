export declare function createAutotestContext(input?: any): {
    targetUrl: any;
    prdMarkdown: string;
    focus: any;
    expectedOutcome: any;
    riskArea: any;
    auth: any;
    constraints: string[];
    codeHints: any;
    yes: boolean;
    auto: boolean;
    output: any;
    baseline: boolean;
    markBaseline: boolean;
    baselineRunId: any;
    exitZero: boolean;
    mode: any;
    authProfile: any;
};
export declare function resolveAutotestAuthPath(context?: any): {
    kind: string;
    reason: string;
    value?: undefined;
} | {
    kind: string;
    value: any;
    reason?: undefined;
};
export declare function buildAutotestPreflight(context?: any): {
    ok: boolean;
    issues: any[];
    authPath: {
        kind: string;
        reason: string;
        value?: undefined;
    } | {
        kind: string;
        value: any;
        reason?: undefined;
    };
};
export declare function buildAutotestSubflows(context?: any): {
    id: string;
    name: any;
    goal: any;
    checks: any;
    criteria: any;
}[];
export declare function buildAutotestBrowserTask(subflow: any, context: any, authPath: any): string;
export declare function buildAutotestExecutionPlan(context?: any): {
    preflight: {
        ok: boolean;
        issues: any[];
        authPath: {
            kind: string;
            reason: string;
            value?: undefined;
        } | {
            kind: string;
            value: any;
            reason?: undefined;
        };
    };
    authPath: {
        kind: string;
        reason: string;
        value?: undefined;
    } | {
        kind: string;
        value: any;
        reason?: undefined;
    };
    subflows: {
        id: string;
        name: any;
        goal: any;
        checks: any;
        criteria: any;
    }[];
    runs: {
        id: string;
        subflow: {
            id: string;
            name: any;
            goal: any;
            checks: any;
            criteria: any;
        };
        input: {
            url: any;
            task: string;
            profileAlias: any;
            profileId: any;
            auth: any;
            model: any;
            recordVideo: boolean;
            maxSteps: number;
        };
    }[];
};
export declare function buildAutotestCodeSearchQuery(run: any, context?: any): string;
export declare function mergeCodeSearchDiagnosis(run: any, context: any, status: any, codeSearchResult: any): {
    diagnosis: string;
    codeSuspects: any;
    nextAction: string;
    source: string;
};
export declare function mapAutotestToolResult(run: any, result: any, context?: any, codeSearchResult?: string): {
    name: any;
    goal: any;
    status: string;
    summary: any;
    artifacts: any[];
    prdAlignment: string;
    coveredCriteria: any;
    diagnosis: string;
    codeSuspects: any;
    nextAction: string;
    diagnosisSource: string;
};
export declare function buildAutotestMarkdownReport({ context, preflight, authPath, results }: any): string;
export declare function computeAutotestExitCode(overallResult: any, exitZero: any): 0 | 2 | 1;
export declare function buildAutotestJSONReport({ context, preflight, authPath, results }: {
    context: any;
    preflight: any;
    authPath: any;
    results?: any[];
}): {
    runId: string;
    timestamp: string;
    target: any;
    mode: any;
    overall: string;
    confidence: string;
    exitCode: number;
    sessionCount: number;
    passCount: number;
    failCount: number;
    partialCount: number;
    prdAlignment: {
        aligned: any[];
        violated: any[];
        unclear: any[];
        untested: any[];
    };
    sessions: {
        subflowId: any;
        subflowName: any;
        status: any;
        success: boolean;
        prdCriteria: any;
        diagnosis: any;
        codeSuspects: any;
    }[];
    nextActions: {
        action: any;
        reason: any;
        priority: string;
    }[];
    artifacts: {
        [k: string]: {
            links: any;
        };
    };
    ci: {
        blockMerge: boolean;
        qualityGate: string;
    };
};
