Continue the morph browser auth/profile/model work to complete the remaining full phase around profile UX helpers.

Goals:
- Add minimal UX helpers for profile registry management, focusing on practical local workflows.
- Implement at least a coherent `list` and `register` path for local profile metadata so users can bind an existing Morph `profileId` to a local alias/fingerprint mapping.
- Keep phase-2 sticky-key behavior intact and backward compatible.
- Update README and tests.
- Review the result against `plans/morph-browser-auth-profile-plan.md` and iterate until the remaining phase is coherent.

Constraints:
- Do not store secrets or live browser session data.
- Prefer minimal local metadata tooling, not full remote profile lifecycle tooling unless required.
- Preserve current timeout behavior.
- Keep `morph_browser_test_url` behavior backward compatible.

Checklist:
- [x] Design minimal command/tool UX for local profile register/list
- [x] Implement registry helper functions needed for register/upsert/list
- [x] Add command(s) for listing and registering local profile metadata
- [x] Update README with the profile helper workflow
- [x] Add tests for registry helper workflow
- [x] Review against plan and iterate if gaps remain

Progress notes:
- Added `upsertProfileRegistryEntry(...)` and `listProfileRegistryEntries(...)` to `extensions/morph/profiles.js` for local metadata management.
- Added `morph_profiles_list` command in `extensions/morph/index.js` to inspect local registry entries.
- Added `morph_profile_register` command in `extensions/morph/index.js` to register or update local profile metadata from a JSON payload.
- Kept the scope intentionally local-only: no remote profile lifecycle APIs and no secret storage.
- Updated `README.md` with a minimal workflow for registering, listing, and reusing local sticky-profile metadata.
- Expanded `test/profiles.test.mjs` to cover upsert behavior and registry file creation.

Validation status:
- `node --test test/profiles.test.mjs test/config.test.mjs test/package.test.mjs` passes.
- Broader extension-harness validation remains limited by the unresolved `@mariozechner/pi-coding-agent` dependency in this environment.

Review against plan:
- The remaining profile-management part of the plan is now covered at a minimal UX level through local register/list helpers.
- This stays within the intended safety boundary: local metadata only, no live session or credential persistence.
- Full remote create/update/list profile tooling is still deferred, but no longer required for a coherent local sticky-profile workflow.

Remaining caveat:
- `test/extension.test.mjs` is still not fully executable in this environment because of the unresolved harness dependency, so command-level automated validation is partially blocked.

Next priorities:
- Re-run extension-harness tests in a dependency-complete environment.
- If needed later, add a lightweight unregister/remove helper, but the current full phase is already coherent.

Reflection:
1. What has been accomplished so far?
- Minimal full-phase profile UX is now implemented on top of the sticky-key core: local register/list workflows, updated docs, and additional profile registry tests.

2. What's working well?
- The solution stays pragmatic and safe.
- The profile UX is now coherent enough for real use without introducing remote lifecycle complexity.
- All directly runnable tests for config/package/profile helpers are green.

3. What's not working or blocking progress?
- Extension-harness tests are still blocked by the unresolved `@mariozechner/pi-coding-agent` dependency.

4. Should the approach be adjusted?
- No major adjustment is needed. The phase is coherent at this point.

5. What are the next priorities?
- Validate the command-level behavior in a dependency-complete environment.
- Optionally add an unregister helper in a later polish pass.
