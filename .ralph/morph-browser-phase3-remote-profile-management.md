Implement phase 3 of Morph browser profile management using a Ralph loop.

Goals:
- Add remote-profile lifecycle support so AI can manage Morph profiles end-to-end.
- Add commands/helpers for at least create, list, update, and delete flows where feasible.
- Auto-bind remote profile creation/update results into the local sticky-key registry.
- Preserve sticky API key affinity for all remote profile operations.
- Keep local registry metadata-only and never store secrets/live session data.
- Update README, autotest guidance if needed, and tests.
- Review the result against the existing auth/profile/model direction and iterate until the phase is coherent.

Constraints:
- Keep current `morph_browser_test_url` backward compatible.
- Preserve current timeout behavior.
- Reuse the existing sticky-key registry model and do not weaken affinity guarantees.
- If remote Morph SDK profile methods differ from assumptions, surface that clearly and adapt conservatively.

Checklist:
- [x] Inspect current code paths and Morph docs assumptions for remote profile lifecycle
- [x] Design minimal phase-3 UX and data flow for remote create/list/update/delete + local binding
- [x] Implement client-side helper layer for remote profile operations with sticky-key enforcement
- [x] Add command(s) for remote profile create/list/update/delete and sync/local binding behavior
- [x] Update local registry integration for create/update/delete flows
- [x] Update README/docs and any relevant skill guidance
- [x] Add/update tests for helper behavior and local-binding logic
- [x] Review against the intended phase-3 outcome and iterate if gaps remain

Progress notes:
- Re-read Morph browser docs assumptions for remote profile lifecycle: list repos, create profile, update profile, list profiles, delete profile.
- Extended `extensions/morph/profiles.js` with remote lifecycle helper wrappers, registry-entry construction from remote profiles, local removal support, and merge-based sync support.
- Added remote-profile command surface in `extensions/morph/index.js`:
  - `morph_profiles_list_remote`
  - `morph_profiles_sync`
  - `morph_profile_create`
  - `morph_profile_update`
  - `morph_profile_delete`
- Bound remote create/update/delete flows back into the local sticky-key registry while preserving API key fingerprint affinity.
- Added sync behavior so remote profile lists can be merged back into the local registry without clobbering existing alias/fingerprint metadata.
- Kept local state metadata-only; no cookies or live browser session artifacts are written to disk.
- Updated `README.md` to document the remote-managed workflow and the new command set, including sync.
- Expanded `test/profiles.test.mjs` to cover registry-entry mapping from remote profiles, local removal behavior, remote helper delegation, and merge-based sync behavior.

Validation status:
- `node --test test/profiles.test.mjs test/config.test.mjs test/package.test.mjs` passes.
- Broader extension-harness validation is still limited by the unresolved `@mariozechner/pi-coding-agent` dependency in this environment.

Reflection (Iteration 2):
1. What has been accomplished so far?
- Phase 3 is now coherent at the helper/command/docs/test level: remote profile lifecycle commands exist, local registry auto-binding exists, and sync behavior exists.
- The local sticky registry is no longer only manual or per-profile; it can now be refreshed repo-wide from remote profile listings.

2. What's working well?
- The design still respects sticky-key guarantees.
- The sync merge logic preserves existing local alias and affinity metadata instead of overwriting it blindly.
- Directly runnable tests for config/package/profile logic are all green.

3. What's not working or blocking progress?
- Full extension command-harness validation remains blocked by the unresolved `@mariozechner/pi-coding-agent` dependency in this environment.
- Real-world runtime verification against the actual Morph SDK is still needed to confirm there are no API-shape differences beyond the current documented assumptions.

4. Should the approach be adjusted?
- No major adjustment is needed.
- The phase now covers create/list/update/delete plus sync/local binding, which is enough for a coherent end-to-end AI-managed profile workflow without overbuilding remote lifecycle abstractions.

5. What are the next priorities?
- Treat this phase as complete from a code-design perspective.
- Re-run extension-level tests and live command validation in a dependency-complete environment.
- If a follow-up polish phase happens, the most likely next addition is a local/remote remove-unregister split or friendlier interactive command UX.

Final review against intended phase-3 outcome:
- Remote-profile lifecycle support: done
- Commands/helpers for create/list/update/delete: done
- Auto-bind local sticky registry on create/update/delete: done
- Sticky API key affinity preserved for remote profile operations: done
- Metadata-only local storage: done
- README/docs/tests updated: done
- Additional sync helper added for coherence: done

Remaining caveat:
- The unresolved environment dependency prevents full extension-harness validation here, but there is no known remaining design gap in the implemented phase-3 scope.
