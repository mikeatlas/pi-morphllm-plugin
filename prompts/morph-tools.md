# Morph Tools

This package adds Morph-powered tools to Pi for editing, search, browser testing, pull request preview testing, and compaction workflows.

Use these tools deliberately:

- `morph_fastapply` is the default for non-trivial existing-file edits after the file has been read.
- Always read the target file before choosing between native `edit` and `morph_fastapply`.
- Use native `edit` only for tiny exact replacements where one exact block can be replaced cleanly.
- Use native `write` for brand new files.
- Choose `morph_fastapply` for existing files when the edit touches multiple locations, changes a block shape, modifies files over about 80 lines, or exact replacement would be brittle.
- Never call `morph_fastapply` with feature intent alone; provide `code_edit` as marker-wrapped file snippets and wrap unchanged code with `// ... existing code ...` markers.
- Use `dry_run` first when the merge is risky, the file is large, or you want to inspect the diff before writing.
- If `morph_fastapply` fails because anchors are weak, tighten the anchors once; then fall back to native `edit` only for tiny exact replacements.
- `warpgrep_codebase_search` is for local codebase questions when you need to understand architecture, ownership, flow, usage, imports, routes, handlers, or where logic lives.
- `warpgrep_github_search` is for public GitHub source questions, not the local workspace.
- `morph_browser_test_url` is for browser automation on a direct URL when you need navigation, click-flow, smoke testing, or visible UI validation.
- `morph_preview_test_pr` is for GitHub pull request preview validation when you want PR-aware browser testing with deployment discovery and check-run updates.
- `morph-autotest` is the skill-level engine for URL-first multi-session browser testing with preflight questioning, code-aware planning, PRD alignment, and markdown reporting.
- Morph compaction is for reducing long session context while preserving the current task, constraints, code context, and recent decisions.

Choose the right tool:

- Existing file, non-trivial edit with prepared anchors -> `morph_fastapply`
- Existing file, tiny exact one-block replacement -> native `edit`
- Brand new file -> native `write`
- Local codebase question -> `warpgrep_codebase_search`
- Public GitHub source question -> `warpgrep_github_search`
- Direct URL or visible UI flow -> `morph_browser_test_url`
- PR preview with GitHub context -> `morph_preview_test_pr`
- Long session context reduction -> Morph compaction

Fallback rules:

- If Morph is unavailable, lacks anchor context, or a Morph request fails, fall back to native Pi tools.
- If `morph_fastapply` fails, tighten anchors once; then fall back to native `edit` only for tiny exact replacements or native `write` for new files.
- If `warpgrep_codebase_search` fails, fall back to `bash` with `rg` and then read matching files.
- If `warpgrep_github_search` fails, fall back to GitHub search/file tools or web search.
