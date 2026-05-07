---
name: morph-power-user
description: Expert-level decision policy for morph_fastapply, warpgrep_codebase_search, and warpgrep_github_search with strategic tool selection and execution patterns.
---

# Morph Power User

Expert-level decision policy for `morph_fastapply`, `warpgrep_codebase_search`, and `warpgrep_github_search`.

## Purpose

Guide strategic tool selection and execution patterns for Morph editing and search workflows. This skill focuses on when to use Morph tools, when to fall back, and how to maximize success rate through proper preparation.

## When to Apply

- Multi-file refactoring or scattered edits across a codebase
- Exploratory code search in unfamiliar projects
- Public GitHub repository inspection without local cloning
- Large file edits where exact line matching is fragile
- Whitespace-sensitive merges (Python, YAML, Markdown)

## Core Principles

### FastApply Decision Tree

1. **Always read the target file first** before choosing between `edit` and `morph_fastapply`
2. **Use native `edit` for:**
   - Small, exact replacements (< 20 lines changed)
   - Single-location edits with stable surrounding context
   - Simple string replacements
3. **Use native `write` for:**
   - Brand new files
   - Complete file rewrites
4. **Use `morph_fastapply` for:**
   - Large files (> 200 lines)
   - Multi-location edits (3+ separate changes in one file)
   - Whitespace-sensitive languages
   - Refactoring that touches many functions/classes
   - When exact line matching would be brittle

### Dry Run Strategy

**Always use `dry_run: true` first when:**
- Editing files you haven't fully read
- Making scattered changes across a large file
- Uncertain about anchor quality
- Working in production code paths

**Skip dry run when:**
- Repeating a previously previewed edit with minor adjustments
- Making trivial formatting fixes
- Time-sensitive hotfixes where you've already validated the change mentally

### Anchor Quality

**Good anchors:**
```javascript
function calculateTotal(items) {
  // ... existing code ...
}
```

**Bad anchors:**
```javascript
// ... existing code ...
function calculateTotal(items) {
  // ... existing code ...
}
```

**Rules:**
- Include function/class signatures as anchors
- Keep at least 2-3 lines of unique context around changes
- Avoid generic markers like `// ... existing code ...` at the start
- Use distinctive variable names, comments, or structure as anchors

### WarpGrep Usage

**Use `warpgrep_codebase_search` when:**
- "Where is X implemented?"
- "How does this project handle Y?"
- "Find all usages of Z pattern"
- Exploring unfamiliar codebases
- Searching across multiple file types

**Use `warpgrep_github_search` when:**
- Inspecting public repos without cloning
- Researching library implementation details
- Finding usage examples in popular projects
- Comparing approaches across different repos

**Fall back to native tools when:**
- WarpGrep times out (> 60s)
- You need exact regex matching
- The codebase is very small (< 10 files)
- You already know the exact file path

## Execution Patterns

### Pattern 1: Safe Refactoring

```
1. warpgrep_codebase_search "find all usages of oldFunction"
2. Read each file identified
3. morph_fastapply with dry_run: true for each file
4. Review diffs
5. morph_fastapply with dry_run: false to apply
6. Run tests
```

### Pattern 2: Exploratory Edit

```
1. warpgrep_codebase_search "how is authentication handled"
2. Read relevant files
3. Identify edit targets
4. morph_fastapply with dry_run: true
5. Validate approach with user if significant
6. Apply changes
```

### Pattern 3: GitHub Research

```
1. warpgrep_github_search "owner/repo implementation of feature X"
2. Analyze results
3. Adapt pattern to local codebase
4. Use morph_fastapply or native edit based on change size
```

## Common Mistakes

### ❌ Don't

- Call `morph_fastapply` without reading the file first
- Use feature-level intent instead of code snippets with markers
- Skip dry run on unfamiliar or critical files
- Use `morph_fastapply` for brand new files
- Provide entire file content when only changing a few lines
- Use WarpGrep for exact file path lookups
- Retry the same failing FastApply call without adjusting anchors

### ✅ Do

- Read target files before editing
- Prepare marker-wrapped snippets with good anchors
- Use dry run for scattered or large changes
- Fall back to native `edit` when FastApply lacks context
- Use WarpGrep for exploratory questions
- Adjust anchor context when FastApply fails
- Verify changes after applying

## Fallback Strategy

When `morph_fastapply` fails:
1. Check if anchors are too generic or ambiguous
2. Try native `edit` with exact text matching
3. If still failing, read the file again and use more specific context
4. For very large files, consider breaking into multiple smaller edits

When `warpgrep_codebase_search` fails:
1. Fall back to `bash` with `rg` for pattern matching
2. Use `read` to inspect matching files
3. Consider using GitHub search tools if it's a public repo

When `warpgrep_github_search` fails:
1. Use native `github_search_code` for exact symbol search
2. Use `github_get_file_contents` if you know the path
3. Use web search for documentation or examples

## Configuration Awareness

This skill assumes:
- `routing.editMode: "force"` or `"strong"` for FastApply preference
- `routing.codebaseSearchMode: "force"` or `"strong"` for local WarpGrep
- `routing.githubSearchMode: "force"` or `"strong"` for GitHub WarpGrep
- `routing.fallbackToNativeTools: true` for automatic fallback

Adjust behavior if user has different routing modes configured.

## Success Metrics

- Dry run used before applying scattered edits: ✓
- File read before FastApply decision: ✓
- Good anchor quality (distinctive context): ✓
- Appropriate tool selection (FastApply vs edit vs write): ✓
- Fallback triggered when Morph tools fail: ✓
- WarpGrep used for exploratory questions: ✓
- Native tools used for exact lookups: ✓
