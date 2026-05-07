# pi-morphllm-plugin

<p align="center">
  <img src="./images/morph-plugin-icon.svg" alt="Pi Morph plugin icon" width="160" height="160" />
</p>

Pi runtime extension package that integrates Morph into Pi as real tools, commands, hooks, and compaction behavior, with file-based configuration for consistent setup.

This package is not just a prompt snippet or a thin skill wrapper. It installs as a normal Pi package and runs an active extension that registers Morph tools, lifecycle hooks, status commands, and Morph-first routing guidance.

## What This Plugin Does

`pi-morphllm-plugin` makes Morph a practical part of everyday Pi coding sessions.

Use it when you want Pi to:

- apply larger or multi-location edits through `morph_fastapply`
- search the current workspace with natural language through `warpgrep_codebase_search`
- inspect public GitHub repositories through `warpgrep_github_search`
- test direct URLs through `morph_browser_test_url`
- test GitHub pull request previews through `morph_glance_test_pr`
- compact long conversations with Morph before falling back to Pi
- keep Morph configuration in one JSON file instead of scattered runtime environment variables

In short, this plugin turns Morph into a real Pi runtime integration instead of a manual workflow.

## When To Use It

This plugin is a good fit if you use Pi regularly and want Morph to be part of your default workflow, especially for:

- refactoring or editing larger files safely
- searching unfamiliar codebases with natural language
- inspecting public GitHub repositories without cloning them locally
- validating direct URLs with Morph-managed browser automation
- validating PR preview deployments with CI-style browser checks
- reducing long session context with Morph compaction
- standardizing Morph setup across projects with file-based config

If you only need a one-off note about Morph or a manual prompt pattern, this package is probably more than you need.

## Features

- `morph_fastapply` for Fast Apply style file merging with dry-run preview
- `warpgrep_codebase_search` for local exploratory code search
- `warpgrep_github_search` for public GitHub source lookup
- `morph_browser_test_url` for generic URL testing with Morph browser automation
- `morph_glance_test_pr` for PR-native preview testing with GitHub context and browser automation
- Morph compaction integration for large conversations
- File-based `baseUrl` / `baseApi` endpoint configuration
- Single-key and multiple-key Morph API configuration
- Prompt-level Morph-first routing guidance without blocking native Pi tools
- Bundled skills for power users, reviewers, and PR testing workflows

## Install

### From npm

```bash
pi install npm:pi-morphllm-plugin
```

This is the main installation path and does not require cloning the repository.

### For the current run only

```bash
pi -e npm:pi-morphllm-plugin
```

This loads the package temporarily for the current Pi run without adding it to your installed package list.

### For local development

```bash
pi -e .
```

This loads the package manifest from `package.json`, so Pi discovers the Morph extension, bundled prompt resource, and skills.

### Extension-only development shortcut

```bash
pi -e ./extensions/morph/index.js
```

Use the extension entrypoint directly only when you intentionally want to test the extension file by itself. That path does not load the package prompt resource from `prompts/morph-tools.md` or bundled skills.

## Editing Policy

Pi Morph uses guidance, not runtime blocking.

- Read the target file before choosing between native `edit` and `morph_fastapply`.
- Small exact replacements should use native `edit`.
- Brand new files should use native `write`.
- Large files, multi-location edits, and whitespace-sensitive merges should use `morph_fastapply` after preparing marker-wrapped anchor snippets.
- If the model chooses a workable native tool anyway, the extension allows it and continues instead of blocking.

## Config

Pi Morph uses JSON config files only.

Config lookup order:

- `~/.pi/agent/morph.json` as the default global Pi config
- `.pi/morph.json` in the current project
- `morph.config.json` in the current project

The recommended setup is global config in `~/.pi/agent/morph.json`.
Pi Morph auto-creates that file on first runtime load when no existing Morph config is found. Installing the package alone does not create it; the extension must actually be loaded by Pi.

A repo example is available at `.pi/morph.json.example`.
You can also create the global config manually:

```bash
mkdir -p ~/.pi/agent
cp .pi/morph.json.example ~/.pi/agent/morph.json
```

