---
name: morph-production-tester
description: Automatic production site testing with code-aware analysis using warpgrep_codebase_search and morph_browser_test_url for comprehensive validation.
---

# Morph Production Tester

Automatic production site testing with code-aware analysis using `warpgrep_codebase_search` and `morph_browser_test_url`.

## Purpose

Automatically test all buttons, forms, and interactive elements on a live site by analyzing the codebase first to understand the page structure, then executing comprehensive browser tests.

## When to Apply

- Pre-production validation before deploying
- Post-deployment smoke testing
- Regression testing after code changes
- Periodic health checks on live sites
- Validating staging environments

## Workflow

### Phase 1: Gather Context

**Ask the user:**

1. **What URL do you want to test?**
   - Example: `https://example.com/dashboard`
   - Example: `https://staging.example.com/products`
   - Example: `http://localhost:3000/admin`

2. **What mode?**
   - **Automatic** (default): AI analyzes code and tests everything found
   - **Guided**: User specifies what to focus on

### Phase 2: Detect Route & Component

**Step 1: Find the route handler**

Use `warpgrep_codebase_search` to locate which file handles the URL:

**For Next.js:**
```
warpgrep_codebase_search "pages directory app directory [url-path] Next.js routing"
```

**For React Router:**
```
warpgrep_codebase_search "Route path=[url-path] component React Router"
```

**For Vue Router:**
```
warpgrep_codebase_search "path: [url-path] component Vue Router"
```

**For other frameworks:**
```
warpgrep_codebase_search "[url-path] route handler component"
```

**Step 2: Read the component file**

Once the route is found, read the actual component file to understand its structure.

### Phase 3: Analyze Interactive Elements

**Use `warpgrep_codebase_search` to find all interactive elements in the component:**

**Find all buttons:**
```
warpgrep_codebase_search "button onClick [component-name]"
```

**Find all forms:**
```
warpgrep_codebase_search "form onSubmit input [component-name]"
```

**Find all inputs:**
```
warpgrep_codebase_search "input type= onChange [component-name]"
```

**Find all links:**
```
warpgrep_codebase_search "Link href onClick [component-name]"
```

**Find modals/dialogs:**
```
warpgrep_codebase_search "modal dialog open close [component-name]"
```

**Find dropdowns/selects:**
```
warpgrep_codebase_search "select dropdown onChange [component-name]"
```

### Phase 4: Detect Authentication Requirements

**Use `warpgrep_codebase_search` to check if the page requires authentication:**

```
warpgrep_codebase_search "auth login protected requireAuth [component-name]"
```

**If authentication is found:**
- Ask user: "This page requires authentication. Please provide:"
  - Username/email
  - Password
  - Or: "Should I skip login and test as guest?"

**If no authentication found:**
- Proceed without credentials

### Phase 5: Build Comprehensive Test Task

**Based on code analysis, generate a single comprehensive test task:**

**Template:**
```
Test [page-name] at [url]:

1. Verify page loads without errors
2. Test buttons: [list all buttons found with their labels/actions]
3. Test forms: [list all forms with their fields]
4. Test inputs: [list all input fields and their validation]
5. Test navigation: [list all links and their destinations]
6. Test interactive components: [list modals, dropdowns, etc.]
7. Verify no console errors appear
8. Confirm all critical elements are visible and functional

Expected behaviors based on code analysis:
- [Button X] should [action from handler analysis]
- [Form Y] should validate [fields] and submit to [endpoint]
- [Input Z] should accept [type] and show [validation message]
```

**Example generated task:**
```
Test dashboard page at https://example.com/dashboard:

1. Verify dashboard loads and displays user stats
2. Test buttons:
   - "Export Data" button should trigger download
   - "Refresh" button should reload stats
   - "Settings" button should open settings modal
3. Test forms:
   - Search form with query input should filter results on submit
4. Test inputs:
   - Date range picker should accept date selection
   - Filter dropdown should update table on change
5. Test navigation:
   - "Profile" link should navigate to /profile
   - "Logout" link should clear session and redirect to /login
6. Test interactive components:
   - Settings modal should open/close properly
   - Data table should support sorting by clicking column headers
7. Verify no console errors
8. Confirm all widgets load data correctly
```

### Phase 6: Execute Browser Test

**Call `morph_browser_test_url` with the comprehensive task:**

```json
{
  "url": "https://example.com/dashboard",
  "task": "[generated comprehensive task from Phase 5]",
  "recordVideo": true,
  "maxSteps": 25
}
```

**Adjust `maxSteps` based on complexity:**
- Simple page (< 5 interactions): `maxSteps: 12`
- Medium page (5-10 interactions): `maxSteps: 20`
- Complex page (> 10 interactions): `maxSteps: 30`

