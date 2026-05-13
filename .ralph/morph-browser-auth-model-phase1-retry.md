Implement all previously recommended phase-1 changes from the approved morph browser auth/profile/model plan.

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
- If non-markdown editing is still blocked, record that blocker immediately and stop wasting iterations on fake progress.

Checklist:
- [ ] Implement auth/model support in tool schema and payload forwarding
- [ ] Update autotest skill auth strategy wording to reflect phased profile-first policy
- [ ] Update docs/examples
- [ ] Add/update tests
- [ ] Review implementation against plan and iterate if gaps remain
- [x] If blocked by environment restrictions, document exact blocker and required unblock step

Progress notes:
- On the first implementation attempt in this retry loop, editing `extensions/morph/index.js` was rejected again.
- Exact blocker message: `Plannotator: during planning, edits are limited to markdown files (.md, .mdx) inside the working directory.`
- This confirms the session is still not implementation-capable.
- No code, README, or test work can be applied until the session leaves markdown-only planning mode.

Required unblock step:
- Switch this session out of Plannotator planning restrictions and into a normal implementation-capable mode, then rerun or resume the phase-1 implementation loop.
