# Test Synthesis Layer

> Phase 1 of the morph-autotest roadmap. Transforms a user PRD into an ordered `Subflow[]` plan.

The agent already reasons about subflows. This layer just adds structure to that reasoning: a typed schema, a repeatable process, and deduplication against past runs.

## 1. Structured PRD Format

After user intake, produce an internal `PRDInternal` object:

```typescript
interface PRDInternal {
  target: string;             // e.g. "https://staging.example.com"
  url: string;                 // explicit route to start from
  mode: "smoke" | "regression" | "journey" | "focused";
  criteria: PRDCriterion[];
  riskAreas: string[];         // explicitly named risk areas from user or inference
  focus: string;               // what the user said to focus on
}

interface PRDCriterion {
  id: string;                  // e.g. "checkout-submit-on-valid"
  text: string;                // original criterion text from PRD
  priority: "critical" | "high" | "medium" | "low";
  subflowIds: string[];        // which subflows cover this criterion
  status: "aligned" | "violated" | "untested" | "unclear";
}
```

**How to produce it:**
1. Read the user's PRD markdown.
2. Extract each criterion into a `PRDCriterion` with auto-generated `id`.
3. Set `priority` from explicit labels (e.g. "must", "critical" → `critical`) or infer from language.
4. Map `focus`, `riskAreas`, and `mode` from user intent.

## 2. Subflow Schema

```typescript
interface Subflow {
  id: string;                  // e.g. "checkout-login-to-cart"
  name: string;               // e.g. "Login and verify cart badge"
  mode: "smoke" | "regression" | "journey" | "focused";
  task: string;               // The browser task: what to do
  prdCriteria: string[];      // Which PRD criterion IDs this covers
  riskLevel: "high" | "medium" | "low";
  authRequired: boolean;
  viewport: "desktop" | "mobile" | "tablet";  // default: "desktop"
  expectedOutcome: string;    // What "pass" looks like
  stopCondition: string;      // When to stop — informational
  codeFiles?: string[];       // Populated pre-execution by warpgrep_codebase_search
}
```

**Viewport field:** Defaults to `"desktop"`. Set to `"mobile"` or `"tablet"` when the subflow tests responsive behavior or a specific device layout.

## 3. Synthesis Process

Take a `PRDInternal` and produce a `Subflow[]`:

```
INPUT:  PRDInternal + AuthContext
OUTPUT: Subflow[] + PRDInternal (with criteria.subflowIds populated)
```

### Step 1 — Parse PRD into criteria

Extract every criterion from the user-provided markdown. Each criterion becomes a `PRDCriterion`.

### Step 2 — Map criteria to subflows

For each criterion, create one or more subflows. Heuristic:

- **One criterion → one subflow** for simple criteria.
- **One criterion → multiple subflows** for complex criteria (e.g. "checkout validation" → success path + error path).
- **Multiple criteria → one subflow** for criteria that share the same user journey step.

Default bounds per mode:

| Mode | Subflow count |
|---|---|
| smoke | 2–4 |
| regression | 3–5 |
| journey | 4–7 |
| focused | 1–3 |

If the requested scope is too broad, reduce to the highest-value subflows from the PRD and risk area. Always state what's intentionally left out in the report.

### Step 3 — Tag code files

Before finalizing the subflow list, run `warpgrep_codebase_search` on each subflow's relevant route/component. Store top 3 results in `Subflow.codeFiles`.

Example searches:

```
"route for checkout"
"component rendering checkout form"
"validation logic for shipping form"
```

### Step 4 — Apply deduplication

Before running, compare subflows against previous run manifests for the same target (from `.morph/autotest/runs/`). Skip subflows that already passed last time **unless mode is `regression`**.

```
IF mode !== "regression"
  AND previous_run_exists(target)
  AND subflow_already_passed(subflow, previous_run)
THEN
  skip subflow
  mark as "passed-in-baseline"
```

### Step 5 — Confirm with user (unless `--yes`)

Show the subflow plan and ask for confirmation before executing:

```
I plan to run N subflows:
  1. [subflow name] — covers: [criteria]
  2. [subflow name] — covers: [criteria]
  ...
  
Skipped (already passed): [N subflows]
  
Proceed?
```

Skip this step if `--yes` or `--auto` flag is set.

## 4. Subflow Naming Convention

Use `verb-object` format: `login-redirect-dashboard`, `add-to-cart-badge-update`, `checkout-submit-on-valid`.

Each name must:
- Be unique within a run.
- Be self-explanatory without domain knowledge.
- Fit in a heading (under 60 characters).

## 5. State Handoff Between Subflows

When subflow B depends on state from subflow A (e.g. authenticated session):

- Document the dependency: `dependsOn: "login-redirect-dashboard"`.
- If auth strategy is `profileId` or `profileAlias`, state handoff is handled by Morph's browser profile.
- If no state persistence is available, merge dependent subflows into one session.
- Never assume cookies or localStorage are preserved across separate browser sessions.
