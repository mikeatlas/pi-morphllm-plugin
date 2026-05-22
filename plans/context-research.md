# Morph Context Research Plan

## Context

We want a Morph-powered research flow that lets the main coding agent understand a code area without reading many full files into its own context. The feature should combine WarpGrep as the context collector and Fast Model as the distiller, while still falling back to local search when Morph API keys are invalid, blocked, or rate-limited.

The intended outcome is a new tool that returns a grounded, compact research brief with file references, evidence snippets, risks, and recommended next reads. The main AI can use this for audits, explanations, debugging, and planning; for actual edits it must still read target files before modifying them. When implementation begins, prefer Serena for code edits and symbol-aware changes where available.

## Current code observations

- Tools are registered in `extensions/morph/runtime-full.ts`; both normal sessions and subagent child sessions register Morph tools there.
- WarpGrep tools live in `extensions/morph/tools/warpgrep.ts` and already stream SDK steps with `_onUpdate`.
- Local WarpGrep calls `client.execute({ searchTerm, repoRoot: ctx.cwd, streamSteps: true })` and requires local `rg`.
- GitHub WarpGrep calls `client.searchGitHub({ searchTerm, github, branch, streamSteps: true })` after repo resolution.
- Result formatting lives in `extensions/morph/utils.ts`; `formatWarpGrepResult()` expects `result.contexts` with `file`, `lines`, and `content`.
- Fast Model helper code lives in `extensions/morph/ai.ts`, but the current JSON request helper is private; context research should add a dedicated exported helper rather than duplicating fetch logic.
- API key rotation is centralized in `extensions/morph/retry.ts`; the new tool should use `withApiKeyFailover()` for WarpGrep collection and rely on existing blocked/rate-limited key state.
- Config defaults and parsed runtime config are in `extensions/morph/config.ts`; new flags should be added to both default JSON config and parser output.

## Approach

Add a new tool, `morph_context_research`, that runs a staged pipeline:

1. Plan the research request from the user's question and scope.
2. Discover candidate contexts with WarpGrep when Morph is available.
3. Fall back to local `rg`/file snippet collection when all Morph API keys are blocked, invalid, rate-limited, SDK loading fails, or WarpGrep returns no usable contexts.
4. Deduplicate and budget contexts into an evidence pack.
5. Distill the evidence pack with Fast Model when available.
6. Fall back to an extractive local evidence summary when Fast Model is unavailable.
7. Return a transparent result that states which mode was used: `morph+fast-model`, `morph-only`, `local-fallback+fast-model`, or `local-evidence`.

The tool should never hide degraded mode. If it falls back, the result must say why and what limitations apply.

## Files to modify

- `extensions/morph/tools/context-research.ts` — new tool implementation and local fallback collector.
- `extensions/morph/runtime-full.ts` — import and register the new tool in normal and subagent-child registration paths.
- `extensions/morph/config.ts` — add config flags and budgets.
- `extensions/morph/ai.ts` — add exported Fast Model distillation helper.
- `extensions/morph/tools/warpgrep.ts` — optionally extract reusable collection helpers if the new tool should avoid duplicate SDK streaming loops.
- `extensions/morph/utils.ts` — add context research formatting/routing guidance helpers if needed.
- `README.md` — document behavior, fallback modes, config, and AI guidance.
- `test/extension.test.ts`, `test/config.test.ts`, and/or new `test/context-research.test.ts` — verify registration, config parsing, fallback modes, and output sections.

## Reuse

- `extensions/morph/tools/warpgrep.ts` — existing WarpGrep SDK calls and streaming step formatting.
- `extensions/morph/retry.ts` — `withApiKeyFailover()` already handles invalid/rate-limited key failover.
- `extensions/morph/api-keys.ts` — invalid/rate-limit key state and archival behavior.
- `extensions/morph/ai.ts` — existing Fast Model request pattern for helper calls.
- `extensions/morph/utils.ts` — `formatWarpGrepStep()` and routing guidance helpers.
- Native `rg` availability pattern from `hasRipgrepAvailable()` in `extensions/morph/tools/warpgrep.ts`.
- `extensions/morph/paths.ts` — `readFile()` and path helpers for bounded snippet collection.

## Proposed tool contract

```ts
{
  question: string;
  scope?: "local" | "github";
  owner_repo?: string;
  github_url?: string;
  branch?: string;
  mode?: "brief" | "evidence" | "deep";
  maxContexts?: number;
  maxInputChars?: number;
  maxOutputChars?: number;
  includeRawContexts?: boolean;
  includeTests?: "auto" | "true" | "false";
}
```

Default behavior:

