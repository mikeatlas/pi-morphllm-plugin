const PRIVATE_HOSTNAME_RE = /(^|\.)localhost$|(^|\.)local$|(^|\.)internal$|(^|\.)home\.arpa$/i;
export function isPreviewDeployment(deployment) {
    if (!deployment || deployment.state !== "success" || !deployment.url) {
        return false;
    }
    const environment = String(deployment.environment || "").toLowerCase();
    return ["preview", "staging", "deploy-preview", "development"].includes(environment);
}
export function selectPreviewDeployment(deployments, preferredEnvironment) {
    if (!Array.isArray(deployments) || deployments.length === 0)
        return null;
    const normalizedPreferred = preferredEnvironment?.trim()?.toLowerCase() || null;
    if (normalizedPreferred) {
        const exact = deployments.find((deployment) => String(deployment.environment || "").toLowerCase() === normalizedPreferred &&
            deployment.state === "success" &&
            deployment.url);
        if (exact)
            return exact;
    }
    return (deployments.find(isPreviewDeployment) ||
        deployments.find((deployment) => deployment.state === "success" && deployment.url) ||
        null);
}
export function formatRecordingLinks(recording, webp) {
    if (!recording)
        return [];
    const lines = [];
    if (recording.videoUrl)
        lines.push(`Video: ${recording.videoUrl}`);
    if (recording.networkUrl)
        lines.push(`Network: ${recording.networkUrl}`);
    if (recording.consoleUrl)
        lines.push(`Console: ${recording.consoleUrl}`);
    if (webp?.webpUrl)
        lines.push(`WebP: ${webp.webpUrl}`);
    return lines;
}
export function buildRecordingSummaryLines(recording, webp) {
    const links = formatRecordingLinks(recording, webp);
    return {
        primaryVideoLine: recording?.videoUrl ? `Video URL: ${recording.videoUrl}` : null,
        recordingLinks: links,
    };
}
export function buildGlanceCommentBody({ previewUrl, summary, webpUrl, recordingId }) {
    const parts = [
        "## Morph Preview Test",
        previewUrl ? `**Preview URL:** ${previewUrl}` : null,
        "",
        "### Result",
        summary || "Test completed.",
        webpUrl ? `\n### Recording\n![Recording](${webpUrl})` : null,
        recordingId
            ? `\n[View full session ->](https://morphllm.com/dashboard/browser-sessions/${recordingId})`
            : null,
        "\n---\n<sub>Automated testing by [Morph](https://morphllm.com)</sub>",
    ].filter(Boolean);
    return parts.join("\n");
}
export function buildCheckRunText({ pr, previewUrl, summary, recordingLinks, commentPosted }) {
    return [
        `PR: #${pr.number} - ${pr.title}`,
        previewUrl ? `Preview URL: ${previewUrl}` : null,
        summary ? `\nResult\n${summary}` : null,
        recordingLinks.length ? `\nArtifacts\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
        commentPosted ? "\nPR comment: posted" : null,
    ].filter(Boolean).join("\n");
}
export function isLocalOrPrivateTarget(rawUrl) {
    if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
        return { invalid: true, reason: "missing URL" };
    }
    let parsed;
    try {
        parsed = new URL(rawUrl);
    }
    catch {
        return { invalid: true, reason: "invalid URL" };
    }
    const hostname = parsed.hostname.trim().toLowerCase();
    if (!hostname) {
        return { invalid: true, reason: "invalid hostname" };
    }
    if (PRIVATE_HOSTNAME_RE.test(hostname)) {
        return { blocked: true, reason: `hostname ${hostname} is local-only` };
    }
    if (hostname === "0.0.0.0") {
        return { blocked: true, reason: "0.0.0.0 is not reachable from Morph remote browsers" };
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
        const parts = hostname.split(".").map((part) => Number(part));
        if (parts.some((part) => part < 0 || part > 255)) {
            return { invalid: true, reason: `invalid IPv4 address ${hostname}` };
        }
        const [a, b] = parts;
        if (a === 10 ||
            (a === 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168)) {
            return { blocked: true, reason: `private IPv4 address ${hostname} is not reachable from Morph remote browsers` };
        }
    }
    if (hostname.includes(":")) {
        const normalized = hostname.replace(/^\[|\]$/g, "");
        if (normalized === "::1") {
            return { blocked: true, reason: "IPv6 loopback ::1 is not reachable from Morph remote browsers" };
        }
        if (/^(?:fc|fd)/i.test(normalized) || /^(?:fe80:)/i.test(normalized)) {
            return { blocked: true, reason: `private IPv6 address ${normalized} is not reachable from Morph remote browsers` };
        }
    }
    return { blocked: false, invalid: false, parsed };
}
export async function waitForMorphTaskCompletion(taskHandle, timeout, pollInterval) {
    if (!taskHandle || typeof taskHandle !== "object") {
        return taskHandle;
    }
    if (typeof taskHandle.complete === "function") {
        return await taskHandle.complete({ timeout, pollInterval });
    }
    if (typeof taskHandle.waitForCompletion === "function") {
        return await taskHandle.waitForCompletion({ timeout, pollInterval });
    }
    return taskHandle;
}
export function buildUrlExternalId(rawUrl) {
    const normalized = String(rawUrl || "").trim();
    const encoded = Buffer.from(normalized).toString("base64url");
    let hash = 0;
    for (let index = 0; index < normalized.length; index += 1) {
        hash = (hash * 31 + normalized.charCodeAt(index)) >>> 0;
    }
    const hashSuffix = hash.toString(36).padStart(7, "0");
    return `URL-${encoded.slice(0, 48)}-${hashSuffix}`;
}
export function summarizeMorphTask(taskResult, recording) {
    const success = Boolean((taskResult?.success ?? !taskResult?.error) && !recording?.error);
    const summary = success
        ? recording?.result || taskResult?.result || "Test completed."
        : recording?.error || taskResult?.error || recording?.result || taskResult?.result || "Test completed.";
    return { summary, success };
}
