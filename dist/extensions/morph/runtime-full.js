import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildMorphBrowserUrlTool } from "./tools/browser-url.js";
import { buildMorphFastApplyTool } from "./tools/fastapply.js";
import { buildMorphGlancePrTool } from "./tools/preview-pr.js";
import { buildWarpGrepGithubTool, buildWarpGrepTool } from "./tools/warpgrep.js";
import { appendStatsEvent, buildStableStatsToken, buildStatsDashboardConfig, buildStatsEvent, cleanupExpiredStats, createStatsDashboardServer, readStatsEvents, summarizeStats, } from "./stats.js";
import { DEFAULT_MORPH_BASE_URL, EXISTING_CODE_MARKER, ensureGlobalMorphAgentInstruction, ensureMorphConfigFile, getMorphConfig, saveMorphConfig, } from "./config.js";
import { clearApiKeyInvalid, isAuthError, isRateLimitError, markApiKeyInvalid, markApiKeyRateLimited, summarizeApiKeys } from "./api-keys.js";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "./retry.js";
import { createClients } from "./clients.js";
import { canForceCompactForAssistantError, createAutoCompactState, createMorphCompactHandler, getAssistantErrorText, getMessagesFromSessionBranch, getSessionKey, isExpectedMorphCompactionSkip, readAutoCompactSnapshot, runMorphCompaction, scheduleProactiveCompact, shouldForceCompactForAssistantError, shouldTriggerProactiveCompact, updateAutoCompactStateSnapshot, } from "./compact/runtime.js";
import { buildSmartContinuationPrompt, classifyAssistantErrorWithFastModel, shouldAcceptFastModelContextOverflow, } from "./ai.js";
import { readFile } from "./paths.js";
import { summarizeResultText } from "./result.js";
import { buildStatusLines, formatFooterStatus, formatProactiveAutoCompactDetails, formatProactiveAutoCompactStatus, formatSelfTestMessage, formatStatusMessage, } from "./runtime/status.js";
import { buildMorphAutotestLauncherPrompt, queueProfileCommandIntake } from "./runtime/prompts.js";
import { buildMorphSystemRoutingHint, formatWarpGrepResult, normalizeCodeEditInput, } from "./utils.js";
import { buildAutotestCodeSearchQuery, buildAutotestExecutionPlan, buildAutotestMarkdownReport, buildAutotestJSONReport, createAutotestContext, mapAutotestToolResult, } from "./autotest.js";
import { buildRegistryEntryFromRemoteProfile, createRemoteMorphProfile, deleteRemoteMorphProfile, ensureMorphProfileRegistryFile, listMorphProfileRegistryEntries, listRemoteMorphProfiles, listRemoteMorphRepos, loadMorphProfileRegistry, mergeRemoteProfilesIntoRegistry, removeProfileRegistryEntry, updateRemoteMorphProfile, upsertProfileRegistryEntry, saveMorphProfileRegistry, fingerprintApiKey, resolveProfileExecution, } from "./profiles.js";
const PLUGIN_VERSION = "0.1.9";
async function tryOpenUrl(url) {
    if (!url) {
        return { ok: false, reason: "missing URL" };
    }
    const platform = process.platform;
    let command = null;
    let args = [];
    if (platform === "darwin") {
        command = "open";
        args = [url];
    }
    else if (platform === "win32") {
        command = "cmd";
        args = ["/c", "start", "", url];
    }
    else {
        command = "xdg-open";
        args = [url];
    }
    return new Promise((resolve) => {
        let settled = false;
        try {
            const child = spawn(command, args, {
                stdio: "ignore",
                detached: true,
            });
            child.on("error", (error) => {
                if (settled)
                    return;
                settled = true;
                resolve({ ok: false, reason: error.message });
            });
            child.unref();
            queueMicrotask(() => {
                if (settled)
                    return;
                settled = true;
                resolve({ ok: true });
            });
        }
        catch (error) {
            resolve({
                ok: false,
                reason: error instanceof Error ? error.message : String(error),
            });
        }
    });
}
function isSubagentChildProcess() {
    return process.env.PI_SUBAGENT_CHILD === "1";
}
function safeNotify(ctx, message, level = "info") {
    try {
        if (ctx?.hasUI)
            ctx.ui?.notify?.(message, level);
    }
    catch {
        // UI contexts can become stale during parallel subagent lifecycle transitions.
    }
}
function safeSetStatus(ctx, key, value) {
    try {
        if (ctx?.hasUI)
            ctx.ui?.setStatus?.(key, value);
    }
    catch {
        // UI contexts can become stale during parallel subagent lifecycle transitions.
    }
}
function buildClientUnavailableError(clients, fallbackHint) {
    if (clients.loadError) {
        return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
    }
    return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}
