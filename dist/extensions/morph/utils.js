import { EXISTING_CODE_MARKER, MORPH_ROUTING_HINT_HEADER, READONLY_AGENTS, } from "./config.js";
const PLAUSIBLE_PATH_RE = /[/\\]|\.[\w]+$/;
const CHARS_PER_TOKEN = 3;
export function normalizeLineRanges(lines) {
    if (!lines || lines === "*")
        return "*";
    if (typeof lines === "string")
        return lines.trim() || "*";
    if (typeof lines === "number")
        return [[lines, lines]];
    if (Array.isArray(lines)) {
        const normalized = lines
            .map((range) => {
            if (typeof range === "number")
                return [range, range];
            if (typeof range === "string") {
                const match = range.match(/(\d+)(?:\D+(\d+))?/);
                if (!match)
                    return null;
                const start = Number(match[1]);
                const end = Number(match[2] || match[1]);
                return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
            }
            if (Array.isArray(range)) {
                const start = Number(range[0]);
                const end = Number(range[1] ?? range[0]);
                return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
            }
            if (range && typeof range === "object") {
                const start = Number(range.start ?? range.from ?? range.line);
                const end = Number(range.end ?? range.to ?? start);
                return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
            }
            return null;
        })
            .filter(Boolean);
        return normalized.length > 0 ? normalized : "*";
    }
    if (lines && typeof lines === "object") {
        const start = Number(lines.start ?? lines.from ?? lines.line);
        const end = Number(lines.end ?? lines.to ?? start);
        return Number.isFinite(start) && Number.isFinite(end) ? [[start, end]] : "*";
    }
    return "*";
}
export function formatLineRanges(lines) {
    const normalized = normalizeLineRanges(lines);
    if (normalized === "*")
        return "*";
    if (typeof normalized === "string")
        return normalized;
    return normalized.map(([start, end]) => `${start}-${end}`).join(",");
}
export function normalizeCodeEditInput(codeEdit) {
    const trimmed = codeEdit.trim();
    const lines = trimmed.split("\n");
    if (lines.length < 3)
        return codeEdit;
    const firstLine = lines[0];
    const lastLine = lines[lines.length - 1];
    if (/^```[\w-]*$/.test(firstLine) && /^```$/.test(lastLine)) {
        return lines.slice(1, -1).join("\n");
    }
    return codeEdit;
}
export function serializePart(part) {
    if (typeof part === "string")
        return part;
    if (!part || typeof part !== "object")
        return "";
    if (typeof part.content === "string")
        return part.content;
    if (typeof part.text === "string")
        return part.text;
    return JSON.stringify(part);
}
export function estimateCharsFromMessages(messages) {
    return messages.reduce((total, message) => {
        const content = Array.isArray(message.content)
            ? message.content.map(serializePart).join("\n")
            : serializePart(message.content);
        return total + content.length;
    }, 0);
}
export function compactThresholdToChars(config, contextWindowTokens) {
    if (config.compactTokenLimit)
        return config.compactTokenLimit * CHARS_PER_TOKEN;
    return Math.round(contextWindowTokens * config.compactContextThreshold * CHARS_PER_TOKEN);
}
function summarizeWarpGrepStepCall(name, args) {
    switch (name) {
        case "grep": {
            const target = typeof args.path === "string" ? args.path : ".";
            const pattern = typeof args.pattern === "string" ? args.pattern : "?";
            return `Searching ${target} for \"${pattern}\"`;
        }
        case "read": {
            const target = typeof args.path === "string" ? args.path : "file";
            const range = typeof args.start === "number" || typeof args.end === "number"
                ? ` (${args.start ?? "?"}-${args.end ?? "?"})`
                : "";
            return `Reading ${target}${range}`;
        }
        case "list_directory": {
            const target = typeof args.path === "string" ? args.path : ".";
            const depth = typeof args.maxDepth === "number" ? ` (depth ${args.maxDepth})` : "";
            return `Listing ${target}${depth}`;
        }
        case "glob": {
            const pattern = typeof args.pattern === "string" ? args.pattern : "*";
            const target = typeof args.path === "string" ? args.path : ".";
            return `Matching ${pattern} in ${target}`;
        }
        case "finish": {
            return "Preparing final result";
        }
        default: {
            const details = [];
            if (typeof args.path === "string")
                details.push(`path=${args.path}`);
            if (typeof args.pattern === "string")
                details.push(`pattern=${args.pattern}`);
            return `${name}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
        }
    }
}
export function formatWarpGrepStep(step) {
    if (!step || typeof step !== "object") {
        return "WarpGrep working...";
    }
    const turnLabel = Number.isFinite(step.turn) ? `WarpGrep turn ${step.turn}` : "WarpGrep turn";
    const toolCalls = Array.isArray(step.toolCalls) ? step.toolCalls : [];
    if (toolCalls.length === 0) {
        return `${turnLabel}: planning search...`;
    }
    const lines = [turnLabel];
    for (const call of toolCalls) {
        const name = typeof call?.name === "string" ? call.name : "tool";
        const args = call?.arguments && typeof call.arguments === "object" ? call.arguments : {};
        lines.push(`- ${summarizeWarpGrepStepCall(name, args)}`);
    }
    return lines.join("\n");
}
function readWarpGrepContextContent(ctx) {
    return typeof ctx?.content === "string"
        ? ctx.content
        : typeof ctx?.snippet === "string"
            ? ctx.snippet
            : typeof ctx?.text === "string"
                ? ctx.text
                : typeof ctx?.body === "string"
                    ? ctx.body
                    : "";
}
function readWarpGrepContextFile(ctx) {
    return String(ctx?.file || ctx?.path || ctx?.filename || "").trim();
}
export function normalizeWarpGrepContexts(contexts) {
    return (Array.isArray(contexts) ? contexts : [])
        .map((ctx) => ({
        ...ctx,
        file: readWarpGrepContextFile(ctx),
        content: readWarpGrepContextContent(ctx),
        lines: normalizeLineRanges(ctx?.lines || ctx?.lineRange || ctx?.range || "*"),
    }))
        .filter((ctx) => ctx.file && PLAUSIBLE_PATH_RE.test(ctx.file) && ctx.content.trim().length > 0);
}
export function formatWarpGrepResult(result) {
    if (!result.success) {
        return `Search failed: ${result.error || "search returned no error details."}`;
    }
    if (!result.contexts || result.contexts.length === 0) {
        return "No relevant code found. Try rephrasing your search term.";
    }
    const valid = normalizeWarpGrepContexts(result.contexts);
    if (valid.length === 0) {
        return "Search returned malformed file contexts. Fallback to native grep/read tools.";
    }
    const parts = ["Relevant context found:"];
    for (const ctx of valid) {
        const rangeStr = formatLineRanges(ctx.lines);
        parts.push(`- ${ctx.file}:${rangeStr}`);
    }
    parts.push("\nFile contents:\n");
    for (const ctx of valid) {
        const formattedRange = formatLineRanges(ctx.lines);
        const rangeStr = formattedRange === "*" ? "" : ` lines="${formattedRange}"`;
        parts.push(`<file path="${ctx.file}"${rangeStr}>`);
        parts.push(ctx.content);
        parts.push("</file>\n");
    }
    return parts.join("\n");
}
function buildFallbackLine(enabled, message) {
    return enabled ? `- ${message}` : null;
}
export function buildMorphSystemRoutingHint(config) {
    const fallbackEnabled = config.routing?.fallbackToNativeTools !== false;
    const editMode = config.routing?.editMode || "strong";
    const codebaseSearchMode = config.routing?.codebaseSearchMode || "prefer";
    const githubSearchMode = config.routing?.githubSearchMode || "prefer";
    if (!config.apiKey) {
        return [
            MORPH_ROUTING_HINT_HEADER,
            "- Morph remote tools are unavailable because MORPH_API_KEY is not configured.",
            "- Use native Pi tools until Morph credentials are configured.",
            buildFallbackLine(fallbackEnabled, "If morph_fastapply is unavailable, fall back to native edit for tiny exact replacements or write for new files."),
            buildFallbackLine(fallbackEnabled, "If warpgrep_codebase_search is unavailable, fall back to semble search if available, then bash with rg and read matching files."),
            buildFallbackLine(fallbackEnabled, "If warpgrep_github_search is unavailable, fall back to GitHub MCP tools if available, then GitHub search/file tools or web search."),
            buildFallbackLine(fallbackEnabled, "If morph_context_research is unavailable, fall back to semble search if available, then warpgrep_codebase_search or bash with rg for local research."),
        ]
            .filter(Boolean)
            .join("\n");
    }
    const lines = [MORPH_ROUTING_HINT_HEADER];
    lines.push("- This plugin adds Morph-powered tools for existing-file editing, distilled context research, local codebase search, public GitHub source search, browser URL testing, PR preview testing, and session compaction.");
    lines.push("- Do not wait for the user to name Morph tools. Route matching tasks to Morph tools automatically: editing existing files, researching/auditing code, searching the repo or GitHub, testing URLs, validating PR previews, and compacting long sessions.");
    lines.push("- For audit, bug-hunt, edge-case, risky-behavior, architecture, or planning prompts, call morph_context_research before rg/read/search. Do not start with raw rg for these broad research tasks unless morph_context_research is unavailable or fails.");
    lines.push("- Pick tools by job type: morph_context_research for broad audits/explanations/planning before reading many files, morph_fastapply for non-trivial existing-file edits, warpgrep_codebase_search for quick local codebase location questions, warpgrep_github_search for public GitHub source questions, morph_browser_test_url for direct URL or visible UI flow testing, morph_preview_test_pr for PR preview validation with GitHub context, and Morph compaction for long session context reduction.");
    lines.push("- Edit workflow: read the target file first; use morph_fastapply for non-trivial existing-file edits with 1-3 marker-wrapped anchors, native edit for tiny exact replacements, and native write for brand new files.");
    if (config.fastApplyEnabled) {
        if (editMode === "force") {
            lines.push("- Force the strongest morph_fastapply-first guidance: automatically choose morph_fastapply for non-trivial existing-file edits after the file has been read and anchor snippets are available; native edit remains only for tiny exact replacements and write remains only for new files.");
        }
        else if (editMode === "strong") {
            lines.push("- Strongly prefer morph_fastapply for non-trivial existing-file edits after the file has been read and anchor snippets are available.");
        }
        else {
            lines.push("- Prefer morph_fastapply when an existing-file edit is non-trivial and anchor snippets are available.");
        }
        lines.push("- Never call morph_fastapply with feature-level intent alone; provide code_edit as marker-wrapped file snippets using // ... existing code ....");
        lines.push("- Use native edit instead of morph_fastapply only for tiny exact one-block replacements.");
        if (fallbackEnabled) {
            lines.push("- If morph_fastapply lacks anchor context or fails, tighten anchors once; then fall back to native edit for tiny exact replacements or write for brand new files.");
        }
        if (!config.allowReadonlyAgents) {
            lines.push(`- morph_fastapply is blocked in readonly agents: ${READONLY_AGENTS.join(", ")}.`);
        }
    }
    if (config.contextResearchEnabled) {
        lines.push("- Use morph_context_research for broad local codebase understanding, audits, architecture explanations, debugging investigations, and planning before reading many files manually.");
        lines.push("- Do NOT use morph_context_research when the question requires external/internet knowledge (third-party API docs, libraries not in the codebase, external services). Use web search instead.");
        lines.push("- morph_context_research modes: use mode=\"brief\" for quick explanations or initial planning; mode=\"evidence\" when the user asks for proof, relevant code, citations, audits, or comparisons; mode=\"deep\" for complex cross-file debugging, migration planning, or cross-system/module comparisons. Omit mode if unsure; never pass detailed/full/default.");
        lines.push("- Do not use morph_context_research as the only source for code edits; read target files before modifying them, and treat local-fallback output as lower confidence.");
    }
    if (config.warpgrepEnabled) {
        lines.push(codebaseSearchMode === "force"
            ? "- Force the strongest warpgrep_codebase_search guidance for exploratory local codebase questions, but keep native search tools available."
            : codebaseSearchMode === "strong"
                ? "- Strongly prefer warpgrep_codebase_search for exploratory local codebase questions."
                : "- Prefer warpgrep_codebase_search for exploratory local codebase questions.");
        if (fallbackEnabled) {
            lines.push("- If warpgrep_codebase_search fails, fall back to semble search if available, then bash with rg and read matching files.");
        }
    }
    if (config.warpgrepGithubEnabled) {
        lines.push(githubSearchMode === "force"
            ? "- Force the strongest warpgrep_github_search guidance for public GitHub source questions, but keep native search tools available."
            : githubSearchMode === "strong"
                ? "- Strongly prefer warpgrep_github_search for public GitHub source questions."
                : "- Prefer warpgrep_github_search for public GitHub source questions.");
        if (fallbackEnabled) {
            lines.push("- If warpgrep_github_search fails, fall back to GitHub MCP tools if available, then GitHub search/file tools or web search.");
        }
    }
    return lines.join("\n");
}
export function buildToolRuntimeNotes(toolName, config) {
    switch (toolName) {
        case "morph_fastapply": {
            const notes = [
                "Relative paths resolve from the active Pi cwd.",
                "Use this for existing files only, especially for non-trivial edits: files over about 80 lines, block-shape changes, multi-location edits, refactors, or brittle exact replacements.",
                "Do not use this for brand new files; use native write instead.",
                "Read the target file first and prepare 1-3 exact marker-wrapped anchor snippets before calling this tool.",
                "Use native edit only for tiny exact one-block replacements; use native write for new files.",
                "Use dry_run first when the file is large, the merge is risky, or you want to inspect the diff preview before writing.",
            ];
            const editMode = config.routing?.editMode || "strong";
            if (editMode === "force") {
                notes.push("Routing mode applies the strongest morph_fastapply-first guidance for non-trivial existing-file edits, but only after the file has been read and anchor snippets are available.");
            }
            else if (editMode === "strong") {
                notes.push("Routing mode strongly prefers morph_fastapply for non-trivial existing-file edits after the file has been read and anchor snippets are available.");
            }
            notes.push("Do not call this tool with feature-level intent alone; provide code_edit using // ... existing code ... markers.");
            notes.push("Prefer native edit instead of this tool only for tiny exact one-block replacements.");
            if (config.routing?.fallbackToNativeTools !== false) {
                notes.push("If morph_fastapply lacks anchor context or fails, tighten anchors once; then fall back to native edit for tiny exact replacements or write for new files.");
            }
            if (!config.allowReadonlyAgents) {
                notes.push(`Blocked in readonly agents: ${READONLY_AGENTS.join(", ")}.`);
            }
            if (!config.apiKey) {
                notes.push("Currently unavailable until MORPH_API_KEY is configured.");
            }
            return notes;
        }
        case "morph_context_research": {
            const notes = [];
            if (config.apiKey) {
                notes.push("Use this before manual multi-file read workflows for audits, architecture questions, debugging investigations, and planning.");
                notes.push("Returns a compact brief with cited files, evidence, risks, and recommended next reads.");
            }
            else {
                notes.push("Morph collection is unavailable until MORPH_API_KEY is configured, but local fallback evidence may still be returned.");
            }
            notes.push("Mode selection: brief for quick explanations/planning; evidence for proof, code excerpts, audits, and comparisons; deep for complex debugging, migrations, and cross-system/module comparisons.");
            notes.push("Do not use this as the only source for edits; read target files before modifying them.");
            if (config.routing?.fallbackToNativeTools !== false) {
                notes.push("Fallback: use warpgrep_codebase_search for quick discovery or bash with rg and then read matching files.");
            }
            return notes;
        }
        case "warpgrep_codebase_search": {
            const notes = [];
            if (config.apiKey) {
                notes.push("Searches the current Pi project worktree.");
                notes.push("Best for local codebase questions such as architecture, ownership, routes, handlers, imports, usages, and where behavior lives.");
                notes.push("Use this before manual rg/read workflows when you need fast codebase understanding.");
            }
            else {
                notes.push("Currently unavailable until MORPH_API_KEY is configured.");
            }
            if (config.routing?.codebaseSearchMode === "force") {
                notes.push("Routing mode applies the strongest warpgrep_codebase_search guidance for exploratory local codebase questions, but native search tools remain available.");
            }
            else if (config.routing?.codebaseSearchMode === "strong") {
                notes.push("Routing mode strongly prefers warpgrep_codebase_search for exploratory local codebase questions.");
            }
            if (config.routing?.fallbackToNativeTools !== false) {
                notes.push(config.apiKey
                    ? "If warpgrep_codebase_search fails, fall back to semble search if available, then bash with rg and read matching files."
                    : "Fallback: use semble search if available, then bash with rg and read matching files.");
            }
            return notes;
        }
        case "warpgrep_github_search": {
            const notes = [];
            if (config.apiKey) {
                notes.push("Use this for public GitHub source questions, not the local workspace.");
                notes.push("Best for understanding external libraries, SDK internals, implementation patterns, or authoritative source behavior without cloning.");
            }
            else {
                notes.push("Currently unavailable until MORPH_API_KEY is configured.");
            }
            if (config.routing?.githubSearchMode === "force") {
                notes.push("Routing mode applies the strongest warpgrep_github_search guidance for public GitHub source questions, but native search tools remain available.");
            }
            else if (config.routing?.githubSearchMode === "strong") {
                notes.push("Routing mode strongly prefers warpgrep_github_search for public GitHub source questions.");
            }
            if (config.routing?.fallbackToNativeTools !== false) {
                notes.push(config.apiKey
                    ? "If warpgrep_github_search fails, fall back to GitHub MCP tools if available, then GitHub search/file tools or web search."
                    : "Fallback: use GitHub MCP tools if available, then GitHub search/file tools or web search.");
            }
            return notes;
        }
        case "morph_browser_test_url": {
            const notes = [];
            if (config.apiKey) {
                notes.push("Use this for direct URLs when you need browser automation, smoke tests, click paths, or visible UI validation.");
                notes.push("Prefer this over PR testing when you already have a concrete URL and do not need GitHub PR context.");
            }
            else {
                notes.push("Currently unavailable until MORPH_API_KEY is configured.");
            }
            return notes;
        }
        case "morph_preview_test_pr": {
            const notes = [];
            if (config.apiKey) {
                notes.push("Use this for GitHub pull request preview validation with PR-aware browser automation.");
                notes.push("Best when you want deployment discovery, PR context, check-run updates, or optional PR comments.");
            }
            else {
                notes.push("Currently unavailable until MORPH_API_KEY is configured.");
            }
            return notes;
        }
        default:
            return [];
    }
}
export function appendRuntimeNotes(description, notes) {
    if (!notes.length)
        return description;
    return `${description}\n\nRuntime notes:\n${notes.map((note) => `- ${note}`).join("\n")}`;
}
export { CHARS_PER_TOKEN, EXISTING_CODE_MARKER, READONLY_AGENTS };
