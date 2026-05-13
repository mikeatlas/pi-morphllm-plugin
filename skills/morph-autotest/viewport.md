# Viewport Testing Layer

> Phase 7 of the morph-autotest roadmap. Uses Morph's built-in viewport resizing. No additional infrastructure needed.

## 1. Viewport Targets

Morph browser supports explicit `viewportWidth` and `viewportHeight` parameters. The skill generates viewport-tagged subflows for key flows:

```typescript
const VIEWPORT_TARGETS = {
  desktop: { width: 1280, height: 720, label: "desktop" },
  mobile:  { width: 390,  height: 844, label: "mobile"  },
  tablet:  { width: 768,  height: 1024, label: "tablet" },
} as const;

type Viewport = keyof typeof VIEWPORT_TARGETS;
```

**Default:** `"desktop"`. Subflows that test responsive behavior or mobile-specific UI should set `viewport: "mobile"`.

## 2. Viewport Subflow Generation

When the user requests responsive testing or when the PRD mentions mobile/tablet behavior:

```typescript
/**
 * Generate viewport variants of a subflow.
 * Creates one Subflow per viewport target.
 */
function generateViewportVariants(
  baseSubflow: Subflow,
  viewports: Viewport[] = ["desktop", "mobile"],
): Subflow[] {
  return viewports.map((viewport) => ({
    ...baseSubflow,
    id: `${baseSubflow.id}-${viewport}`,
    name: `${baseSubflow.name} (${viewport})`,
    viewport,
    // Viewport-specific task hint is added in buildTaskFromSubflow()
  }));
}

/**
 * Decide which viewports to test based on the PRD and focus.
 * Returns ["desktop"] by default; adds mobile/tablet for responsive features.
 */
function decideViewports(prd: PRDInternal, focus: string): Viewport[] {
  const responsiveKeywords = [
    "mobile", "responsive", "phone", "tablet", "viewport",
    "sidebar", "hamburger", "drawer", "navigation menu",
  ];

  const isResponsiveFocus = responsiveKeywords.some(
    (kw) => focus.toLowerCase().includes(kw)
  );

  const hasResponsiveCriteria = prd.criteria.some((c) =>
    responsiveKeywords.some((kw) => c.text.toLowerCase().includes(kw))
  );

  if (isResponsiveFocus || hasResponsiveCriteria) {
    return ["desktop", "mobile", "tablet"];
  }

  // Default: desktop only, with mobile variant for critical flows
  return ["desktop"];
}
```

## 3. Viewport in Execution

The viewport field is passed to `buildTaskFromSubflow()` in `execution.md`:

```typescript
function buildTaskFromSubflow(subflow: Subflow): string {
  let task = `${subflow.task}.`;

  if (subflow.expectedOutcome) {
    task += ` Verify: ${subflow.expectedOutcome}.`;
  }

  if (subflow.viewport === "mobile") {
    task += " Simulate a mobile browser viewport.";
  } else if (subflow.viewport === "tablet") {
    task += " Simulate a tablet browser viewport.";
  }

  return task;
}
```

Morph receives the viewport via its native `viewportWidth`/`viewportHeight` params (passed in `executeSubflow` from `execution.md`). The task hint is supplementary — it reinforces the viewport context for the browser agent.

## 4. Viewport Grouping in Report

In the markdown report, group session results by viewport:

```markdown
## Viewport Results

### Desktop (1280×720)
| Subflow | Status | Key Observation |
|---|---|---|
| login-redirect-dashboard | PASS | — |
| add-to-cart-badge | PASS | Badge updates immediately |

### Mobile (390×844)
| Subflow | Status | Key Observation |
|---|---|---|
| login-redirect-dashboard | PASS | — |
| add-to-cart-badge | PASS | Badge visible in sticky header |
| checkout-submit | FAIL | Submit button off-screen — may need scroll |

### Tablet (768×1024)
| Subflow | Status | Key Observation |
|---|---|---|
| login-redirect-dashboard | PASS | — |
| add-to-cart-badge | PASS | Badge visible in sidebar |
```

## 5. Skipped: Multi-Browser Matrix

Morph does not currently support Chrome vs Firefox vs Safari parallel execution. **Do not attempt to build a multi-browser matrix** until Morph adds browser selection to `morph_browser_test_url`.

If browser comparison is needed, run separate CI jobs with different `model` parameters (e.g., `morph-computer-use-v1` vs `gemini-3-flash-preview`) and compare results in the report.
