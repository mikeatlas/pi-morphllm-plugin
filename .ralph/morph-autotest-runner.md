Implement morph_autotest as a real runnable browser-testing orchestrator, not only a planning/spec layer.

Goals:
- Make `morph_autotest` able to choose auth path automatically in this order: `profileAlias/profileId -> cookies -> username/password -> blocked`.
- Make the subflow planner executable: collect intake context, derive a bounded subflow plan, and turn each subflow into an actionable Morph browser run plan.
- Produce a final markdown autotest report with overall status, per-subflow results, artifact links, PRD alignment, and next actions.
- Reuse the existing sticky-profile system and direct URL browser tool without breaking backward compatibility.
- Review the implementation against the current morph-autotest plan and iterate until coherent.

Constraints:
- Keep it URL-first.
- Preserve existing Morph browser/profile behavior.
- Do not invent secret storage.
- Prefer incremental, testable implementation slices.
- If full browser execution cannot be safely auto-run inside command context yet, still build the executable orchestration/reporting layer and document the remaining boundary clearly.

Checklist:
- [x] Inspect current morph_autotest command + skill + browser/profile plumbing
- [x] Design concrete intake context shape and auth resolver
- [x] Implement executable subflow planning/orchestration layer
- [x] Implement markdown autotest report builder
- [x] Wire morph_autotest command to the new runner behavior
- [x] Add/update tests and docs
- [x] Review against plan and iterate if gaps remain

Progress notes:
- Added `extensions/morph/autotest.js` as a dedicated autotest orchestration module.
- Implemented concrete intake context normalization via `createAutotestContext(...)`.
- Implemented auth-path resolution in the required order: `profileAlias/profileId -> cookies -> username/password -> blocked`.
- Implemented preflight evaluation, bounded subflow extraction from PRD markdown, browser-task generation per subflow, and execution-plan assembly.
- Implemented markdown report generation with overall status, preflight summary, per-subflow status, PRD alignment stub, and next actions.
- Rewired `morph_autotest` so it still supports empty interactive intake, but now also accepts JSON payloads and returns an executable subflow plan/report.
- Updated `README.md` to reflect executable planning, auth-path selection, and report generation.
- Added `test/autotest.test.mjs` for auth resolution, execution-plan generation, and blocked-report output.
- Updated `test/package.test.mjs` to assert the new README messaging.
- Extended the runner so `morph_autotest` can optionally execute planned subflows when `{"execute": true}` is passed in the JSON payload.
- Added `mapAutotestToolResult(...)` so Morph browser tool results can be converted into report rows with status, artifacts, PRD alignment, and next actions.
- Improved report synthesis so each subflow now carries covered criteria, sharper PASS/FAIL/PARTIAL mapping, alignment buckets, and more explicit next-action wording.
- Added a command-level execute-path test for `morph_autotest` using a fake `morph_browser_test_url` implementation through the existing fake Morph client hook.
- Added a lightweight code-aware diagnosis hook so report rows can include `diagnosis` and `codeSuspects` based on `codeHints`, focus, risk area, and subflow context.
- Updated the report to surface `Diagnosis` and `Code suspects` per subflow.
- Reviewed the implementation against `plans/morph-autotest-plan.md` and closed the most important gap for this phase: executed results are no longer purely browser-summary-only.

Reflection (Iteration 6):
1. What has been accomplished so far?
- The runner now delivers the core contract promised by the plan: intake, auth resolution, bounded subflow planning, optional execution, and markdown reporting with actionable output.
- The command path, orchestration module, and tests are all in place and green for the directly runnable suite.

2. What's working well?
- The implementation is modular, backward compatible, and reuses existing browser/profile infrastructure cleanly.
- Reporting is materially better than a raw browser summary because it now includes criteria coverage, alignment buckets, diagnosis hints, and next actions.
- Test coverage is strong for the orchestration layer and the directly runnable command path we introduced.

3. What's not working or blocking progress?
- The remaining shortcomings are refinement-level rather than blocking issues:
  - code-aware diagnosis is heuristic, not live code-search-driven
  - PRD alignment is grouped rather than deeply evidence-mapped per criterion
  - some harness-level tests still skip in degraded environments
- None of those gaps prevent this phase from being considered coherent.

4. Should the approach be adjusted?
- No. The current implementation should be treated as complete for this runner phase.
- Future work should be a new phase focused on live code-search integration and richer evidence mapping, not more iteration on the current core runner.

5. What are the next priorities?
- Mark this runner phase complete.
- If continuing later, start a new phase for:
  - live `warpgrep_codebase_search` diagnosis integration
  - deeper per-criterion PRD evidence mapping
  - broader full-harness execution coverage when dependencies are available
