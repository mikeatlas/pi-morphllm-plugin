import { isApiKeyBlocked, isAuthError, isRateLimitError, markApiKeyInvalid, markApiKeyRateLimited } from "./api-keys.js";
const DEFAULT_FAST_MODEL_BASE_URL = "https://api.morphllm.com/v1";
const DEFAULT_FAST_MODEL = "morph-qwen36-27b";
const DEFAULT_FAST_MODEL_FALLBACKS = ["morph-qwen35-397b"];
const DEFAULT_FAST_MODEL_TIMEOUT_MS = 30000;
const DEFAULT_CLASSIFIER_CONFIDENCE = 0.8;
const DEFAULT_SMART_CONTINUATION_MAX_CHARS = 600;
function isEnabled(value) {
    return value === true;
}
function resolveFastModelConfig(config) {
    const fastModel = config.fastModel || {};
    const model = typeof fastModel.model === "string" && fastModel.model.trim()
        ? fastModel.model.trim()
        : DEFAULT_FAST_MODEL;
    const fallbackModels = Array.isArray(fastModel.fallbackModels)
        ? fastModel.fallbackModels.map((item) => String(item || "").trim()).filter(Boolean)
        : DEFAULT_FAST_MODEL_FALLBACKS;
    return {
        enabled: isEnabled(fastModel.enabled),
        model,
        models: [...new Set([model, ...fallbackModels])],
        baseUrl: trimTrailingSlash((typeof fastModel.baseUrl === "string" && fastModel.baseUrl.trim())
            ? fastModel.baseUrl.trim()
            : DEFAULT_FAST_MODEL_BASE_URL),
        timeoutMs: Number.isFinite(fastModel.timeoutMs)
            ? Math.max(1000, fastModel.timeoutMs)
            : DEFAULT_FAST_MODEL_TIMEOUT_MS,
        errorClassifierEnabled: fastModel.errorClassifierEnabled !== false,
        errorClassifierConfidenceThreshold: Number.isFinite(fastModel.errorClassifierConfidenceThreshold)
            ? Math.max(0, Math.min(1, fastModel.errorClassifierConfidenceThreshold))
            : DEFAULT_CLASSIFIER_CONFIDENCE,
        smartContinuationEnabled: fastModel.smartContinuationEnabled !== false,
        smartContinuationMaxChars: Number.isFinite(fastModel.smartContinuationMaxChars)
            ? Math.max(80, Math.floor(fastModel.smartContinuationMaxChars))
            : DEFAULT_SMART_CONTINUATION_MAX_CHARS,
        repairSuggestionsEnabled: fastModel.repairSuggestionsEnabled !== false,
    };
}
function trimTrailingSlash(url) {
    return url.replace(/\/+$/, "");
}
function isUsableApiKey(value) {
    return typeof value === "string" && value.trim() && value.trim().toLowerCase() !== "multiple";
}
function getOrderedFastModelApiKeys(config, clients) {
    const keys = [];
    const selected = clients?.selectApiKey?.();
    if (isUsableApiKey(selected))
        keys.push(selected.trim());
    for (const key of Array.isArray(config.apiKeys) ? config.apiKeys : []) {
        if (isUsableApiKey(key))
            keys.push(key.trim());
    }
    if (isUsableApiKey(config.apiKey))
        keys.push(config.apiKey.trim());
    return [...new Set(keys)].filter((key) => !isApiKeyBlocked(key, { statePath: config.apiKeyStatePath }));
}
async function fetchFastModelJSON(fastModel, apiKey, payload, schema, model = fastModel.model) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), fastModel.timeoutMs);
    try {
        const response = await fetch(`${fastModel.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model,
                temperature: 0,
                messages: payload.messages,
                response_format: {
                    type: "json_schema",
                    json_schema: {
                        name: schema.name,
                        strict: true,
                        schema: schema.schema,
                    },
                },
            }),
            signal: controller.signal,
        });
        if (!response.ok) {
            const error = new Error(`Fast Model request failed with HTTP ${response.status}`);
            error.status = response.status;
            error.model = model;
            error.response = response;
            throw error;
        }
        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim())
            return null;
        return JSON.parse(content);
    }
    finally {
        clearTimeout(timeout);
    }
}
function isFastModelRetryableError(error) {
    const status = error?.status;
    if (status === 408 || status === 409 || status === 425 || status === 429)
        return true;
    if (typeof status === "number" && status >= 500)
        return true;
    return error?.name === "AbortError" || /timeout|aborted|network|fetch failed/i.test(error?.message || "");
}
async function requestFastModelJSON(config, clients, payload, schema, options) {
    const fastModel = resolveFastModelConfig(config);
    if (!fastModel.enabled)
        return null;
    const maxAttempts = options?.maxAttempts || Infinity;
    let attempts = 0;
    const runningUnderNodeTest = process.env.npm_lifecycle_event === "test" || process.env.NODE_TEST_CONTEXT;
    const shouldMutateKeyState = (globalThis.__PI_MORPH_TEST_CLIENTS__ || runningUnderNodeTest) ? config.mutateApiKeyStateInTests === true : true;
    for (const apiKey of getOrderedFastModelApiKeys(config, clients)) {
        for (const model of fastModel.models) {
            if (attempts >= maxAttempts)
                return null;
            attempts++;
            try {
                return await fetchFastModelJSON(fastModel, apiKey, payload, schema, model);
            }
            catch (error) {
                if (isAuthError(error)) {
                    if (shouldMutateKeyState) {
                        markApiKeyInvalid(apiKey, error instanceof Error ? error.message : String(error), {
                            statePath: config.apiKeyStatePath,
                            cooldownMs: config.invalidApiKeyCooldownMs,
                            apiKeyFile: config.apiKeyFile,
                            invalidApiKeyFile: config.invalidApiKeyFile,
                        });
                    }
                    break;
                }
                if (isRateLimitError(error)) {
                    if (shouldMutateKeyState) {
                        markApiKeyRateLimited(apiKey, error, {
                            statePath: config.apiKeyStatePath,
                            cooldownMs: config.rateLimitCooldownMs,
                        });
                    }
                    break;
                }
                if (isFastModelRetryableError(error))
                    continue;
                return null;
            }
        }
    }
    return null;
}
export async function classifyAssistantErrorWithFastModel(config, clients, messageText) {
    const fastModel = resolveFastModelConfig(config);
    if (!fastModel.enabled || !fastModel.errorClassifierEnabled)
        return null;
    const text = String(messageText || "").slice(0, 4000);
    if (!text.trim())
        return null;
    const result = await requestFastModelJSON(config, clients, {
        messages: [
            {
                role: "system",
                content: [
                    "Classify assistant runtime errors for an agent plugin.",
                    "Return JSON only. Be conservative. Mark context_overflow only when the error says the prompt/input/messages/context exceed the model context/window/limit.",
                ].join(" "),
            },
            {
                role: "user",
                content: `Error text:\n${text}`,
            },
        ],
    }, {
        name: "assistant_error_classification",
        schema: {
            type: "object",
            additionalProperties: false,
            properties: {
                category: {
                    type: "string",
                    enum: ["context_overflow", "rate_limit", "auth", "network", "tool_input", "model_unavailable", "unknown"],
                },
                isContextOverflow: { type: "boolean" },
                confidence: { type: "number" },
                reason: { type: "string" },
            },
            required: ["category", "isContextOverflow", "confidence", "reason"],
        },
    });
    if (!result || typeof result !== "object")
        return null;
    return {
        category: typeof result.category === "string" ? result.category : "unknown",
        isContextOverflow: result.isContextOverflow === true,
        confidence: Number.isFinite(result.confidence) ? Math.max(0, Math.min(1, result.confidence)) : 0,
        reason: typeof result.reason === "string" ? result.reason : "",
    };
}
export function shouldAcceptFastModelContextOverflow(config, classification) {
    const fastModel = resolveFastModelConfig(config);
    return Boolean(classification?.isContextOverflow &&
        classification.category === "context_overflow" &&
        classification.confidence >= fastModel.errorClassifierConfidenceThreshold);
}
function serializeRecentMessages(messages, maxChars = 6000) {
    const chunks = [];
    let remaining = maxChars;
    for (const message of messages.slice(-8)) {
        if (remaining <= 0)
            break;
        const role = message?.role || "unknown";
        const content = serializeContent(message?.content).replace(/\s+/g, " ").trim();
        if (!content)
            continue;
        const chunk = `${role}: ${content}`.slice(0, remaining);
        chunks.push(chunk);
        remaining -= chunk.length;
    }
    return chunks.join("\n");
}
function serializeContent(content) {
    if (typeof content === "string")
        return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
            if (typeof part?.text === "string")
                return part.text;
            if (typeof part?.content === "string")
                return part.content;
            return "";
        })
            .filter(Boolean)
            .join("\n");
    }
    if (typeof content?.text === "string")
        return content.text;
    if (typeof content?.content === "string")
        return content.content;
    return "";
}
function sanitizeContinuationPrompt(prompt, maxChars) {
    const normalized = String(prompt || "").replace(/\s+/g, " ").trim();
    if (!normalized)
        return null;
    const prefixed = normalized.toLowerCase().startsWith("continue the previous task")
        ? normalized
        : `Continue the previous task. ${normalized}`;
    return prefixed.slice(0, maxChars).trim();
}
export async function buildSmartContinuationPrompt(config, clients, { summary = "", recentMessages = [] } = {}) {
    const fastModel = resolveFastModelConfig(config);
    if (!fastModel.enabled || !fastModel.smartContinuationEnabled)
        return null;
    const compactSummary = String(summary || "").slice(0, 6000);
    const recent = serializeRecentMessages(Array.isArray(recentMessages) ? recentMessages : []);
    if (!compactSummary.trim() && !recent.trim())
        return null;
    const result = await requestFastModelJSON(config, clients, {
        messages: [
            {
                role: "system",
                content: [
                    "Write the next follow-up prompt after automatic compaction in a coding agent.",
                    "Use only the supplied compact summary and recent messages. Do not invent files, tests, or tasks.",
                    "The prompt must tell the agent to continue the previous task and resume from the most concrete next action.",
                ].join(" "),
            },
            {
                role: "user",
                content: `Compact summary:\n${compactSummary}\n\nRecent messages:\n${recent}`,
            },
        ],
    }, {
        name: "smart_continuation_prompt",
        schema: {
            type: "object",
            additionalProperties: false,
            properties: {
                prompt: { type: "string" },
                confidence: { type: "number" },
            },
            required: ["prompt", "confidence"],
        },
    });
    if (!result || !Number.isFinite(result.confidence) || result.confidence < 0.6)
        return null;
    return sanitizeContinuationPrompt(result.prompt, fastModel.smartContinuationMaxChars);
}
export async function suggestToolRepairWithFastModel(config, clients, failure) {
    const fastModel = resolveFastModelConfig(config);
    if (!fastModel.enabled || !fastModel.repairSuggestionsEnabled)
        return null;
    const toolName = String(failure?.toolName || "unknown").slice(0, 120);
    const error = String(failure?.error || "").slice(0, 3000);
    const context = JSON.stringify(failure?.context || {}).slice(0, 6000);
    if (!error.trim())
        return null;
    const result = await requestFastModelJSON(config, clients, {
        messages: [
            {
                role: "system",
                content: [
                    "Suggest the safest next repair step for a failed coding-agent tool call.",
                    "Return JSON only. Do not auto-approve destructive actions. Prefer one concrete retry or fallback step.",
                    "For morph_fastapply, prefer tighter marker-wrapped anchors, smaller edits, reading the target file, native edit for tiny exact replacements, and native write only for brand new files.",
                ].join(" "),
            },
            {
                role: "user",
                content: `Tool: ${toolName}\nError:\n${error}\n\nContext JSON:\n${context}`,
            },
        ],
    }, {
        name: "tool_repair_suggestion",
        schema: {
            type: "object",
            additionalProperties: false,
            properties: {
                retryable: { type: "boolean" },
                suggestedTool: { type: "string" },
                nextAction: { type: "string" },
                message: { type: "string" },
                risk: { type: "string", enum: ["low", "medium", "high"] },
                confidence: { type: "number" },
            },
            required: ["retryable", "suggestedTool", "nextAction", "message", "risk", "confidence"],
        },
    });
    if (!result || !Number.isFinite(result.confidence) || result.confidence < 0.55)
        return null;
    const message = String(result.message || "").replace(/\s+/g, " ").trim().slice(0, 500);
    if (!message)
        return null;
    return {
        retryable: result.retryable === true,
        suggestedTool: String(result.suggestedTool || toolName).slice(0, 120),
        nextAction: String(result.nextAction || "inspect_failure").slice(0, 120),
        message,
        risk: ["low", "medium", "high"].includes(result.risk) ? result.risk : "medium",
        confidence: Math.max(0, Math.min(1, result.confidence)),
    };
}
export function formatToolRepairSuggestion(suggestion) {
    if (!suggestion)
        return "";
    const retryable = suggestion.retryable ? "retryable" : "not retryable";
    return `\n\nAI repair suggestion (${retryable}, ${suggestion.risk} risk): ${suggestion.message}`;
}
function normalizeContextResearchItems(items) {
    return (Array.isArray(items) ? items : [])
        .slice(0, 40)
        .map((item) => ({
        file: String(item?.file || "unknown").slice(0, 300),
        lines: item?.lines || "*",
        content: String(item?.content || "").slice(0, 12000),
    }))
        .filter((item) => item.content.trim());
}
export async function distillContextResearchWithFastModel(config, clients, payload = {}) {
    const fastModel = resolveFastModelConfig(config);
    if (!fastModel.enabled)
        return null;
    const question = String(payload.question || "").slice(0, 2000);
    const mode = String(payload.mode || "brief").slice(0, 40);
    const maxOutputChars = Number.isFinite(payload.maxOutputChars)
        ? Math.max(1000, Math.floor(payload.maxOutputChars))
        : 6000;
    const contexts = normalizeContextResearchItems(payload.contexts);
    if (!question.trim() || contexts.length === 0)
        return null;
    const evidencePack = contexts
        .map((ctx) => `<file path="${ctx.file}" lines="${Array.isArray(ctx.lines) ? ctx.lines.map(([start, end]) => `${start}-${end}`).join(",") : ctx.lines}">\n${ctx.content}\n</file>`)
        .join("\n\n")
        .slice(0, Math.max(4000, Number(payload.maxInputChars || 80000)));
    const result = await requestFastModelJSON(config, clients, {
        messages: [
            {
                role: "system",
                content: [
                    "You distill code research for a coding agent.",
                    "Use only the supplied file contexts. Do not invent files, symbols, or behavior.",
                    "Cite concrete paths in every evidence item. Separate known facts from risks and unknowns.",
                    "Recommend exact files the main agent should read before editing.",
                ].join(" "),
            },
            {
                role: "user",
                content: `Question:\n${question}\n\nMode: ${mode}\n\nFile contexts:\n${evidencePack}`,
            },
        ],
    }, {
        name: "context_research_distillation",
        schema: {
            type: "object",
            additionalProperties: false,
            properties: {
                directAnswer: { type: "string" },
                mechanism: { type: "string" },
                files: {
                    type: "array",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            path: { type: "string" },
                            why: { type: "string" },
                        },
                        required: ["path", "why"],
                    },
                },
                evidence: {
                    type: "array",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            path: { type: "string" },
                            fact: { type: "string" },
                        },
                        required: ["path", "fact"],
                    },
                },
                risks: { type: "array", items: { type: "string" } },
                recommendedReads: {
                    type: "array",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            path: { type: "string" },
                            why: { type: "string" },
                        },
                        required: ["path", "why"],
                    },
                },
                confidence: { type: "number" },
            },
            required: ["directAnswer", "mechanism", "files", "evidence", "risks", "recommendedReads", "confidence"],
        },
    }, { maxAttempts: 2 });
    if (!result || typeof result !== "object")
        return null;
    return {
        directAnswer: String(result.directAnswer || "").slice(0, maxOutputChars),
        mechanism: String(result.mechanism || "").slice(0, maxOutputChars),
        files: Array.isArray(result.files) ? result.files.slice(0, 20) : [],
        evidence: Array.isArray(result.evidence) ? result.evidence.slice(0, 30) : [],
        risks: Array.isArray(result.risks) ? result.risks.slice(0, 20).map(String) : [],
        recommendedReads: Array.isArray(result.recommendedReads) ? result.recommendedReads.slice(0, 20) : [],
        confidence: Number.isFinite(result.confidence) ? Math.max(0, Math.min(1, result.confidence)) : 0,
    };
}
export { DEFAULT_FAST_MODEL, DEFAULT_FAST_MODEL_FALLBACKS, DEFAULT_FAST_MODEL_BASE_URL, DEFAULT_FAST_MODEL_TIMEOUT_MS, };