### Phase 7: Analyze Results

**After test completes:**

1. **Review test summary**
   - Check overall status (success/failure)
   - Review which interactions succeeded
   - Identify which interactions failed

2. **Cross-reference with code**
   - If a button failed, use `warpgrep_codebase_search` to find its handler
   - Read the handler code to understand expected behavior
   - Determine if failure is a bug or test issue

3. **Check console errors**
   - Review console errors from test summary
   - Use `warpgrep_codebase_search` to find source of errors in code

4. **Generate report** (see Reporting Format below)

## Code Analysis Patterns

### Pattern 1: Next.js App Router

```javascript
// Find page component
warpgrep_codebase_search "app/dashboard/page.tsx page.jsx Next.js"

// Find server actions
warpgrep_codebase_search "use server action dashboard"

// Find client components
warpgrep_codebase_search "use client dashboard"
```

### Pattern 2: Next.js Pages Router

```javascript
// Find page component
warpgrep_codebase_search "pages/dashboard.tsx pages/dashboard/index.tsx"

// Find API routes
warpgrep_codebase_search "pages/api/dashboard"
```

### Pattern 3: React SPA

```javascript
// Find route definition
warpgrep_codebase_search "Route path=/dashboard component"

// Find component
warpgrep_codebase_search "Dashboard component export"

// Find handlers
warpgrep_codebase_search "onClick onSubmit Dashboard"
```

### Pattern 4: Vue.js

```javascript
// Find route
warpgrep_codebase_search "path: '/dashboard' component Vue Router"

// Find component
warpgrep_codebase_search "Dashboard.vue template script"

// Find methods
warpgrep_codebase_search "methods: Dashboard.vue"
```

## Element Detection Strategy

### Buttons

**What to find:**
- Button text/label
- Click handler function name
- Expected action (from handler code)

**Search pattern:**
```javascript
warpgrep_codebase_search "button onClick [component-name]"
```

**Extract from code:**
- `<button onClick={handleSubmit}>Submit</button>` → Test "Submit" button
- `<Button onClick={exportData}>Export</Button>` → Test "Export" button

### Forms

**What to find:**
- Form fields (input, select, textarea)
- Validation rules
- Submit handler
- API endpoint (if applicable)

**Search pattern:**
```javascript
warpgrep_codebase_search "form onSubmit input [component-name]"
```

**Extract from code:**
- Field names and types
- Required fields
- Validation patterns
- Submit endpoint

### Links

**What to find:**
- Link text
- Destination URL
- Navigation type (client-side vs full page)

**Search pattern:**
```javascript
warpgrep_codebase_search "Link href a href [component-name]"
```

### Interactive Components

**What to find:**
- Modals/dialogs and their triggers
- Dropdowns and their options
- Tabs and their content
- Accordions and their sections

**Search pattern:**
```javascript
warpgrep_codebase_search "modal dialog dropdown select [component-name]"
```

## Authentication Detection

### Check for Protected Routes

```javascript
warpgrep_codebase_search "protected route auth middleware requireAuth"
```

### Check for Login Requirements

```javascript
warpgrep_codebase_search "useAuth isAuthenticated login required [component-name]"
```

### If Authentication Found

**Ask user:**
```
This page requires authentication. Please provide:
1. Login URL (e.g., https://example.com/login)
2. Username/email: [input]
3. Password: [input]

Or type "skip" to test without authentication.
```

**If credentials provided:**
- First test login flow
- Then test the target page

**If skipped:**
- Proceed with test, note that some features may be unavailable

## Test Task Generation Rules

### Rule 1: Be Specific

❌ Bad: "Test all buttons"
✅ Good: "Test 'Submit' button (should submit form), 'Cancel' button (should close modal), 'Delete' button (should show confirmation dialog)"

### Rule 2: Include Expected Behavior

❌ Bad: "Click the Export button"
✅ Good: "Click 'Export Data' button and verify file download starts"

### Rule 3: Test Validation

❌ Bad: "Fill the form"
✅ Good: "Fill form with valid data, verify submit succeeds. Then fill with invalid email, verify error message appears."

### Rule 4: Test Error States

Include tests for:
- Empty required fields
- Invalid input formats
- Network errors (if detectable)
- Permission errors

### Rule 5: Verify Visual Feedback

Include checks for:
- Loading states
- Success messages
- Error messages
- Disabled states

## Reporting Format

### Test Report Template

