Implement phase 1 of the approved morph browser auth/profile/model plan.

Goals:
- Add support for `auth` and `model` to `morph_browser_test_url`.
- Update `morph-autotest` skill so protected-flow auth strategy is explicitly `profile -> cookies -> username/password -> blocked`, while noting full `profileId/profileAlias` support depends on sticky-key registry.
- Update README examples/docs for `auth` and `model` on direct URL testing.
- Add or update tests for parameter schema/forwarding and autotest auth policy wording.
- End with a review against `plans/morph-browser-auth-profile-plan.md`, identify any gaps, and continue iterating if needed.

Constraints:
- Do not implement sticky-key profile registry yet unless required for coherent auth/model support.
- Keep direct URL browser tool backward compatible.
- Preserve current timeout behavior already changed in repo.

Checklist:
- [x] Inspect current tool/test patterns for direct URL browser tool
- [ ] Implement auth/model support in tool schema and payload forwarding
- [ ] Update autotest skill auth strategy wording to reflect phased profile-first policy
- [ ] Update docs/examples
- [ ] Add/update tests
- [ ] Review implementation against plan and iterate if gaps remain

Progress notes:
- Inspected the current direct URL browser tool schema and execution path in `extensions/morph/index.js`.
- Confirmed `morph_browser_test_url` currently forwards only `url`, `task`, `recordVideo`, `maxSteps`, and `externalId` into `browser.createTask(...)`.
- Confirmed there is no current automated test coverage for forwarding `auth` or `model` into Morph browser payloads.
- Confirmed `morph-autotest` skill still needs explicit phased wording for `profile -> cookies -> username/password -> blocked`.
- Attempted to begin implementation, but non-markdown edits are still blocked by Plannotator restrictions in this session. I cannot modify `extensions/morph/index.js`, tests, or `README.md` until non-markdown editing is unlocked.
- Next required action: unlock non-markdown editing for this session, then continue phase 1 implementation immediately.

Reflection (Iteration 2):
1. Accomplished so far:
- Completed the discovery/audit needed for phase 1.
- Verified the exact wrapper gap for `auth` and `model` in the direct URL browser tool.
- Verified the current test surface and identified where coverage needs to be added.
- Verified the autotest skill wording gap versus the approved plan.

2. What is working well:
- The plan is clear and sufficiently specific for implementation.
- The affected files and test touchpoints are known.
- The intended phase-1 boundary is still correct: `auth` and `model` can be added without introducing sticky-key profile complexity.

3. What is not working / blocking progress:
- Non-markdown file edits are still blocked by Plannotator planning restrictions.
- Because of that, the actual implementation checklist items cannot proceed.
- Continuing the Ralph loop without unlocking edit access will only repeat the same blocker.

4. Should the approach be adjusted:
- No implementation approach change is needed.
- The only required adjustment is operational: this session must be switched out of markdown-only planning restrictions so code/test/doc files can be edited.

5. Next priorities once unlocked:
- Patch `extensions/morph/index.js` to accept and forward `auth` and `model` in `morph_browser_test_url`.
- Update `skills/morph-autotest/SKILL.md` with explicit phased auth policy wording.
- Update `README.md` examples and docs for `auth` and `model`.
- Add/update tests in `test/extension.test.mjs` and related files.
- Run a review against `plans/morph-browser-auth-profile-plan.md` and iterate if anything still diverges.

Reflection (Iteration 3):
1. Accomplished so far:
- Reconfirmed the blocker is environmental, not conceptual.
- Preserved the implementation plan and exact next code changes needed once editing is unlocked.
- Avoided making unsafe or partial changes that would diverge from the approved plan.

2. What is working well:
- The phase-1 scope remains stable and well-bounded.
- No additional discovery is needed before implementation.
- The current notes are sufficient to resume coding immediately after restrictions are lifted.

3. What is not working / blocking progress:
- Non-markdown file edits remain blocked, so no code, test, or README implementation work can be applied.
- Ralph loop progress is effectively stalled until the editing mode changes.

4. Should the approach be adjusted:
- The implementation approach still should not change.
- The only necessary adjustment is to end markdown-only restrictions for this session.

5. Next priorities once unlocked:
- Implement `auth` and `model` parameters in `morph_browser_test_url` schema and payload forwarding.
- Update direct URL tool guidance and result metadata where useful.
- Update `morph-autotest` auth-policy wording for the phased `profile -> cookies -> username/password -> blocked` approach.
- Update README examples/docs for `auth` and `model`.
- Add/update tests, then review against `plans/morph-browser-auth-profile-plan.md`.

Reflection (Iteration 4):
1. Accomplished so far:
- Maintained a clean implementation boundary while waiting for edit access.
- Revalidated that no further discovery work is needed before phase-1 code changes.
- Documented the blocker repeatedly so the run state is explicit and reviewable.

2. What is working well:
- The plan, scope, and sequence remain correct.
- The exact file-level edits for phase 1 are already known.
- No conflicting requirements or hidden dependencies have appeared.

3. What is not working / blocking progress:
- Non-markdown file editing is still blocked, preventing any real implementation progress.
- The Ralph loop cannot convert the approved plan into code while the session remains under markdown-only restrictions.

