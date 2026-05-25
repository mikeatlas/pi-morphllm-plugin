# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-05-25

### Added
- Added a TypeScript build pipeline with compiled runtime output under `dist`, separate compiled validation output under `dist-test`, and release validation wired through Mise.
- Added modular TypeScript runtime files for clients, config, profiles, proxy handling, stats, results, paths, autotest, compact runtime, runtime prompts/status, and each Morph tool builder.
- Added package-entry coverage to verify the compiled Pi extension entrypoint imports from the npm package manifest.
- Added `morph_browser_test_url` for direct URL browser automation with auth payload support, sticky profile reuse, recording controls, and configurable browser execution timeouts.
- Added `morph_preview_test_pr` for PR-native preview validation with GitHub context, replacing the older Glance-oriented tool naming.
- Added `/morph_autotest` plus bundled `morph-autotest` and `morph-preview-pr` skills for URL-first test intake, subflow planning, and preview-focused browser validation workflows.
- Added Morph profile registry and consolidated remote/local profile management under `/morph_profile <action>`, including `list`, `list-remote`, `register`, `remove`, `sync`, `create`, `update`, and `delete`.
- Added HTTP proxy support for Morph API calls, including proxy rotation, blocked-proxy cooldown tracking, and proxy-aware retry/failover handling.
- Added richer agent-facing routing guidance in the bundled prompt, README, and runtime notes so Pi can choose between FastApply, WarpGrep, browser tools, preview testing, and native fallbacks more predictably.

### Changed
- Migrated extension source, tests, and validation scripts from legacy JavaScript/MJS to TypeScript while preserving the Node/Pi runtime as compiled JavaScript.
- Changed the package and Pi extension entrypoint to `./dist/extensions/morph/index.js` so package installs load the compiled TypeScript runtime.
- Split the former monolithic Morph runtime into focused modules, reducing `runtime-full.ts` to Pi registration glue while tool builders and compaction logic live in dedicated files.
- Renamed PR preview references from `glance` to `preview` across commands, prompts, skills, package metadata, and documentation.
- Moved default Morph config and state paths from `~/.pi/agent/*` to `~/.pi/morph/*`, including API key files, archived key files, proxy state, profile registry, and generated config defaults.
- Changed multi-key handling to use fixed Morph home files such as `~/.pi/morph/morph.env`, `morph-invalid.env`, `morph-rate-limited.env`, and `morph-api-keys.json`.
- Changed confirmed auth-failed API keys to be archived out of the active pool permanently instead of re-entering after a normal cooldown window.
- Improved WarpGrep, compact, and browser-related failover behavior with clearer auth/rate-limit/proxy error handling, lower-noise SDK failure surfacing, and deterministic retry behavior.
- Expanded JSON config support to cover browser execution timeouts, preview browser timeouts, compact marker toggles, profile registry paths, proxy settings, and safer enum parsing defaults.
- Rebalanced Morph FastApply guidance across prompts, runtime notes, skills, and error messages so non-trivial existing-file edits prefer `morph_fastapply`, while native `edit` is reserved for tiny exact one-block replacements.
- Trigger automatic Morph compaction immediately when an assistant turn fails with a model context overflow error such as `context_length_exceeded`, instead of waiting for the normal proactive compaction threshold.
- Show a dedicated UI warning when auto compaction starts because the active model exceeded its context window.
- Improved proactive auto compaction resiliency with better scheduling guards, callback recovery handling, and clearer skip behavior when automatic compaction is disabled or no serializable history is available.
- Refined browser/profile behavior so repeated protected runs prefer sticky profile resolution, remote profile sync uses deterministic active-key selection, and remote profile updates do not rewrite local registry metadata until the remote edit is actually confirmed.
- Expanded `README.md` and `.pi/morph.json.example` to match the new runtime config layout, package-first install path, proxy options, and Fast Model distillation settings.
- Updated direct Pi package references from the old `@mariozechner/*` scope to the new `@earendil-works/*` scope.
- Updated stats dashboard and runtime status surfaces to expose more detailed proactive auto-compaction state and related dashboard metadata.

### Removed
- Removed legacy extension source JavaScript files from `extensions/morph`; source runtime now lives in TypeScript and generated JavaScript is confined to build output.
- Removed compiled tests and scripts from the npm package surface by compiling validation artifacts to `dist-test` instead of publishable `dist`.
- Removed the old `morph-glance-pr` skill and legacy Glance terminology from the tracked package surface.
- Removed the outdated `plans/glance-v2-pr-native.md` planning artifact in favor of the preview-oriented workflow naming.