```markdown
# Production Test Report

**Page:** [Page Name]
**URL:** [URL]
**Date:** 2026-05-07
**Status:** [PASS/FAIL/PARTIAL]

## Code Analysis Summary

**Route Handler:** [file path]
**Component:** [component name]
**Interactive Elements Found:**
- [N] buttons
- [N] forms
- [N] inputs
- [N] links
- [N] modals/dialogs
- [N] dropdowns

## Test Results

### ✅ Passed Tests ([N]/[Total])

- ✅ Page loads without errors
- ✅ "Submit" button triggers form submission
- ✅ "Cancel" button closes modal
- ✅ Search input filters results correctly
- ✅ Navigation links work as expected

### ❌ Failed Tests ([N]/[Total])

- ❌ "Export" button does not trigger download
  - **Expected:** File download should start
  - **Actual:** Button click has no effect
  - **Code Reference:** `src/components/Dashboard.tsx:45` - `handleExport` function
  - **Possible Cause:** API endpoint `/api/export` may be down or handler not connected

- ❌ Email validation not working
  - **Expected:** Invalid email should show error message
  - **Actual:** Form submits with invalid email
  - **Code Reference:** `src/components/ContactForm.tsx:23` - validation logic
  - **Possible Cause:** Validation regex may be incorrect

### ⚠️ Warnings ([N])

- ⚠️ Console warning: "Deprecated API usage in DatePicker component"
- ⚠️ Slow API response for user stats (> 3s)

## Recommendations

1. **Fix Export Button:** Check API endpoint `/api/export` and verify handler connection
2. **Fix Email Validation:** Review validation regex in ContactForm component
3. **Address Console Warnings:** Update DatePicker to use current API
4. **Optimize Stats API:** Investigate slow response time for user stats endpoint

## Recording

Video recording available: [recording URL from test result]
```

## Integration with Other Skills

**With `morph-power-user`:**
- Use WarpGrep efficiently for code analysis
- Read files strategically (component first, then handlers)

**With `morph-reviewer`:**
- Review test results for quality
- Validate that code analysis was accurate
- Assess whether failures are real bugs

## Common Scenarios

### Scenario 1: Simple Landing Page

```
User: "Test https://example.com"

AI:
1. warpgrep_codebase_search "pages/index home landing"
2. Read component file
3. Find: 3 buttons, 1 form, 5 links
4. Generate task: "Test homepage: verify hero section, test CTA buttons, test contact form, verify navigation links"
5. Execute morph_browser_test_url
6. Report results
```

### Scenario 2: Dashboard with Auth

```
User: "Test https://example.com/dashboard"

AI:
1. warpgrep_codebase_search "dashboard route component"
2. warpgrep_codebase_search "auth protected dashboard"
3. Detect: Auth required
4. Ask: "Please provide login credentials"
5. User provides credentials
6. Generate task: "Login first, then test dashboard features"
7. Execute morph_browser_test_url
8. Report results
```

### Scenario 3: Complex Form Page

```
User: "Test https://example.com/checkout"

AI:
1. warpgrep_codebase_search "checkout route component"
2. Read component
3. Find: 1 multi-step form, 8 inputs, 3 buttons, validation logic
4. warpgrep_codebase_search "checkout validation schema"
5. Generate task: "Test checkout form: fill all fields, test validation, test step navigation, test submit"
6. Execute morph_browser_test_url with maxSteps: 30
7. Report results with validation details
```

## Best Practices

### Before Testing

- ✅ Always use `warpgrep_codebase_search` first (fast context)
- ✅ Read component file to understand structure
- ✅ Detect authentication requirements early
- ✅ Estimate complexity for appropriate `maxSteps`

### During Code Analysis

- ✅ Search for specific patterns (button, form, input)
- ✅ Extract element labels and expected behaviors
- ✅ Identify validation rules and error states
- ✅ Find API endpoints for data operations

### During Test Execution

- ✅ Use single comprehensive test (not multiple small tests)
- ✅ Always record video for debugging
- ✅ Include expected behaviors in task description
- ✅ Test both success and error paths

### After Testing

- ✅ Cross-reference failures with code
- ✅ Provide specific recommendations with file references
- ✅ Prioritize issues by severity
- ✅ Include recording URL in report

## Configuration Awareness

This skill requires:
- `browserUrlEnabled: true` for `morph_browser_test_url`
- `warpgrepEnabled: true` for fast code analysis
- `recordVideo: true` for all tests (debugging)
- Appropriate `maxSteps` based on page complexity

## Success Metrics

- Code analyzed before testing: ✓
- All interactive elements identified: ✓
- Comprehensive single test executed: ✓
- Authentication detected and handled: ✓
- Failures cross-referenced with code: ✓
- Actionable report generated: ✓