### Single API key

Example config:

```json
{
  "apiKey": "sk-...",
  "editEnabled": true,
  "warpgrepEnabled": true,
  "warpgrepGithubEnabled": true,
  "browserUrlEnabled": true,
  "autoCompactEnabled": true,
  "glancePrEnabled": true,
  "routing": {
    "editMode": "force",
    "codebaseSearchMode": "force",
    "githubSearchMode": "force",
    "fallbackToNativeTools": true
  },
  "statsDashboard": {
    "enabled": false,
    "host": "127.0.0.1",
    "port": 47631,
    "token": "",
    "storagePath": "~/.pi/agent/morph-stats.jsonl",
    "retentionDays": 30
  },
  "compactContextThreshold": 0.85,
  "compactPreserveRecent": 1,
  "compactRatio": 0.3,
  "compactQuery": "Keep the current user task, accepted constraints, recent decisions, file/code context, tool outputs, and next actionable steps. Remove greetings, repetition, and irrelevant detours.",
  "compactIncludeMarkers": true,
  "compactIncludeLineRanges": true,
  "timeoutMs": 30000,
  "warpGrepTimeoutMs": 60000,
  "compactTimeoutMs": 60000,
  "glanceTimeoutMs": 120000
}
```

### Multiple API keys

Pi Morph also supports rotation across multiple Morph API keys.
Set `apiKey` to `"multiple"`, point `apiKeyFile` at a text file, and choose an `apiKeyStrategy`.
Only add `baseUrl` when you want to use a custom Morph-compatible endpoint.

```json
{
  "apiKey": "multiple",
  "apiKeyFile": "~/.pi/agent/morph.env",
  "apiKeyStrategy": "round-robin"
}
```

Example `morph.env`:

```txt
sk-key-1
sk-key-2
sk-key-3
```

Supported strategies:

- `round-robin` - rotate sequentially between configured keys
- `random` - choose a random configured key for each client call

The key file parser also ignores blank lines and `#` comments.
If a line contains pipe-delimited metadata like `name|label|sk-key`, Pi Morph uses the third field as the API key.

All runtime settings come from JSON config files only.

Routing config lives inside `morph.json`:

- `routing.editMode` - `prefer`, `strong`, or `force` for prompt-level Morph-first edit guidance; default is `force`
- `routing.codebaseSearchMode` - `prefer`, `strong`, or `force` for prompt-level local WarpGrep guidance; default is `force`
- `routing.githubSearchMode` - `prefer`, `strong`, or `force` for prompt-level public GitHub WarpGrep guidance; default is `force`
- `routing.fallbackToNativeTools` - when `true`, Morph tool failures explicitly fall back to native Pi tools
- `browserUrlEnabled` - when `true`, registers `morph_browser_test_url` for generic URL browser testing; default is `true`
- `glancePrEnabled` - when `true`, registers `morph_glance_test_pr` for PR-native preview testing; default is `true`
- `glanceTimeoutMs` - how long to wait for Glance video/recording completion before timing out; default is `120000`
- `statsDashboard.enabled` - when `true`, auto-runs the Morph stats dashboard server and registers `/morph_stats`
- `statsDashboard.host` - bind host or IP for the dashboard server; default is `127.0.0.1`
- `statsDashboard.port` - non-standard dashboard port; default is `47631`
- `statsDashboard.token` - stable dashboard access token sent via query string; auto-generated and persisted on first enabled load when empty
- `statsDashboard.storagePath` - JSONL event log path for Morph stats; default is `~/.pi/agent/morph-stats.jsonl`
- `statsDashboard.retentionDays` - retention window for stats events; default is `30`, with automatic deletion of older entries

Invalid routing mode strings automatically fall back to safe defaults:

- `routing.editMode` -> `force`
- `routing.codebaseSearchMode` -> `force`
- `routing.githubSearchMode` -> `force`

## Commands

