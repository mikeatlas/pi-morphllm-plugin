---
name: morph-glance-pr
description: Specialized skill for morph_glance_test_pr with PR-native browser verification, task formulation, and result interpretation guidance.
---

# Morph Glance PR

Specialized skill for `morph_glance_test_pr` — PR-native browser verification with GitHub context and preview deployments.

## Purpose

Guide effective use of `morph_glance_test_pr` for validating pull request previews using Morph's GitHub SDK and browser automation. This skill focuses on task formulation, environment selection, and result interpretation for PR preview testing.

## When to Apply

- Validating PR preview deployments before merge
- Testing UI changes in pull requests
- Verifying feature branches with preview environments
- Running automated browser checks on PRs
- Confirming deployment-specific behavior

## Prerequisites

Before using `morph_glance_test_pr`:

1. **GitHub App Installation**
   - Morph GitHub App must be installed for the repository
   - Check with `/morph_selftest` if unsure

2. **Preview Deployment**
   - PR must have a successful preview deployment
   - Common providers: Vercel, Netlify, Cloudflare Pages, GitHub Pages
   - Deployment must be in "success" state

3. **Repository Access**
   - You need owner/repo/prNumber information
   - PR must be accessible via GitHub API

## Core Principles

### Task Formulation

**Good tasks are:**
- Specific about what to test
- Focused on PR changes, not entire app
- Clear about success criteria
- Actionable for browser automation

**Examples:**

✅ **Good:**
```json
{
  "task": "Focus on the new login form added in this PR. Verify the email and password fields are present, the submit button works, and error messages display correctly for invalid input."
}
```

✅ **Good:**
```json
{
  "task": "Test the updated checkout flow. Navigate to /checkout, verify the new payment method selector appears, and confirm the order summary shows the correct total."
}
```

❌ **Bad:**
```json
{
  "task": "Test the website"
}
```

❌ **Bad:**
```json
{
  "task": "Make sure everything works"
}
```

### Task Scope

**Focus on PR changes:**
- Read the PR diff or description first
- Identify what files/features changed
- Target testing to those specific changes
- Avoid testing unrelated functionality

**Example workflow:**
```
1. Read PR context (title, description, changed files)
2. Identify key changes (e.g., "new signup form", "updated pricing page")
3. Formulate task focused on those changes
4. Run morph_glance_test_pr with targeted task
```

### Environment Selection

**Use `preferredEnvironment` when:**
- Multiple deployments exist for the PR
- You want to target a specific environment type
- Default environment selection is ambiguous

**Common values:**
- `"preview"` — standard preview deployment
- `"staging"` — staging environment
- `"production"` — production deployment (rare for PRs)

**Default behavior:**
- Tool auto-selects the first successful deployment
- Usually works fine for single-deployment PRs
- Specify `preferredEnvironment` for multi-deployment PRs

### Check Run vs PR Comment

**Default: Check Run Only**
```json
{
  "owner": "acme",
  "repo": "app",
  "prNumber": 42,
  "task": "Test the new feature"
}
```
- Creates/updates "Morph Preview Test" check run
- Shows pass/fail status in PR checks
- Includes summary and recording link

**With PR Comment:**
```json
{
  "owner": "acme",
  "repo": "app",
  "prNumber": 42,
  "task": "Test the new feature",
  "postComment": true
}
```
- Also posts a PR comment with result
- Includes recording preview
- More visible to reviewers
- Use for important PRs or when reviewers need to see the test

**When to use `postComment: true`:**
- High-visibility PRs
- Complex UI changes that benefit from video preview
- When reviewers are not checking CI status regularly
- When test results need discussion in PR thread

**When to skip `postComment`:**
- Routine PRs with standard CI checks
- When PR is already comment-heavy
- When check run status is sufficient
- Automated testing workflows

## Execution Patterns

### Pattern 1: Standard PR Validation

```
1. Identify PR to test (owner/repo/prNumber)
2. Read PR description or diff to understand changes
3. Formulate focused task based on changes
4. Run morph_glance_test_pr with default settings
5. Review check run result
6. Address failures if any
```

### Pattern 2: Multi-Environment PR

