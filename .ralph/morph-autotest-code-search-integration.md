Implement the next morph_autotest phase by integrating live code-search-backed diagnosis using warpgrep-style codebase search.

Goals:
- Add a lightweight live code-search integration layer to the autotest runner.
- When a subflow is FAIL or PARTIAL, use code-search-derived evidence to sharpen `diagnosis`, `codeSuspects`, and `nextAction`.
- Keep existing heuristic fallback when code search is unavailable.
- Preserve URL-first behavior and existing browser execution flow.
- Add tests and docs, then review the phase until coherent.

Constraints:
- Do not break existing `morph_autotest` JSON plan/execute mode.
- Keep backward compatibility with current browser/profile flows.
- If live code search cannot safely run in a given context, degrade gracefully and keep heuristic diagnosis.
- Prefer incremental, testable slices.

Checklist:
- [x] Inspect current autotest runner and available code-search hooks
- [x] Design code-search input/output contract for autotest diagnosis
- [x] Implement integration layer with graceful fallback
- [x] Inject code-search-enriched diagnosis into report rows
- [x] Add/update tests and docs
- [x] Review against the intended phase and iterate if needed

Progress notes:
- Inspected `extensions/morph/autotest.js`, the `morph_autotest` command flow in `extensions/morph/index.js`, and the existing `warpgrep_codebase_search` availability in the extension tool registry.
- Added `buildAutotestCodeSearchQuery(...)` so failed/partial subflows can derive a deterministic code-search query from `focus`, `riskArea`, `subflow`, and `goal`.
- Split diagnosis handling into:
  - heuristic fallback via `buildHeuristicCodeAwareDiagnosis(...)`
  - code-search-backed merge via `mergeCodeSearchDiagnosis(...)`
- Extended `mapAutotestToolResult(...)` to accept optional code-search output and emit:
  - `diagnosis`
  - `codeSuspects`
  - `nextAction`
  - `diagnosisSource`
- Wired `morph_autotest` execute mode so FAIL/error subflows try `warpgrep_codebase_search` when available, but silently degrade to heuristic mode if search is unavailable or throws.
- Updated `README.md` to state that failed or partial subflows can use live code-search-enriched diagnosis when local code search is available.
- Expanded `test/autotest.test.mjs` to cover:
  - heuristic diagnosis source
  - code-search-backed diagnosis source
  - code-search query construction

Validation status:
- `node --test test/autotest.test.mjs test/package.test.mjs test/config.test.mjs test/profiles.test.mjs` passes.
- This phase does not yet add a new extension-harness test for the live `warpgrep_codebase_search` execute path; the current integration is covered at helper level and command orchestration remains compatible.

Reflection (Iteration 1 / final review):
1. What has been accomplished so far?
- The autotest runner now has a real code-search integration point instead of only heuristic code-suspect generation.
- FAIL/PARTIAL subflows can now upgrade diagnosis from context-only hints to code-search-derived suspects when the local search tool is available.

2. What's working well?
- The integration is lightweight and safe: it only runs on failure-like outcomes and falls back cleanly when code search is unavailable.
- The helper contract stays modular and testable in `extensions/morph/autotest.js`.
- Existing JSON plan/execute behavior remains intact.
- Directly runnable tests are green.

3. What's not working or blocking progress?
- The current code-search enrichment still treats the search result as plain text lines rather than a richer structured diagnosis source.
- There is not yet an extension-level execute-path test that proves `morph_autotest` actually calls `warpgrep_codebase_search` during failure handling.

4. Should the approach be adjusted?
- No redesign is needed.
- For this phase, helper-level integration plus runtime wiring is sufficient and coherent.
- A future refinement can add a stronger end-to-end harness assertion once broader harness coverage is worth the added complexity.

5. What are the next priorities?
- Close this phase as coherent.
- If continuing later, the next best upgrades are:
  - an extension-level execute-path test for failure-triggered code search
  - richer parsing of code-search results into more structured suspects
  - deeper per-criterion PRD evidence mapping
