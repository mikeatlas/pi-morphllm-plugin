# Glance V2 PR-native plan

## Context

Add a PR-aware Glance integration to `pi-morphllm-plugin` so Pi can test a pull request preview using Morph's GitHub SDK plus browser automation. The goal is to let the plugin fetch PR context and preview deployments automatically, run a Glance browser test with the PR diff, and optionally publish the outcome back to GitHub.

## Approach

Implement a new PR-native Morph tool on top of the existing extension patterns in `extensions/morph/index.js`. Reuse the current rotating `MorphClient` creation path, then add a `morph_preview_test_pr` tool that:

1. accepts GitHub repo + PR identifiers and execution options,
2. fetches PR context through `morph.github.pullRequests.get(...)`,
3. finds a usable preview deployment with `morph.github.deployments.list(...)`,
4. creates and updates a GitHub check run by default,
5. runs browser automation with the PR diff and preview URL,
6. waits for the recording/result,
7. optionally posts a PR comment in addition to the default check-run behavior,
8. reports structured results in the same style as existing Morph tools.

Keep the first implementation focused on the managed SDK path rather than Harness API so it matches the plugin's current one-call tool model. Default behavior follows the chosen V2 product decision: CI-style execution that runs the test and updates a check run automatically, with PR comments remaining optional.

## Files to modify

- `extensions/morph/index.js`
- `extensions/morph/config.js`
- `README.md`
- `package.json` only if the published SDK version needs to be bumped for required browser/GitHub APIs

## Reuse

- `createApiKeySelector(...)` in `extensions/morph/index.js` for key rotation across Morph SDK calls
- `createRotatingMorphClient(...)` in `extensions/morph/index.js` for exposing the same selected-key behavior to GitHub + browser operations
- `buildMorphFastApplyTool(...)` in `extensions/morph/index.js` as the main pattern for tool schema, renderers, execution flow, and fallback messaging
- `buildWarpGrepGithubTool(...)` in `extensions/morph/index.js` as the closest pattern for GitHub-oriented validation and user-facing errors
- `buildStatusLines(...)`, `/morph_status`, and `runMorphSelfTest(...)` in `extensions/morph/index.js` for feature visibility and smoke-test coverage
- `buildDefaultJsonConfig()` and `getMorphConfig()` in `extensions/morph/config.js` for new feature flags and timeouts
- The installed SDK package exports `MorphClient`, `BrowserClient`, and `GitHubClient`, which supports a PR-native design without adding another dependency layer; the exact instance methods still need one more API-shape check using a valid Morph key or package source inspection

## Steps

- [ ] Verify the exact browser/GitHub methods exposed by the installed `@morphllm/morphsdk` version and map them to a stable V2 flow (`createTask` vs `execute`, recording wait/get helpers, GitHub comment/check-run APIs). Initial inspection already confirmed the package exports the browser/GitHub client classes, but instance methods still need confirmation.
- [ ] Extend Morph config parsing/defaults with Glance-specific flags, likely including enable/disable and timeout controls, while preserving current config shape conventions.
- [ ] Add a new PR-native tool builder in `extensions/morph/index.js` with a schema for `owner`, `repo`, `prNumber`, optional `installationId`, preview selection options, and publish controls whose defaults reflect CI-style behavior (`updateCheckRun: true`, comment optional).
- [ ] Implement execution helpers for PR fetch, deployment lookup, preview selection, check-run create/update lifecycle, browser run, recording retrieval, and user-friendly failure states when GitHub App access or preview deployments are missing.
- [ ] Integrate the tool into registration, result rendering, stats events, and `/morph_status` output so the new capability behaves like the existing Morph tools.
- [ ] Extend `/morph_selftest` and `README.md` with the new PR-native workflow, setup requirements for the Morph GitHub App, default check-run behavior, and example usage.
- [ ] Only bump `@morphllm/morphsdk` in `package.json` if the current pinned range lacks the methods needed for the final implementation.

## Verification

- Confirm the SDK surface locally from Node imports before coding so the plan matches the installed package API.
- Run `node --test test/**/*.test.mjs` if existing tests cover extension behavior, and add/adjust tests only if the repo already has a clear pattern for tool behavior.
- Run `/morph_status` and verify the new Glance capability appears with correct enabled/disabled state.
- Run `/morph_selftest` and confirm the Glance/GitHub path reports a meaningful pass, skip, or missing-setup reason.
- Manually exercise the new tool against a repository/PR with a preview deployment and confirm it returns PR context, preview URL, recording identifiers, creates/updates the expected check run by default, and optionally posts a PR comment.