async function probeExistingStatsDashboard(statsConfig) {
    const baseUrl = `http://${statsConfig.host}:${statsConfig.port}`;
    const snapshotUrl = `${baseUrl}/snapshot?token=${encodeURIComponent(statsConfig.token)}`;
    try {
        const response = await fetch(snapshotUrl, {
            headers: { Accept: "application/json" },
        });
        if (!response.ok) {
            return null;
        }
        const payload = await response.json();
        if (!payload || typeof payload !== "object" || !payload.summary || !payload.options) {
            return null;
        }
        return {
            server: null,
            url: `${baseUrl}/?token=${encodeURIComponent(statsConfig.token)}`,
            close: async () => { },
            external: true,
        };
    }
    catch {
        return null;
    }
}
function shouldForceMorphEdit(config) {
    return config.routing?.editMode === "force";
}
function shouldForceCodebaseSearch(config) {
    return config.routing?.codebaseSearchMode === "force";
}
function shouldForceGithubSearch(config) {
    return config.routing?.githubSearchMode === "force";
}
function ensureGlobalMorphAgentInstructionSafely(config) {
    if (!config.fastApplyEnabled || !shouldForceMorphEdit(config)) {
        return { updated: false, skipped: true };
    }
    try {
        return ensureGlobalMorphAgentInstruction();
    }
    catch {
        return { updated: false, skipped: true };
    }
}
function resolveStatsApiKey(config, details = {}) {
    return details.apiKey || config.apiKeys?.[0] || config.apiKey || null;
}
function formatMorphProbeError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const normalized = message.toLowerCase();
    if (normalized.includes("401") || normalized.includes("403")) {
        return `failed (authentication error: ${message})`;
    }
    if (normalized.includes("timeout") ||
        normalized.includes("timed out") ||
        normalized.includes("abort")) {
        return `failed (request timeout: ${message})`;
    }
    if (normalized.includes("fetch failed") ||
        normalized.includes("econnrefused") ||
        normalized.includes("enotfound") ||
        normalized.includes("getaddrinfo") ||
        normalized.includes("network")) {
        return `failed (network/base URL error: ${message})`;
    }
    return `failed (unexpected error: ${message})`;
}
async function runMorphApiProbeWithKey(config, clients, apiKey) {
    if (clients.loadError || !clients.compact) {
        return { ok: false, status: "skipped", message: "SDK unavailable" };
    }
    const selectedCompact = clients.compact.withSelectedApiKey?.(apiKey);
    const compactClient = selectedCompact?.client || clients.compact;
    if (!compactClient) {
        return { ok: false, status: "skipped", message: "missing API key" };
    }
    try {
        const result = await compactClient.compact({
            input: "api key probe",
            query: config.compactQuery,
            compressionRatio: 0.9,
            preserveRecent: 0,
            includeMarkers: config.compactIncludeMarkers,
            includeLineRanges: config.compactIncludeLineRanges,
        });
        if (typeof result?.output === "string") {
            clearApiKeyInvalid(selectedCompact?.apiKey || apiKey, { statePath: config.apiKeyStatePath });
            return { ok: true, status: "ok", message: "ok" };
        }
        return { ok: false, status: "failed", message: "unexpected response shape" };
    }
    catch (error) {
        if (isAuthError(error)) {
            markApiKeyInvalid(selectedCompact?.apiKey || apiKey, error instanceof Error ? error.message : String(error), {
                statePath: config.apiKeyStatePath,
                cooldownMs: config.invalidApiKeyCooldownMs,
                apiKeyFile: config.apiKeyFile,
                invalidApiKeyFile: config.invalidApiKeyFile,
            });
            return { ok: false, status: "invalid", message: formatMorphProbeError(error) };
        }
        if (isRateLimitError(error)) {
            markApiKeyRateLimited(selectedCompact?.apiKey || apiKey, error, {
                statePath: config.apiKeyStatePath,
                cooldownMs: config.rateLimitCooldownMs,
            });
            return { ok: false, status: "rate_limited", message: formatMorphProbeError(error) };
        }
        return { ok: false, status: "failed", message: formatMorphProbeError(error) };
    }
}
async function testAllMorphApiKeys(config, clients, onProgress = null) {
    if (!config.apiKeys?.length)
        return ["No Morph API keys configured."];
    const detailLines = [];
    const lines = [
        `Testing ${config.apiKeys.length} Morph API key(s)`,
        `Invalid-key cooldown: ${Math.round(config.invalidApiKeyCooldownMs / (24 * 60 * 60 * 1000))} days`,
        `State file: ${config.apiKeyStatePath}`,
    ];
    let okCount = 0;
    let invalidCount = 0;
    let failedCount = 0;
    const items = summarizeApiKeys(config.apiKeys, { statePath: config.apiKeyStatePath });
    for (const [index, item] of items.entries()) {
        onProgress?.({
            phase: "running",
            index: index + 1,
            total: items.length,
            fingerprint: item.fingerprint,
        });
        const result = await runMorphApiProbeWithKey(config, clients, item.apiKey);
        const blocked = summarizeApiKeys([item.apiKey], { statePath: config.apiKeyStatePath })[0];
        const blockedUntil = blocked.entry?.blockedUntilIso ? ` blockedUntil=${blocked.entry.blockedUntilIso}` : "";
        const line = `- ${item.fingerprint}: ${result.status} - ${result.message}${blockedUntil}`;
        if (result.status === "ok")
            okCount += 1;
        else if (["invalid", "rate_limited"].includes(result.status))
            invalidCount += 1;
        else
            failedCount += 1;
        detailLines.push(line);
        onProgress?.({
            phase: "result",
            index: index + 1,
            total: items.length,
            fingerprint: item.fingerprint,
            line,
            status: result.status,
        });
    }
    const summary = `Summary: ${items.length} tested, ${okCount} valid, ${invalidCount} invalid/rate-limited, ${failedCount} failed`;
    lines.splice(1, 0, summary);
    lines.push(...detailLines, summary);
    return lines;
}
async function probeMorphApi(config, clients) {
    if (!config.apiKey) {
        return "skipped (missing API key)";
    }
    if (clients.loadError || !clients.compact) {
        return "skipped (SDK unavailable)";
    }
    try {
        const failover = await withApiKeyFailover(config, clients, "compact", { toolLabel: "Morph API probe" }, async ({ client }) => {
            return client.compact({
                input: "status probe",
                query: config.compactQuery,
                compressionRatio: 0.9,
                preserveRecent: 0,
                includeMarkers: config.compactIncludeMarkers,
                includeLineRanges: config.compactIncludeLineRanges,
            });
        });
        const result = failover.result;
        return typeof result?.output === "string"
            ? "ok"
            : "failed (unexpected response shape)";
    }
    catch (error) {
        if (error?.allKeysBlocked) {
            return `skipped (${getBlockedApiKeyMessage("Morph API probe")})`;
        }
        return formatMorphProbeError(error);
    }
}
async function runMorphSelfTest(config, clients, cwd) {
    const results = [`Morph plugin version: ${PLUGIN_VERSION}`];
    results.push(`API probe: ${await probeMorphApi(config, clients)}`);
    if (!config.apiKey || clients.loadError) {
        results.push("FastApply: skipped (Morph client unavailable)");
        results.push("WarpGrep local: skipped (WarpGrep client unavailable)");
        results.push("WarpGrep GitHub: skipped (WarpGrep client unavailable)");
        results.push("Compact: skipped (Compact client unavailable)");
        results.push(config.browserUrlEnabled
            ? "Browser URL: skipped (self-test requires a real reachable URL and browser session)"
            : "Browser URL: skipped (disabled in config)");
        results.push(config.previewPrEnabled
            ? "Preview PR: skipped (requires connected GitHub installation and preview deployment)"
            : "Preview PR: skipped (disabled in config)");
        return results;
    }
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-selftest-"));
    const tempFile = path.join(tempDir, "selftest.js");
    try {
        await writeFile(tempFile, [
            "export function add(a, b) {",
            "\treturn a + b;",
            "}",
        ].join("\n"), "utf8");
        try {
            const fastApplyResult = await clients.morph.fastApply.applyEdit({
                originalCode: await readFile(tempFile),
                codeEdit: [
                    "export function add(a, b) {",
                    "\tif (typeof a !== 'number' || typeof b !== 'number') {",
                    "\t\tthrow new TypeError('Arguments must be numbers');",
                    "\t}",
                    `\t${EXISTING_CODE_MARKER}`,
                    "}",
                ].join("\n"),
                instruction: "I am adding input validation to the add function.",
                filepath: tempFile,
            }, {
                morphApiUrl: config.baseUrl,
                generateUdiff: true,
            });
            results.push(fastApplyResult.success && fastApplyResult.mergedCode?.includes("TypeError")
                ? "FastApply: ok"
                : `FastApply: failed (${fastApplyResult.error || "unexpected response"})`);
        }
        catch (error) {
            results.push(`FastApply: ${formatMorphProbeError(error)}`);
        }
        try {
            const generator = clients.warpGrep.execute({
                searchTerm: "find the add function in the self-test file",
                repoRoot: tempDir,
                streamSteps: true,
            });
            let warpLocalResult;
            for (;;) {
                const next = await generator.next();
                if (next.done) {
                    warpLocalResult = next.value;
                    break;
                }
            }
            const formatted = formatWarpGrepResult(warpLocalResult);
            results.push(formatted.includes("selftest.js") ? "WarpGrep local: ok" : "WarpGrep local: failed (target file not found)");
        }
        catch (error) {
            results.push(`WarpGrep local: ${formatMorphProbeError(error)}`);
        }
        try {
            const warpGithubResult = await clients.warpGrep.searchGitHub({
                searchTerm: "find package metadata in package.json",
                github: "vercel/next.js",
            });
            const formatted = formatWarpGrepResult(warpGithubResult);
            const hasPackageJson = formatted.includes("package.json");
            const hasPackageMetadata = formatted.includes('"name"') ||
                formatted.includes('"version"') ||
                formatted.includes('"private"');
            results.push(warpGithubResult?.success && hasPackageJson && hasPackageMetadata
                ? "WarpGrep GitHub: ok"
                : warpGithubResult?.success
                    ? "WarpGrep GitHub: failed (package.json metadata not found)"
                    : `WarpGrep GitHub: failed (${warpGithubResult?.error || "unexpected response"})`);
        }
        catch (error) {
            results.push(`WarpGrep GitHub: ${formatMorphProbeError(error)}`);
        }
        try {
            const compactResult = await clients.compact.compact({
                messages: [
                    { role: "user", content: "Please compact this short self-test message." },
                    { role: "assistant", content: "This is a sample response used for Morph compact self-testing." },
                ],
                query: config.compactQuery,
                compressionRatio: 0.5,
                preserveRecent: 0,
                includeMarkers: config.compactIncludeMarkers,
                includeLineRanges: config.compactIncludeLineRanges,
            });
            results.push(typeof compactResult?.output === "string" ? "Compact: ok" : "Compact: failed (unexpected response shape)");
        }
        catch (error) {
            results.push(`Compact: ${formatMorphProbeError(error)}`);
        }
        results.push(config.browserUrlEnabled
            ? "Browser URL: skipped (self-test requires a real reachable URL and browser session)"
            : "Browser URL: skipped (disabled in config)");
        results.push(config.previewPrEnabled
            ? "Preview PR: skipped (self-test requires a real connected GitHub PR preview)"
            : "Preview PR: skipped (disabled in config)");
    }
    finally {
        await rm(tempDir, { recursive: true, force: true });
    }
    return results;
}
function respondCommand(ctx, message, level = "info") {
    if (ctx.hasUI) {
        safeNotify(ctx, message, level);
        return;
    }
    return { content: [{ type: "text", text: message }] };
}
function formatMorphProfileHelp() {
    return [
        "Usage: /morph_profile <action> [json]",
        "Actions:",
        "- list: show local sticky-profile registry entries",
        "- list-remote: show remote Morph repos and profiles",
        "- register {json}: register local sticky metadata for an existing remote profile",
        "- remove {json}: remove only local sticky metadata",
        "- create {json}: create a remote profile and bind it locally",
        "- update {json}: open a remote profile update flow",
        "- sync {json}: sync remote repo profiles into the local registry",
        "- delete {json}: delete a remote profile and remove matching local metadata",
        "Examples:",
        "/morph_profile list",
        "/morph_profile sync {\"repoId\":\"repo_xxx\",\"repoFullName\":\"owner/repo\"}",
        "/morph_profile delete {\"profileAlias\":\"staging\"}",
    ].join("\n");
}
function parseMorphProfileCommandArgs(args) {
    const trimmed = String(args || "").trim();
    if (!trimmed)
        return { action: "list", payload: null, hasPayload: false };
    const match = trimmed.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    const action = (match?.[1] || "list").toLowerCase();
    const rest = (match?.[2] || "").trim();
    if (!rest)
        return { action, payload: null, hasPayload: false };
    try {
        return { action, payload: JSON.parse(rest), hasPayload: true };
    }
    catch (error) {
        return {
            action,
            payload: null,
            hasPayload: true,
            error: `Invalid JSON for morph_profile ${action}: ${error.message}`,
        };
    }
}
function profileIntakeFallback(pi, ctx, mode, startedMessage, fallbackMessage) {
    const started = queueProfileCommandIntake(pi, mode);
    const message = started ? startedMessage : fallbackMessage;
    return respondCommand(ctx, message, started ? "info" : "warning");
}
function handleMorphProfileList(ctx, config) {
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const entries = listMorphProfileRegistryEntries(registry);
    const message = entries.length
        ? [
            "Morph profile registry",
            `- Path: ${config.profileRegistryPath}`,
            ...entries.map((entry, index) => [
                `- ${index + 1}. ${entry.alias || entry.profileId}`,
                `  profileId: ${entry.profileId}`,
                entry.hostPattern ? `  hostPattern: ${entry.hostPattern}` : null,
                entry.repoFullName ? `  repoFullName: ${entry.repoFullName}` : null,
                entry.createdWithApiKeyFingerprint
                    ? `  apiKeyFingerprint: ${entry.createdWithApiKeyFingerprint}`
                    : null,
                entry.preferredModel ? `  preferredModel: ${entry.preferredModel}` : null,
                entry.notes ? `  notes: ${entry.notes}` : null,
            ]
                .filter(Boolean)
                .join("\n")),
        ].join("\n")
        : [
            "Morph profile registry",
            `- Path: ${config.profileRegistryPath}`,
            "- No local profile entries registered yet.",
        ].join("\n");
    return respondCommand(ctx, message, "info");
}
async function handleMorphProfileListRemote(ctx, config, clients) {
    if (!config.apiKey || !clients.morph) {
        return respondCommand(ctx, buildClientUnavailableError(clients, "configure Morph credentials before listing remote browser profiles."), "error");
    }
    const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
    const morphClient = selectedMorph?.client || clients.morph;
    const activeFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
    let repos;
    try {
        repos = await listRemoteMorphRepos(morphClient);
    }
    catch (error) {
        return respondCommand(ctx, [
            "Morph remote profiles",
            `- apiKeyFingerprint: ${activeFingerprint || "unknown"}`,
            `- listRepos failed: ${error.message}`,
        ].join("\n"), "error");
    }
    const repoBlocks = [];
    for (const repo of repos) {
        const repoId = repo.repoId || repo.id;
        let profileBlock = "  - No remote profiles";
        if (repoId) {
            try {
                const profiles = await listRemoteMorphProfiles(morphClient, repoId);
                profileBlock = profiles.length
                    ? profiles.map((profile) => `  - ${profile.name || profile.id} (${profile.id})`).join("\n")
                    : "  - No remote profiles";
            }
            catch (error) {
                profileBlock = `  - listProfiles failed: ${error.message}`;
            }
        }
        repoBlocks.push([
            `- Repo: ${repo.repoFullName || repo.fullName || repoId || "unknown"}`,
            repoId ? `  repoId: ${repoId}` : null,
            profileBlock,
        ].filter(Boolean).join("\n"));
    }
    return respondCommand(ctx, [
        "Morph remote profiles",
        `- apiKeyFingerprint: ${activeFingerprint || "unknown"}`,
        repoBlocks.length ? repoBlocks.join("\n") : "- No remote repos returned",
    ].join("\n"), "info");
}
function handleMorphProfileRegister(pi, ctx, config, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "register", "Morph profile register intake started. I will gather the minimum fields, then give you the exact register command.", "Could not start interactive intake automatically. Next step: provide profileId, alias, createdWithApiKeyFingerprint, and any optional host/model metadata.");
    }
    ensureMorphProfileRegistryFile(config.profileRegistryPath);
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const nextRegistry = upsertProfileRegistryEntry(registry, payload);
    saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
    return respondCommand(ctx, [
        "Morph profile registered",
        `- Path: ${config.profileRegistryPath}`,
        `- profileId: ${payload.profileId}`,
        payload.alias ? `- alias: ${payload.alias}` : null,
        payload.hostPattern ? `- hostPattern: ${payload.hostPattern}` : null,
        payload.createdWithApiKeyFingerprint ? `- apiKeyFingerprint: ${payload.createdWithApiKeyFingerprint}` : null,
    ].filter(Boolean).join("\n"), "info");
}
function handleMorphProfileRemove(pi, ctx, config, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "remove", "Morph profile remove intake started. I will confirm which local binding should be removed before forming the command.", "Could not start interactive intake automatically. Next step: provide profileAlias or profileId for the local binding you want to remove.");
    }
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const nextRegistry = removeProfileRegistryEntry(registry, payload);
    if (nextRegistry.removedCount === 0) {
        return respondCommand(ctx, [
            "Morph local profile remove",
            `- Path: ${config.profileRegistryPath}`,
            "- No local entry matched the requested profileId/profileAlias.",
        ].join("\n"), "warning");
    }
    saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
    return respondCommand(ctx, [
        "Morph local profile removed",
        `- Path: ${config.profileRegistryPath}`,
        payload.profileId ? `- profileId: ${payload.profileId}` : null,
        payload.profileAlias ? `- profileAlias: ${payload.profileAlias}` : null,
        `- removedLocalEntries: ${nextRegistry.removedCount}`,
        "- Remote Morph profile was not touched.",
    ].filter(Boolean).join("\n"), "info");
}
async function handleMorphProfileCreate(pi, ctx, config, clients, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "create", "Morph profile create intake started. I will gather the minimum fields, then give you the exact create command.", "Could not start interactive intake automatically. Next step: provide repoId, profile name, alias, and optional hostPattern/preferredModel so I can form the create command.");
    }
    if (!config.apiKey || !clients.morph) {
        return respondCommand(ctx, buildClientUnavailableError(clients, "configure Morph credentials before creating remote browser profiles."), "error");
    }
    const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
    const morphClient = selectedMorph?.client || clients.morph;
    const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
    let setup;
    try {
        setup = await createRemoteMorphProfile(morphClient, { name: payload.name, repoId: payload.repoId });
    }
    catch (error) {
        return respondCommand(ctx, [
            "Morph remote profile create failed",
            `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
            `- error: ${error.message}`,
        ].join("\n"), "error");
    }
    const profile = setup?.profile;
    if (!profile?.id) {
        return respondCommand(ctx, [
            "Morph remote profile create failed",
            `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
            "- error: Morph profile creation returned no profile id.",
        ].join("\n"), "error");
    }
    ensureMorphProfileRegistryFile(config.profileRegistryPath);
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const entry = buildRegistryEntryFromRemoteProfile({
        profile,
        alias: payload.alias,
        hostPattern: payload.hostPattern,
        repoFullName: payload.repoFullName,
        repoId: payload.repoId,
        preferredModel: payload.preferredModel,
        notes: payload.notes,
        createdWithApiKeyFingerprint: apiKeyFingerprint,
    });
    const nextRegistry = upsertProfileRegistryEntry(registry, entry);
    saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
    return respondCommand(ctx, [
        "Morph remote profile created",
        `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
        `- profileId: ${profile.id}`,
        profile.name ? `- name: ${profile.name}` : null,
        payload.alias ? `- alias: ${payload.alias}` : null,
        setup?.session?.debugUrl ? `- setupUrl: ${setup.session.debugUrl}` : null,
        `- registryPath: ${config.profileRegistryPath}`,
    ].filter(Boolean).join("\n"), "info");
}
async function handleMorphProfileUpdate(pi, ctx, config, clients, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "update", "Morph profile update intake started. I will ask for the target profile and only the fields you want changed.", "Could not start interactive intake automatically. Next step: provide profileAlias or profileId and the fields you want changed.");
    }
    if (!config.apiKey || !clients.morph) {
        return respondCommand(ctx, buildClientUnavailableError(clients, "configure Morph credentials before updating remote browser profiles."), "error");
    }
    const resolution = resolveProfileExecution(config, payload);
    if (!resolution.ok) {
        return respondCommand(ctx, `Morph remote profile update failed: ${resolution.reason}`, "error");
    }
    const selectedMorph = clients.morph.withSelectedApiKey?.(resolution.selectedApiKey || null);
    const morphClient = selectedMorph?.client || clients.morph;
    const editSession = await updateRemoteMorphProfile(morphClient, resolution.profile.profileId);
    const requestedChanges = [
        payload.alias !== undefined ? `alias -> ${payload.alias}` : null,
        payload.hostPattern !== undefined ? `hostPattern -> ${payload.hostPattern}` : null,
        payload.repoFullName !== undefined ? `repoFullName -> ${payload.repoFullName}` : null,
        payload.preferredModel !== undefined ? `preferredModel -> ${payload.preferredModel}` : null,
        payload.notes !== undefined ? `notes -> ${payload.notes}` : null,
    ].filter(Boolean);
    return respondCommand(ctx, [
        "Morph remote profile update session ready",
        `- profileId: ${resolution.profile.profileId}`,
        resolution.profile.alias ? `- alias: ${resolution.profile.alias}` : null,
        editSession?.session?.debugUrl ? `- setupUrl: ${editSession.session.debugUrl}` : null,
        requestedChanges.length ? `- pendingLocalMetadata: ${requestedChanges.join(", ")}` : null,
        `- registryPath: ${config.profileRegistryPath}`,
        "- Local registry was not rewritten yet. After the remote update is confirmed, run /morph_profile register or /morph_profile sync to persist matching local metadata.",
    ].filter(Boolean).join("\n"), "info");
}
async function handleMorphProfileSync(pi, ctx, config, clients, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "sync", "Morph profile sync intake started. I will gather the repo context, then give you the exact sync command.", "Could not start interactive intake automatically. Next step: provide repoId and any optional defaults like repoFullName or hostPattern.");
    }
    if (!config.apiKey || !clients.morph) {
        return respondCommand(ctx, buildClientUnavailableError(clients, "configure Morph credentials before syncing remote browser profiles."), "error");
    }
    const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
    const morphClient = selectedMorph?.client || clients.morph;
    const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
    let profiles;
    try {
        profiles = await listRemoteMorphProfiles(morphClient, payload.repoId);
    }
    catch (error) {
        return respondCommand(ctx, [
            "Morph profiles sync failed",
            `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
            `- repoId: ${payload.repoId}`,
            `- error: ${error.message}`,
        ].join("\n"), "error");
    }
    ensureMorphProfileRegistryFile(config.profileRegistryPath);
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const nextRegistry = mergeRemoteProfilesIntoRegistry(registry, profiles, {
        repoId: payload.repoId,
        repoFullName: payload.repoFullName,
        hostPattern: payload.hostPattern,
        preferredModel: payload.preferredModel,
        notes: payload.notes,
        createdWithApiKeyFingerprint: apiKeyFingerprint,
    });
    saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
    return respondCommand(ctx, [
        "Morph profiles synced",
        `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
        `- repoId: ${payload.repoId}`,
        payload.repoFullName ? `- repoFullName: ${payload.repoFullName}` : null,
        `- remoteProfiles: ${profiles.length}`,
        `- registryPath: ${config.profileRegistryPath}`,
    ].filter(Boolean).join("\n"), "info");
}
async function handleMorphProfileDelete(pi, ctx, config, clients, payload, hasPayload) {
    if (!hasPayload) {
        return profileIntakeFallback(pi, ctx, "delete", "Morph profile delete intake started. I will confirm which profile should be removed before forming the delete command.", "Could not start interactive intake automatically. Next step: provide profileAlias or profileId for the profile you want to delete.");
    }
    if (!config.apiKey || !clients.morph) {
        return respondCommand(ctx, buildClientUnavailableError(clients, "configure Morph credentials before deleting remote browser profiles."), "error");
    }
    const resolution = resolveProfileExecution(config, payload);
    if (!resolution.ok) {
        return respondCommand(ctx, `Morph remote profile delete failed: ${resolution.reason}`, "error");
    }
    const selectedMorph = clients.morph.withSelectedApiKey?.(resolution.selectedApiKey || null);
    const morphClient = selectedMorph?.client || clients.morph;
    const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
    try {
        await deleteRemoteMorphProfile(morphClient, resolution.profile.profileId);
    }
    catch (error) {
        return respondCommand(ctx, [
            "Morph remote profile delete failed",
            `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
            `- profileId: ${resolution.profile.profileId}`,
            `- error: ${error.message}`,
        ].join("\n"), "error");
    }
    const registry = loadMorphProfileRegistry(config.profileRegistryPath);
    const nextRegistry = removeProfileRegistryEntry(registry, payload);
    saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
    return respondCommand(ctx, [
        "Morph remote profile deleted",
        `- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
        `- profileId: ${resolution.profile.profileId}`,
        resolution.profile.alias ? `- alias: ${resolution.profile.alias}` : null,
        `- removedLocalEntries: ${nextRegistry.removedCount}`,
    ].filter(Boolean).join("\n"), "info");
}
async function updateMorphSettingInteractively(ctx, cwd) {
    const choice = await ctx.ui.select("Morph settings", [
        "Routing edit mode",
        "Routing codebase search mode",
        "Routing GitHub search mode",
        "Fallback to native tools",
    ]);
    if (!choice)
        return null;
    if (choice === "Fallback to native tools") {
        const next = await ctx.ui.select("Fallback to native tools", ["true", "false"]);
        if (!next)
            return null;
        const path = saveMorphConfig({ routing: { fallbackToNativeTools: next === "true" } }, cwd);
        return `Updated ${path}: routing.fallbackToNativeTools = ${next}`;
    }
    const next = await ctx.ui.select(choice, ["prefer", "strong", "force"]);
    if (!next)
        return null;
    const key = choice === "Routing edit mode"
        ? "editMode"
        : choice === "Routing codebase search mode"
            ? "codebaseSearchMode"
            : "githubSearchMode";
    const path = saveMorphConfig({ routing: { [key]: next } }, cwd);
    return `Updated ${path}: routing.${key} = ${next}`;
}
export async function registerMorphExtension(pi) {
    const configFile = ensureMorphConfigFile(process.cwd());
    let config = getMorphConfig(process.cwd());
    const runningInSubagentChild = isSubagentChildProcess();
    const runtimeConfig = runningInSubagentChild
        ? { ...config, autoCompactEnabled: false }
        : config;
    const statsEnabled = !runningInSubagentChild && runtimeConfig.statsDashboard?.enabled === true;
    if (statsEnabled && !runtimeConfig.statsDashboard.token) {
        saveMorphConfig({ statsDashboard: { token: buildStableStatsToken() } }, process.cwd());
        config = getMorphConfig(process.cwd());
    }
    if (!runningInSubagentChild) {
        ensureGlobalMorphAgentInstructionSafely(config);
    }
    const clients = await createClients(runtimeConfig);
    const autoCompactStates = new Map();
    const getRuntimeStatus = () => {
        let proactiveAutoCompact = "inactive";
        let proactiveAutoCompactDetails = "none";
        for (const state of autoCompactStates.values()) {
            const status = formatProactiveAutoCompactStatus(state);
            const details = formatProactiveAutoCompactDetails(state);
            if (status === "running") {
                proactiveAutoCompact = status;
                proactiveAutoCompactDetails = details;
                break;
            }
            if (status === "armed") {
                proactiveAutoCompact = status;
                proactiveAutoCompactDetails = details;
                continue;
            }
            if (status === "cooldown / waiting to re-arm" &&
                proactiveAutoCompact !== "armed") {
                proactiveAutoCompact = status;
                proactiveAutoCompactDetails = details;
            }
        }
        return { proactiveAutoCompact, proactiveAutoCompactDetails };
    };
    const statsConfig = buildStatsDashboardConfig({
        ...(runtimeConfig.statsDashboard || {}),
        getRuntimeStatus,
    });
    let statsServer = null;
    let statsServerError = null;
    let activeSessionCount = 0;
    let statsServerStarting = null;
    // State machine: stopped | starting | running | external | dead
    let statsServerState = "stopped";
    const STATS_RESTART_DELAY_MS = 200; // Delay to avoid TIME_WAIT
    const setMorphFooterStatus = (ctx) => {
        if (!ctx?.hasUI)
            return;
        safeSetStatus(ctx, "morph", formatFooterStatus(runtimeConfig, getRuntimeStatus().proactiveAutoCompact));
    };
    const setStatsServerError = (error) => {
        const detail = error instanceof Error ? error.message : String(error);
        statsServerError = `Morph stats dashboard failed: ${detail}`;
    };
    if (runningInSubagentChild) {
        if (runtimeConfig.fastApplyEnabled) {
            pi.registerTool(buildMorphFastApplyTool(runtimeConfig, clients));
        }
        if (runtimeConfig.warpgrepEnabled) {
            pi.registerTool(buildWarpGrepTool(runtimeConfig, clients));
        }
        if (runtimeConfig.warpgrepGithubEnabled) {
            pi.registerTool(buildWarpGrepGithubTool(runtimeConfig, clients));
        }
        if (runtimeConfig.browserUrlEnabled) {
            pi.registerTool(buildMorphBrowserUrlTool(runtimeConfig, clients));
        }
        if (runtimeConfig.previewPrEnabled) {
            pi.registerTool(buildMorphGlancePrTool(runtimeConfig, clients));
        }
        return;
    }
    // Internal: create new server instance
    const createStatsServer = async () => {
        const server = await createStatsDashboardServer(statsConfig);
        statsServerState = "running";
        return server;
    };
    // Internal: mark as external (port already in use by another process)
    const markStatsServerExternal = () => {
        statsServer = {
            url: `http://${statsConfig.host}:${statsConfig.port}/?token=${encodeURIComponent(statsConfig.token)}`,
            external: true,
        };
        statsServerError = null;
        statsServerState = "external";
        return statsServer;
    };
    // Start server if not running (for initial auto-startup, non-blocking)
    const ensureStatsServerStarted = async () => {
        if (!statsEnabled) {
            return null;
        }
        // Already running or has pending start - wait for it
        if (statsServer || statsServerStarting) {
            if (statsServerStarting) {
                return statsServerStarting;
            }
            return statsServer;
        }
        if (statsServerStarting) {
            return statsServerStarting;
        }
        // Acquire mutex lock
        statsServerState = "starting";
        statsServerStarting = (async () => {
            try {
                statsServer = await createStatsServer();
                return statsServer;
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                if (detail.includes("EADDRINUSE")) {
                    // Port busy = another instance running, attach to it
                    return markStatsServerExternal();
                }
                statsServerState = "dead";
                setStatsServerError(error);
                return null;
            }
            finally {
                statsServerStarting = null;
            }
        })();
        return statsServerStarting;
    };
    // Restart server - close existing and start fresh (for /morph_stats command)
    const restartStatsServer = async () => {
        if (!statsEnabled) {
            return null;
        }
        // Wait for any in-progress start to complete first (acquire mutex)
        if (statsServerStarting) {
            await statsServerStarting;
        }
        // Close existing server if we own it
        if (statsServer && !statsServer.external) {
            await statsServer.close().catch(() => { });
        }
        // Reset state
        statsServer = null;
        statsServerError = null;
        statsServerState = "starting";
        statsServerStarting = null;
        // Small delay to allow port to be released (TIME_WAIT)
        await new Promise((resolve) => setTimeout(resolve, STATS_RESTART_DELAY_MS));
        // Acquire mutex and start fresh
        statsServerStarting = (async () => {
            try {
                statsServer = await createStatsServer();
                return statsServer;
            }
            catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                if (detail.includes("EADDRINUSE")) {
                    // Port busy after restart = another instance running, attach to it
                    return markStatsServerExternal();
                }
                statsServerState = "dead";
                setStatsServerError(error);
                return null;
            }
            finally {
                statsServerStarting = null;
            }
        })();
        return statsServerStarting;
    };
    // Get current stats server status (for debugging)
    const getStatsServerStatus = () => {
        return {
            state: statsServerState,
            url: statsServer?.url || null,
            isExternal: statsServer?.external || false,
            isStarting: !!statsServerStarting,
            error: statsServerError,
        };
    };
    if (statsEnabled) {
        // Run cleanup non-blocking in background
        cleanupExpiredStats(statsConfig.storagePath, statsConfig.retentionDays).catch((error) => {
            // Silently log - don't show error for background cleanup
            console.error("[Morph] Stats cleanup error:", error.message);
        });
        // Start stats server non-blocking
        ensureStatsServerStarted().catch((error) => {
            setStatsServerError(error);
        });
    }
    const forceMorphCompactRef = { value: false };
    const strictMorphCompactRef = { value: false };
    const morphCompactHandler = createMorphCompactHandler(forceMorphCompactRef, strictMorphCompactRef, safeNotify);
    let modelContextTokens = 128000;
    if (config.fastApplyEnabled) {
        pi.registerTool(buildMorphFastApplyTool(config, clients));
    }
    if (config.warpgrepEnabled) {
        pi.registerTool(buildWarpGrepTool(config, clients));
    }
    if (config.warpgrepGithubEnabled) {
        pi.registerTool(buildWarpGrepGithubTool(config, clients));
    }
    if (config.browserUrlEnabled) {
        pi.registerTool(buildMorphBrowserUrlTool(config, clients));
    }
    if (config.previewPrEnabled) {
        pi.registerTool(buildMorphGlancePrTool(config, clients));
    }
    pi.on("session_start", async (_event, ctx) => {
        activeSessionCount += 1;
        if (statsEnabled && !statsServer) {
            // Start stats server non-blocking on session start
            ensureStatsServerStarted().catch((error) => {
                setStatsServerError(error);
            });
        }
        autoCompactStates.set(getSessionKey(ctx), createAutoCompactState());
        if (ctx.hasUI) {
            setMorphFooterStatus(ctx);
            if (configFile.created && configFile.path) {
                safeNotify(ctx, `Created Morph config at ${configFile.path}`, "info");
            }
            if (statsServerError) {
                safeNotify(ctx, statsServerError, "warning");
            }
        }
    });
    pi.on("session_shutdown", async (_event, ctx) => {
        if (ctx.hasUI) {
            safeSetStatus(ctx, "morph", undefined);
        }
        activeSessionCount = Math.max(0, activeSessionCount - 1);
        autoCompactStates.delete(getSessionKey(ctx));
        // Don't stop stats server - keep it running for next session
    });
    pi.on("before_agent_start", async (event) => {
        modelContextTokens = event.model?.contextWindow || modelContextTokens;
        const hint = buildMorphSystemRoutingHint(config);
        if (!hint || event.systemPrompt.includes("Morph plugin routing hints:")) {
            return;
        }
        return {
            systemPrompt: `${event.systemPrompt}\n\n${hint}`,
        };
    });
    pi.on("tool_call", async (event) => {
        if (event.toolName === "morph_fastapply") {
            event.input.code_edit = normalizeCodeEditInput(event.input.code_edit || "");
        }
    });
    pi.on("tool_result", async (event, ctx) => {
        if (![
            "morph_fastapply",
            "morph_browser_test_url",
            "morph_preview_test_pr",
            "warpgrep_codebase_search",
            "warpgrep_github_search",
        ].includes(event.toolName)) {
            return;
        }
        const mergedDetails = {
            ...(event.details || {}),
            provider: "morph",
            baseUrl: config.baseUrl || DEFAULT_MORPH_BASE_URL,
        };
        if (statsEnabled &&
            !(event.toolName === "morph_fastapply" && mergedDetails.dryRun)) {
            const eventStatus = event.isError ? "error" : "ok";
            await appendStatsEvent(statsConfig.storagePath, buildStatsEvent({
                kind: "tool",
                tool: event.toolName,
                status: eventStatus,
                cwd: ctx?.cwd || process.cwd(),
                apiKey: resolveStatsApiKey(config, mergedDetails),
                details: mergedDetails,
                error: event.isError ? summarizeResultText(event) : undefined,
            }), statsConfig.retentionDays);
        }
        return {
            details: mergedDetails,
        };
    });
    pi.on("model_select", async (event) => {
        modelContextTokens = event.model?.contextWindow || modelContextTokens;
    });
    pi.on("message_end", async (event, ctx) => {
        if (!["assistant", "toolResult"].includes(event.message?.role))
            return;
        const sessionKey = getSessionKey(ctx);
        const autoCompactState = autoCompactStates.get(sessionKey) || createAutoCompactState();
        autoCompactStates.set(sessionKey, autoCompactState);
        let shouldForceForError = event.message?.role === "assistant" && shouldForceCompactForAssistantError({
            config,
            clients,
            message: event.message,
            state: autoCompactState,
            forceMorphCompactRef,
            strictMorphCompactRef,
        });
        if (!shouldForceForError && event.message?.role === "assistant" && canForceCompactForAssistantError({
            config,
            clients,
            message: event.message,
            state: autoCompactState,
            forceMorphCompactRef,
            strictMorphCompactRef,
        })) {
            const classification = await classifyAssistantErrorWithFastModel(config, clients, getAssistantErrorText(event.message));
            shouldForceForError = shouldAcceptFastModelContextOverflow(config, classification);
            if (classification) {
                autoCompactState.lastDecision = shouldForceForError
                    ? "scheduled: ai-classified context-overflow"
                    : `blocked: ai-classified ${classification.category}`;
                autoCompactState.lastError = classification.reason || "";
            }
        }
        if (shouldForceForError) {
            autoCompactState.lastDecision = "scheduled: context-overflow";
            autoCompactState.lastTriggerReason = "context-overflow";
            autoCompactState.lastSkipReason = "";
            autoCompactState.lastError = "";
        }
        if (!shouldForceForError &&
            !shouldTriggerProactiveCompact({
                config,
                clients,
                ctx,
                modelContextTokens,
                state: autoCompactState,
                forceMorphCompactRef,
                strictMorphCompactRef,
            })) {
            return;
        }
        scheduleProactiveCompact(pi, autoCompactState, ctx, setMorphFooterStatus, {
            reason: shouldForceForError ? "context-overflow" : "threshold",
            notify: safeNotify,
            buildContinuationPrompt: (result) => buildSmartContinuationPrompt(config, clients, {
                summary: result?.summary || "",
                recentMessages: getMessagesFromSessionBranch(ctx),
            }),
        });
        setMorphFooterStatus(ctx);
    });
    pi.on("session_before_compact", async (event, ctx) => {
        const forceMorphCompact = forceMorphCompactRef.value;
        const strictMorphCompact = strictMorphCompactRef.value;
        const sessionKey = getSessionKey(ctx);
        const autoCompactState = autoCompactStates.get(sessionKey) || createAutoCompactState();
        autoCompactStates.set(sessionKey, autoCompactState);
        autoCompactState.compactionInProgress = true;
        setMorphFooterStatus(ctx);
        try {
            const result = await runMorphCompaction(event, ctx, config, clients, modelContextTokens, { force: forceMorphCompact, strict: strictMorphCompact, notify: safeNotify });
            forceMorphCompactRef.value = false;
            strictMorphCompactRef.value = false;
            autoCompactState.inFlight = false;
            autoCompactState.compactionInProgress = false;
            autoCompactState.lastCompletionAt = Date.now();
            updateAutoCompactStateSnapshot(autoCompactState, readAutoCompactSnapshot({
                config,
                clients,
                ctx,
                modelContextTokens,
                branchEntries: event.branchEntries,
            }), result ? "completed" : "skipped: no compaction result", forceMorphCompact ? "manual" : "auto");
            autoCompactState.armed = false;
            if (result?.stats) {
                autoCompactState.lastCompactStats = result.stats;
                if (ctx.hasUI) {
                    safeNotify(ctx, `Morph compact saved ${result.stats.savedChars} chars; total ${result.stats.totalChars}, compactable ${result.stats.inputChars}, kept ${result.stats.keptChars}, estimated post-compact ${result.stats.estimatedPostCompactChars}, target ${result.stats.targetChars}, mode ${result.stats.mode}, passes ${result.stats.passes}, limit ${result.stats.limitReason}.`, result.stats.aboveTarget ? "warning" : "info");
                }
            }
            setMorphFooterStatus(ctx);
            if (!result)
                return;
            if (statsEnabled) {
                await appendStatsEvent(statsConfig.storagePath, buildStatsEvent({
                    kind: "compact",
                    tool: "compact",
                    status: "ok",
                    cwd: ctx?.cwd || process.cwd(),
                    apiKey: resolveStatsApiKey(config, result.stats),
                    details: result.stats,
                }), statsConfig.retentionDays);
            }
            return {
                compaction: result.compaction,
            };
        }
        catch (error) {
            const message = error?.message || String(error);
            forceMorphCompactRef.value = false;
            strictMorphCompactRef.value = false;
            autoCompactState.inFlight = false;
            autoCompactState.compactionInProgress = false;
            autoCompactState.lastSkipAt = Date.now();
            autoCompactState.lastDecision = `error: ${message}`;
            autoCompactState.lastError = message;
            setMorphFooterStatus(ctx);
            if (forceMorphCompact && isExpectedMorphCompactionSkip(message)) {
                if (ctx.hasUI) {
                    safeNotify(ctx, `Morph compact skipped: ${message}`, "info");
                }
                return;
            }
            throw error;
        }
    });
    pi.registerCommand("morph_status", {
        description: "Show Morph plugin configuration status and test the configured Morph API key",
        handler: async (_args, ctx) => {
            if (ctx.hasUI) {
                safeNotify(ctx, "Running Morph API live test...", "info");
            }
            const apiProbeStatus = await probeMorphApi(config, clients);
            const runtimeStatus = getRuntimeStatus();
            const proactiveAutoCompactStatus = runtimeStatus.proactiveAutoCompact;
            const lines = buildStatusLines(config, clients, configFile, apiProbeStatus, proactiveAutoCompactStatus);
            lines.push(`Proactive auto compact details: ${runtimeStatus.proactiveAutoCompactDetails}`);
            const message = formatStatusMessage(lines);
            if (ctx.hasUI) {
                safeNotify(ctx, message, "info");
            }
        },
    });
    if (statsEnabled) {
        pi.registerCommand("morph_stats", {
            description: "Restart Morph stats server and open dashboard in browser",
            handler: async (_args, ctx) => {
                // Use dedicated restart function
                statsServer = await restartStatsServer();
                const events = await readStatsEvents(statsConfig.storagePath);
                const summary = summarizeStats(events);
                const message = statsServer
                    ? [
                        "Morph stats dashboard",
                        `- URL: ${statsServer.url}`,
                        `- Host: ${statsConfig.host}`,
                        `- Port: ${statsConfig.port}`,
                        `- Storage: ${statsConfig.storagePath}`,
                        `- Total calls: ${summary.totalCalls}`,
                        `- Edited files: ${summary.totalEditedFiles}`,
                        `- Compact savings chars: ${summary.compactSavingsChars}`,
                        statsConfig.host === "127.0.0.1"
                            ? `- SSH: forward with ssh -L ${statsConfig.port}:127.0.0.1:${statsConfig.port} <host>`
                            : `- Network bind: ${statsConfig.host}`,
                    ].join("\n")
                    : [
                        "Morph stats dashboard",
                        `- Status: unavailable`,
                        `- Reason: ${statsServerError || "server failed to start"}`,
                        `- Storage: ${statsConfig.storagePath}`,
                        `- Total calls: ${summary.totalCalls}`,
                        `- Edited files: ${summary.totalEditedFiles}`,
                        `- Compact savings chars: ${summary.compactSavingsChars}`,
                    ].join("\n");
                // Always open browser when command is run
                if (statsServer) {
                    const openResult = await tryOpenUrl(statsServer.url);
                    if (!openResult.ok && ctx.hasUI) {
                        safeNotify(ctx, `Could not auto-open browser: ${openResult.reason}`, "warning");
                    }
                }
                if (ctx.hasUI) {
                    safeNotify(ctx, message, "info");
                    return;
                }
                return { content: [{ type: "text", text: message }] };
            },
        });
    }
    pi.registerCommand("morph_settings", {
        description: "Interactively update Morph routing settings",
        handler: async (_args, ctx) => {
            if (!ctx.hasUI) {
                return;
            }
            const result = await updateMorphSettingInteractively(ctx, process.cwd());
            if (result) {
                safeNotify(ctx, result, "info");
                safeNotify(ctx, "Restart or reload the extension/session to pick up updated Morph settings and refresh Morph clients if credentials or key files changed.", "info");
            }
        },
    });
    pi.registerCommand("morph_selftest", {
        description: "Run real Morph self-tests against FastApply, WarpGrep, GitHub search, and compact",
        handler: async (_args, ctx) => {
            if (ctx.hasUI) {
                safeNotify(ctx, "Running Morph self-test...", "info");
            }
            const results = await runMorphSelfTest(config, clients, process.cwd());
            const message = formatSelfTestMessage(results);
            if (ctx.hasUI) {
                safeNotify(ctx, message, "info");
            }
        },
    });
    pi.registerCommand("morph_test_keys", {
        description: "Test all configured Morph API keys and quarantine invalid keys for the cooldown window",
        handler: async (_args, ctx) => {
            if (ctx.hasUI) {
                safeNotify(ctx, "Testing all Morph API keys...", "info");
                safeSetStatus(ctx, "morph_test_keys", `0/${config.apiKeys?.length || 0}`);
            }
            let testedCount = 0;
            let okCount = 0;
            let invalidCount = 0;
            let failedCount = 0;
            const message = (await testAllMorphApiKeys(config, clients, (progress) => {
                if (!ctx.hasUI)
                    return;
                if (progress.phase === "running") {
                    safeSetStatus(ctx, "morph_test_keys", `${progress.index}/${progress.total} testing ${progress.fingerprint}`);
                    return;
                }
                if (progress.phase === "result") {
                    testedCount += 1;
                    if (progress.status === "ok")
                        okCount += 1;
                    else if (["invalid", "rate_limited"].includes(progress.status))
                        invalidCount += 1;
                    else
                        failedCount += 1;
                    safeSetStatus(ctx, "morph_test_keys", `${progress.index}/${progress.total} ${progress.status}`);
                    if (progress.status !== "ok") {
                        safeNotify(ctx, progress.line, progress.status === "invalid" ? "warning" : "error");
                    }
                }
            })).join("\n");
            if (ctx.hasUI) {
                const finalSummary = `done: ${testedCount} tested, ${okCount} valid, ${invalidCount} invalid/rate-limited, ${failedCount} failed`;
                safeSetStatus(ctx, "morph_test_keys", finalSummary);
                safeNotify(ctx, `${message}\n${finalSummary}`, "info");
                return;
            }
            return { content: [{ type: "text", text: message }] };
        },
    });
    pi.registerCommand("morph_profile", {
        description: "Manage Morph browser profiles: list, list-remote, register, remove, create, update, sync, delete",
        handler: async (args, ctx) => {
            const parsed = parseMorphProfileCommandArgs(args);
            if (parsed.error) {
                return respondCommand(ctx, parsed.error, "error");
            }
            const action = parsed.action || "list";
            const payload = parsed.payload;
            switch (action) {
                case "list":
                    return handleMorphProfileList(ctx, config);
                case "list-remote":
                case "remote-list":
                    return handleMorphProfileListRemote(ctx, config, clients);
                case "register":
                    return handleMorphProfileRegister(pi, ctx, config, payload, parsed.hasPayload);
                case "remove":
                case "local-remove":
                    return handleMorphProfileRemove(pi, ctx, config, payload, parsed.hasPayload);
                case "create":
                    return handleMorphProfileCreate(pi, ctx, config, clients, payload, parsed.hasPayload);
                case "update":
                    return handleMorphProfileUpdate(pi, ctx, config, clients, payload, parsed.hasPayload);
                case "sync":
                    return handleMorphProfileSync(pi, ctx, config, clients, payload, parsed.hasPayload);
                case "delete":
                    return handleMorphProfileDelete(pi, ctx, config, clients, payload, parsed.hasPayload);
                case "help":
                    return respondCommand(ctx, formatMorphProfileHelp(), "info");
                default:
                    return respondCommand(ctx, `Unknown morph_profile action: ${action}\n\n${formatMorphProfileHelp()}`, "error");
            }
        },
    });
    pi.registerCommand("morph_autotest", {
        description: "Start interactive Morph autotest intake or build and optionally execute a browser autotest plan. Supports JSON context or CLI-style flags: --target, --prd, --focus, --mode, --yes, --output, --baseline, --mark-baseline, --exit-zero, --auth-profile, --execute.",
        handler: async (args, _ctx) => {
            const trimmed = String(args || "").trim();
            // Empty args → interactive question flow
            if (!trimmed) {
                const prompt = buildMorphAutotestLauncherPrompt();
                try {
                    pi.sendUserMessage(prompt, { deliverAs: "followUp", triggerTurn: true });
                    return {
                        content: [{
                                type: "text",
                                text: "Morph autotest intake started. I will collect only the missing preflight context, confirm the PRD baseline, and stop before any browser run until the target is ready.",
                            }],
                    };
                }
                catch (error) {
                    return {
                        content: [{
                                type: "text",
                                text: `Could not start morph_autotest intake automatically: ${error?.message || String(error)}. Next step: invoke the morph-autotest skill manually and collect target, PRD markdown, focus, auth needs, and preflight blockers before running browser tools.`,
                            }],
                    };
                }
            }
            // Flag-style args (--key value) → parse as CLI flags for headless mode
            if (trimmed.startsWith("--")) {
                const payload = parseAutotestCliArgs(trimmed);
                if (payload._parseError) {
                    return { content: [{ type: "text", text: `morph_autotest: ${payload._parseError}` }] };
                }
                // Load PRD file if --prd was provided
                if (payload.prd) {
                    try {
                        const prdContent = await readFile(payload.prd);
                        payload.prdMarkdown = prdContent;
                    }
                    catch (err) {
                        return { content: [{ type: "text", text: `morph_autotest: could not read PRD file "${payload.prd}": ${String(err)}` }] };
                    }
                }
                return runAutotestPlan(pi, payload);
            }
            // JSON context
            let payload;
            try {
                payload = JSON.parse(trimmed);
            }
            catch (error) {
                return { content: [{ type: "text", text: `Invalid JSON for morph_autotest: ${error.message}` }] };
            }
            // Load PRD file if prd field is a file path (not inline markdown)
            if (payload.prd && !payload.prdMarkdown) {
                try {
                    const prdContent = await readFile(payload.prd);
                    payload.prdMarkdown = prdContent;
                }
                catch {
                    // File not found — pass prd as-is; let buildAutotestPreflight report the issue
                }
            }
            return runAutotestPlan(pi, payload);
        },
    });
    // --- Phase 5: Persistence layer ---
    const AUTOTEST_STORE_DIR = ".morph/autotest";
    const AUTH_PROFILES_FILE = `${AUTOTEST_STORE_DIR}/auth-profiles.json`;
    async function ensureAutotestStoreDir() {
        await mkdir(AUTOTEST_STORE_DIR, { recursive: true });
    }
    async function saveAutotestRunManifest(report) {
        try {
            await ensureAutotestStoreDir();
            const runDir = `${AUTOTEST_STORE_DIR}/runs/${report.runId}`;
            await mkdir(runDir, { recursive: true });
            await writeFile(`${runDir}/manifest.json`, JSON.stringify(report, null, 2));
        }
        catch {
            // Persistence failure is non-fatal — do not crash the run
        }
    }
    async function saveAutotestAuthProfile(payload) {
        if (!payload.authProfile || payload.execute !== true)
            return;
        try {
            await ensureAutotestStoreDir();
            let profiles = [];
            try {
                profiles = JSON.parse(await readFile(AUTH_PROFILES_FILE));
            }
            catch {
                profiles = [];
            }
            const existing = profiles.findIndex((p) => p.target === payload.target);
            const entry = {
                target: payload.target,
                strategy: "profileAlias",
                profileAlias: payload.authProfile,
                notes: `Validated via morph-autotest at ${new Date().toISOString()}`,
                lastValidated: new Date().toISOString(),
            };
            if (existing >= 0) {
                profiles[existing] = entry;
            }
            else {
                profiles.push(entry);
            }
            await writeFile(AUTH_PROFILES_FILE, JSON.stringify(profiles, null, 2));
        }
        catch {
            // Persistence failure is non-fatal
        }
    }
    // Wire persistence after each execution run
    // (wrapped in a helper so runAutotestPlan return value triggers it)
    const originalRunAutotestPlan = runAutotestPlan;
    /** @param {any} p */
    async function runAutotestPlanWithPersistence(p, payload) {
        const result = await originalRunAutotestPlan(p, payload);
        // result.content[0].text is either markdown or JSON
        if (payload.execute === true) {
            try {
                const json = JSON.parse(result.content[0].text);
                if (json.runId) {
                    await saveAutotestRunManifest(json);
                    await saveAutotestAuthProfile(payload);
                }
            }
            catch {
                // Not JSON or no runId — skip persistence
            }
        }
        return result;
    }
    pi.registerCommand("morph_compact", {
        description: "Trigger compaction immediately and require the Morph compaction path",
        handler: morphCompactHandler,
    });
    /**
     * Parse CLI-style arguments into a payload object (Phase 6 headless mode).
     * Example: --target https://staging.example.com --mode smoke --yes --output json
     */
    function parseAutotestCliArgs(args) {
        const result = {};
        let i = 0;
        const tokens = args.trim().split(/\s+/);
        const booleanFlags = new Set([
            "yes", "auto", "baseline", "mark-baseline", "markBaseline",
            "exit-zero", "exitZero", "execute",
        ]);
        const stringFlags = new Set([
            "target", "prd", "focus", "mode", "output",
            "auth-profile", "authProfile", "baseline-run-id", "baselineRunId",
            "expected-outcome", "expectedOutcome", "risk-area", "riskArea",
            "target-url", "targetUrl", "prd-markdown", "prdMarkdown",
        ]);
        while (i < tokens.length) {
            const token = tokens[i];
            if (!token.startsWith("--")) {
                i++;
                continue;
            }
            const normalized = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (booleanFlags.has(normalized)) {
                result[normalized] = true;
                i++;
            }
            else if (stringFlags.has(normalized)) {
                const next = tokens[i + 1];
                if (!next || next.startsWith("--")) {
                    return { _parseError: `Flag ${token} requires a value` };
                }
                result[normalized] = next;
                i += 2;
            }
            else {
                return { _parseError: `Unknown flag: ${token}` };
            }
        }
        if (result.authProfile && !result.auth) {
            result.auth = { profileAlias: result.authProfile };
        }
        if (result.prd && !result.prdMarkdown) {
            result.prdMarkdown = result.prd;
        }
        return result;
    }
    /**
     * Shared execution path for both CLI flags and JSON context.
     * `pi` is passed explicitly so the function can live at module level.
     */
    async function runAutotestPlan(pi, payload) {
        const context = createAutotestContext(payload);
        const executionPlan = buildAutotestExecutionPlan(context);
        const browserTool = payload.execute === true
            ? pi.tools.find((t) => t.name === "morph_browser_test_url")
            : null;
        const shouldExecute = !!browserTool;
        const results = [];
        for (const run of executionPlan.runs) {
            if (!executionPlan.preflight.ok) {
                results.push({
                    name: run.subflow.name, goal: run.subflow.goal,
                    status: "BLOCKED", summary: run.input.task,
                    artifacts: [], prdAlignment: "blocked",
                    nextAction: `Resolve preflight blockers before running ${run.subflow.name}.`,
                });
                continue;
            }
            if (!shouldExecute || !browserTool) {
                results.push({
                    name: run.subflow.name, goal: run.subflow.goal,
                    status: shouldExecute ? "BLOCKED" : "PLANNED",
                    summary: run.input.task, artifacts: [],
                    prdAlignment: shouldExecute ? "blocked" : "planned",
                    nextAction: shouldExecute
                        ? `Morph browser tool is unavailable for ${run.subflow.name}.`
                        : `Execute subflow ${run.subflow.name} with morph_browser_test_url.`,
                });
                continue;
            }
            const toolResult = await browserTool.execute("morph-autotest", run.input, null, null, {});
            let codeSearchResult = "";
            if ((toolResult?.isError || toolResult?.data?.success === false) && pi.tools.find((t) => t.name === "warpgrep_codebase_search")) {
                const codeSearchTool = pi.tools.find((t) => t.name === "warpgrep_codebase_search");
                const query = buildAutotestCodeSearchQuery(run, context);
                try {
                    const searchResult = await codeSearchTool.execute("morph-autotest-code-search", { search_term: query }, null, null, {});
                    codeSearchResult = searchResult?.content?.[0]?.text || "";
                }
                catch {
                    codeSearchResult = "";
                }
            }
            results.push(mapAutotestToolResult(run, toolResult, context, codeSearchResult));
        }
        const reportContent = context.output === "json"
            ? JSON.stringify(buildAutotestJSONReport({ context, preflight: executionPlan.preflight, authPath: executionPlan.authPath, results }), null, 2)
            : buildAutotestMarkdownReport({ context, preflight: executionPlan.preflight, authPath: executionPlan.authPath, results });
        return { content: [{ type: "text", text: reportContent }] };
    }
}
