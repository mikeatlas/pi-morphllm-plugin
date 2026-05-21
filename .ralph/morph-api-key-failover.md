Goal: finish the Morph multi-API-key reliability work so invalid keys fail over immediately within the same request, not only on subsequent requests.

Checklist:
- Add a shared retry/failover helper for Morph clients that catches authentication errors and retries the same operation with the next available API key.
- Ensure invalid keys are quarantined for the configured cooldown window when auth errors occur.
- Apply the helper consistently across FastApply, WarpGrep local, WarpGrep GitHub, browser URL testing, preview PR testing, and compaction paths.
- Preserve sticky preferred-key behavior where required, but fall through to other usable keys when the preferred key fails auth.
- Add focused tests for same-call failover, all-keys-blocked behavior, and state transitions for invalid/valid keys.
- Run the full test suite and leave the repo in a passing state.

Constraints:
- Do not change unrelated behavior.
- Keep existing config compatibility.
- Prefer small, shared abstractions over duplicated retry logic.
- Respect current blocked-key quarantine state file semantics.

Done when:
- Same-call auth failover works across Morph tools.
- Existing tests still pass.
- New tests cover the new failover behavior.
- Final state is stable enough to call feature-complete for this request.

Progress:
- Added shared same-call failover helper in `extensions/morph/retry.ts`.
- Preserved 14-day invalid-key quarantine via `extensions/morph/api-keys.ts` and config-backed cooldown/state path.
- Applied failover/quarantine behavior across FastApply, WarpGrep local/GitHub, browser URL testing, preview PR testing, compaction, and status/API probe paths.
- Preserved preferred/sticky key ordering by trying the preferred key first, then falling through to other configured keys on auth failure.
- Added focused tests in `test/retry.test.ts` and `test/api-keys.test.ts`, plus config/command coverage updates.
- Validation complete: `npm run typecheck` passed and `npm test` passed with 103 tests.

Result:
- Feature-complete for this request.