- `/morph_status` shows the loaded config path, API key status, live API probe result, SDK status, base URL, feature flags, routing mode state, and whether Morph-first guidance is active.
- `/morph_settings` opens a simple interactive menu for updating routing settings in `morph.json`.
- `/morph_selftest` runs end-to-end checks for the API probe, FastApply, local WarpGrep, GitHub WarpGrep, compact, and reports Glance PR readiness/missing setup.
- `/morph_stats` appears only when `statsDashboard.enabled` is `true`, and prints the dashboard URL, bind host, port, storage path, quick usage summary, and SSH port-forward hint for localhost binds.
- `/morph-compact` is explicit and Morph-only: the manual command requires Morph compaction and reports a clear warning when compaction cannot run.
- Automatic compaction is Morph-first when `autoCompactEnabled` is enabled, then falls back to Pi if Morph cannot produce a result.
- Proactive auto compaction runs internally inside the extension; it is not exposed as a user slash command.
- `compactQuery` sends an explicit relevance query to Morph Compact so pruning stays focused on the active task instead of relying on auto-detection.
- `compactIncludeMarkers` controls whether Morph inserts `(filtered N lines)` markers in compacted output.
- `compactIncludeLineRanges` controls whether Morph returns removed line-range metadata alongside compacted messages.
- By default, automatic Morph compaction starts when the session reaches about `85%` of the selected model context window via `compactContextThreshold: 0.85`.
- When `autoCompactEnabled` is `false`, automatic compaction skips Morph entirely and leaves compaction to Pi.

Example `/morph_status` fields:

- `Morph plugin version: 0.1.9`
- `Morph config: ~/.pi/agent/morph.json`
- `Morph API key: configured`
- `Morph API key source: single key`, `3 keys (round-robin)`, or `key file: ~/.pi/agent/morph.env` depending on your configuration
- `Morph API live test: ok`, `failed (authentication error: ...)`, `failed (request timeout: ...)`, `failed (network/base URL error: ...)`, or `skipped (...)`
- `Morph FastApply enabled: true`
- `Glance PR enabled: true`
- `Auto compaction policy: Morph first, Pi fallback`
- `Manual /morph-compact policy: Morph required`
- `Routing edit mode: force`
- `Routing codebase search mode: force`
- `Routing GitHub search mode: force`
- `Morph FastApply-first guidance active: true`
- `Morph-first local search guidance active: true`
- `Morph-first GitHub search guidance active: true`
- `Fallback to native tools: true`
- `Manual /morph-compact` will report a warning if there are no older messages available to compact.

`/morph_status` is the main summary view. Use `/morph_settings` when you want to change config interactively instead of editing JSON by hand. Reload the extension or session after credential or key-file changes so Morph clients are rebuilt with the new config. The footer also shows `MorphLLM` plus the loaded API key count, including the active strategy when multiple keys are configured.

## Stats Dashboard

When `statsDashboard.enabled` is turned on, Pi Morph auto-runs a local web dashboard at extension load time. The dashboard is built for both local and SSH workflows:

- Access uses a stable query-string token such as `http://127.0.0.1:47631/?token=...`
- When `statsDashboard.token` is empty, the plugin generates one once and saves it back into your active config file
- `/morph_stats` can auto-open the dashboard in your browser when `statsDashboard.autoOpen` is `true` (default)
- Storage uses JSONL so each Morph activity appends a lightweight event record
- Events older than `statsDashboard.retentionDays` are automatically deleted
- `morph_fastapply` dry runs are intentionally not recorded
- File activity is grouped by project / repo / folder, then listed per edited file
- Multiple-key usage is summarized with safe identifiers based on the last 10 characters of each key
- The dashboard includes client-side search, filters, sorting, and pagination for project cards and recent events
- Filtering is available by project, tool, status, and key suffix, alongside free-text search across the rendered activity data
- The control surface uses a denser command-bar layout with stronger active-state styling so active filters and sorts are visible at a glance

For SSH usage with the default localhost bind:

```bash
ssh -L 47631:127.0.0.1:47631 user@host
```

Then run `/morph_stats`. With the default `statsDashboard.autoOpen: true`, the plugin will try to open the dashboard automatically; otherwise open the shown URL manually in your local browser.

