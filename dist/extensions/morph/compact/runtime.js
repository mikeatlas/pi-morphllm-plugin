import { buildEmergencyCompactOptions, compactMessagesWithBudget, ESTIMATED_CHARS_PER_TOKEN, estimateCompactInputChars, getCompactTokenBudget, trimMessagesForCompaction, } from "./budget.js";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "../retry.js";
import { compactThresholdToChars, estimateCharsFromMessages } from "../utils.js";
export const MORPH_COMPACT_LABEL = "Morph compacting context...";
export function serializeMessageContent(content) {
    if (Array.isArray(content)) {
        return content
            .map((part) => {
            if (!part || typeof part !== "object")
                return "";
            if (typeof part.text === "string")
                return part.text;
            if (typeof part.content === "string")
                return part.content;
            if (part.type === "tool") {
                const toolName = part.toolName || part.name || "tool";
                const input = part.input ? JSON.stringify(part.input) : "";
                const output = typeof part.output === "string"
                    ? part.output
                    : part.output
                        ? JSON.stringify(part.output)
                        : "";
                return `[Tool: ${toolName}] ${input}\nOutput: ${output}`.trim();
            }
            return JSON.stringify(part);
        })
            .filter(Boolean)
            .join("\n");
    }
    if (typeof content === "string")
        return content;
    if (!content || typeof content !== "object")
        return "";
    if (typeof content.text === "string")
        return content.text;
    if (typeof content.content === "string")
        return content.content;
    return JSON.stringify(content);
}
export function getMessagesFromBranchEntries(branchEntries) {
    return branchEntries
        .filter((entry) => entry.type === "message")
        .map((entry) => entry.message);
}
export function getMessagesFromSessionBranch(ctx) {
    const branch = ctx?.sessionManager?.getBranch?.();
    if (!Array.isArray(branch))
        return [];
    return getMessagesFromBranchEntries(branch);
}
export function readAutoCompactSnapshot({ config, clients, ctx, modelContextTokens, branchEntries, }) {
    const entriesSource = Array.isArray(branchEntries)
        ? "event.branchEntries"
        : "ctx.sessionManager.getBranch";
    const entries = Array.isArray(branchEntries)
        ? branchEntries
        : ctx?.sessionManager?.getBranch?.();
    const normalizedEntries = Array.isArray(entries) ? entries : [];
    const messages = getMessagesFromBranchEntries(normalizedEntries);
    const charThreshold = compactThresholdToChars(config, modelContextTokens);
    const charCount = estimateCharsFromMessages(messages);
    const skipReason = buildMorphCompactionSkipReason(config, clients, messages, modelContextTokens);
    return {
        source: Array.isArray(entries) ? entriesSource : "none",
        entryCount: normalizedEntries.length,
        messageCount: messages.length,
        messages,
        charCount,
        charThreshold,
        skipReason,
    };
}
export function updateAutoCompactStateSnapshot(state, snapshot, decision, triggerReason = "threshold") {
    state.lastSnapshotSource = snapshot.source;
    state.lastEntryCount = snapshot.entryCount;
    state.lastMessageCount = snapshot.messageCount;
    state.lastMeasuredChars = snapshot.charCount;
    state.lastThresholdChars = snapshot.charThreshold;
    state.lastSkipReason = snapshot.skipReason || "";
    state.lastDecision = decision;
    state.lastTriggerReason = triggerReason;
}
export function getSessionKey(ctx) {
    return (ctx?.sessionManager?.getSessionFile?.() ||
        ctx?.sessionManager?.getLeafId?.() ||
        ctx?.cwd ||
        "global");
}
export function createAutoCompactState() {
    return {
        inFlight: false,
        compactionInProgress: false,
        scheduled: false,
        lastAttemptAt: 0,
        lastCompletionAt: 0,
        lastSkipAt: 0,
        lastMeasuredChars: 0,
        lastThresholdChars: 0,
        lastSnapshotSource: "none",
        lastEntryCount: 0,
        lastMessageCount: 0,
        lastSkipReason: "",
        lastDecision: "initialized",
        lastTriggerReason: "",
        lastError: "",
        lastCompactStats: null,
        armed: true,
    };
}
export function finishAutoCompactAttempt(state, outcome = "skip", detail = "") {
    state.inFlight = false;
    state.compactionInProgress = false;
    if (outcome === "complete") {
        state.lastCompletionAt = Date.now();
        state.armed = false;
        state.lastDecision = "completed";
        state.lastError = "";
        return;
    }
    state.lastSkipAt = Date.now();
    state.lastDecision = "skipped";
    state.lastError = detail || state.lastError || "";
}
export function queueAutoCompactContinue(pi, ctx, prompt = "continue") {
    if (ctx?.hasPendingMessages?.())
        return false;
    try {
        // After compaction the active session may end on an assistant summary; follow-up delivery can make the core agent call continue() from that assistant. Queue as the next user turn instead.
        pi.sendUserMessage(prompt, { deliverAs: "nextTurn", triggerTurn: true });
        return true;
    }
    catch {
        return false;
    }
}
export async function runAutoCompactInternal(pi, ctx, state, updateFooterStatus = () => { }, options = {}, notify = () => { }) {
    const reason = options.reason || "threshold";
    state.scheduled = false;
    state.inFlight = true;
    state.compactionInProgress = true;
    state.lastAttemptAt = Date.now();
    updateFooterStatus(ctx);
    if (ctx.hasUI && reason === "context-overflow") {
        notify(ctx, "Morph auto-compact triggered after context length overflow.", "warning");
    }
    let settled = false;
    await new Promise((resolve) => {
        const maybePromise = ctx.compact({
            label: MORPH_COMPACT_LABEL,
            onComplete: async (result) => {
                settled = true;
                finishAutoCompactAttempt(state, "complete");
                updateFooterStatus(ctx);
                let prompt = "continue the previous task";
                if (typeof options.buildContinuationPrompt === "function") {
                    try {
                        prompt = await options.buildContinuationPrompt(result) || prompt;
                    }
                    catch {
                        prompt = "continue the previous task";
                    }
                }
                queueAutoCompactContinue(pi, ctx, prompt);
                resolve(undefined);
            },
            onError: () => {
                settled = true;
                finishAutoCompactAttempt(state, "skip");
                updateFooterStatus(ctx);
                resolve(undefined);
            },
        });
        if (maybePromise && typeof maybePromise.then === "function") {
            maybePromise.finally(() => {
                if (!settled)
                    resolve(undefined);
            });
            return;
        }
        queueMicrotask(() => {
            if (!settled)
                resolve(undefined);
        });
    });
    if (!settled) {
        finishAutoCompactAttempt(state, "skip");
        updateFooterStatus(ctx);
    }
}
export function scheduleProactiveCompact(pi, state, ctx, updateFooterStatus = () => { }, options = {}) {
    if (state.scheduled || state.compactionInProgress || state.inFlight)
        return false;
    state.scheduled = true;
    queueMicrotask(() => {
        runAutoCompactInternal(pi, ctx, state, updateFooterStatus, options, options.notify).catch(() => {
            state.scheduled = false;
            finishAutoCompactAttempt(state, "skip");
            updateFooterStatus(ctx);
        });
    });
    return true;
}
export function getAssistantErrorText(message) {
    if (!message || typeof message !== "object")
        return "";
    if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
        return message.errorMessage.trim();
    }
    if (!Array.isArray(message.content))
        return "";
    return message.content
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
        .trim();
}
export function isContextLengthExceededError(message) {
    const text = typeof message === "string" ? message : String(message || "");
    return /context_length_exceeded|maximum context length|requested token count exceeds|input exceeds the context window|input messages or the completion to fit within the limit/i.test(text);
}
export function canForceCompactForAssistantError({ config, clients, message, state, forceMorphCompactRef, strictMorphCompactRef, now = Date.now(), }) {
    if (!config.autoCompactEnabled || !config.apiKey || !clients.compact)
        return false;
    if (message?.role !== "assistant" || message?.stopReason !== "error")
        return false;
    if (forceMorphCompactRef.value || strictMorphCompactRef.value)
        return false;
    if (state.scheduled || state.compactionInProgress || state.inFlight)
        return false;
    if (now - state.lastAttemptAt < 5000)
        return false;
    if (now - state.lastCompletionAt < 5000)
        return false;
    if (now - state.lastSkipAt < 5000)
        return false;
    return true;
}
export function shouldForceCompactForAssistantError({ config, clients, message, state, forceMorphCompactRef, strictMorphCompactRef, now = Date.now(), }) {
    if (!canForceCompactForAssistantError({
        config,
        clients,
        message,
        state,
        forceMorphCompactRef,
        strictMorphCompactRef,
        now,
    }))
        return false;
    return isContextLengthExceededError(getAssistantErrorText(message));
}
export function shouldRearmAutoCompact(state, charCount, threshold) {
    if (state.armed)
        return true;
    const rearmThreshold = Math.max(0, Math.floor(threshold * 0.75));
    if (charCount <= rearmThreshold) {
        state.armed = true;
        return true;
    }
    return false;
}
export function shouldTriggerProactiveCompact({ config, clients, ctx, modelContextTokens, state, forceMorphCompactRef, strictMorphCompactRef, now = Date.now(), }) {
    if (!config.autoCompactEnabled || !config.apiKey || !clients.compact)
        return false;
    if (forceMorphCompactRef.value || strictMorphCompactRef.value)
        return false;
    if (state.scheduled || state.compactionInProgress || state.inFlight)
        return false;
    if (now - state.lastAttemptAt < 5000)
        return false;
    if (now - state.lastCompletionAt < 5000)
        return false;
    if (now - state.lastSkipAt < 5000)
        return false;
    const snapshot = readAutoCompactSnapshot({
        config,
        clients,
        ctx,
        modelContextTokens,
        branchEntries: undefined,
    });
    updateAutoCompactStateSnapshot(state, snapshot, "checking", "threshold");
    shouldRearmAutoCompact(state, snapshot.charCount, snapshot.charThreshold);
    if (!state.armed) {
        state.lastDecision = "blocked: waiting to re-arm";
        return false;
    }
    if (snapshot.charCount < snapshot.charThreshold) {
        state.lastDecision = "blocked: below threshold";
        return false;
    }
    const minimumTriggerRatio = Number.isFinite(config.compactMinimumTriggerRatio)
        ? config.compactMinimumTriggerRatio
        : 0.8;
    const estimatedModelWindowChars = Math.max(1, modelContextTokens * ESTIMATED_CHARS_PER_TOKEN);
    const modelWindowRatio = snapshot.charCount / estimatedModelWindowChars;
    if (modelWindowRatio < minimumTriggerRatio) {
        state.lastDecision = `blocked: below model-window guard (${Math.round(modelWindowRatio * 100)}% < ${Math.round(minimumTriggerRatio * 100)}%)`;
        return false;
    }
    if (snapshot.skipReason) {
        state.lastSkipAt = now;
        state.lastDecision = `skipped: ${snapshot.skipReason}`;
        return false;
    }
    state.lastDecision = "scheduled: threshold";
    state.lastSkipReason = "";
    state.lastError = "";
    return true;
}
export function getCompactionMode(config, charCount, charThreshold) {
    const emergencyThreshold = Number.isFinite(config.compactEmergencyThreshold)
        ? config.compactEmergencyThreshold
        : 1.0;
    if (charThreshold > 0 && charCount >= charThreshold * emergencyThreshold) {
        return "emergency";
    }
    return "normal";
}
export function buildMorphCompactionSkipReason(config, clients, messages, modelContextTokens, options = {}) {
    const respectCompactEnabled = options.respectCompactEnabled !== false;
    if (respectCompactEnabled && !config.autoCompactEnabled) {
        return "Morph compaction is disabled.";
    }
    if (!config.apiKey)
        return "Morph API key is not configured.";
    if (!clients.compact)
        return "Morph compact client is unavailable.";
    const charThreshold = compactThresholdToChars(config, modelContextTokens);
    if (estimateCharsFromMessages(messages) < charThreshold) {
        return `Conversation is not long enough to compact yet (needs about ${charThreshold} chars).`;
    }
    const split = trimMessagesForCompaction(messages, config.compactPreserveRecent);
    if (!split || split.older.length === 0) {
        return "There are no older messages available to compact after preserving recent context.";
    }
    const compactInput = split.older
        .map((message) => serializeMessageContent(message.content))
        .filter((content) => content.length > 0);
    if (compactInput.length === 0) {
        return "There is no serializable message content available for Morph compaction.";
    }
    return null;
}
export async function runMorphCompaction(event, ctx, config, clients, modelContextTokens, options = {}) {
    const force = options.force === true;
    const strict = options.strict === true;
    const messages = getMessagesFromBranchEntries(event.branchEntries);
    if (!force) {
        if (!config.autoCompactEnabled || !config.apiKey || !clients.compact)
            return;
        const charThreshold = compactThresholdToChars(config, modelContextTokens);
        if (estimateCharsFromMessages(messages) < charThreshold) {
            return;
        }
    }
    else {
        const reason = buildMorphCompactionSkipReason(config, clients, messages, modelContextTokens, { respectCompactEnabled: false });
        if (reason) {
            if (strict)
                throw new Error(reason);
            if (ctx.hasUI) {
                options.notify?.(ctx, `Morph compact skipped: ${reason}`, "warning");
            }
            return;
        }
    }
    const charThreshold = compactThresholdToChars(config, modelContextTokens);
    const split = trimMessagesForCompaction(messages, config.compactPreserveRecent);
    if (!split || split.older.length === 0) {
        if (strict) {
            throw new Error("There are no older messages available to compact after preserving recent context.");
        }
        return;
    }
    const compactInput = split.older
        .map((message) => ({
        role: message.role,
        content: serializeMessageContent(message.content),
    }))
        .filter((message) => message.content.length > 0);
    if (compactInput.length === 0) {
        if (strict) {
            throw new Error("There is no serializable message content available for Morph compaction.");
        }
        return;
    }
    try {
        const inputChars = estimateCompactInputChars(compactInput);
        const totalChars = estimateCharsFromMessages(messages);
        const keptChars = Math.max(0, totalChars - inputChars);
        const targetChars = Math.floor(charThreshold * config.compactTargetThreshold);
        const mode = getCompactionMode(config, totalChars, charThreshold);
        const maxPasses = mode === "emergency"
            ? Math.max(1, Math.floor(config.compactMaxEmergencyPasses || 3))
            : 1;
        const passStats = [];
        let workingInput = compactInput;
        let compressionRatio = mode === "emergency" ? config.compactEmergencyRatio : config.compactRatio;
        let result = null;
        let outputChars = 0;
        let activeApiKey = null;
        for (let pass = 1; pass <= maxPasses; pass += 1) {
            const failover = await withApiKeyFailover(config, clients, "compact", { toolLabel: "Morph compact" }, async ({ client, apiKey }) => {
                activeApiKey = apiKey;
                return compactMessagesWithBudget(client, workingInput, config, mode === "emergency" ? { ...buildEmergencyCompactOptions(config), compressionRatio } : {});
            });
            result = failover.result;
            outputChars = result.output?.length || 0;
            const estimatedPostCompactChars = keptChars + outputChars;
            passStats.push({
                pass,
                inputChars: estimateCompactInputChars(workingInput),
                outputChars,
                estimatedPostCompactChars,
                compressionRatio,
                attempts: result.attempts,
                chunkCount: result.chunkCount,
                chunked: result.chunked,
            });
            if (mode !== "emergency" || estimatedPostCompactChars <= targetChars) {
                break;
            }
            if (pass >= maxPasses)
                break;
            workingInput = [{ role: "assistant", content: result.output || "" }];
            compressionRatio = buildEmergencyCompactOptions({ ...config, compactRatio: compressionRatio }).compressionRatio;
        }
        const preparedTokensBefore = event.preparation?.tokensBefore;
        const tokensBefore = Number.isFinite(preparedTokensBefore) && preparedTokensBefore > 0
            ? preparedTokensBefore
            : Math.ceil(inputChars / ESTIMATED_CHARS_PER_TOKEN);
        return {
            compaction: {
                summary: result.output,
                firstKeptEntryId: event.preparation.firstKeptEntryId,
                tokensBefore,
            },
            stats: {
                messageCount: split.older.length,
                charThreshold,
                totalChars,
                inputChars,
                keptChars,
                outputChars,
                estimatedPostCompactChars: keptChars + outputChars,
                savedChars: Math.max(0, inputChars - outputChars),
                apiKey: activeApiKey,
                chunkCount: result.chunkCount,
                chunked: result.chunked,
                attempts: passStats.reduce((total, pass) => total + (pass.attempts || 0), 0),
                tokenBudget: getCompactTokenBudget(config),
                mode,
                targetChars,
                compressionRatio,
                passes: passStats.length,
                passStats,
                aboveTarget: keptChars + outputChars > targetChars,
                limitReason: keptChars > targetChars
                    ? "kept context exceeds target"
                    : keptChars + outputChars > targetChars
                        ? "summary remains above target after max passes"
                        : "target reached",
            },
        };
    }
    catch (error) {
        if (error?.allKeysBlocked) {
            if (strict)
                throw new Error(getBlockedApiKeyMessage("Morph compact"));
            return;
        }
        if (strict)
            throw error;
        if (ctx.hasUI) {
            options.notify?.(ctx, `Morph compact failed: ${error.message}`, "warning");
        }
        return;
    }
}
export function isExpectedMorphCompactionSkip(message) {
    return typeof message === "string" && (message.startsWith("Conversation is not long enough to compact yet") ||
        message === "Already compacted" ||
        message === "Morph compaction is disabled." ||
        message === "Morph compact client is unavailable." ||
        message === "There are no older messages available to compact after preserving recent context." ||
        message === "There is no serializable message content available for Morph compaction.");
}
export function createMorphCompactHandler(forceMorphCompactRef, strictMorphCompactRef, safeNotify) {
    return async (_args, ctx) => {
        forceMorphCompactRef.value = true;
        strictMorphCompactRef.value = true;
        let settled = false;
        try {
            const maybePromise = ctx.compact({
                label: MORPH_COMPACT_LABEL,
                onComplete: (result) => {
                    settled = true;
                    forceMorphCompactRef.value = false;
                    strictMorphCompactRef.value = false;
                    if (!ctx.hasUI)
                        return;
                    const summary = result.summary || "Compaction finished.";
                    safeNotify(ctx, `Morph compact complete: ${summary.slice(0, 240)}`, "info");
                },
                onError: (error) => {
                    settled = true;
                    forceMorphCompactRef.value = false;
                    strictMorphCompactRef.value = false;
                    if (!ctx.hasUI)
                        return;
                    const message = error?.message || "Compaction failed.";
                    safeNotify(ctx, isExpectedMorphCompactionSkip(message)
                        ? `Morph compact skipped: ${message}`
                        : `Morph compact failed: ${message}`, "warning");
                },
            });
            if (maybePromise && typeof maybePromise.then === "function") {
                await maybePromise;
            }
            if (!settled && !ctx.hasUI) {
                return;
            }
            if (ctx.hasUI && !settled) {
                safeNotify(ctx, "Triggered Morph compaction for the current session.", "info");
            }
        }
        catch (error) {
            forceMorphCompactRef.value = false;
            strictMorphCompactRef.value = false;
            if (ctx.hasUI) {
                const message = error?.message || "Compaction failed.";
                safeNotify(ctx, isExpectedMorphCompactionSkip(message)
                    ? `Morph compact skipped: ${message}`
                    : `Morph compact failed: ${message}`, "warning");
            }
        }
    };
}