```
1. Identify PR with multiple deployments
2. Determine which environment to test
3. Run morph_glance_test_pr with preferredEnvironment
4. Validate environment-specific behavior
5. Optionally test other environments
```

### Pattern 3: High-Visibility PR

```
1. Identify critical PR (security, major feature, etc.)
2. Read PR changes thoroughly
3. Formulate comprehensive task
4. Run morph_glance_test_pr with postComment: true
5. Review recording and summary
6. Discuss results in PR thread if needed
```

### Pattern 4: Iterative Testing

```
1. Run initial morph_glance_test_pr
2. Review recording and identify issues
3. Formulate refined task based on findings
4. Run again with adjusted task
5. Compare results
```

## Common Mistakes

### ❌ Don't

- Use generic tasks like "test the app"
- Test unrelated functionality not changed in the PR
- Skip reading PR context before testing
- Use `morph_glance_test_pr` for non-PR URLs (use `morph_browser_test_url` instead)
- Assume deployment is ready without checking PR status
- Post comments on every PR (use check runs for routine tests)
- Test before preview deployment succeeds

### ✅ Do

- Read PR diff or description first
- Focus task on specific PR changes
- Use clear, actionable task descriptions
- Specify `preferredEnvironment` for multi-deployment PRs
- Use `postComment: true` for high-visibility PRs
- Review recording when test fails
- Adjust task based on initial results
- Verify deployment status before testing

## Task Writing Guidelines

### Structure

**Good task structure:**
1. **Context**: What feature/change to focus on
2. **Actions**: What to do (navigate, click, fill, verify)
3. **Validation**: What to check for success

**Template:**
```
Focus on [feature/change from PR]. 
Navigate to [page/section].
[Action 1], [Action 2], [Action 3].
Verify [success criteria].
```

### Examples by Change Type

**New Form:**
```
Focus on the new contact form added in this PR. Navigate to /contact, verify all fields (name, email, message) are present, fill them with valid data, submit the form, and confirm the success message appears.
```

**Updated Component:**
```
Focus on the redesigned navigation bar. Verify the new logo appears, the menu items are correctly aligned, the mobile hamburger menu works, and all links navigate to the correct pages.
```

**Bug Fix:**
```
Focus on the fixed date picker bug. Navigate to /events/create, open the date picker, select a date in the past, and verify the validation error appears as expected (previously it didn't).
```

**Performance Change:**
```
Focus on the optimized image loading. Navigate to /gallery, scroll through the page, and verify images load progressively without layout shift.
```

**API Integration:**
```
Focus on the new payment integration. Navigate to /checkout, select the new payment method, enter test card details, submit, and verify the payment confirmation appears.
```

## Interpreting Results

### Success Indicators

- ✅ Check run status: "success"
- ✅ Summary describes expected behavior
- ✅ Recording shows correct UI state
- ✅ No console errors in recording
- ✅ All validation steps passed

### Failure Indicators

- ❌ Check run status: "failure"
- ❌ Summary describes errors or unexpected behavior
- ❌ Recording shows broken UI or missing elements
- ❌ Console errors visible in recording
- ❌ Validation steps failed

### When to Retry

- Deployment was not fully ready
- Task was too vague or broad
- Network issues during test
- Timing issues (elements not loaded)

### When to Investigate

- Consistent failures across retries
- Recording shows actual bugs
- Console errors indicate real issues
- Behavior differs from expectations

## Integration with Other Skills

**With `morph-power-user`:**
- Use WarpGrep to understand PR changes
- Read changed files before formulating task
- Use FastApply to fix issues found in testing

**With `morph-reviewer`:**
- Review test results for quality
- Validate that task matched PR changes
- Assess whether failures are real bugs or test issues

## Configuration Awareness

This skill assumes:
- `glancePrEnabled: true` in Morph config
- `glanceTimeoutMs: 120000` (2 minutes) for recording completion
- Morph GitHub App installed for target repository

Check with `/morph_status` if tool is unavailable.

## Success Metrics

- Task focused on PR changes: ✓
- Clear, actionable task description: ✓
- Appropriate environment selected: ✓
- Check run vs comment choice justified: ✓
- Results interpreted correctly: ✓
- Recording reviewed when test fails: ✓
- Retries used appropriately: ✓