4. Should the approach be adjusted:
- No code approach adjustment is needed.
- The only meaningful change is operational: unlock non-markdown edits or restart execution in a normal implementation-capable session.

5. Next priorities once unlocked:
- Add `auth` and `model` to the direct URL tool schema and Morph payload forwarding.
- Update autotest auth-policy wording to the phased profile-first strategy.
- Update README docs/examples for direct URL auth/model usage.
- Add tests for forwarding and wording changes.
- Run a plan-conformance review and iterate if needed.

Reflection (Iteration 5):
1. Accomplished so far:
- Confirmed the run remains blocked for the same operational reason and not because of any unresolved product or code design question.
- Preserved a precise handoff state so implementation can resume immediately after unlock without repeated discovery.
- Kept the checklist intact instead of fabricating pseudo-progress.

2. What is working well:
- The implementation target is narrow, well-defined, and still aligned with the approved plan.
- The known next edits remain small and phase-appropriate: tool schema/payload, skill wording, README examples, tests.
- No further architectural rethink is needed for phase 1.

3. What is not working / blocking progress:
- Non-markdown edit restrictions still prevent any code, test, or README changes.
- The Ralph loop is now effectively waiting on session capability rather than task analysis.

4. Should the approach be adjusted:
- The code approach should remain unchanged.
- The only rational adjustment is to stop treating this as a markdown-only planning session and resume in a normal implementation-capable context.

5. Next priorities once unlocked:
- Implement `auth` and `model` support in `morph_browser_test_url`.
- Update `morph-autotest` wording to explicitly state the phased auth strategy and profile dependency on sticky-key registry.
- Update README examples/docs.
- Add automated tests for forwarding and policy wording.
- Run a final review against `plans/morph-browser-auth-profile-plan.md` and iterate if anything is still missing.

Reflection (Iteration 6):
1. Accomplished so far:
- Verified the task is still ready for immediate execution once file-edit restrictions are lifted.
- Preserved continuity across Ralph iterations so no prior reasoning is lost.
- Confirmed phase 1 remains the correct slice to implement before any sticky-key/profile registry work.

2. What is working well:
- The approved plan and the Ralph task are fully aligned.
- The sequence of edits remains straightforward and low risk once implementation is possible.
- There is still no evidence that phase-1 scope needs expansion or reduction.

3. What is not working / blocking progress:
- Non-markdown edit restrictions continue to block implementation in code, tests, and docs.
- Additional Ralph iterations do not change the blocker, so progress remains operationally stalled.

4. Should the approach be adjusted:
- No code or product approach change is needed.
- The practical adjustment is to unlock the session or rerun in an implementation-capable mode before continuing the Ralph loop.

5. Next priorities once unlocked:
- Patch `extensions/morph/index.js` for `auth` and `model` schema/payload support.
- Update `skills/morph-autotest/SKILL.md` for the phased auth strategy wording.
- Update `README.md` examples and tool docs.
- Add/update automated tests.
- Review against `plans/morph-browser-auth-profile-plan.md` and iterate if needed.

Reflection (Iteration 7):
1. Accomplished so far:
- Confirmed the task remains blocked only by session restrictions and not by uncertainty in the approved plan.
- Kept the task state fully up to date so implementation can resume without loss once access is restored.
- Verified again that phase 1 should not be expanded into sticky-key/profile registry work yet.

2. What is working well:
- The implementation scope is stable and still directly tied to the approved plan.
- The required code changes remain limited and mechanically clear.
- The review criteria for completion are already defined.

3. What is not working / blocking progress:
- Non-markdown edit restrictions still prevent editing code, tests, and docs.
- The Ralph loop is effectively idle until the environment allows implementation.

4. Should the approach be adjusted:
- No implementation design change is warranted.
- The only useful adjustment is environmental: unlock non-markdown edits or restart outside markdown-only planning restrictions.

5. Next priorities once unlocked:
- Implement `auth` and `model` support in the direct URL browser tool.
- Update the autotest skill wording for phased auth strategy.
- Update README examples/docs.
- Add/update tests.
- Run plan review and iterate if any gaps remain.

Reflection (Iteration 8):
1. Accomplished so far:
- Completed all useful discovery and reflection possible under markdown-only restrictions.
- Preserved a complete execution handoff for the exact phase-1 implementation work.
- Confirmed repeatedly that the remaining work is implementation-only, not analysis-only.

2. What is working well:
- The approved plan remains sound.
- The next code edits are fully specified.
- The review target at the end of implementation is already defined.

3. What is not working / blocking progress:
- Non-markdown file edits are still blocked, so the checklist cannot advance further in this session.
- This is now a hard environment blocker rather than a planning or design blocker.

4. Should the approach be adjusted:
- No implementation approach adjustment is needed.
- The correct action is to resume in a normal implementation-capable session and then execute phase 1 directly.

5. Next priorities once unlocked:
- Implement `auth` and `model` in `morph_browser_test_url`.
- Update `morph-autotest` auth wording.
- Update README docs/examples.
- Add/update tests.
- Review against `plans/morph-browser-auth-profile-plan.md` and iterate if needed.