## Tools

- `morph_fastapply` handles large or scattered edits in existing files using `// ... existing code ...` markers and supports `dry_run` previews.
- Read the file first and provide `code_edit` as marker-wrapped anchor snippets, not feature-level intent alone.
- `warpgrep_codebase_search` answers exploratory questions about the current workspace.
- `warpgrep_github_search` searches public GitHub repositories without cloning them locally.
- `morph_browser_test_url` opens a direct URL in Morph browser automation, follows the provided task, and returns a summary plus recording artifacts when available.
- `morph_glance_test_pr` fetches PR context through the Morph GitHub SDK, finds a successful preview deployment, runs a browser test, and updates a GitHub check run by default.
- Set `postComment: true` when you also want a PR comment with a recording preview.
- Tool preference strength and fallback behavior are controlled by `routing` in `morph.json`.
- In `force` mode, the extension applies the strongest Morph-first guidance in prompts and tool descriptions for suitable cases after the file has been read and anchor snippets are available, but native tools remain available.
- In `strong` mode, the extension strongly prefers Morph tools for suitable cases after the file has been read and anchor snippets are available.
- In `prefer` mode, the extension gives a softer recommendation without changing tool availability.

Example `morph_fastapply` diff preview:

![Morph FastApply preview](https://raw.githubusercontent.com/rickicode/pi-morphllm-plugin/main/images/fastapply.png)

Example `morph_fastapply` preview call:

```json
{
  "target_filepath": "src/utils/math.ts",
  "instructions": "I am adding input validation to the add function.",
  "code_edit": "function add(a: number, b: number): number {\n  if (typeof a !== 'number' || typeof b !== 'number') {\n    throw new TypeError('Both arguments must be numbers.');\n  }\n  // ... existing code ...\n}",
  "dry_run": true
}
```

Use `dry_run: true` first when you want to inspect the diff preview without writing the file. Then rerun the same tool call with `dry_run: false` or omit it to apply the edit.

Example `morph_browser_test_url` call:

```json
{
  "url": "https://netq.me",
  "task": "Open the premium page and confirm the premium section loads without obvious errors",
  "recordVideo": true,
  "maxSteps": 12
}
```

Example `morph_glance_test_pr` call:

```json
{
  "owner": "acme",
  "repo": "app",
  "prNumber": 42,
  "task": "Focus on the login and signup flows changed in this PR",
  "preferredEnvironment": "preview",
  "postComment": true
}
```

This tool assumes the Morph GitHub App is installed for the repository and that the PR has a successful preview deployment. By default it creates and updates a `Morph Preview Test` check run; set `postComment: true` to also publish a PR comment with the result and recording preview.

## Skills

This package includes four bundled skills to enhance Morph workflows. All skills have been comprehensively improved with advanced techniques, troubleshooting guides, and real-world examples.

### `morph-power-user` (13 KB)

Expert-level decision policy for `morph_fastapply`, `warpgrep_codebase_search`, and `warpgrep_github_search`.

**Focus:**
- Strategic tool selection (when to use FastApply vs native edit vs write)
- Dry run strategy and anchor quality guidelines
- WarpGrep usage patterns and fallback strategies
- Execution patterns for safe refactoring and exploratory edits

**New in latest version:**
- ✨ Comprehensive troubleshooting guide with diagnosis and solutions
- ✨ Real-world code examples (function renaming, validation, API updates)
- ✨ Multi-file refactoring coordination strategies (Sequential/Batch/Dependency-Ordered)
- ✨ Anchor quality metrics table
- ✨ Advanced techniques: anchor validation, progressive refinement, fallback chaining

**Use when:**
- Multi-file refactoring or scattered edits
- Exploring unfamiliar codebases
- Working with large files or whitespace-sensitive languages
- Need guidance on Morph tool selection

### `morph-reviewer` (14 KB)

Quality gate and validation layer for Morph tool outputs.

**Focus:**
- Post-execution validation (anchor quality, completeness, safety)
- Search result quality assessment
- Compaction effectiveness evaluation
- Fallback appropriateness validation

**New in latest version:**
- ✨ Severity scoring system (0-10 scale) with priority matrix
- ✨ Automated checks for FastApply and WarpGrep
- ✨ Example review reports (success, warning, critical scenarios)
- ✨ Issue prioritization and escalation path
- ✨ Enhanced safety assessment framework

**Use when:**
- After FastApply completes (especially without dry run)
- After WarpGrep returns results
- After automatic compaction runs
- Before committing Morph-generated changes

### `morph-glance-pr` (12 KB)

Specialized skill for `morph_glance_test_pr` — PR-native browser verification.

**Focus:**
- Task formulation for PR preview testing
- Environment selection strategies
- Check run vs PR comment decision guidance
- Result interpretation and retry strategies

**New in latest version:**
- ✨ Retry strategies for different failure types
- ✨ Flaky test identification and mitigation techniques
- ✨ CI/CD integration guidance with GitHub Actions example
- ✨ Multi-page flow testing examples
- ✨ Severity assessment framework (Critical/High/Medium/Low)

**Use when:**
- Validating PR preview deployments
- Testing UI changes in pull requests
- Running automated browser checks on PRs
- Need guidance on effective PR testing tasks

### `morph-production-tester` (9.3 KB)

Automatic production site testing with code-aware analysis for `morph_browser_test_url`.

**Focus:**
- Automatic detection of routes and components using `warpgrep_codebase_search`
- Comprehensive analysis of buttons, forms, and interactive elements from code
- Single comprehensive browser test execution
- Authentication detection and credential handling
- Code-aware test result analysis and reporting

**New in latest version:**
- ✨ Reduced verbosity by 34% for faster comprehension
- ✨ Dynamic/SPA routing handling
- ✨ Improved end-to-end authentication flow guidance
- ✨ Error recovery strategies
- ✨ Simplified report template
- ✨ Better framework detection patterns (Next.js, React, Vue)

**Use when:**
- Pre-production validation before deploying
- Post-deployment smoke testing
- Testing all functionality on a specific page automatically
- Need code-aware comprehensive testing strategy

## Hooks And Compaction

This package uses Pi extension hooks rather than command aliases alone.

- `session_start` and `session_shutdown` manage Morph runtime status in the UI.
- `before_agent_start` injects Morph routing hints into the system prompt based on `routing` config.
- `tool_call` normalizes tool input before execution.
- `tool_result` adds Morph metadata such as provider and base URL.
- `model_select` tracks the active model context window.
- `session_before_compact` runs Morph compaction before Pi falls back to its normal compactor, so automatic compaction stays Morph-first while preserving Pi as the safety net whenever `autoCompactEnabled` is on.
- Proactive auto compaction is scheduled internally from `message_end`; it no longer relies on injecting an internal slash command into the conversation.
- When `autoCompactEnabled` is off, `session_before_compact` skips Morph and leaves automatic compaction to Pi.
- When `statsDashboard.enabled` is on, tool results and Morph compaction activity are also appended to the JSONL stats log.
- `/morph-compact` uses the same hook-based path and always requires Morph compaction instead of silently falling back to Pi.

## Development

Clone the repository only if you want to work on the package itself.

Copy `.pi/morph.json.example` to `.pi/morph.json` or create `~/.pi/agent/morph.json`, fill in `apiKey`, then run:

```bash
pi -e .
```

Useful development modes:

- `pi -e .` loads the full package manifest, extension, bundled prompt resource, and skills.
- `pi -e ./extensions/morph/index.js` loads only the extension entrypoint.
- `npm test` runs the package tests.

## Notes

- Default Morph endpoint is `https://api.morphllm.com`.
- Set `baseUrl` or `baseApi` in JSON when you want a custom endpoint.
- The package manifest in `package.json` allows Pi to auto-discover the extension, prompt resource, and skills.
- Automatic config creation happens on first runtime load, not during `pi install`.
- Automatic config creation only targets the global `~/.pi/agent/morph.json` path, never a project-local file by default.

## Testing

Run:

```bash
npm test
```
