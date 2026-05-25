import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { fetchGitHubRepoSuggestions, formatPublicRepoResolutionFailure, lookupGitHubRepository, resolvePublicRepoLocator, } from "../github.js";
import { distillContextResearchWithFastModel } from "../ai.js";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "../retry.js";
import { withProxyEnvironment } from "../proxy.js";
import { readFile } from "../paths.js";
import { errorResult, renderMorphCall, summarizeResultText, textResult } from "../result.js";
import { appendRuntimeNotes, buildToolRuntimeNotes, formatLineRanges, normalizeLineRanges, normalizeWarpGrepContexts, } from "../utils.js";
function buildWarpGrepFailureError(rawError) {
    const text = String(rawError || "WarpGrep failed");
    const error = new Error(text);
    if (/401|403|unauthorized|forbidden|invalid api key|authentication/i.test(text)) {
        error.status = /403|forbidden/i.test(text) ? 403 : 401;
    }
    if (/429|rate limit|too many requests|quota exceeded/i.test(text)) {
        error.status = 429;
    }
    return error;
}
/* ─── Helpers ─── */
const execFileAsync = promisify(execFile);
const DEFAULT_EXCLUDED_DIRS = new Set([".git", "node_modules", "dist-test", "coverage", ".serena"]);
const DEFAULT_EXCLUDED_FILES = /(^package-lock\.json$|^pnpm-lock\.yaml$|^yarn\.lock$|\.png$|\.jpg$|\.jpeg$|\.gif$|\.webp$|\.pdf$|\.zip$|\.gz$|\.wasm$)/i;
const RG_EXCLUDE_ARGS = [
    "--glob", "!.git/**",
    "--glob", "!node_modules/**",
    "--glob", "!dist-test/**",
    "--glob", "!coverage/**",
    "--glob", "!.serena/**",
];
const FALLBACK_FILE_HINT = /(^|\/)(README|package\.json|tsconfig\.json|vite\.config\.|next\.config\.|src\/index\.|src\/main\.|src\/app\.|src\/server\.|extensions\/morph\/)/i;
const FULL_OUTPUT_NOTICE = "Full markdown is available in the tool result.";
const STOP_WORDS = new Set(["the", "and", "atau", "yang", "untuk", "dari", "with", "from", "this", "that", "cara", "kerja", "gimana", "bagaimana", "audit", "explain", "please"]);
function clampNumber(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return fallback;
    return Math.max(min, Math.min(max, Math.floor(number)));
}
function inferModeFromQuestion(question) {
    const normalized = String(question || "").toLowerCase();
    if (/\b(deep|comprehensive|thorough|complex|migration|migrate|investigate|debug|debugging|root cause|cross[- ]?(file|module|system|repo|repository)|compare .*\bwith\b|vs\.?|versus)\b/.test(normalized))
        return "deep";
    if (/\b(evidence|proof|prove|citation|citations|source|sources|snippet|snippets|code|references?|file references?|audit|risky|risks?|bugs?|edge cases?|compare|comparison|mismatch|mismatches|divergen(ce|t)|background|worker|manual refresh|stale|missing parsing)\b/.test(normalized))
        return "evidence";
    return "brief";
}
function normalizeMode(value, question = "") {
    if (value === undefined || value === null || value === "")
        return inferModeFromQuestion(question);
    const normalized = String(value).toLowerCase().trim();
    if (["brief", "evidence", "deep"].includes(normalized))
        return normalized;
    if (["detailed", "detail", "full", "expanded", "comprehensive", "thorough"].includes(normalized))
        return "deep";
    if (["raw", "sources", "source", "citations", "proof"].includes(normalized))
        return "evidence";
    return inferModeFromQuestion(question);
}
function normalizeParams(params, config) {
    const question = String(params.question || params.search_term || "").trim();
    const mode = normalizeMode(params.mode, question);
    const includeRawContexts = params.includeRawContexts === true || (params.includeRawContexts !== false && (mode === "evidence" || mode === "deep"));
    return {
        question,
        scope: params.scope === "github" ? "github" : "local",
        mode,
        maxContexts: clampNumber(params.maxContexts, config.contextResearchMaxContexts || 12, 1, 40),
        maxInputChars: clampNumber(params.maxInputChars, config.contextResearchMaxInputChars || 80000, 1000, 250000),
        maxOutputChars: clampNumber(params.maxOutputChars, config.contextResearchMaxOutputChars || 6000, 1000, 50000),
        includeRawContexts,
        includeTests: params.includeTests === true ? "true" : params.includeTests === false ? "false" : ["true", "false", "auto"].includes(params.includeTests) ? params.includeTests : "auto",
        owner_repo: params.owner_repo,
        github_url: params.github_url,
        branch: params.branch,
    };
}
function tokenizeQuestion(question) {
    return [...new Set(String(question || "")
            .toLowerCase()
            .replace(/[^a-z0-9_./-]+/g, " ")
            .split(/\s+/)
            .map((term) => term.trim())
            .filter((term) => term.length >= 3 && !STOP_WORDS.has(term)))]
        .slice(0, 12);
}
function isTestPath(file) {
    return /(^|\/)(test|tests|__tests__)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/i.test(file);
}
function isUsablePath(file, includeTests) {
    const parts = file.split(/[\\/]/);
    if (parts.some((part) => DEFAULT_EXCLUDED_DIRS.has(part)))
        return false;
    if (DEFAULT_EXCLUDED_FILES.test(path.basename(file)))
        return false;
    if (includeTests === "false" && isTestPath(file))
        return false;
    return true;
}
function lineRangesToString(lines) {
    return formatLineRanges(lines);
}
function toRepoRelativePath(file, cwd) {
    const resolved = path.isAbsolute(file) ? path.normalize(file) : path.resolve(cwd, file);
    const relative = path.relative(cwd, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        return null;
    return relative.split(path.sep).join("/");
}
async function hasRipgrepAvailable(cwd) {
    try {
        await execFileAsync("rg", ["--no-config", "--version"], { cwd, timeout: 5000 });
        return true;
    }
    catch {
        return false;
    }
}
function normalizeContextPath(rawFile, options) {
    if (!rawFile)
        return null;
    if (options.scope === "local")
        return toRepoRelativePath(rawFile, options.cwd);
    return rawFile.replace(/^\/+/, "");
}
function getMinimumUsefulContextCount(options) {
    if (options.scope !== "local")
        return 1;
    if (options.mode === "deep")
        return 4;
    if (options.mode === "evidence")
        return 3;
    return /\b(investigate|debug|root cause|worker|background|manual|stale|missing|parsing|divergen)/i.test(options.question) ? 3 : 1;
}
function mergeContexts(primary, secondary, options) {
    return normalizeContexts([...(primary || []), ...(secondary || [])], options);
}
function normalizeContexts(contexts, options) {
    const seen = new Set();
    const normalized = [];
    let remaining = options.maxInputChars;
    for (const context of Array.isArray(contexts) ? contexts : []) {
        if (remaining <= 0)
            break;
        const rawFile = String(context?.file || "").trim();
        const file = normalizeContextPath(rawFile, options);
        const content = String(context?.content || "");
        if (!file || !content.trim() || !isUsablePath(file, options.includeTests))
            continue;
        // Skip contexts that are mostly filtered markers (low signal)
        const contentLines = content.split("\n");
        const filteredCount = contentLines.filter((l) => /^\(filtered \d+ lines?\)$/.test(l.trim())).length;
        if (contentLines.length > 3 && filteredCount / contentLines.length > 0.7)
            continue;
        const key = `${file}:${lineRangesToString(context.lines)}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        const sliced = content.slice(0, Math.min(12000, remaining));
        normalized.push({ file, lines: normalizeLineRanges(context.lines || "*"), content: sliced, source: context.source || "warpgrep" });
        remaining -= sliced.length;
        if (normalized.length >= options.maxContexts)
            break;
    }
    return normalized;
}
async function collectWarpGrepContexts(config, clients, options, ctx, onUpdate, signal) {
    if (!config.apiKey || !clients.warpGrep)
        return { contexts: [], reason: "remote research unavailable: API key or SDK missing" };
    signal?.throwIfAborted();
    const timeoutMs = config.warpGrepTimeoutMs || 60000;
    const collectWithFailover = async () => {
        const failover = await withApiKeyFailover(config, clients, "warpGrep", { toolLabel: options.scope === "github" ? "WarpGrep GitHub" : "WarpGrep", maxAttempts: config.warpGrepMaxKeyAttempts || 5 }, async ({ client, apiKey, proxyUrl }) => {
            return withProxyEnvironment(proxyUrl, async () => {
                const stream = options.scope === "github"
                    ? client.searchGitHub({ searchTerm: options.question, github: options.repository, branch: options.branch, streamSteps: false })
                    : client.execute({ searchTerm: options.question, repoRoot: ctx.cwd, streamSteps: false });
                let result;
                for (;;) {
                    signal?.throwIfAborted();
                    const next = await stream.next();
                    if (next.done) {
                        result = next.value;
                        break;
                    }
                }
                if (!result?.success) {
                    throw buildWarpGrepFailureError(result?.error || result?.reason || "WarpGrep failed");
                }
                return result;
            });
        });
        const result = failover.result;
        return { contexts: normalizeWarpGrepContexts(result.contexts), apiKey: failover.apiKey };
    };
    return Promise.race([
        collectWithFailover(),
        new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ contexts: [], reason: `WarpGrep timed out after ${timeoutMs}ms` }), timeoutMs);
            if (typeof timer.unref === "function")
                timer.unref();
        }),
    ]);
}
async function runRg(args, cwd, signal) {
    try {
        signal?.throwIfAborted();
        const normalizedArgs = args.includes("--no-config") ? args : ["--no-config", ...args];
        const { stdout } = await execFileAsync("rg", normalizedArgs, { cwd, maxBuffer: 1024 * 1024 * 8, timeout: 10000, ...(signal ? { signal } : {}) });
        return stdout;
    }
    catch (error) {
        if (signal?.aborted)
            throw signal.reason || new Error("aborted");
        if (error?.stdout)
            return error.stdout;
        return "";
    }
}
let _sembleAvailableCache = null;
async function hasSembleAvailable(cwd) {
    if (_sembleAvailableCache !== null)
        return _sembleAvailableCache;
    try {
        await execFileAsync("semble", ["search", "--help"], { cwd, timeout: 5000 });
        _sembleAvailableCache = true;
    }
    catch {
        _sembleAvailableCache = false;
    }
    return _sembleAvailableCache;
}
function parseSembleOutput(output, includeTests) {
    const contexts = [];
    const blocks = output.split(/^## \d+\.\s+/m).slice(1);
    for (const block of blocks) {
        const headerMatch = block.match(/^(.+?):(\d+)-(\d+)\s+\[score=([\d.]+)\]/);
        if (!headerMatch)
            continue;
        const file = headerMatch[1].trim();
        const startLine = Number(headerMatch[2]);
        const endLine = Number(headerMatch[3]);
        if (!isUsablePath(file, includeTests))
            continue;
        const codeMatch = block.match(/```[\s\S]*?\n([\s\S]*?)```/);
        const content = codeMatch ? codeMatch[1].trimEnd() : "";
        if (!content.trim())
            continue;
        contexts.push({ file, lines: [[startLine, endLine]], content, source: "semble" });
    }
    return contexts;
}
async function collectSembleContexts(options, ctx, signal) {
    try {
        signal?.throwIfAborted();
        const args = ["search", options.question, ".", "--top-k", String(Math.min(options.maxContexts, 20))];
        const { stdout } = await execFileAsync("semble", args, { cwd: ctx.cwd, maxBuffer: 1024 * 1024 * 8, timeout: 30000, ...(signal ? { signal } : {}) });
        const contexts = parseSembleOutput(stdout, options.includeTests);
        if (contexts.length === 0)
            return { contexts: [], reason: "Semble returned no usable results" };
        return { contexts };
    }
    catch (error) {
        if (signal?.aborted)
            throw signal.reason || new Error("aborted");
        return { contexts: [], reason: `Semble search failed: ${error?.message || error}` };
    }
}
function scorePath(file, terms, hitCount, includeTests) {
    const lower = file.toLowerCase();
    let score = hitCount * 4;
    for (const term of terms) {
        if (lower.includes(term))
            score += 6;
    }
    if (/extensions\/morph|src\//.test(lower))
        score += 2;
    if (includeTests === "auto" && isTestPath(file))
        score -= 3;
    return score;
}
async function collectLocalContexts(options, ctx, signal, useSemble = true) {
    // Try Semble first (semantic search, more accurate)
    if (useSemble && await hasSembleAvailable(ctx.cwd)) {
        const semble = await collectSembleContexts(options, ctx, signal);
        if (semble.contexts.length > 0)
            return semble;
    }
    // Fallback to rg
    const terms = tokenizeQuestion(options.question);
    if (!(await hasRipgrepAvailable(ctx.cwd))) {
        return { contexts: [], reason: "Local fallback requires ripgrep (`rg`) to be installed and available on PATH." };
    }
    signal?.throwIfAborted();
    const filesRaw = await runRg(["--files", ...RG_EXCLUDE_ARGS], ctx.cwd, signal);
    const allFiles = filesRaw.split(/\r?\n/)
        .map((file) => toRepoRelativePath(file, ctx.cwd))
        .filter((file) => file && isUsablePath(file, options.includeTests));
    const hits = new Map();
    // Parallel rg searches for all terms
    const searchTerms = terms.slice(0, 6);
    const outputs = await Promise.all(searchTerms.map((term) => runRg(["-n", "--fixed-strings", "--ignore-case", ...RG_EXCLUDE_ARGS, term, "."], ctx.cwd, signal)));
    for (const output of outputs) {
        for (const line of output.split(/\r?\n/)) {
            if (!line.trim())
                continue;
            const match = line.match(/^([^:]+):(\d+):(.*)$/);
            const relativePath = match ? toRepoRelativePath(match[1], ctx.cwd) : null;
            if (!match || !relativePath || !isUsablePath(relativePath, options.includeTests))
                continue;
            const list = hits.get(relativePath) || [];
            list.push({ line: Number(match[2]), text: match[3] });
            hits.set(relativePath, list);
        }
    }
    let candidates = allFiles
        .map((file) => ({ file, score: scorePath(file, terms, hits.get(file)?.length || 0, options.includeTests), hits: hits.get(file) || [] }))
        .filter((item) => item.score > 0 || item.hits.length > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, options.maxContexts);
    if (candidates.length === 0) {
        candidates = allFiles
            .filter((file) => FALLBACK_FILE_HINT.test(file))
            .slice(0, options.maxContexts)
            .map((file) => ({ file, score: 1, hits: [] }));
    }
    const contexts = [];
    let remaining = options.maxInputChars;
    for (const candidate of candidates) {
        if (remaining <= 0)
            break;
        try {
            const relativePath = candidate.file;
            const absolutePath = path.resolve(ctx.cwd, relativePath);
            const raw = await readFile(absolutePath);
            const lines = raw.split("\n");
            const hitLine = candidate.hits[0]?.line || 1;
            const start = Math.max(1, hitLine - 20);
            const end = Math.min(lines.length, hitLine + 40);
            const content = lines.slice(start - 1, end).join("\n").slice(0, Math.min(12000, remaining));
            contexts.push({ file: relativePath, lines: [[start, end]], content, source: "local-rg" });
            remaining -= content.length;
        }
        catch {
            // Ignore unreadable local fallback candidates.
        }
    }
    return { contexts };
}
function hasUsableDistillation(distillation) {
    if (!distillation)
        return false;
    const directAnswer = String(distillation.directAnswer || "").trim().toLowerCase();
    const hasGrounding = Array.isArray(distillation.evidence) && distillation.evidence.length > 0 && Array.isArray(distillation.recommendedReads) && distillation.recommendedReads.length > 0;
    const looksLikeRestatement = directAnswer.startsWith("to ") && (directAnswer.includes("you need to identify") || directAnswer.includes("implementation plan involves"));
    return hasGrounding && !looksLikeRestatement;
}
function formatDistillation(distillation) {
    if (!distillation)
        return "";
    const lines = [];
    lines.push("## Direct Answer", distillation.directAnswer || "No direct answer produced.", "");
    lines.push("## Mechanism / Current Flow", distillation.mechanism || "No mechanism summary produced.", "");
    lines.push("## Relevant Files And Symbols");
    for (const item of distillation.files || [])
        lines.push(`- \`${item.path}\` - ${item.why}`);
    lines.push("", "## Evidence");
    for (const item of distillation.evidence || [])
        lines.push(`- \`${item.path}\` - ${item.fact}`);
    lines.push("", "## Risks / Unknowns");
    for (const risk of distillation.risks || [])
        lines.push(`- ${risk}`);
    lines.push("", "## Recommended Next Reads");
    for (const item of distillation.recommendedReads || [])
        lines.push(`- \`${item.path}\` - ${item.why}`);
    return lines.join("\n");
}
function formatExtractiveSummary(contexts, mode) {
    const sourceLabel = mode === "context-research" ? "collected" : "local";
    const lines = ["## Direct Answer", `Research distillation was unavailable; use the ${sourceLabel} evidence snippets below as a lower-confidence fallback summary.`, "", "## Relevant Files And Symbols"];
    for (const context of contexts)
        lines.push(`- \`${context.file}\` - ${lineRangesToString(context.lines)}`);
    lines.push("", "## Evidence");
    for (const context of contexts.slice(0, 8)) {
        const meaningful = context.content.split("\n")
            .filter((line) => line.trim() && !/^\(filtered \d+ lines?\)$/.test(line.trim()))
            .slice(0, 5)
            .map((line) => line.trim())
            .join(" | ");
        lines.push(`- \`${context.file}\` - ${(meaningful || "content collected").slice(0, 300)}`);
    }
    lines.push("", "## Risks / Unknowns", "- Research distillation was unavailable; verify key files manually before editing.", "", "## Recommended Next Reads");
    for (const context of contexts.slice(0, 6))
        lines.push(`- \`${context.file}\` - read before changing related behavior`);
    lines.push("", "## Key Code Excerpts");
    for (const context of contexts.slice(0, 4)) {
        const excerpt = context.content.split("\n")
            .filter((line) => !/^\(filtered \d+ lines?\)$/.test(line.trim()))
            .slice(0, 15)
            .join("\n");
        if (excerpt.trim()) {
            lines.push(`\n### ${context.file} (${lineRangesToString(context.lines)})`, "```", excerpt.trim(), "```");
        }
    }
    return lines.join("\n");
}
function formatRawContexts(contexts) {
    const lines = ["", "## Raw Contexts", "Raw contexts are bounded excerpts. Read target files before editing."];
    for (const context of contexts) {
        lines.push(`\n<file path="${context.file}" lines="${lineRangesToString(context.lines)}">`);
        lines.push(context.content);
        lines.push("</file>");
    }
    return lines.join("\n");
}
function formatResearchPreview(text, expanded) {
    const lines = String(text || "").split("\n");
    if (expanded) {
        return lines.join("\n").trim();
    }
    const keepSections = ["# Morph Context Research", "Mode:", "Question:", "## Collection Steps", "## Direct Answer", "## Relevant Files And Symbols", "## Risks / Unknowns"];
    const hasStructuredSections = lines.some((line) => line.startsWith("#") || line.startsWith("Mode:") || line.startsWith("Question:"));
    if (!hasStructuredSections) {
        return lines.slice(0, 8).join("\n").trim();
    }
    const maxLines = 18;
    const rendered = [];
    let include = false;
    let sectionLines = 0;
    for (const line of lines) {
        const startsSection = line.startsWith("#") || line.startsWith("Mode:") || line.startsWith("Question:");
        if (startsSection) {
            include = keepSections.some((section) => line.startsWith(section));
            sectionLines = 0;
        }
        if (!include)
            continue;
        if (line.startsWith("- ") && sectionLines >= 4)
            continue;
        rendered.push(line);
        sectionLines += 1;
        if (rendered.length >= maxLines)
            break;
    }
    if (lines.length > rendered.length) {
        rendered.push("... press Ctrl+O to expand full research brief");
    }
    else {
        rendered.push("press Ctrl+O to expand full research brief");
    }
    return rendered.join("\n").trim();
}
function renderContextResearchResult(result, options, theme) {
    if (options.isPartial)
        return new Text(theme.fg("warning", summarizeResultText(result) || "Morph Context Research working..."), 0, 0);
    const details = result.details || {};
    const body = [theme.fg(options.isError ? "error" : "success", options.isError ? "context research failed" : "context research completed")];
    const status = [];
    if (details.mode)
        status.push(`mode=${details.mode}`);
    if (Number.isFinite(details.contextCount))
        status.push(`${details.contextCount} contexts`);
    if (status.length > 0)
        body.push(theme.fg("dim", status.join(" · ")));
    body.push(theme.fg(options.isError ? "muted" : "text", formatResearchPreview(summarizeResultText(result), options.expanded)));
    return new Text(body.join("\n"), 0, 0);
}
async function resolveGithubOptions(options) {
    const locator = resolvePublicRepoLocator(options);
    if (locator.error)
        return { error: locator.error };
    const repoLookup = await lookupGitHubRepository(locator.repo);
    if (repoLookup.status === "not_found") {
        const suggestions = await fetchGitHubRepoSuggestions(locator.repo, options.question).catch(() => []);
        return { error: formatPublicRepoResolutionFailure(locator.repo, repoLookup.detail, suggestions) };
    }
    return { repository: locator.repo };
}
export function buildMorphContextResearchTool(config, clients) {
    return {
        name: "morph_context_research",
        label: "Morph Context Research",
        description: appendRuntimeNotes("Produce a structured code research brief with collected evidence, required distillation, and bounded local fallback evidence when remote research is unavailable.", buildToolRuntimeNotes("morph_context_research", config)),
        promptSnippet: "Broad grounded code research with collection, distillation, evidence, risks, and recommended next reads.",
        promptGuidelines: [
            "Do not wait for the user to name morph_context_research; choose it automatically for broad research, audits, architecture questions, debugging investigations, and planning.",
            "Use morph_context_research before reading many files for audits, architecture questions, debugging investigations, and planning.",
            "Do NOT use morph_context_research when the question requires external/internet knowledge (third-party APIs, libraries not in the codebase, services, pricing, documentation). Use web search instead.",
            "The mode parameter is optional; omit it unless you specifically need mode=\"brief\", mode=\"evidence\", or mode=\"deep\".",
            "mode=\"brief\" returns a compact brief; mode=\"evidence\" includes bounded raw code excerpts; mode=\"deep\" includes larger bounded excerpts for comprehensive investigations.",
            "Never pass values like detailed, full, or default; if you need more detail, use mode=\"deep\".",
            "Use warpgrep_codebase_search for quick file discovery when a full brief is unnecessary.",
            "Do not use morph_context_research as the only source for edits; read target files before modifying them.",
        ],
        parameters: Type.Object({
            question: Type.String({ description: "Research question to answer from code context" }),
            scope: Type.Optional(Type.Union([Type.Literal("local"), Type.Literal("github")], { description: "Research local workspace or a public GitHub repo" })),
            owner_repo: Type.Optional(Type.String({ description: 'GitHub repository in "owner/repo" format' })),
            github_url: Type.Optional(Type.String({ description: "Full GitHub repository URL" })),
            branch: Type.Optional(Type.String({ description: "Optional GitHub branch" })),
            mode: Type.Optional(Type.String({ description: "Optional research depth. Preferred values: brief, evidence, or deep. Aliases like detailed/full are normalized to deep." })),
            maxContexts: Type.Optional(Type.Number()),
            maxInputChars: Type.Optional(Type.Number()),
            maxOutputChars: Type.Optional(Type.Number()),
            includeRawContexts: Type.Optional(Type.Boolean()),
            includeTests: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("true"), Type.Literal("false"), Type.Boolean()])),
        }),
        renderCall(args, theme) {
            return renderMorphCall("morph_context_research", { task: args?.question }, theme);
        },
        renderResult(result, options, theme) {
            return renderContextResearchResult(result, options, theme);
        },
        async execute(_toolCallId, params, signal, onUpdate, ctx) {
            ctx = { ...(ctx || {}), cwd: ctx?.cwd || process.cwd() };
            const options = normalizeParams(params, config);
            if (!options.question)
                return errorResult("morph_context_research requires a non-empty question.", { provider: "morph", mode: "invalid", contextCount: 0, steps: ["Validation failed: question is required"] });
            if (options.scope === "github") {
                const resolved = await resolveGithubOptions(options);
                if (resolved.error)
                    return errorResult(`${resolved.error}\n\nFallback: use warpgrep_github_search, GitHub search/file tools, or web search.`, { provider: "morph", mode: "github-resolution-failed", contextCount: 0, searchTerm: options.question, steps: ["Resolving GitHub repository", `GitHub repository resolution failed: ${resolved.error}`] });
                options.repository = resolved.repository;
            }
            options.cwd = ctx.cwd;
            let contexts = [];
            let mode = "local-fallback";
            let fallbackReason = null;
            const steps = [];
            let apiKey = null;
            try {
                steps.push(`Collecting remote ${options.scope === "local" ? "workspace" : "GitHub"} research evidence`);
                const collected = await collectWarpGrepContexts(config, clients, options, ctx, onUpdate, signal);
                apiKey = collected.apiKey;
                contexts = normalizeContexts(collected.contexts, options);
                if (contexts.length > 0) {
                    mode = "context-research";
                    steps.push(`Collected ${contexts.length} usable research context(s)`);
                }
                else {
                    fallbackReason = collected.reason || "No usable remote research contexts were returned";
                    steps.push(fallbackReason);
                }
            }
            catch (error) {
                if (signal?.aborted)
                    throw signal.reason || new Error("aborted");
                fallbackReason = error?.allKeysBlocked
                    ? getBlockedApiKeyMessage("Morph Context Research")
                    : error?.status === 401 || error?.status === 403
                        ? "WarpGrep authentication failed; continuing with local fallback evidence"
                        : error?.message || String(error);
                steps.push(`Remote research collection failed: ${fallbackReason}`);
            }
            const minimumContextCount = getMinimumUsefulContextCount(options);
            const useSemble = config.sembleEnabled !== false;
            // When WarpGrep failed or returned insufficient contexts, try Semble as primary local fallback
            if (contexts.length === 0 && options.scope === "local" && useSemble && await hasSembleAvailable(ctx.cwd)) {
                steps.push("WarpGrep unavailable; collecting evidence with Semble semantic search");
                const semble = await collectSembleContexts(options, ctx, signal);
                contexts = normalizeContexts(semble.contexts, options);
                if (contexts.length > 0) {
                    mode = "semble-fallback";
                    steps.push(`Semble returned ${contexts.length} usable context(s)`);
                }
            }
            if (contexts.length > 0 && contexts.length < minimumContextCount && options.scope === "local") {
                steps.push(`Only ${contexts.length}/${minimumContextCount} useful context(s) collected; enriching with local evidence`);
                const local = await collectLocalContexts({ ...options, maxContexts: Math.max(options.maxContexts, minimumContextCount + 4) }, ctx, signal, useSemble);
                contexts = mergeContexts(contexts, local.contexts, options);
                steps.push(`Enriched research evidence to ${contexts.length} usable context(s)`);
            }
            if (contexts.length === 0 && options.scope === "local") {
                steps.push("Collecting local fallback evidence with rg");
                const local = await collectLocalContexts(options, ctx, signal, false);
                contexts = normalizeContexts(local.contexts, options);
                fallbackReason = fallbackReason || local.reason;
                mode = "local-fallback";
                steps.push(`Local fallback returned ${contexts.length} usable context(s)`);
            }
            if (contexts.length === 0) {
                const errorDetails = { provider: "morph", mode, contextCount: 0, searchTerm: options.question, steps };
                if (options.scope === "github") {
                    return errorResult(`Morph Context Research could not collect GitHub contexts.${fallbackReason ? ` Reason: ${fallbackReason}` : ""}\n\nFallback: use warpgrep_github_search, GitHub search/file tools, or web search for ${options.repository || options.owner_repo || options.github_url}.`, errorDetails);
                }
                return errorResult(`Morph Context Research found no usable contexts.${fallbackReason ? ` Reason: ${fallbackReason}` : ""}`, errorDetails);
            }
            steps.push("Distilling collected evidence into a structured research brief");
            const distillationTimeoutMs = (config.fastModel?.timeoutMs || 30000) * 2;
            const distillationResult = await Promise.race([
                distillContextResearchWithFastModel(config, clients, {
                    question: options.question,
                    mode: options.mode,
                    contexts,
                    maxInputChars: options.maxInputChars,
                    maxOutputChars: options.maxOutputChars,
                }),
                new Promise((resolve) => {
                    const timer = setTimeout(() => resolve(null), distillationTimeoutMs);
                    if (typeof timer.unref === "function")
                        timer.unref();
                }),
            ]);
            const distillation = hasUsableDistillation(distillationResult) ? distillationResult : null;
            if (distillation) {
                steps.push("Structured research brief produced");
            }
            else if (distillationResult) {
                steps.push("Research distillation lacked grounded files/evidence; returning lower-confidence extractive evidence summary");
            }
            else {
                steps.push("Research distillation unavailable; returning lower-confidence extractive evidence summary");
            }
            const lines = ["# Morph Context Research", "", `Mode: ${mode}`, `Question: ${options.question}`, "", "## Collection Steps"];
            for (const step of steps)
                lines.push(`- ${step}`);
            lines.push("");
            lines.push(distillation ? formatDistillation(distillation) : formatExtractiveSummary(contexts, mode));
            if (fallbackReason || !distillation) {
                lines.push("", "## Fallback Notes");
                if (fallbackReason)
                    lines.push(`- ${fallbackReason}`);
                if (!distillation && distillationResult)
                    lines.push("- Research distillation lacked grounded files/evidence; returned extractive evidence only.");
                else if (!distillation)
                    lines.push("- Research distillation unavailable; returned extractive evidence only.");
            }
            if (options.includeRawContexts) {
                lines.push(formatRawContexts(contexts));
            }
            const output = lines.join("\n");
            const rawOutputBudget = options.mode === "deep" ? Math.min(options.maxInputChars, 100000) : Math.min(options.maxInputChars, 40000);
            const maxChars = options.includeRawContexts ? options.maxOutputChars + rawOutputBudget : options.maxOutputChars;
            return textResult(output.length > maxChars ? `${output.slice(0, maxChars).trimEnd()}\n\n[truncated to context research output budget]` : output, { provider: "morph", mode, apiKey, contextCount: contexts.length, searchTerm: options.question, steps });
        },
    };
}
