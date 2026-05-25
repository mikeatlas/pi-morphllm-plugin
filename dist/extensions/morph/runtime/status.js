export function formatProactiveAutoCompactStatus(state) {
    if (!state)
        return "inactive (no active session state)";
    if (state.compactionInProgress || state.inFlight)
        return "running";
    if (!state.armed)
        return "cooldown / waiting to re-arm";
    return "armed";
}
export function formatProactiveAutoCompactDetails(state) {
    if (!state)
        return "none";
    const measured = Number.isFinite(state.lastMeasuredChars) ? state.lastMeasuredChars : 0;
    const threshold = Number.isFinite(state.lastThresholdChars) ? state.lastThresholdChars : 0;
    const percent = threshold > 0 ? Math.round((measured / threshold) * 100) : 0;
    const parts = buildAutoCompactDetailParts(state, measured, threshold, percent);
    appendLastCompactStats(parts, state.lastCompactStats);
    return parts.join(" | ");
}
function buildAutoCompactDetailParts(state, measured, threshold, percent) {
    const chars = `chars=${measured}/${threshold}${threshold > 0 ? ` (${percent}%)` : ""}`;
    const parts = [`status=${formatProactiveAutoCompactStatus(state)}`, `source=${state.lastSnapshotSource || "none"}`, `entries=${state.lastEntryCount || 0}`, `messages=${state.lastMessageCount || 0}`, chars, `decision=${state.lastDecision || "unknown"}`];
    if (state.lastTriggerReason)
        parts.push(`trigger=${state.lastTriggerReason}`);
    if (state.lastSkipReason)
        parts.push(`skip=${state.lastSkipReason}`);
    if (state.lastError)
        parts.push(`error=${state.lastError}`);
    return parts;
}
function appendLastCompactStats(parts, stats) {
    if (!stats)
        return;
    parts.push(`lastCompact=${stats.mode || "normal"} passes ${stats.passes || 1}, total ${stats.totalChars || 0}, compactable ${stats.inputChars || 0}, kept ${stats.keptChars || 0}, output ${stats.outputChars || 0}, estimatedPost ${stats.estimatedPostCompactChars || 0}, saved ${stats.savedChars || 0}, target ${stats.targetChars || 0}, limit=${stats.limitReason || "unknown"}`);
}
export function formatFooterStatus(config, autoCompactStatus) {
    const keyCount = config.apiKeys?.length || 0;
    const base = keyCount === 1 ? "MorphLLM (1 key)" : keyCount > 1 ? `MorphLLM (${keyCount} keys)` : "MorphLLM (0 keys)";
    return autoCompactStatus ? `${base} | auto: ${autoCompactStatus}` : base;
}
export function buildStatusLines(config, clients, configFile, apiProbeStatus = "not run", proactiveAutoCompactStatus = "inactive (no active session state)", pluginVersion = "unknown") {
    return [`Morph plugin version: ${pluginVersion}`, `Morph config: ${config.configPath || configFile.path || "none"}`, `Morph config auto-created: ${Boolean(configFile.created)}`, `Morph API key: ${config.apiKey ? "configured" : "missing"}`, `Morph API key source: ${formatApiKeySource(config)}`, `Morph API live test: ${apiProbeStatus}`, `Morph SDK: ${clients.loadError ? `unavailable (${clients.loadError})` : "ready"}`, `Morph base URL: ${config.baseUrl}`, `Morph HTTP proxy enabled: ${Boolean(config.proxyEnabled)}`, `Morph HTTP proxy file: ${config.proxyFile || "none"}`, `Morph HTTP proxy count: ${config.proxyUrls?.length || 0}`, `Morph HTTP proxy active: ${config.proxyEnabled && config.maskedProxyUrl ? config.maskedProxyUrl : "none"}`, `Morph FastApply enabled: ${config.fastApplyEnabled}`, `WarpGrep enabled: ${config.warpgrepEnabled}`, `WarpGrep GitHub enabled: ${config.warpgrepGithubEnabled}`, `Morph Browser URL enabled: ${config.browserUrlEnabled}`, `Preview PR enabled: ${config.previewPrEnabled}`, `Auto Morph compaction enabled: ${config.autoCompactEnabled}`, `Proactive auto compact: ${proactiveAutoCompactStatus}`, `Auto compaction policy: Morph first, Pi fallback`, `Manual /morph_compact policy: Morph required`, `Readonly agents allowed: ${config.allowReadonlyAgents}`, `Routing edit mode: ${config.routing?.editMode || "strong"}`, `Routing codebase search mode: ${config.routing?.codebaseSearchMode || "prefer"}`, `Routing GitHub search mode: ${config.routing?.githubSearchMode || "prefer"}`, `Morph FastApply-first guidance active: ${config.routing?.editMode === "force"}`, `Morph-first local search guidance active: ${config.routing?.codebaseSearchMode === "force"}`, `Morph-first GitHub search guidance active: ${config.routing?.githubSearchMode === "force"}`, `Fallback to native tools: ${config.routing?.fallbackToNativeTools !== false}`];
}
function formatApiKeySource(config) {
    if (!config.apiKeySource)
        return "missing";
    if (config.apiKeySource === "env")
        return "MORPH_API_KEY";
    if (config.apiKeySource === "file")
        return `file:${config.apiKeyFile || "configured"}`;
    if (config.apiKeySource === "config")
        return `config:${config.configPath || "json"}`;
    if (config.apiKeySource === "multi")
        return `multi:${config.apiKeys?.length || 0}`;
    return config.apiKeySource;
}
export function formatStatusMessage(lines) {
    return `Morph status\n${lines.map((line) => `- ${line}`).join("\n")}`;
}
export function formatSelfTestMessage(results) {
    return `Morph self-test\n${results.map((line) => `- ${line}`).join("\n")}`;
}
