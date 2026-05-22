import { spawnSync } from "node:child_process";
import { Type } from "typebox";
import { fetchGitHubRepoSuggestions, formatPublicRepoResolutionFailure, lookupGitHubRepository, resolvePublicRepoLocator, } from "../github.js";
import { getBlockedApiKeyMessage, withApiKeyFailover } from "../retry.js";
import { errorResult, renderMorphCall, renderMorphResult, textResult } from "../result.js";
import { appendRuntimeNotes, buildToolRuntimeNotes, formatWarpGrepResult, formatWarpGrepStep, } from "../utils.js";
function buildClientUnavailableError(clients, fallbackHint) {
    if (clients.loadError) {
        return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
    }
    return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}
function hasRipgrepAvailable() {
    const result = spawnSync("rg", ["--version"], {
        stdio: "ignore",
        shell: false,
    });
    return result.status === 0;
}
export function buildWarpGrepTool(config, clients) {
    return {
        name: "warpgrep_codebase_search",
        label: "WarpGrep Codebase Search",
        description: appendRuntimeNotes("Fast agentic codebase search for local workspace questions.", buildToolRuntimeNotes("warpgrep_codebase_search", config)),
        promptSnippet: "Exploratory local codebase search using Morph WarpGrep.",
        promptGuidelines: [
            "Do not wait for the user to name warpgrep_codebase_search; choose it automatically for quick local codebase discovery questions.",
            "Use warpgrep_codebase_search for exploratory questions about how the current codebase works.",
            "If warpgrep_codebase_search fails or is unavailable, fall back to semble search if available, then bash with rg and read matching files.",
        ],
        parameters: Type.Object({
            search_term: Type.String({
                description: "Natural language search query describing what to find in the codebase",
            }),
        }),
        renderCall(args, theme) {
            return renderMorphCall("warpgrep_codebase_search", args, theme);
        },
        renderResult(result, options, theme) {
            return renderMorphResult(result, options, theme);
        },
        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            if (!config.apiKey || !clients.warpGrep) {
                return errorResult(buildClientUnavailableError(clients, "use bash with rg and then read matching files."));
            }
            if (!hasRipgrepAvailable()) {
                return errorResult("WarpGrep local search requires ripgrep (`rg`) to be installed and available on PATH. Fallback: use bash with rg and then read matching files.");
            }
            try {
                let selectedApiKey = null;
                const failover = await withApiKeyFailover(config, clients, "warpGrep", { toolLabel: "WarpGrep", maxAttempts: config.warpGrepMaxKeyAttempts || 5 }, async ({ client, apiKey }) => {
                    selectedApiKey = apiKey;
                    const generator = client.execute({
                        searchTerm: params.search_term,
                        repoRoot: ctx.cwd,
                        streamSteps: true,
                    });
                    let result;
                    for (;;) {
                        const next = await generator.next();
                        if (next.done) {
                            result = next.value;
                            break;
                        }
                        _onUpdate?.(textResult(formatWarpGrepStep(next.value), {
                            provider: "morph",
                            baseUrl: config.baseUrl,
                            searchTerm: params.search_term,
                            apiKey: selectedApiKey,
                            streaming: true,
                        }));
                    }
                    return result;
                });
                return textResult(formatWarpGrepResult(failover.result), {
                    provider: "morph",
                    baseUrl: config.baseUrl,
                    searchTerm: params.search_term,
                    apiKey: failover.apiKey,
                });
            }
            catch (error) {
                if (error?.allKeysBlocked) {
                    return errorResult(`${getBlockedApiKeyMessage("WarpGrep")} Fallback: use bash with rg and then read matching files.`);
                }
                return errorResult(`WarpGrep search failed: ${error.message}. Fallback: use bash with rg and then read matching files.`);
            }
        },
    };
}
export function buildWarpGrepGithubTool(config, clients) {
    return {
        name: "warpgrep_github_search",
        label: "WarpGrep GitHub Search",
        description: appendRuntimeNotes("Grounded code context search for public GitHub repositories without cloning them locally.", buildToolRuntimeNotes("warpgrep_github_search", config)),
        promptSnippet: "Public GitHub source search using Morph WarpGrep.",
        promptGuidelines: [
            "Use warpgrep_github_search for public GitHub source questions about external libraries or SDKs.",
            "If warpgrep_github_search fails or is unavailable, fall back to GitHub MCP tools if available, then GitHub search/file tools or web search.",
        ],
        parameters: Type.Object({
            search_term: Type.String({
                description: "Natural language query to run against the public repository",
            }),
            owner_repo: Type.Optional(Type.String({
                description: 'GitHub repository in "owner/repo" format',
            })),
            github_url: Type.Optional(Type.String({ description: "Full GitHub repository URL" })),
            branch: Type.Optional(Type.String({ description: "Optional branch name" })),
        }),
        renderCall(args, theme) {
            return renderMorphCall("warpgrep_github_search", args, theme);
        },
        renderResult(result, options, theme) {
            return renderMorphResult(result, options, theme);
        },
        async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
            if (!config.apiKey || !clients.warpGrep) {
                return errorResult(buildClientUnavailableError(clients, "use GitHub search/file tools or web search."));
            }
            const locator = resolvePublicRepoLocator(params);
            if (locator.error)
                return errorResult(locator.error);
            const repoLookup = await lookupGitHubRepository(locator.repo);
            if (repoLookup.status === "not_found") {
                const suggestions = await fetchGitHubRepoSuggestions(locator.repo, params.search_term).catch(() => []);
                return errorResult(formatPublicRepoResolutionFailure(locator.repo, repoLookup.detail, suggestions));
            }
            try {
                let selectedApiKey = null;
                const failover = await withApiKeyFailover(config, clients, "warpGrep", { toolLabel: "WarpGrep GitHub", maxAttempts: config.warpGrepMaxKeyAttempts || 5 }, async ({ client, apiKey }) => {
                    selectedApiKey = apiKey;
                    const stream = client.searchGitHub({
                        searchTerm: params.search_term,
                        github: locator.repo,
                        branch: params.branch,
                        streamSteps: true,
                    });
                    let result;
                    for (;;) {
                        const next = await stream.next();
                        if (next.done) {
                            result = next.value;
                            break;
                        }
                        _onUpdate?.(textResult(formatWarpGrepStep(next.value), {
                            provider: "morph",
                            baseUrl: config.baseUrl,
                            repository: locator.repo,
                            searchTerm: params.search_term,
                            apiKey: selectedApiKey,
                            streaming: true,
                        }));
                    }
                    if (!result.success) {
                        const suggestions = await fetchGitHubRepoSuggestions(locator.repo, params.search_term).catch(() => []);
                        return errorResult(formatPublicRepoResolutionFailure(locator.repo, result.error, suggestions));
                    }
                    return result;
                });
                return textResult(`Repository: ${locator.repo}\n\n${formatWarpGrepResult(failover.result)}`, {
                    provider: "morph",
                    baseUrl: config.baseUrl,
                    repository: locator.repo,
                    searchTerm: params.search_term,
                    apiKey: failover.apiKey,
                });
            }
            catch (error) {
                if (error?.allKeysBlocked) {
                    return errorResult(`${getBlockedApiKeyMessage("WarpGrep GitHub")} Fallback: use GitHub search/file tools or web search.`);
                }
                const suggestions = await fetchGitHubRepoSuggestions(locator.repo, params.search_term).catch(() => []);
                return errorResult(`${formatPublicRepoResolutionFailure(locator.repo, error.message, suggestions)}\n\nFallback: use GitHub search/file tools or web search.`);
            }
        },
    };
}
