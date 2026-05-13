Implement phase 1 from plans/morph-browser-auth-profile-plan.md with a Ralph loop.

Goals:
- Add support for `auth` and `model` to `morph_browser_test_url`.
- Update `morph-autotest` skill so protected-flow auth strategy is explicitly `profile -> cookies -> username/password -> blocked`, while noting full `profileId/profileAlias` support depends on sticky-key registry.
- Update README examples/docs for `auth` and `model` on direct URL testing.
- Add or update tests for parameter schema/forwarding and autotest auth policy wording.
- Review the implementation against plans/morph-browser-auth-profile-plan.md and iterate if anything is missing.

Constraints:
- Do not implement sticky-key profile registry yet.
- Keep direct URL browser tool backward compatible.
- Preserve current timeout behavior already changed in repo.
- If non-markdown editing is still blocked, record the blocker immediately and stop claiming implementation progress.

Checklist:
- [x] Implement auth/model support in tool schema and payload forwarding
- [x] Update autotest skill auth strategy wording to reflect phased profile-first policy
- [x] Update docs/examples
- [x] Add/update tests
- [x] Review implementation against plan and iterate if gaps remain

Progress notes:
- Added `auth` and `model` support to `morph_browser_test_url` schema, prompt guidance, request payload forwarding, and result/error metadata in `extensions/morph/index.js`.
- Updated `skills/morph-autotest/SKILL.md` to make phase-1 auth policy explicit: `profile -> cookies -> username/password -> blocked`, while clarifying that full `profileId` / `profileAlias` execution still depends on future sticky-key registry work.
- Updated `README.md` with a direct URL example that uses `auth` and `model`, plus phase-1 guidance to prefer cookies for repeated protected runs.
- Added test coverage in `test/extension.test.mjs` for direct URL tool schema plus forwarding of `auth` and `model`, and updated the `morph_autotest` prompt assertions to match current launcher wording.
- Added a test-only client injection hook in `extensions/morph/index.js` via `globalThis.__PI_MORPH_TEST_CLIENTS__` so direct URL browser behavior can be exercised without the real Morph SDK.

Validation status:
- `node --test test/package.test.mjs` passes.
- `node --test test/extension.test.mjs test/package.test.mjs` currently fails before suite execution because `@mariozechner/pi-coding-agent` is not resolvable in this environment when `extensions/morph/index.js` is imported. This appears to be an environment/dependency issue rather than a regression caused by the phase-1 changes.

Plan review:
- Phase-1 `auth` support is implemented in `morph_browser_test_url` schema, prompt guidance, SDK payload forwarding, and result metadata.
- Phase-1 `model` override support is implemented in the same direct URL tool path.
- `morph-autotest` now documents the intended auth ordering `profile -> cookies -> username/password -> blocked`, while explicitly stating that full profile execution still waits for sticky-key registry work.
- README now explains direct URL auth/model usage and the phase-1 profile limitation.
- Tests were added for the direct URL tool schema/forwarding path and updated for the current autotest launcher wording.
- No sticky-key registry, `profileId`, or `profileAlias` execution support was added, which is correct for phase 1 and still aligned with the plan.

Remaining gaps / caveats:
- Broader extension tests still cannot complete in this environment because `@mariozechner/pi-coding-agent` is not resolvable when importing `extensions/morph/index.js` directly.
- The test-only hook `globalThis.__PI_MORPH_TEST_CLIENTS__` was introduced to make direct URL tool testing possible without the real Morph SDK; this should be kept scoped to tests only.
- Profile-related UX and sticky-key affinity work remain intentionally deferred to later phases.

Next priorities:
- Re-run broader tests in an environment where `@mariozechner/pi-coding-agent` is installed/resolvable.
- Start phase 2 only when ready to design sticky-key registry and `profileId` / `profileAlias` execution support.