### Tests
- Converted test and validation script sources to TypeScript and updated local/release commands to execute compiled `dist-test` outputs.
- Added package dry-run assertions that compiled runtime files are included while legacy source/runtime files and validation artifacts are excluded.
- Added regression coverage for overflow-triggered auto compaction and non-overflow assistant error handling.
- Added proxy regression coverage plus expanded API-key failover coverage for permanent invalid-key archival, rate-limited key restoration, and global/provider-level rate-limit handling.
- Added or expanded coverage for browser tool registration, profile commands, autotest intake and execution, config parsing, package metadata, routing hints, and updated compact/runtime note behavior.

## [0.1.9] - 2026-05-04

### Changed
- Improved the dashboard UX with browser auto-open, denser controls, active-state styling, search, filters, sorting, pagination, favicon support, and low-flicker live refresh.
- Hardened stats storage and dashboard lifecycle for multi-session and multi-process use, including stale-lock recovery, non-blocking startup cleanup, restart after zero active sessions, and reuse of an already-running dashboard when the configured token matches.
- Optimized live polling by adding a lightweight `/snapshot` JSON endpoint instead of refetching and reparsing the full HTML page during refresh.
- Bumped the package and internal plugin version to `0.1.9`.

## [0.1.8] - 2026-05-03

### Changed
- Made global `~/.pi/agent/AGENTS.md` prompt insertion respect runtime config so it only runs when FastApply is enabled and `routing.editMode` is `force`.
- Made AGENTS prompt insertion best-effort so write failures no longer break Morph extension startup.
- Added test coverage for config-aware AGENTS prompt insertion behavior.
- Bumped the package and internal plugin version to `0.1.8`.

## [0.1.7] - 2026-05-03

### Changed
- Auto-create or update `~/.pi/agent/AGENTS.md` with a dedicated Morph FastApply instruction block so existing-file edits default to `morph_fastapply` guidance without duplicating the prompt.
- Simplified `prompts/morph-tools.md` so it stays a lightweight package prompt and avoids overlapping with global AGENTS policy and runtime routing hints.
- Refined `README.md` to explain more clearly what the plugin is for, when to use it, and how Morph integration behaves inside Pi.
- Bumped the package and internal plugin version to `0.1.7`.

## [0.1.6] - 2026-05-03

### Changed
- Manual `/morph_compact` now reports a clear warning when there are no older messages available to compact instead of surfacing a raw extension stack trace.
- Added test coverage for graceful manual compaction error handling.
- Bumped the package and internal plugin version to `0.1.6`.

## [0.1.5] - 2026-05-03

### Changed
- Added plugin version output to `/morph_status` so the active Morph plugin build is visible in the status summary.
- Added `/morph_selftest` to run real end-to-end checks for the Morph API probe, FastApply, local WarpGrep, GitHub WarpGrep, and compact using temporary files and sample queries.
- Tightened the GitHub self-test so it now requires actual `package.json` metadata to be found instead of treating any successful response as a pass.
- Bumped the package and internal plugin version to `0.1.5`.

## [0.1.4] - 2026-05-03

### Changed
- Switched the plugin to file-only configuration and removed runtime environment variable support so Morph settings always come from JSON config files.
- Added a live Morph API probe to `/morph_status`, including clearer failure categories for authentication, timeout, and network/base URL errors.
- Simplified manual compaction semantics so `/morph_compact` is always strict and Morph-only, while automatic compaction remains Morph-first with Pi fallback.
- Removed the `routing.forceMorphCompactCommand` setting from runtime config, interactive settings, tests, and documentation.
- Updated package metadata so the published author is `rickicode`.
- Bumped the package and internal plugin version to `0.1.4`.

## [0.1.3] - 2026-05-03

### Changed
- Removed `baseUrl` from generated default Morph config files so custom endpoints are only written when explicitly configured.
- Kept runtime fallback to the default Morph endpoint when no `baseUrl` override is provided.
- Renamed the default multi-key file from `~/.pi/agent/morph.txt` to `~/.pi/agent/morph.env` in runtime defaults, examples, and documentation.
- Renamed compaction config from `compactEnabled` to `autoCompactEnabled` and renamed related environment variables from `MORPH_COMPACT*` to `MORPH_AUTO_COMPACT*` across runtime code, docs, examples, and tests.
- Made `autoCompactEnabled` control automatic Morph compaction only, so disabling it stops auto Morph compaction without disabling the manual `/morph_compact` command.
- Kept automatic compaction Morph-first with Pi fallback when `autoCompactEnabled` is on.
- Kept `/morph_compact` strict and Morph-only, so the command still fails loudly instead of falling back to Pi compaction when Morph cannot be used.

## [0.1.2] - 2026-05-03

### Changed
- Improved package metadata for `pi.dev/packages` with a clearer description, bundled image assets, and `pi.image`.
- Updated `README.md` to use the published FastApply preview image URL.

## [0.1.1] - 2026-05-03

### Changed
- Bumped package version from `0.1.0` to `0.1.1`.