- `scope: "local"`
- `mode: "brief"`
- `maxContexts`: 12
- `maxInputChars`: 80000
- `maxOutputChars`: 6000
- `includeRawContexts: false`
- `includeTests: "auto"`

## Result shape

Return markdown text with these sections:

```md
# Morph Context Research

Mode: morph+fast-model
Question: ...

## Direct Answer
...

## Mechanism / Current Flow
...

## Relevant Files And Symbols
- `path` — why it matters

## Evidence
- `path:line-ish` — short quoted fact

## Risks / Unknowns
...

## Recommended Next Reads
- `path` — why the main AI should read this before editing

## Fallback Notes
Only present when degraded mode was used.
```

## AI usage guidance

The plugin should update prompt/runtime guidance so the main AI knows:

- Use `morph_context_research` for broad local codebase understanding, audits, architectural explanations, debugging investigations, and planning.
- Use `warpgrep_codebase_search` for quick file/location discovery when a full brief is unnecessary.
- Use `warpgrep_github_search` for public external repo source questions.
- Use `morph_context_research` before reading many files manually.
- Do not use `morph_context_research` as the only source for code edits; read target files before modifying them.
- Prefer Serena for implementation edits after the plan is approved, especially for symbol-aware changes and targeted replacements.
- If the tool returns `local-fallback` or `local-evidence`, treat it as lower-confidence and verify key files manually before conclusions.

## Fallback logic

Primary path:

1. Use WarpGrep local/GitHub discovery through `withApiKeyFailover()`.
2. Collect returned contexts.
3. Use Fast Model to distill into a brief.

If WarpGrep fails due to invalid/rate-limited/all-blocked keys:

1. Use local `rg --files` and `rg -n` for local scope.
2. Rank candidate files by path/name/symbol/term matches.
3. Read bounded snippets only from selected files.
4. If Fast Model is still available through another key, distill; otherwise return local evidence summary.

If Fast Model fails but WarpGrep succeeds:

1. Return WarpGrep evidence pack.
2. Add fallback note that distillation was unavailable.

If GitHub scope fails:

1. Try repo suggestions as current `warpgrep_github_search` does.
2. Fallback to GitHub search/file tools or web search guidance rather than local `rg`.

## Local fallback collector design

- Use `rg --files` to collect candidate paths.
- Exclude generated/vendor directories by default: `.git`, `node_modules`, `dist-test`, coverage outputs, binary-looking extensions, and large lock/build artifacts.
- Derive search terms from `question` by lowercasing, removing punctuation, dropping short/common words, and preserving path-like tokens.
- Run bounded `rg -n` searches for the strongest terms.
- Score files by filename/path matches, number of line hits, symbol-like terms, and source-over-test priority.
- Keep tests when `includeTests` is `true`, demote tests when `auto`, and exclude tests when `false`.
- Read bounded windows around matched lines; clamp per-file characters and total input characters.
- Return contexts in the same internal shape as WarpGrep: `{ file, lines, content, source: "local-rg" }`.

## Fast Model distillation design

Add an exported helper in `extensions/morph/ai.ts`, for example `distillContextResearchWithFastModel(config, clients, payload)`.

The helper should:

- Require `fastModel.enabled`.
- Use the existing Fast Model base URL, model, timeout, and API key selection.
- Ask for strict JSON with fields like `directAnswer`, `mechanism`, `files`, `evidence`, `risks`, `recommendedReads`, and `confidence`.
- Instruct the model to use only supplied contexts, cite paths, separate facts from unknowns, and avoid inventing files or behavior.
- Return `null` on any API/parsing failure so the tool can use extractive fallback.

## Steps

- [x] Add context research config defaults and parser fields in `extensions/morph/config.ts`.
- [x] Add Fast Model distillation helper in `extensions/morph/ai.ts`.
- [x] Implement `extensions/morph/tools/context-research.ts` with WarpGrep collection, local fallback collection, evidence budgeting, and markdown formatting, using Serena edit tools for targeted code changes where possible.
- [x] Register `morph_context_research` in both tool registration paths in `extensions/morph/runtime-full.ts`.
- [x] Update runtime prompt guidance so the main AI knows when to use context research vs WarpGrep vs direct file reads.
- [x] Add tests for config parsing, tool registration, primary Morph path, Fast Model fallback, all-keys-blocked local fallback, and output summary sections.
- [x] Update README docs and usage examples.

## Verification

- Run `npm test`.
- Manually call `morph_context_research` on this repo with a broad query like `audit api key rotation`.
- Verify the result states mode, includes relevant files, cites evidence, and recommends exact next reads.
- Temporarily simulate all Morph keys blocked in tests and verify local fallback still returns useful evidence.
- Verify the main prompt guidance tells the AI when to use context research vs WarpGrep vs direct file reads.
