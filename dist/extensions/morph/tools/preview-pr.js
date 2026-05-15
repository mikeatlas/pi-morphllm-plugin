import { Type } from "typebox";
import { errorResult, renderMorphCall, renderMorphResult, textResult } from "../result.js";
import { appendRuntimeNotes, buildToolRuntimeNotes } from "../utils.js";
import { buildCheckRunText, buildGlanceCommentBody, buildRecordingSummaryLines, selectPreviewDeployment, summarizeMorphTask, waitForMorphTaskCompletion, } from "./browser-shared.js";
function buildClientUnavailableError(clients, fallbackHint) {
    if (clients.loadError) {
        return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
    }
    return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}
export function buildMorphGlancePrTool(config, clients) {
    return {
        name: "morph_preview_test_pr",
        label: "Morph Preview PR Test",
        description: appendRuntimeNotes("PR-native browser verification using Morph GitHub SDK plus managed browser automation. Fetches PR context, finds a preview deployment, runs the test, and updates a GitHub check run by default.", buildToolRuntimeNotes("morph_preview_test_pr", config)),
        promptSnippet: "PR-aware browser verification with GitHub context and preview deployments.",
        promptGuidelines: [
            "Use morph_preview_test_pr when you need to validate a GitHub pull request preview using Morph GitHub context plus browser automation.",
            "Provide owner, repo, and prNumber; the tool fetches the PR diff and tries to find a successful preview deployment automatically.",
            "By default the tool creates and updates a GitHub check run. Enable postComment when you also want a PR comment with the result.",
            "If the repository is not connected to the Morph GitHub App or has no usable preview deployment, surface that clearly and fall back to manual URL-based testing.",
        ],
        parameters: Type.Object({
            owner: Type.String({ description: "Repository owner" }),
            repo: Type.String({ description: "Repository name" }),
            prNumber: Type.Number({ description: "Pull request number" }),
            installationId: Type.Optional(Type.String({ description: "Optional Morph GitHub installation ID" })),
            task: Type.Optional(Type.String({
                description: "Optional human instructions or focus areas for the browser run",
            })),
            preferredEnvironment: Type.Optional(Type.String({
                description: "Optional deployment environment to prefer, such as preview or staging",
            })),
            updateCheckRun: Type.Optional(Type.Boolean({
                description: "Whether to create and update a GitHub check run. Defaults to true.",
            })),
            postComment: Type.Optional(Type.Boolean({
                description: "Whether to post a PR comment with the result. Defaults to false.",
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
            return renderMorphCall("morph_preview_test_pr", args, theme);
        },
        renderResult(result, options, theme) {
            return renderMorphResult(result, options, theme);
        },
        async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
            if (!config.previewPrEnabled) {
                return errorResult("morph_preview_test_pr is disabled in morph config. Enable previewPrEnabled to use PR-native browser verification.");
            }
            if (!config.apiKey || !clients.morph) {
                return errorResult(buildClientUnavailableError(clients, "use manual preview URLs with browser tools until Morph credentials are configured."));
            }
            const selectedMorph = clients.morph.withSelectedApiKey?.();
            const morphClient = selectedMorph?.client || clients.morph;
            const installationId = params.installationId;
            const postComment = Boolean(params.postComment);
            const updateCheckRun = params.updateCheckRun !== false;
            const recordVideo = params.recordVideo !== false;
            const taskText = params.task || "Test the changes in this PR";
            let pr;
            try {
                pr = await morphClient.github.pullRequests.get({
                    owner: params.owner,
                    repo: params.repo,
                    number: params.prNumber,
                    installationId,
                });
            }
            catch (error) {
                return errorResult(`Morph GitHub PR lookup failed: ${error.message}. Confirm the Morph GitHub App is installed for ${params.owner}/${params.repo} and that the PR exists.`, { owner: params.owner, repo: params.repo, prNumber: params.prNumber });
            }
            let deployments;
            try {
                deployments = await morphClient.github.deployments.list({
                    owner: params.owner,
                    repo: params.repo,
                    sha: pr.headSha,
                    installationId,
                });
            }
            catch (error) {
                return errorResult(`Morph GitHub deployment lookup failed: ${error.message}. Confirm preview deployments are available for PR #${params.prNumber}.`, { owner: params.owner, repo: params.repo, prNumber: params.prNumber, headSha: pr.headSha });
            }
            const preview = selectPreviewDeployment(deployments, params.preferredEnvironment);
            if (!preview?.url) {
                return errorResult(`No successful preview deployment found for ${params.owner}/${params.repo}#${params.prNumber}. Next step: confirm your PR deployment finished successfully, or provide a manual preview URL outside this tool.`, {
                    owner: params.owner,
                    repo: params.repo,
                    prNumber: params.prNumber,
                    headSha: pr.headSha,
                    deployments,
                });
            }
            let checkRun = null;
            if (updateCheckRun) {
                try {
                    checkRun = await morphClient.github.checkRuns.create({
                        owner: params.owner,
                        repo: params.repo,
                        sha: pr.headSha,
                        name: "Morph Preview Test",
                        status: "in_progress",
                        title: "Testing preview deployment...",
                        summary: `Running Morph browser automation against ${preview.url}`,
                        installationId,
                    });
                }
                catch (error) {
                    return errorResult(`Morph GitHub check run creation failed: ${error.message}. Confirm the Morph GitHub App has permission to manage check runs for ${params.owner}/${params.repo}.`, { owner: params.owner, repo: params.repo, prNumber: params.prNumber, headSha: pr.headSha });
                }
            }
            let taskHandle;
            let taskResult;
            let recording = null;
            let webp = null;
            let comment = null;
            const pollInterval = params.pollIntervalMs || 2000;
            try {
                taskHandle = await morphClient.browser.createTask({
                    url: preview.url,
                    diff: pr.diff,
                    task: taskText,
                    recordVideo,
                    maxSteps: params.maxSteps,
                    repoFullName: `${params.owner}/${params.repo}`,
                    externalId: `PR-${params.owner}-${params.repo}-${params.prNumber}-${String(pr.headSha || "unknown").slice(0, 12)}`,
                });
                taskResult = await waitForMorphTaskCompletion(taskHandle, config.previewBrowserTimeoutMs, pollInterval);
                const recordingId = taskResult?.recordingId || taskHandle?.recordingId;
                if (recordingId && recordVideo) {
                    recording = await morphClient.browser.waitForRecording(recordingId, {
                        timeout: config.previewBrowserTimeoutMs,
                        pollInterval,
                    });
                    try {
                        webp = await recording.getWebp({ maxSizeMb: 5 });
                    }
                    catch {
                        webp = null;
                    }
                }
            }
            catch (error) {
                if (checkRun) {
                    await morphClient.github.checkRuns.update({
                        owner: params.owner,
                        repo: params.repo,
                        checkRunId: checkRun.id,
                        status: "completed",
                        conclusion: "failure",
                        title: "Preview test failed to run",
                        summary: error.message,
                        installationId,
                    }).catch(() => { });
                }
                return errorResult(`Morph browser automation failed: ${error.message}`, {
                    owner: params.owner,
                    repo: params.repo,
                    prNumber: params.prNumber,
                    previewUrl: preview.url,
                    checkRunId: checkRun?.id || null,
                });
            }
            const { summary, success } = summarizeMorphTask(taskResult, recording);
            const { primaryVideoLine, recordingLinks } = buildRecordingSummaryLines(recording, webp);
            const recordingId = taskResult?.recordingId || taskHandle?.recordingId || null;
            if (checkRun) {
                await morphClient.github.checkRuns.update({
                    owner: params.owner,
                    repo: params.repo,
                    checkRunId: checkRun.id,
                    status: "completed",
                    conclusion: success ? "success" : "failure",
                    title: success ? "Preview test passed" : "Preview test failed",
                    summary,
                    text: buildCheckRunText({
                        pr,
                        previewUrl: preview.url,
                        summary,
                        recordingLinks,
                        commentPosted: false,
                    }),
                    installationId,
                }).catch(() => { });
            }
            if (postComment) {
                try {
                    comment = await morphClient.github.comments.create({
                        owner: params.owner,
                        repo: params.repo,
                        pr: params.prNumber,
                        body: buildGlanceCommentBody({
                            previewUrl: preview.url,
                            summary,
                            webpUrl: webp?.webpUrl,
                            recordingId,
                        }),
                        installationId,
                    });
                    if (checkRun) {
                        await morphClient.github.checkRuns.update({
                            owner: params.owner,
                            repo: params.repo,
                            checkRunId: checkRun.id,
                            status: "completed",
                            conclusion: success ? "success" : "failure",
                            title: success ? "Preview test passed" : "Preview test failed",
                            summary,
                            text: buildCheckRunText({
                                pr,
                                previewUrl: preview.url,
                                summary,
                                recordingLinks,
                                commentPosted: true,
                            }),
                            installationId,
                        }).catch(() => { });
                    }
                }
                catch (error) {
                    return errorResult(`Morph browser test completed, but posting the PR comment failed: ${error.message}`, {
                        owner: params.owner,
                        repo: params.repo,
                        prNumber: params.prNumber,
                        previewUrl: preview.url,
                        success,
                        checkRunId: checkRun?.id || null,
                        recordingId,
                    });
                }
            }
            return textResult([
                `PR preview test ${success ? "passed" : "failed"} for ${params.owner}/${params.repo}#${params.prNumber}`,
                `Preview URL: ${preview.url}`,
                primaryVideoLine,
                `Check run: ${checkRun ? `updated (#${checkRun.id})` : "disabled"}`,
                `PR comment: ${comment ? `posted (#${comment.id})` : postComment ? "failed or unavailable" : "not requested"}`,
                recordingId ? `Recording ID: ${recordingId}` : null,
                recordingLinks.length ? `Artifacts:\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
                "",
                summary,
            ].filter(Boolean).join("\n"), {
                owner: params.owner,
                repo: params.repo,
                prNumber: params.prNumber,
                previewUrl: preview.url,
                headSha: pr.headSha,
                checkRunId: checkRun?.id || null,
                commentId: comment?.id || null,
                recordingId,
                recordingUrl: recording?.videoUrl || null,
                networkUrl: recording?.networkUrl || null,
                consoleUrl: recording?.consoleUrl || null,
                webpUrl: webp?.webpUrl || null,
                success,
                provider: "morph",
                baseUrl: config.baseUrl,
                apiKey: selectedMorph?.apiKey || null,
            });
        },
    };
}
