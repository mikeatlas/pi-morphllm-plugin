function normalizeMarkdownBlock(text) {
    if (typeof text !== "string")
        return "";
    return text
        .trim()
        .replace(/^```[a-zA-Z0-9_-]*\n?/, "")
        .replace(/\n?```$/, "")
        .trim();
}
function splitLines(value) {
    return String(value || "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
}
export function createAutotestContext(input = {}) {
    return {
        targetUrl: typeof input.targetUrl === "string" ? input.targetUrl.trim() : "",
        prdMarkdown: normalizeMarkdownBlock(input.prdMarkdown || ""),
        focus: typeof input.focus === "string" ? input.focus.trim() : "",
        expectedOutcome: typeof input.expectedOutcome === "string" ? input.expectedOutcome.trim() : "",
        riskArea: typeof input.riskArea === "string" ? input.riskArea.trim() : "",
        auth: input.auth && typeof input.auth === "object" ? input.auth : null,
        constraints: splitLines(input.constraints || ""),
        codeHints: Array.isArray(input.codeHints)
            ? input.codeHints.map((item) => String(item).trim()).filter(Boolean)
            : [],
        // Headless mode flags (Phase 6)
        yes: input.yes === true || input.auto === true,
        auto: input.auto === true,
        output: typeof input.output === "string" ? input.output.trim() : "markdown",
        baseline: input.baseline === true,
        markBaseline: input.markBaseline === true,
        baselineRunId: typeof input.baselineRunId === "string" ? input.baselineRunId.trim() : "",
        exitZero: input.exitZero === true,
        mode: typeof input.mode === "string" ? input.mode.trim() : "smoke",
        authProfile: typeof input.authProfile === "string" ? input.authProfile.trim() : "",
    };
}
export function resolveAutotestAuthPath(context = {}) {
    const auth = context.auth && typeof context.auth === "object" ? context.auth : null;
    if (!auth) {
        return { kind: "blocked", reason: "no auth context provided" };
    }
    if (typeof auth.profileAlias === "string" && auth.profileAlias.trim()) {
        return { kind: "profileAlias", value: auth.profileAlias.trim() };
    }
    if (typeof auth.profileId === "string" && auth.profileId.trim()) {
        return { kind: "profileId", value: auth.profileId.trim() };
    }
    if (Array.isArray(auth.cookies) && auth.cookies.length > 0) {
        return { kind: "cookies", value: auth.cookies };
    }
    if (typeof auth.username === "string" && auth.username.trim() && typeof auth.password === "string") {
        return {
            kind: "credentials",
            value: {
                username: auth.username.trim(),
                password: auth.password,
            },
        };
    }
    return { kind: "blocked", reason: "auth context is incomplete" };
}
export function buildAutotestPreflight(context = {}) {
    const issues = [];
    if (!context.targetUrl)
        issues.push("target URL is missing");
    if (!context.prdMarkdown)
        issues.push("PRD markdown is missing");
    if (!context.focus)
        issues.push("focus is missing");
    if (!context.expectedOutcome)
        issues.push("expected outcome is missing");
    const authPath = resolveAutotestAuthPath(context);
    return {
        ok: issues.length === 0,
        issues,
        authPath,
    };
}
function inferSubflowName(lines, fallbackLabel, index) {
    const heading = lines.find((line) => /^#{1,6}\s+/.test(line));
    if (heading)
        return heading.replace(/^#{1,6}\s+/, "").trim();
    const bullet = lines.find((line) => /^[-*]\s+/.test(line));
    if (bullet)
        return bullet.replace(/^[-*]\s+/, "").trim();
    return `${fallbackLabel} ${index + 1}`;
}
export function buildAutotestSubflows(context = {}) {
    const prdLines = splitLines(context.prdMarkdown || "");
    const sections = [];
    let current = [];
    for (const line of prdLines) {
        if (/^##\s+/.test(line) && current.length) {
            sections.push(current);
            current = [line];
        }
        else {
            current.push(line);
        }
    }
    if (current.length)
        sections.push(current);
    const subflows = (sections.length ? sections : [prdLines])
        .map((lines, index) => {
        const name = inferSubflowName(lines, context.focus || "Subflow", index);
        const checks = lines.filter((line) => /^[-*]\s+/.test(line)).map((line) => line.replace(/^[-*]\s+/, "").trim());
        const goal = checks[0] || context.expectedOutcome || name;
        return {
            id: `subflow-${index + 1}`,
            name,
            goal,
            checks: checks.length ? checks : [goal],
            criteria: checks.length ? checks : [goal],
        };
    })
        .filter((entry) => entry.goal);
    // Mode-based subflow limits (Phase 1 synthesis bounds)
    const modeLimits = { smoke: 4, regression: 6, journey: 8, focused: 3 };
    const limit = modeLimits[context.mode] ?? 4;
    return subflows.slice(0, limit);
}
export function buildAutotestBrowserTask(subflow, context, authPath) {
    const lines = [
        `Open ${context.targetUrl}.`,
        `Validate only this subflow: ${subflow.name}.`,
        `Goal: ${subflow.goal}.`,
    ];
    if (authPath.kind === "profileAlias") {
        lines.push(`Use profileAlias ${authPath.value} if authentication is required.`);
    }
    else if (authPath.kind === "profileId") {
        lines.push(`Use profileId ${authPath.value} if authentication is required.`);
    }
    else if (authPath.kind === "cookies") {
        lines.push("Use the provided auth cookies if authentication is required.");
    }
    else if (authPath.kind === "credentials") {
        lines.push("Use the provided username/password if authentication is required.");
    }
    else {
        lines.push("If authentication is required and not ready, stop and report blocked.");
    }
    lines.push(...subflow.checks.map((check, index) => `${index + 1}. ${check}`));
    lines.push("Stop as soon as this subflow is confirmed or clearly fails.");
    return lines.join("\n");
}
export function buildAutotestExecutionPlan(context = {}) {
    const preflight = buildAutotestPreflight(context);
    const subflows = buildAutotestSubflows(context);
    const authPath = preflight.authPath;
    return {
        preflight,
        authPath,
        subflows,
        runs: subflows.map((subflow, index) => ({
            id: `run-${index + 1}`,
            subflow,
            input: {
                url: context.targetUrl,
                task: buildAutotestBrowserTask(subflow, context, authPath),
                profileAlias: authPath.kind === "profileAlias" ? authPath.value : undefined,
                profileId: authPath.kind === "profileId" ? authPath.value : undefined,
                auth: authPath.kind === "cookies"
                    ? { cookies: authPath.value }
                    : authPath.kind === "credentials"
                        ? authPath.value
                        : undefined,
                model: context.auth?.preferredModel || null,
                recordVideo: true,
                maxSteps: 10,
            },
        })),
    };
}
function buildHeuristicCodeAwareDiagnosis(run, context, status) {
    const hints = Array.isArray(context?.codeHints) ? context.codeHints : [];
    const suspects = hints.length
        ? hints
        : [context?.focus, context?.riskArea, run?.subflow?.name]
            .filter(Boolean)
            .map((item) => `inspect code around ${item}`);
    const summary = suspects.slice(0, 3);
    const diagnosis = status === "FAIL"
        ? `Likely suspect area: ${summary.join('; ')}`
        : status === "PARTIAL"
            ? `Need more evidence around: ${summary.join('; ')}`
            : `Baseline evidence points to: ${summary.join('; ')}`;
    const nextAction = status === "FAIL"
        ? `Inspect ${summary.join(', ')} and rerun ${run.subflow.name}.`
        : status === "PARTIAL"
            ? `Review ${summary.join(', ')} and tighten the checks for ${run.subflow.name}.`
            : `Keep ${summary.join(', ')} as the verification baseline for ${run.subflow.name}.`;
    return { diagnosis, codeSuspects: summary, nextAction, source: "heuristic" };
}
export function buildAutotestCodeSearchQuery(run, context = {}) {
    const parts = [
        context.focus ? `focus ${context.focus}` : null,
        context.riskArea ? `risk ${context.riskArea}` : null,
        run?.subflow?.name ? `subflow ${run.subflow.name}` : null,
        run?.subflow?.goal ? `goal ${run.subflow.goal}` : null,
    ].filter(Boolean);
    return parts.join(", ");
}
export function mergeCodeSearchDiagnosis(run, context, status, codeSearchResult) {
    const heuristic = buildHeuristicCodeAwareDiagnosis(run, context, status);
    const text = String(codeSearchResult || "").trim();
    if (!text)
        return heuristic;
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 3);
    if (!lines.length)
        return heuristic;
    const diagnosis = status === "FAIL"
        ? `Code search suggests: ${lines.join('; ')}`
        : status === "PARTIAL"
            ? `Code search follow-up: ${lines.join('; ')}`
            : `Code search baseline: ${lines.join('; ')}`;
    const nextAction = status === "FAIL"
        ? `Inspect ${lines.join(', ')} and rerun ${run.subflow.name}.`
        : status === "PARTIAL"
            ? `Review ${lines.join(', ')} and tighten the checks for ${run.subflow.name}.`
            : `Keep ${lines.join(', ')} as the verification baseline for ${run.subflow.name}.`;
    return {
        diagnosis,
        codeSuspects: lines,
        nextAction,
        source: "code-search",
    };
}
export function mapAutotestToolResult(run, result, context = {}, codeSearchResult = "") {
    const text = result?.content?.[0]?.text || "";
    const data = result?.data || {};
    const status = result?.isError
        ? "FAIL"
        : data.success === false
            ? "FAIL"
            : text
                ? "PASS"
                : "PARTIAL";
    const prdAlignment = status === "PASS" ? "aligned" : status === "FAIL" ? "violated" : "unclear";
    const coveredCriteria = Array.isArray(run.subflow.criteria) ? run.subflow.criteria : [run.subflow.goal];
    const diagnosisInfo = codeSearchResult
        ? mergeCodeSearchDiagnosis(run, context, status, codeSearchResult)
        : buildHeuristicCodeAwareDiagnosis(run, context, status);
    return {
        name: run.subflow.name,
        goal: run.subflow.goal,
        status,
        summary: text,
        artifacts: [data.recordingUrl, data.networkUrl, data.consoleUrl, data.webpUrl].filter(Boolean),
        prdAlignment,
        coveredCriteria,
        diagnosis: diagnosisInfo.diagnosis,
        codeSuspects: diagnosisInfo.codeSuspects,
        nextAction: diagnosisInfo.nextAction,
        diagnosisSource: diagnosisInfo.source,
    };
}
export function buildAutotestMarkdownReport({ context, preflight, authPath, results = [] }) {
    const overallResult = !preflight.ok
        ? "BLOCKED"
        : results.some((item) => item.status === "FAIL")
            ? "FAIL"
            : results.some((item) => item.status === "PARTIAL")
                ? "PARTIAL"
                : results.length
                    ? "PASS"
                    : "BLOCKED";
    const report = [
        "# Morph Autotest Report",
        "",
        "## Overall Status",
        `- Target: ${context.targetUrl || "unknown"}`,
        `- Overall result: ${overallResult}`,
        `- Focus: ${context.focus || "unknown"}`,
        `- Expected outcome: ${context.expectedOutcome || "unknown"}`,
        `- Risk area: ${context.riskArea || "unknown"}`,
        `- Auth path: ${authPath.kind}${authPath.value ? ` (${authPath.value})` : authPath.reason ? ` - ${authPath.reason}` : ""}`,
        "",
        "## Preflight Summary",
        preflight.ok ? "- Status: ready" : `- Status: blocked (${preflight.issues.join("; ")})`,
        "",
        "## Session Results",
    ];
    if (!results.length) {
        report.push("- No subflow execution results yet.");
    }
    else {
        for (const item of results) {
            report.push(`### ${item.name}`);
            report.push(`- Status: ${item.status}`);
            report.push(`- Goal: ${item.goal}`);
            report.push(`- Covered criteria: ${item.coveredCriteria?.join("; ") || item.goal}`);
            report.push(`- Browser summary: ${item.summary || "none"}`);
            report.push(`- Artifact links: ${item.artifacts?.join(", ") || "none"}`);
            report.push(`- PRD alignment: ${item.prdAlignment || "unclear"}`);
            report.push(`- Diagnosis: ${item.diagnosis || "none"}`);
            report.push(`- Code suspects: ${item.codeSuspects?.join(", ") || "none"}`);
            report.push(`- Next action: ${item.nextAction || "none"}`);
            report.push("");
        }
    }
    const aligned = results.filter((item) => item.prdAlignment === "aligned").map((item) => item.name);
    const violated = results.filter((item) => item.prdAlignment === "violated").map((item) => item.name);
    const unclear = results.filter((item) => item.prdAlignment === "unclear").map((item) => item.name);
    report.push("## PRD Alignment");
    report.push(`- Source available: ${context.prdMarkdown ? "yes" : "no"}`);
    report.push(`- Aligned: ${aligned.length ? aligned.join(", ") : "none"}`);
    report.push(`- Violated: ${violated.length ? violated.join(", ") : "none"}`);
    report.push(`- Unclear: ${unclear.length ? unclear.join(", ") : "none"}`);
    report.push("");
    report.push("## Run Metadata");
    report.push(`- Headless mode: ${context.yes || context.auto ? "yes" : "no"}`);
    report.push(`- Output format: ${context.output}`);
    report.push(`- Auth strategy: ${authPath.kind}`);
    report.push(`- Mode: ${context.mode}`);
    report.push("");
    report.push("## Next Actions");
    report.push(results.length
        ? results.map((item, index) => `${index + 1}. ${item.nextAction || `Inspect ${item.name}`}`).join("\n")
        : preflight.ok
            ? "1. Execute planned subflows."
            : `1. Resolve preflight blockers: ${preflight.issues.join("; ")}`);
    return report.join("\n");
}
export function computeAutotestExitCode(overallResult, exitZero) {
    if (exitZero)
        return 0;
    switch (overallResult) {
        case "PASS": return 0;
        case "PARTIAL": return 1;
        case "FAIL": return 2;
        case "BLOCKED": return 2;
        default: return 2;
    }
}
/**
 * Build a stable, human-readable run ID.
 * Format: YYYY-MM-DD-[focus]-[mode]
 * Example: 2025-05-09-checkout-validation-smoke
 */
function buildRunId(context) {
    const date = new Date().toISOString().slice(0, 10);
    const focus = (context.focus || "run")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 30);
    const mode = context.mode || "smoke";
    return `${date}-${focus}-${mode}`;
}
export function buildAutotestJSONReport({ context, preflight, authPath, results = [] }) {
    const overallResult = !preflight.ok
        ? "BLOCKED"
        : results.some((item) => item.status === "FAIL")
            ? "FAIL"
            : results.some((item) => item.status === "PARTIAL")
                ? "PARTIAL"
                : results.length
                    ? "PASS"
                    : "BLOCKED";
    const passCount = results.filter((r) => r.status === "PASS").length;
    const failCount = results.filter((r) => r.status === "FAIL").length;
    const partialCount = results.filter((r) => r.status === "PARTIAL").length;
    const qualityGate = overallResult === "BLOCKED" ? "BLOCKED" :
        overallResult === "FAIL" ? "FAIL" :
            overallResult === "PARTIAL" ? "PARTIAL" : "PASS";
    const aligned = results.filter((r) => r.prdAlignment === "aligned").map((r) => r.name);
    const violated = results.filter((r) => r.prdAlignment === "violated").map((r) => r.name);
    const unclear = results.filter((r) => r.prdAlignment === "unclear").map((r) => r.name);
    return {
        runId: buildRunId(context),
        timestamp: new Date().toISOString(),
        target: context.targetUrl || "unknown",
        mode: context.mode || "smoke",
        overall: overallResult,
        confidence: results.length > 0 && unclear.length === 0 ? "HIGH" : unclear.length > 0 ? "MEDIUM" : "LOW",
        exitCode: computeAutotestExitCode(overallResult, context.exitZero),
        sessionCount: results.length,
        passCount,
        failCount,
        partialCount,
        prdAlignment: { aligned, violated, unclear, untested: [] },
        sessions: results.map((item) => ({
            subflowId: item.name?.toLowerCase().replace(/\s+/g, "-") || "unknown",
            subflowName: item.name,
            status: item.status,
            success: item.status === "PASS",
            prdCriteria: item.coveredCriteria || [],
            diagnosis: item.diagnosis || "",
            codeSuspects: item.codeSuspects || [],
        })),
        nextActions: results
            .filter((item) => item.nextAction)
            .map((item) => ({
            action: item.nextAction,
            reason: item.diagnosis || "",
            priority: item.status === "FAIL" ? "high" : "medium",
        })),
        artifacts: Object.fromEntries(results
            .filter((item) => item.artifacts?.length)
            .map((item, i) => [`session-${i + 1}`, { links: item.artifacts }])),
        ci: {
            blockMerge: qualityGate === "FAIL" || qualityGate === "BLOCKED",
            qualityGate,
        },
    };
}
