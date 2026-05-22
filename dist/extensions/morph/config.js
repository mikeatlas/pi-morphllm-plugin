import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_API_KEY_STATE_PATH, DEFAULT_INVALID_API_KEY_COOLDOWN_MS, DEFAULT_INVALID_API_KEY_FILE, DEFAULT_RATE_LIMIT_COOLDOWN_MS } from "./api-keys.js";
import { getDefaultProfileRegistryPath } from "./profiles.js";
const DEFAULT_MORPH_BASE_URL = "https://api.morphllm.com";
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_WARPGREP_TIMEOUT_MS = 60000;
const DEFAULT_COMPACT_TIMEOUT_MS = 60000;
const DEFAULT_BROWSER_TIMEOUT_MS = 300000;
const DEFAULT_BROWSER_RECORDING_TIMEOUT_MS = 300000;
const DEFAULT_PREVIEW_BROWSER_TIMEOUT_MS = 300000;
const DEFAULT_STATS_DASHBOARD_PORT = 47631;
const DEFAULT_STATS_RETENTION_DAYS = 30;
const EXISTING_CODE_MARKER = "// ... existing code ...";
const MORPH_ROUTING_HINT_HEADER = "Morph plugin routing hints:";
const READONLY_AGENTS = ["plan", "explore"];
const MULTI_API_KEY_SENTINEL = "multiple";
const DEFAULT_MULTI_API_KEY_FILE = path.resolve(os.homedir(), ".pi/agent/morph.env");
function defaultApiKeyStatePath(cwd = process.cwd()) {
    if (globalThis.__PI_MORPH_TEST_CLIENTS__ || process.env.npm_lifecycle_event === "test" || process.env.NODE_TEST_CONTEXT) {
        return path.join(os.tmpdir(), `pi-morph-api-keys-${process.pid}-${path.basename(cwd)}.json`);
    }
    return DEFAULT_API_KEY_STATE_PATH;
}
const MORPH_AGENT_BLOCK_START = "<!-- pi-morphllm-plugin:tools:start -->";
const MORPH_AGENT_BLOCK_END = "<!-- pi-morphllm-plugin:tools:end -->";
const LEGACY_MORPH_FASTAPPLY_AGENT_BLOCK_START = "<!-- pi-morphllm-plugin:fastapply:start -->";
const LEGACY_MORPH_FASTAPPLY_AGENT_BLOCK_END = "<!-- pi-morphllm-plugin:fastapply:end -->";
const MORPH_AGENT_INSTRUCTION_BLOCK = [
    MORPH_AGENT_BLOCK_START,
    "Morph plugin global fallback guidance: automatic tool routing is enabled.",
    "- Do not wait for the user to name Morph tools. Choose the appropriate Morph tool automatically whenever it matches the task; user prompts like 'edit this', 'search the repo', 'audit this', or 'test this URL' should route to Morph tools without requiring explicit tool names.",
    "- For audit, bug-hunt, edge-case, risky-behavior, architecture, or planning prompts, call morph_context_research before rg/read/search. Do not start with raw rg for these broad research tasks unless morph_context_research is unavailable or fails.",
    "- Use morph_context_research for broad local codebase understanding automatically for audits, architecture explanations, debugging investigations, and planning before reading many files manually. Treat it as research, not as the only source for edits.",
    "- morph_context_research mode selection: use mode=\"brief\" for quick explanations/initial planning; mode=\"evidence\" when the user asks for proof, relevant code, citations, audits, or comparisons; mode=\"deep\" for complex cross-file debugging, migration planning, or cross-system/module comparisons. Omit mode if unsure.",
    "- Use warpgrep_codebase_search for quick local codebase discovery automatically when a full research brief is unnecessary; fall back to bash with rg and then read matching files if it fails.",
    "- Use warpgrep_github_search automatically for public GitHub source questions; fall back to GitHub search/file tools or web search if it fails.",
    "- Use morph_fastapply for non-trivial existing-file edits automatically after reading the file and preparing marker-wrapped anchor snippets with // ... existing code .... Use native edit only for tiny exact one-block replacements, and native write only for brand new files.",
    "- Use morph_browser_test_url for direct URL or visible UI flow testing, and morph_preview_test_pr for PR preview validation with GitHub context.",
    "- Use Morph compaction for long session context reduction. Always read target files before modifying them; never edit code from context research alone.",
    MORPH_AGENT_BLOCK_END,
].join("\n");
function parseBoolValue(value, fallback = true) {
    if (value === undefined || value === null)
        return fallback;
    if (typeof value === "boolean")
        return value;
    return String(value) !== "false";
}
function parseNumberValue(value, fallback) {
    if (value === undefined || value === null || value === "")
        return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
}
function trimTrailingSlash(url) {
    return url.replace(/\/+$/, "");
}
function parseEnumValue(value, allowedValues, fallback) {
    if (typeof value !== "string")
        return fallback;
    return allowedValues.includes(value) ? value : fallback;
}
function getConfigCandidatePaths(cwd = process.cwd()) {
    return [
        path.resolve(os.homedir(), ".pi/agent/morph.json"),
        path.resolve(cwd, ".pi/morph.json"),
        path.resolve(cwd, "morph.config.json"),
    ];
}
function loadJsonConfig(cwd = process.cwd()) {
    const candidatePaths = getConfigCandidatePaths(cwd);
    for (const candidatePath of candidatePaths) {
        if (!existsSync(candidatePath))
            continue;
        const raw = readFileSync(candidatePath, "utf8");
        return {
            path: candidatePath,
            data: JSON.parse(raw),
        };
    }
    return { path: null, data: {} };
}
function resolveWritableConfigPath(_cwd) {
    return path.resolve(os.homedir(), ".pi/agent/morph.json");
}
function resolveGlobalAgentsPath() {
    return path.resolve(os.homedir(), ".pi/agent/AGENTS.md");
}
export function ensureGlobalMorphAgentInstruction() {
    const agentsPath = resolveGlobalAgentsPath();
    mkdirSync(path.dirname(agentsPath), { recursive: true });
    const existing = existsSync(agentsPath)
        ? readFileSync(agentsPath, "utf8")
        : "";
    const managedBlockPattern = new RegExp(`${MORPH_AGENT_BLOCK_START}[\\s\\S]*?${MORPH_AGENT_BLOCK_END}`);
    const legacyBlockPattern = new RegExp(`\\n?${LEGACY_MORPH_FASTAPPLY_AGENT_BLOCK_START}[\\s\\S]*?${LEGACY_MORPH_FASTAPPLY_AGENT_BLOCK_END}\\n?`);
    const hasManagedBlock = existing.includes(MORPH_AGENT_BLOCK_START) &&
        existing.includes(MORPH_AGENT_BLOCK_END);
    if (hasManagedBlock) {
        let next = existing.replace(managedBlockPattern, MORPH_AGENT_INSTRUCTION_BLOCK);
        next = next.replace(legacyBlockPattern, "\n").replace(/\n{3,}/g, "\n\n");
        if (next === existing) {
            return { updated: false, path: agentsPath };
        }
        writeFileSync(agentsPath, next, "utf8");
        return { updated: true, path: agentsPath };
    }
    const withoutLegacy = existing.replace(legacyBlockPattern, "\n").replace(/\n{3,}/g, "\n\n");
    const next = withoutLegacy.trim().length
        ? `${withoutLegacy.replace(/\s*$/, "")}\n\n${MORPH_AGENT_INSTRUCTION_BLOCK}\n`
        : `${MORPH_AGENT_INSTRUCTION_BLOCK}\n`;
    writeFileSync(agentsPath, next, "utf8");
    return { updated: true, path: agentsPath };
}
function resolveConfigRelativePath(configPath, targetPath, cwd = process.cwd()) {
    if (!targetPath)
        return null;
    if (targetPath.startsWith("~/")) {
        return path.resolve(os.homedir(), targetPath.slice(2));
    }
    if (path.isAbsolute(targetPath))
        return targetPath;
    if (configPath)
        return path.resolve(path.dirname(configPath), targetPath);
    return path.resolve(cwd, targetPath);
}
function parseApiKeyLine(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#"))
        return null;
    const parts = trimmed.split("|");
    if (parts.length >= 3) {
        return parts[2].trim() || null;
    }
    if (parts.length === 2) {
        return parts[1].trim() || null;
    }
    return trimmed;
}
function loadApiKeysFromFile(apiKeyFilePath) {
    if (!apiKeyFilePath || !existsSync(apiKeyFilePath))
        return [];
    return readFileSync(apiKeyFilePath, "utf8")
        .split(/\r?\n/)
        .map(parseApiKeyLine)
        .filter(Boolean);
}
function buildDefaultJsonConfig() {
    return {
        apiKey: "",
        apiKeyFile: DEFAULT_MULTI_API_KEY_FILE,
        apiKeyStrategy: "round-robin",
        editEnabled: true,
        warpgrepEnabled: true,
        warpgrepGithubEnabled: true,
        contextResearchEnabled: true,
        contextResearchMaxContexts: 12,
        contextResearchMaxInputChars: 80000,
        contextResearchMaxOutputChars: 6000,
        browserUrlEnabled: true,
        autoCompactEnabled: true,
        previewPrEnabled: true,
        allowReadonlyAgents: false,
        routing: {
            editMode: "force",
            codebaseSearchMode: "force",
            githubSearchMode: "force",
            fallbackToNativeTools: true,
        },
        statsDashboard: {
            enabled: false,
            host: "127.0.0.1",
            port: DEFAULT_STATS_DASHBOARD_PORT,
            token: "",
            autoOpen: true,
            storagePath: "~/.pi/agent/morph-stats.jsonl",
            retentionDays: DEFAULT_STATS_RETENTION_DAYS,
        },
        fastModel: {
            enabled: true,
            model: "morph-qwen36-27b",
            fallbackModels: ["morph-qwen35-397b"],
            timeoutMs: 30000,
            errorClassifierEnabled: true,
            errorClassifierConfidenceThreshold: 0.8,
            smartContinuationEnabled: true,
            smartContinuationMaxChars: 600,
            repairSuggestionsEnabled: true,
        },
        profileRegistryPath: getDefaultProfileRegistryPath(),
        compactContextThreshold: 0.85,
        compactPreserveRecent: 1,
        compactRatio: 0.3,
        compactEmergencyThreshold: 1.0,
        compactTargetThreshold: 0.5,
        compactEmergencyRatio: 0.05,
        compactMaxEmergencyPasses: 3,
        compactMinimumTriggerRatio: 0.8,
        compactQuery: "Keep the current user task, accepted constraints, recent decisions, file/code context, tool outputs, and next actionable steps. Remove greetings, repetition, and irrelevant detours.",
        compactIncludeMarkers: true,
        compactIncludeLineRanges: true,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        warpGrepTimeoutMs: DEFAULT_WARPGREP_TIMEOUT_MS,
        warpGrepMaxKeyAttempts: 5,
        compactTimeoutMs: DEFAULT_COMPACT_TIMEOUT_MS,
        browserTimeoutMs: DEFAULT_BROWSER_TIMEOUT_MS,
        browserRecordingTimeoutMs: DEFAULT_BROWSER_RECORDING_TIMEOUT_MS,
        previewBrowserTimeoutMs: DEFAULT_PREVIEW_BROWSER_TIMEOUT_MS,
    };
}
export function ensureMorphConfigFile(cwd = process.cwd()) {
    const candidatePaths = getConfigCandidatePaths(cwd);
    for (const candidatePath of candidatePaths) {
        if (existsSync(candidatePath)) {
            return { created: false, path: candidatePath };
        }
    }
    const targetPath = resolveWritableConfigPath(cwd);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, `${JSON.stringify(buildDefaultJsonConfig(), null, 2)}\n`, "utf8");
    return { created: true, path: targetPath };
}
export function saveMorphConfig(configPatch, cwd = process.cwd()) {
    const ensured = ensureMorphConfigFile(cwd);
    const targetPath = ensured.path || resolveWritableConfigPath(cwd);
    const current = existsSync(targetPath)
        ? JSON.parse(readFileSync(targetPath, "utf8"))
        : buildDefaultJsonConfig();
    const next = {
        ...current,
        ...configPatch,
        routing: {
            ...(current.routing || {}),
            ...(configPatch.routing || {}),
        },
        statsDashboard: {
            ...(current.statsDashboard || {}),
            ...(configPatch.statsDashboard || {}),
        },
        fastModel: {
            ...(current.fastModel || {}),
            ...(configPatch.fastModel || {}),
        },
    };
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    return targetPath;
}
export function getMorphConfig(cwd = process.cwd()) {
    const fileConfig = loadJsonConfig(cwd);
    const json = fileConfig.data || {};
    const configuredBaseUrl = json.baseUrl || json.baseApi;
    const morphBaseUrl = trimTrailingSlash(configuredBaseUrl || DEFAULT_MORPH_BASE_URL);
    const routing = json.routing || {};
    const statsDashboard = json.statsDashboard || {};
    const fastModel = json.fastModel || {};
    const singleApiKey = json.apiKey;
    const useMultipleApiKeys = typeof singleApiKey === "string" &&
        singleApiKey.trim().toLowerCase() === MULTI_API_KEY_SENTINEL;
    const configuredApiKeyFile = useMultipleApiKeys
        ? json.apiKeyFile ?? DEFAULT_MULTI_API_KEY_FILE
        : json.apiKeyFile ?? null;
    const resolvedApiKeyFile = resolveConfigRelativePath(fileConfig.path, configuredApiKeyFile, cwd);
    const apiKeys = loadApiKeysFromFile(resolvedApiKeyFile);
    if (singleApiKey && !useMultipleApiKeys) {
        apiKeys.unshift(singleApiKey);
    }
    const uniqueApiKeys = [...new Set(apiKeys.filter(Boolean))];
    return {
        configPath: fileConfig.path,
        apiKey: uniqueApiKeys[0] || null,
        apiKeys: uniqueApiKeys,
        apiKeyFile: resolvedApiKeyFile,
        invalidApiKeyFile: resolveConfigRelativePath(fileConfig.path, json.invalidApiKeyFile || DEFAULT_INVALID_API_KEY_FILE, cwd),
        apiKeyStatePath: resolveConfigRelativePath(fileConfig.path, json.apiKeyStatePath || defaultApiKeyStatePath(cwd), cwd),
        invalidApiKeyCooldownMs: parseNumberValue(json.invalidApiKeyCooldownMs, DEFAULT_INVALID_API_KEY_COOLDOWN_MS),
        rateLimitCooldownMs: parseNumberValue(json.rateLimitCooldownMs, DEFAULT_RATE_LIMIT_COOLDOWN_MS),
        apiKeyStrategy: parseEnumValue(json.apiKeyStrategy, ["random", "round-robin"], "round-robin"),
        baseUrl: morphBaseUrl,
        fastApplyEnabled: parseBoolValue(json.editEnabled ?? json.fastApplyEnabled, true),
        warpgrepEnabled: parseBoolValue(json.warpgrepEnabled, true),
        warpgrepGithubEnabled: parseBoolValue(json.warpgrepGithubEnabled, true),
        contextResearchEnabled: parseBoolValue(json.contextResearchEnabled, true),
        contextResearchMaxContexts: Math.min(40, Math.max(1, parseNumberValue(json.contextResearchMaxContexts, 12))),
        contextResearchMaxInputChars: Math.min(250000, Math.max(1000, parseNumberValue(json.contextResearchMaxInputChars, 80000))),
        contextResearchMaxOutputChars: Math.min(50000, Math.max(1000, parseNumberValue(json.contextResearchMaxOutputChars, 6000))),
        browserUrlEnabled: parseBoolValue(json.browserUrlEnabled, true),
        autoCompactEnabled: parseBoolValue(json.autoCompactEnabled, true),
        previewPrEnabled: parseBoolValue(json.previewPrEnabled, true),
        allowReadonlyAgents: parseBoolValue(json.allowReadonlyAgents, false),
        routing: {
            editMode: parseEnumValue(routing.editMode, ["prefer", "strong", "force"], "force"),
            codebaseSearchMode: parseEnumValue(routing.codebaseSearchMode, ["prefer", "strong", "force"], "force"),
            githubSearchMode: parseEnumValue(routing.githubSearchMode, ["prefer", "strong", "force"], "force"),
            fallbackToNativeTools: parseBoolValue(routing.fallbackToNativeTools, true),
        },
        statsDashboard: {
            enabled: parseBoolValue(statsDashboard.enabled, false),
            host: typeof statsDashboard.host === "string" && statsDashboard.host.trim().length > 0
                ? statsDashboard.host.trim()
                : "127.0.0.1",
            port: parseNumberValue(statsDashboard.port, DEFAULT_STATS_DASHBOARD_PORT),
            token: typeof statsDashboard.token === "string" ? statsDashboard.token.trim() : "",
            autoOpen: parseBoolValue(statsDashboard.autoOpen, true),
            storagePath: resolveConfigRelativePath(fileConfig.path, statsDashboard.storagePath || "~/.pi/agent/morph-stats.jsonl", cwd),
            retentionDays: parseNumberValue(statsDashboard.retentionDays, DEFAULT_STATS_RETENTION_DAYS),
        },
        fastModel: {
            enabled: parseBoolValue(fastModel.enabled, true),
            model: typeof fastModel.model === "string" && fastModel.model.trim().length > 0
                ? fastModel.model.trim()
                : "morph-qwen36-27b",
            fallbackModels: Array.isArray(fastModel.fallbackModels)
                ? fastModel.fallbackModels.map((item) => String(item || "").trim()).filter(Boolean)
                : ["morph-qwen35-397b"],
            baseUrl: trimTrailingSlash(typeof fastModel.baseUrl === "string" && fastModel.baseUrl.trim().length > 0
                ? fastModel.baseUrl.trim()
                : "https://api.morphllm.com/v1"),
            timeoutMs: parseNumberValue(fastModel.timeoutMs, 30000),
            errorClassifierEnabled: parseBoolValue(fastModel.errorClassifierEnabled, true),
            errorClassifierConfidenceThreshold: parseNumberValue(fastModel.errorClassifierConfidenceThreshold, 0.8),
            smartContinuationEnabled: parseBoolValue(fastModel.smartContinuationEnabled, true),
            smartContinuationMaxChars: parseNumberValue(fastModel.smartContinuationMaxChars, 600),
            repairSuggestionsEnabled: parseBoolValue(fastModel.repairSuggestionsEnabled, true),
        },
        profileRegistryPath: resolveConfigRelativePath(fileConfig.path, json.profileRegistryPath || getDefaultProfileRegistryPath(), cwd),
        compactContextThreshold: parseNumberValue(json.compactContextThreshold, 0.85),
        compactPreserveRecent: parseNumberValue(json.compactPreserveRecent, 1),
        compactRatio: Math.max(0.05, parseNumberValue(json.compactRatio, 0.3)),
        compactEmergencyThreshold: parseNumberValue(json.compactEmergencyThreshold, 1.0),
        compactTargetThreshold: parseNumberValue(json.compactTargetThreshold, 0.5),
        compactEmergencyRatio: Math.max(0.05, parseNumberValue(json.compactEmergencyRatio, 0.05)),
        compactMaxEmergencyPasses: parseNumberValue(json.compactMaxEmergencyPasses, 3),
        compactMinimumTriggerRatio: parseNumberValue(json.compactMinimumTriggerRatio, 0.8),
        compactQuery: typeof json.compactQuery === "string" && json.compactQuery.trim().length > 0
            ? json.compactQuery.trim()
            : "Keep the current user task, accepted constraints, recent decisions, file/code context, tool outputs, and next actionable steps. Remove greetings, repetition, and irrelevant detours.",
        compactIncludeMarkers: parseBoolValue(json.compactIncludeMarkers, true),
        compactIncludeLineRanges: parseBoolValue(json.compactIncludeLineRanges, true),
        compactTokenLimit: json.compactTokenLimit !== undefined
            ? parseNumberValue(json.compactTokenLimit, null)
            : null,
        timeoutMs: parseNumberValue(json.timeoutMs, DEFAULT_TIMEOUT_MS),
        warpGrepTimeoutMs: parseNumberValue(json.warpGrepTimeoutMs, DEFAULT_WARPGREP_TIMEOUT_MS),
        warpGrepMaxKeyAttempts: Math.max(1, parseNumberValue(json.warpGrepMaxKeyAttempts, 5)),
        compactTimeoutMs: parseNumberValue(json.compactTimeoutMs, DEFAULT_COMPACT_TIMEOUT_MS),
        browserTimeoutMs: parseNumberValue(json.browserTimeoutMs, DEFAULT_BROWSER_TIMEOUT_MS),
        browserRecordingTimeoutMs: parseNumberValue(json.browserRecordingTimeoutMs, DEFAULT_BROWSER_RECORDING_TIMEOUT_MS),
        previewBrowserTimeoutMs: parseNumberValue(json.previewBrowserTimeoutMs, DEFAULT_PREVIEW_BROWSER_TIMEOUT_MS),
    };
}
export { DEFAULT_MORPH_BASE_URL, DEFAULT_BROWSER_TIMEOUT_MS, DEFAULT_BROWSER_RECORDING_TIMEOUT_MS, DEFAULT_PREVIEW_BROWSER_TIMEOUT_MS, DEFAULT_STATS_DASHBOARD_PORT, getDefaultProfileRegistryPath, DEFAULT_STATS_RETENTION_DAYS, EXISTING_CODE_MARKER, MORPH_ROUTING_HINT_HEADER, READONLY_AGENTS, MORPH_AGENT_BLOCK_END, MORPH_AGENT_BLOCK_START, MORPH_AGENT_INSTRUCTION_BLOCK, };
