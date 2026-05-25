import { Type } from "typebox";
import { resolveProfileExecution } from "../profiles.js";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "../retry.js";
import { withProxyEnvironment } from "../proxy.js";
import { errorResult, renderMorphCall, renderMorphResult, textResult } from "../result.js";
import { suppressMorphSdkNoise } from "./warpgrep.js";
import { appendRuntimeNotes, buildToolRuntimeNotes } from "../utils.js";
import { buildRecordingSummaryLines, buildUrlExternalId, isLocalOrPrivateTarget, summarizeMorphTask, waitForMorphTaskCompletion, } from "./browser-shared.js";
function buildClientUnavailableError(clients, fallbackHint) {
    if (clients.loadError) {
        return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
    }
    return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}
export function buildMorphBrowserUrlTool(config, clients) {
    return {
        name: "morph_browser_test_url",
        label: "Morph Browser URL Test",
        description: appendRuntimeNotes("Generic browser verification using Morph managed browser automation. Opens a URL, follows the provided task, and returns a summary plus recording artifacts when available.", buildToolRuntimeNotes("morph_browser_test_url", config)),
        promptSnippet: "Generic Morph browser verification for a direct URL.",
        promptGuidelines: [
            "Use morph_browser_test_url when you need Morph browser automation for a normal URL instead of a GitHub pull request preview.",
            "Provide url and a concrete task such as navigation, click path, or feature checks.",
            "Set recordVideo to true when you want recording artifacts; it defaults to true.",
            "Use profileId or profileAlias for recurring protected runs when a registry-backed Morph browser profile already exists.",
            "Use auth when the target needs login. Prefer cookies for stable repeated runs, then username/password when cookies are unavailable.",
            "Use model when you need to pin Morph browser execution to a specific supported browser model.",
            "If Morph credentials are unavailable, surface that clearly and fall back to manual browser tools.",
        ],
        parameters: Type.Object({
            url: Type.String({ description: "The URL to open in the Morph browser session" }),
            task: Type.String({ description: "Human instructions describing what to test in the page" }),
            profileId: Type.Optional(Type.String({
                description: "Optional Morph browser profile ID. Requires a local registry entry with sticky API key affinity.",
            })),
            profileAlias: Type.Optional(Type.String({
                description: "Optional local profile alias mapped to a Morph browser profile ID and API key fingerprint.",
            })),
            auth: Type.Optional(Type.Any({
                description: "Optional Morph browser auth payload. Supports username/password, cookies, or per-domain auth objects as documented by Morph Browser.",
            })),
            model: Type.Optional(Type.String({
                description: "Optional Morph browser model, such as morph-computer-use-v1, morph-computer-use-v0, or gemini-3-flash-preview.",
            })),
            recordVideo: Type.Optional(Type.Boolean({
                description: "Whether to record the browser session video. Defaults to true.",
            })),
            maxSteps: Type.Optional(Type.Number({
                description: "Maximum browser actions to take during the run.",
            })),
            pollIntervalMs: Type.Optional(Type.Number({
                description: "Polling interval in milliseconds while waiting for the recording.",
            })),
        }),
        renderCall(args, theme) {
            return renderMorphCall("morph_browser_test_url", args, theme);
        },
        renderResult(result, options, theme) {
            return renderMorphResult(result, options, theme);
        },
        async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
            if (!config.apiKey || !clients.morph) {
                return errorResult(buildClientUnavailableError(clients, "use manual preview URLs with browser tools until Morph credentials are configured."));
            }
            const targetCheck = isLocalOrPrivateTarget(params.url);
            if (targetCheck.invalid) {
                return errorResult(`Morph browser automation needs a valid public URL. Received ${JSON.stringify(params.url)} (${targetCheck.reason}).`, { url: params.url, task: params.task });
            }
            if (targetCheck.blocked) {
                return errorResult(`Morph browser automation cannot access ${params.url}: ${targetCheck.reason}. Use a tunnel or preview deployment with a public URL instead.`, { url: params.url, task: params.task, provider: "morph" });
            }
            const profileResolution = resolveProfileExecution(config, params);
            if (!profileResolution.ok) {
                return errorResult(`Morph browser profile resolution failed: ${profileResolution.reason}`, {
                    url: params.url,
                    task: params.task,
                    profileId: params.profileId || null,
                    profileAlias: params.profileAlias || null,
                });
            }
            const recordVideo = params.recordVideo !== false;
            const pollInterval = params.pollIntervalMs || 2000;
            const externalId = buildUrlExternalId(params.url);
            let taskHandle;
            let taskResult;
            let recording = null;
            let webp = null;
            let activeApiKey = null;
            try {
                const failover = await withApiKeyFailover(config, clients, "morph", {
                    toolLabel: "Morph browser automation",
                    preferredApiKey: profileResolution.selectedApiKey || null,
                }, async ({ client, apiKey, proxyUrl }) => {
                    activeApiKey = apiKey;
                    return withProxyEnvironment(proxyUrl, async () => suppressMorphSdkNoise(async () => {
                        taskHandle = await client.browser.createTask({
                            url: params.url,
                            task: params.task,
                            profileId: profileResolution.profile?.profileId || params.profileId,
                            auth: params.auth,
                            model: params.model || profileResolution.profile?.preferredModel || undefined,
                            recordVideo,
                            maxSteps: params.maxSteps,
                            externalId,
                        });
                        taskResult = await waitForMorphTaskCompletion(taskHandle, config.browserTimeoutMs, pollInterval);
                        const recordingId = taskResult?.recordingId || taskHandle?.recordingId;
                        if (recordingId && recordVideo) {
                            recording = await client.browser.waitForRecording(recordingId, {
                                timeout: config.browserRecordingTimeoutMs,
                                pollInterval,
                            });
                            try {
                                webp = await recording.getWebp({ maxSizeMb: 5 });
                            }
                            catch {
                                webp = null;
                            }
                        }
                        return { taskHandle, taskResult, recording, webp };
                    }));
                });
                taskHandle = failover.result.taskHandle;
                taskResult = failover.result.taskResult;
                recording = failover.result.recording;
                webp = failover.result.webp;
            }
            catch (error) {
                if (error?.allKeysBlocked) {
                    return errorResult(getBlockedApiKeyMessage("Morph browser automation"), {
                        url: params.url,
                        task: params.task,
                        profileId: params.profileId || null,
                        profileAlias: params.profileAlias || null,
                    });
                }
                return errorResult(`Morph browser automation failed: ${error.message}`, {
                    url: params.url,
                    task: params.task,
                    model: params.model || profileResolution.profile?.preferredModel || null,
                    hasAuth: Boolean(params.auth),
                    profileId: profileResolution.profile?.profileId || params.profileId || null,
                    profileAlias: params.profileAlias || profileResolution.profile?.alias || null,
                });
            }
            const { summary, success } = summarizeMorphTask(taskResult, recording);
            const { primaryVideoLine, recordingLinks } = buildRecordingSummaryLines(recording, webp);
            const recordingId = taskResult?.recordingId || taskHandle?.recordingId || null;
            return textResult([
                `Browser URL test ${success ? "passed" : "failed"} for ${params.url}`,
                primaryVideoLine,
                recordingId ? `Recording ID: ${recordingId}` : null,
                recordingLinks.length ? `Artifacts:\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
                "",
                summary,
            ].filter(Boolean).join("\n"), {
                url: params.url,
                task: params.task,
                model: params.model || profileResolution.profile?.preferredModel || null,
                hasAuth: Boolean(params.auth),
                profileId: profileResolution.profile?.profileId || params.profileId || null,
                profileAlias: params.profileAlias || profileResolution.profile?.alias || null,
                apiKeyFingerprint: profileResolution.apiKeyFingerprint || null,
                recordingId,
                recordingUrl: recording?.videoUrl || null,
                networkUrl: recording?.networkUrl || null,
                consoleUrl: recording?.consoleUrl || null,
                webpUrl: webp?.webpUrl || null,
                success,
                provider: "morph",
                baseUrl: config.baseUrl,
                apiKey: activeApiKey,
            });
        },
    };
}
