import { writeFile } from "node:fs/promises";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "../retry.js";
import { withProxyEnvironment } from "../proxy.js";
import { formatToolRepairSuggestion, suggestToolRepairWithFastModel } from "../ai.js";
import { EXISTING_CODE_MARKER } from "../config.js";
import { isReadonlyAgent, readFile, resolvePath } from "../paths.js";
import { errorResult, renderMorphCall, renderMorphResult, textResult } from "../result.js";
import { suppressMorphSdkNoise } from "./warpgrep.js";
import { appendRuntimeNotes, buildToolRuntimeNotes, normalizeCodeEditInput } from "../utils.js";
function buildClientUnavailableError(clients, fallbackHint) {
    if (clients.loadError) {
        return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
    }
    return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}
function isLikelyTinyExactReplacement(codeEdit) {
    const trimmed = String(codeEdit || "").trim();
    if (!trimmed)
        return false;
    if (trimmed.includes(EXISTING_CODE_MARKER))
        return false;
    const lineCount = trimmed.split("\n").length;
    return lineCount <= 3 && trimmed.length <= 200;
}
function hasPlaceholderLikeMarker(text) {
    if (!text)
        return false;
    if (text.includes(EXISTING_CODE_MARKER))
        return true;
    return /\/\/\s*\.\.\.\s*existing\s+code\s*\.\.\./i.test(text);
}
export function buildMorphFastApplyTool(config, clients) {
    const description = appendRuntimeNotes(`Edit existing files using partial code snippets with "${EXISTING_CODE_MARKER}" markers. Morph merges your changes into the full file and supports dry-run previews.`, buildToolRuntimeNotes("morph_fastapply", config));
    return {
        name: "morph_fastapply",
        label: "Morph FastApply",
        description,
        promptSnippet: "Fast apply for non-trivial existing-file edits using lazy existing-code markers.",
        promptGuidelines: [
            "Do not wait for the user to name morph_fastapply; choose it automatically for matching existing-file edit tasks.",
            "Read the target file before choosing between native edit and morph_fastapply.",
            "Use morph_fastapply for non-trivial existing-file edits: files over about 80 lines, block-shape changes, multi-location edits, refactors, or brittle exact replacements.",
            "Use morph_fastapply with // ... existing code ... markers around unchanged regions.",
            "Use dry_run when you want a preview of the merge and diff before writing the file.",
            "If morph_fastapply lacks anchor context, tighten the anchors once; then fall back to native edit only for tiny exact replacements or write for new files.",
        ],
        parameters: Type.Object({
            target_filepath: Type.String({
                description: "Path of the existing file to modify",
            }),
            instructions: Type.String({
                description: "Brief first-person description of what is changing. Used to disambiguate uncertainty in the edit.",
            }),
            code_edit: Type.String({
                description: 'Code changes wrapped with "// ... existing code ..." markers for unchanged sections',
            }),
            dry_run: Type.Optional(Type.Boolean({
                description: "Preview the Morph merge without writing the file.",
            })),
        }),
        renderCall(args, theme) {
            return renderMorphCall("morph_fastapply", args, theme);
        },
        renderResult(result, options, theme) {
            return renderMorphResult(result, options, theme);
        },
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            if (isReadonlyAgent(ctx, config)) {
                return errorResult("morph_fastapply is blocked in readonly agents. Fallback: read the target file and use native edit for tiny exact replacements, or use native write for new files.");
            }
            if (!config.apiKey || !clients.morph) {
                return errorResult(buildClientUnavailableError(clients, "use native edit only for tiny exact replacements or write for new files."));
            }
            const normalizedCodeEdit = normalizeCodeEditInput(params.code_edit);
            const absolutePath = resolvePath(ctx, params.target_filepath);
            const dryRun = params.dry_run === true;
            const buildRepairMessage = async (error, context = {}) => {
                const suggestion = await suggestToolRepairWithFastModel(config, clients, {
                    toolName: "morph_fastapply",
                    error,
                    context: {
                        path: params.target_filepath,
                        instructions: params.instructions,
                        dryRun,
                        codeEditChars: normalizedCodeEdit.length,
                        ...context,
                    },
                });
                return `${error}${formatToolRepairSuggestion(suggestion)}`;
            };
            return withFileMutationQueue(absolutePath, async () => {
                let originalCode = "";
                let exists = true;
                try {
                    originalCode = await readFile(absolutePath);
                }
                catch {
                    exists = false;
                }
                if (!exists) {
                    return errorResult(await buildRepairMessage(`File not found: ${params.target_filepath}. Use native write for new files.`, { failureKind: "file_not_found" }));
                }
                const originalLineCount = originalCode.length === 0 ? 0 : originalCode.split("\n").length;
                if (originalLineCount > 0 &&
                    !normalizedCodeEdit.includes(EXISTING_CODE_MARKER) &&
                    !isLikelyTinyExactReplacement(normalizedCodeEdit)) {
                    const smallFileHint = originalLineCount < 100
                        ? ` This file is ${originalLineCount} lines; add precise anchors for morph_fastapply unless the change is a tiny exact one-block replacement.`
                        : "";
                    return errorResult(await buildRepairMessage(`Missing ${EXISTING_CODE_MARKER} markers for existing ${originalLineCount}-line file: ${params.target_filepath}. Next step: read the file, copy 1-3 exact anchor snippets around the intended edits, wrap unchanged regions with ${EXISTING_CODE_MARKER}, then retry morph_fastapply. If the change is a tiny exact one-block replacement, use native edit instead; otherwise add anchors and retry.${smallFileHint}`, { failureKind: "missing_markers", originalLineCount }));
                }
                let result;
                let activeApiKey = null;
                try {
                    const failover = await withApiKeyFailover(config, clients, "morph", { toolLabel: "Morph FastApply" }, async ({ client, proxyUrl }) => {
                        const nextResult = await withProxyEnvironment(proxyUrl, () => suppressMorphSdkNoise(async () => client.fastApply.applyEdit({
                            originalCode,
                            codeEdit: normalizedCodeEdit,
                            instruction: params.instructions,
                            filepath: params.target_filepath,
                        }, {
                            morphApiUrl: config.baseUrl,
                            generateUdiff: true,
                        })));
                        if (!nextResult.success && /429|rate limit/i.test(nextResult.error || "")) {
                            const err = new Error(nextResult.error);
                            err.status = 429;
                            throw err;
                        }
                        return nextResult;
                    });
                    result = failover.result;
                    activeApiKey = failover.apiKey;
                }
                catch (error) {
                    if (error?.allKeysBlocked) {
                        return errorResult(getBlockedApiKeyMessage("Morph FastApply"));
                    }
                    throw error;
                }
                if (!result.success || !result.mergedCode) {
                    return errorResult(await buildRepairMessage(`Morph API failed: ${result.error || "unknown error"}. Next step: read the file, tighten code_edit to exact marker-wrapped anchor snippets, then retry morph_fastapply. If the change is a tiny exact one-block replacement, use native edit instead; use native write only for brand new files.`, { failureKind: "morph_api_failed", originalLineCount, morphError: result.error || "unknown error" }));
                }
                if (hasPlaceholderLikeMarker(normalizedCodeEdit) &&
                    !hasPlaceholderLikeMarker(originalCode) &&
                    hasPlaceholderLikeMarker(result.mergedCode)) {
                    return errorResult(await buildRepairMessage("Morph API produced unsafe output containing placeholder markers. Next step: read the file, reduce code_edit to tighter anchor snippets, and retry; otherwise use native edit for tiny exact replacements.", { failureKind: "unsafe_placeholder_output", originalLineCount }));
                }
                if (!dryRun) {
                    await writeFile(absolutePath, result.mergedCode, "utf8");
                }
                return textResult(`${dryRun ? "Previewed" : "Applied"} edit to ${params.target_filepath}\n\n+${result.changes.linesAdded} -${result.changes.linesRemoved} ~${result.changes.linesModified} lines${result.udiff ? `\n\n${result.udiff}` : ""}`, {
                    path: params.target_filepath,
                    instruction: params.instructions,
                    dryRun,
                    linesAdded: result.changes.linesAdded,
                    linesRemoved: result.changes.linesRemoved,
                    linesModified: result.changes.linesModified,
                    udiff: result.udiff,
                    originalCode,
                    mergedCode: result.mergedCode,
                    provider: "morph",
                    baseUrl: config.baseUrl,
                    apiKey: activeApiKey,
                });
            });
        },
    };
}
