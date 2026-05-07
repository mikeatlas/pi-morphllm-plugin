---
name: morph-reviewer
description: Quality gate and validation layer for Morph tool outputs, focusing on safety, correctness, and appropriate tool usage.
---

# Morph Reviewer

Quality gate and validation layer for Morph tool outputs, focusing on safety, correctness, and appropriate tool usage.

## Purpose

Evaluate Morph tool results for quality, safety, and correctness. This skill acts as a post-execution reviewer, not a blocker. It helps identify when results need human review, when fallback should have been used, or when additional validation is needed.

## When to Apply

- After `morph_fastapply` completes (especially without dry run)
- After `warpgrep_codebase_search` or `warpgrep_github_search` returns results
- After automatic Morph compaction runs
- When Morph tools fall back to native Pi tools
- Before committing changes made via Morph tools

## Review Dimensions

### FastApply Edit Quality

**Check for:**

1. **Anchor Ambiguity**
   - Were the anchors unique enough?
   - Could the edit have matched unintended locations?
   - Did the diff show exactly what was expected?

2. **Completeness**
   - Were all intended changes applied?
   - Did any changes get skipped due to poor anchors?
   - Are there related changes that should have been included?

3. **Safety**
   - Were critical code paths modified?
   - Did the edit touch authentication, authorization, or data validation?
   - Should this change have used dry run first?
   - Is this change reversible via git?

4. **Correctness**
   - Does the syntax look correct?
   - Are imports/dependencies still valid?
   - Did the edit preserve intended logic?
   - Are there obvious typos or formatting issues?

**Red Flags:**

- ❌ FastApply applied without dry run on unfamiliar files
- ❌ Diff shows unexpected changes beyond the stated intent
- ❌ Edit touched security-sensitive code without explicit user confirmation
- ❌ Anchor context was too generic (e.g., only `// ... existing code ...`)
- ❌ Multiple unrelated changes bundled into one FastApply call
- ❌ FastApply used for a brand new file (should use `write`)
- ❌ FastApply used for a tiny single-line change (should use `edit`)

**Green Flags:**

- ✅ Dry run was used first for scattered or large changes
- ✅ Diff matches the stated intent precisely
- ✅ Anchors include distinctive function/class signatures
- ✅ File was read before FastApply decision
- ✅ Appropriate tool choice (FastApply vs edit vs write)
- ✅ Changes are focused and cohesive

### WarpGrep Search Quality

**Check for:**

1. **Result Relevance**
   - Do results actually answer the search query?
   - Are there false positives or irrelevant matches?
   - Did the search miss obvious relevant code?

2. **Completeness**
   - Should additional searches be run for related patterns?
   - Are there edge cases not covered by the search?
   - Did the search cover all relevant file types?

3. **Interpretation**
   - Was the search result interpreted correctly?
   - Are there nuances or context that were missed?
   - Should the actual files be read for deeper understanding?

**Red Flags:**

- ❌ WarpGrep result used without reading the actual files
- ❌ Search query was too vague or broad
- ❌ Results were assumed complete without validation
- ❌ WarpGrep used for exact file path lookup (should use native tools)
- ❌ Timeout occurred but no fallback was attempted

**Green Flags:**

- ✅ Search query was specific and well-targeted
- ✅ Results were validated by reading actual files
- ✅ Fallback to native tools when WarpGrep failed
- ✅ Multiple searches used to triangulate understanding
- ✅ Search results informed subsequent edits appropriately

### Compaction Quality

**Check for:**

1. **Context Preservation**
   - Was the current task context preserved?
   - Are recent decisions and constraints still present?
   - Is there enough context to continue the conversation?

2. **Information Loss**
   - Were important file contents removed?
   - Did tool outputs get pruned too aggressively?
   - Are there gaps that will cause confusion later?

3. **Effectiveness**
   - Did compaction actually reduce context size meaningfully?
   - Was the compaction ratio appropriate?
   - Should manual compaction have been used instead?

**Red Flags:**

- ❌ Compaction removed the current task description
- ❌ Recent file edits were pruned
- ❌ Critical tool outputs were lost
- ❌ Compaction happened too early (< 85% context usage)
- ❌ Compaction removed user constraints or requirements

**Green Flags:**

- ✅ Current task and recent context preserved
- ✅ Compaction triggered at appropriate threshold
- ✅ Meaningful context reduction achieved
- ✅ Fallback to Pi compaction when Morph failed
- ✅ Compaction query was specific to the task

### Fallback Appropriateness

**Check for:**

1. **Fallback Trigger**
   - Was fallback triggered for the right reason?
   - Should Morph have been retried with adjustments?
   - Was the fallback tool choice appropriate?

2. **Fallback Execution**
   - Did the fallback tool succeed?
   - Was the result equivalent to what Morph would have produced?
   - Should the user be notified about the fallback?

**Red Flags:**

- ❌ Fallback used without attempting to fix the Morph call
- ❌ Same Morph call retried multiple times without adjustment
- ❌ Fallback tool was less appropriate than fixing the Morph call
- ❌ Silent fallback on critical operations

**Green Flags:**

- ✅ Morph call adjusted before falling back
- ✅ Fallback tool was appropriate for the task
- ✅ User was informed about fallback when relevant
- ✅ Fallback succeeded where Morph failed

## Review Actions

### When to Flag for Human Review

- Security-sensitive changes (auth, permissions, data validation)
- Destructive operations (file deletion, data removal)
- Production configuration changes
- Unexpected diff content
- Repeated Morph failures
- Compaction removed critical context

### When to Auto-Validate

- Dry run previews (no actual changes)
- Read-only operations (search, inspection)
- Small, focused edits with good anchors
- Changes in test files or documentation
- Reversible local changes

### When to Recommend Retry

- Anchor quality was poor
- Search query was too vague
- Compaction was too aggressive
- Fallback could have been avoided with better input

## Validation Checklist

After Morph tool execution:

- [ ] Tool choice was appropriate for the task
- [ ] Input quality was sufficient (anchors, query, etc.)
- [ ] Output matches stated intent
- [ ] No unexpected side effects
- [ ] Safety considerations addressed
- [ ] Fallback was appropriate if triggered
- [ ] Changes are reversible or approved
- [ ] Tests should be run (if applicable)

## Integration with Power User Skill

This skill complements `morph-power-user`:
- Power User: strategic tool selection and execution
- Reviewer: post-execution validation and quality gate

Use both together for high-confidence Morph workflows:
1. Power User guides tool selection and preparation
2. Execute Morph tool
3. Reviewer validates output quality
4. Proceed or adjust based on review

## Configuration Awareness

This skill assumes:
- `routing.fallbackToNativeTools: true` for automatic fallback
- `autoCompactEnabled: true` for Morph-first compaction
- `compactIncludeMarkers: true` for compaction transparency

Adjust review criteria if user has different settings.

## Success Metrics

- High-risk changes flagged for review: ✓
- Poor anchor quality identified: ✓
- Inappropriate tool usage detected: ✓
- Fallback appropriateness validated: ✓
- Search result quality assessed: ✓
- Compaction effectiveness evaluated: ✓
