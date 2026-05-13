Implement phase 2 from `plans/morph-browser-auth-profile-plan.md` with a Ralph loop.

Goals:
- Design and implement sticky-key profile registry groundwork.
- Add support for `profileId` and `profileAlias` to `morph_browser_test_url`.
- Resolve profile runs through a local registry with hashed API key fingerprint affinity.
- Fail fast when profile affinity cannot be satisfied.
- Update `morph-autotest` and docs to reflect real phase-2 behavior.
- Add tests for registry resolution, sticky-key selection, and failure modes.
- Review the result against `plans/morph-browser-auth-profile-plan.md` and iterate if anything is missing.

Constraints:
- Keep phase-1 `auth` and `model` support backward compatible.
- Do not implement full profile-management tools unless needed for a coherent minimal phase 2.
- Preserve current timeout behavior.
- Use concrete, reviewable local metadata only; do not store secrets or live browser session data.

Checklist:
- [x] Inspect current multi-key client selection and config/state utilities
- [x] Implement profile registry helpers with hashed API key fingerprint support
- [x] Add sticky-key client selection path for profile-based runs
- [x] Extend `morph_browser_test_url` with `profileId` and `profileAlias`
- [x] Add fail-fast errors for missing registry / missing key affinity / unknown profile
- [x] Update autotest skill and README for real phase-2 profile behavior
- [x] Add/update tests
- [x] Review against plan and iterate if needed

Progress notes:
- Added `extensions/morph/profiles.js` for local profile registry handling, API key fingerprint hashing, registry lookup, and sticky-key profile resolution.
- Added `profileRegistryPath` support to `extensions/morph/config.js`, with a dynamic default under `~/.pi/agent/morph-profiles.json` and project-relative override parsing.
- Extended `createRotatingMorphClient(...).withSelectedApiKey(preferredApiKey)` in `extensions/morph/index.js` so profile-based runs can force the correct API key instead of using round-robin/random rotation.
- Extended `morph_browser_test_url` to accept `profileId` and `profileAlias`, resolve sticky-key affinity through the local registry, forward `profileId` into `browser.createTask(...)`, and fail fast with explicit error messages when resolution fails.
- Updated `skills/morph-autotest/SKILL.md` so protected-flow readiness now reflects real phase-2 behavior: `profileId/profileAlias -> cookies -> username/password -> blocked`.
- Updated `/morph_autotest` launcher prompt in `extensions/morph/index.js` so recurring protected flows ask about `profileId` / `profileAlias` before falling back to cookies or credentials.
- Updated `README.md` with a sticky-profile direct URL example and clarified that the local registry stores only metadata, not live browser session secrets.
- Updated `test/config.test.mjs` so config parsing verifies `profileRegistryPath`, including relative path resolution.
- Updated `test/extension.test.mjs` with a stronger direct URL browser test that covers `profileAlias`, sticky key selection, preferred model inheritance, and missing profile failure.
- Added `test/profiles.test.mjs` to validate `fingerprintApiKey`, registry normalization, sticky-key resolution by alias, and fail-fast behavior for unknown profiles or missing key affinity.

Validation status:
- `node --test test/config.test.mjs` passes.
- `node --test test/package.test.mjs` passes.
- `node --test test/profiles.test.mjs test/config.test.mjs test/package.test.mjs` passes.
- `node --test test/extension.test.mjs` still cannot run in this environment because importing `extensions/morph/index.js` requires `@mariozechner/pi-coding-agent`, which is not resolvable here. That remains an environment/dependency limitation.

Plan review (current state):
- Phase-2 groundwork is now implemented for local registry metadata, hashed API key fingerprints, sticky-key selection, direct URL `profileId/profileAlias` support, fail-fast affinity errors, and autotest/README alignment.
- This stays within the plan boundaries: no live session secrets are stored, and no full profile-management tools were added yet.
- Remaining gap versus the full phase-2 plan is mainly broader extension-harness validation in an environment where `@mariozechner/pi-coding-agent` is resolvable.
- A possible future refinement is a minimal profile-register helper for UX, but it is not required for the coherent core phase-2 behavior already planned.

Reflection (Iteration 2):
1. What has been accomplished so far?
- The phase-2 core is implemented: local profile registry metadata, hashed API key fingerprinting, sticky-key resolution, direct URL `profileId/profileAlias` support, fail-fast affinity errors, updated autotest policy, updated docs, and focused tests.
- Independent tests for config, package docs, and profile registry logic are now green.

2. What's working well?
- The design matches the approved plan closely.
- The implementation stays minimal and safe: only metadata is stored locally, no session secrets.
- The sticky-key path is isolated enough to avoid breaking phase-1 `auth` and `model` support.

3. What's not working or blocking progress?
- Full extension-harness validation is still blocked in this environment because `@mariozechner/pi-coding-agent` is not resolvable when importing `extensions/morph/index.js` directly in `test/extension.test.mjs`.
- That is an environment/dependency blocker, not a design blocker.

4. Should the approach be adjusted?
- No architectural adjustment is needed for the phase-2 core.
- A lightweight profile-registration helper is optional UX sugar, not required to satisfy the approved phase-2 plan.
- The best stopping point for this loop is the current minimal core because it fulfills the planned behavior without overreaching into profile-management tooling.

5. What are the next priorities?
- Re-run `test/extension.test.mjs` in a dependency-complete environment.
- If phase 3 begins later, decide whether to add a minimal profile register/list helper before broader profile management tools.

Final review:
- The implemented work satisfies the essential phase-2 plan items:
  - registry groundwork: done
  - hashed fingerprint affinity: done
  - sticky-key selection for direct URL runs: done
  - `profileId/profileAlias` support: done
  - fail-fast errors: done
  - autotest + README alignment: done
  - focused tests: done
- The remaining unsatisfied item is broader extension-harness execution in this environment, but that is blocked by missing peer dependency resolution and does not indicate a gap in the phase-2 code design itself.

Next priorities:
- Re-run `test/extension.test.mjs` in a dependency-complete environment.
- Move to the next planned phase only after deciding whether a minimal profile helper is worth adding for UX.
