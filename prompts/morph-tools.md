# Morph Tools

This package adds Morph-powered tools to Pi for editing, search, and compaction workflows.

- `morph_fastapply` is for existing-file edits that are large, multi-location, or whitespace-sensitive.
- Read the target file before choosing between native `edit` and `morph_fastapply`.
- Use native `edit` for small exact replacements and native `write` for brand new files.
- `warpgrep_codebase_search` is for natural-language exploration of the current workspace.
- `warpgrep_github_search` is for natural-language exploration of public GitHub repositories.
- When using `morph_fastapply`, provide `code_edit` as marker-wrapped file snippets and wrap unchanged code with `// ... existing code ...` markers.
- If Morph is unavailable, lacks anchor context, or a Morph request fails, fall back to native Pi tools.
