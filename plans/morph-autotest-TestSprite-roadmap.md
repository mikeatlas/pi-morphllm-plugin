# Roadmap: morph-autotest → Solid E2E Testing System

**Goal:** Transform `morph-autotest` from a testing conductor into a complete, working E2E test system that runs reliably, diagnoses well, and integrates into the dev loop. No need to match TestSprite feature-for-feature — Morph browser doesn't have all those capabilities anyway. Build what works, ship it, make it solid.

**Philosophy:** Pragmatic over aspirational. If Morph doesn't support it natively, don't pretend it does. Focus on the 20% of features that deliver 80% of the value.

**Scope:** Skills, extension integration, artifact handling, and runtime state. Does not cover Morph cloud infrastructure changes.

**Morph Browser Baseline:** Everything we build sits on top of what Morph already has: `morph-computer-use-v1`, auth profiles/cookies/credentials, live streaming, recordings (video/replay/network/console/screenshots), error capture, Zod structured output, CI metadata passthrough. Features not in that list must be built in the skill layer or skipped.

**Morph Browser Capabilities (confirmed from docs, web_fetch):**

| Feature | Status | Notes |
|---|---|---|
| Models | ✅ | `morph-computer-use-v1` (default), `morph-computer-use-v0`, `gemini-3-flash-preview` — $0.30/$1.50, 200 tok/s |
| Auth - placeholder injection | ✅ | `x_user`, `x_pass` placeholders in task, real values injected |
| Auth - per-domain (wildcard) | ✅ | `{"https://*.staging.myapp.com": {username, password}}` |
| Auth - cookies | ✅ | Array cookies `[{name, value, domain}]` — recommended for third-party auth (Clerk, Auth0, Supabase, Firebase) |
| Auth - browser profiles | ✅ | Create/update/list/delete, persistent login scoped to repo via `repoId` |
| Live streaming | ✅ | `debugUrl` in ~2s, WebRTC 25 fps |
| Live embedding | ✅ | `getLiveIframe('readonly')` for dashboard, `{interactive: true}` for human takeover |
| Viewport resize | ✅ | Desktop default 1280×720, explicit dimensions via task: desktop/tablet/mobile |
| Recording - video | ✅ | MP4/WebM playback |
| Recording - DOM replay | ✅ | rrweb interactive timeline (artifact type: `dom-replay`) |
| Recording - network logs | ✅ | All HTTP requests/responses |
| Recording - console logs | ✅ | JS console output |
| Recording - per-step screenshots | ✅ | Screenshot per step |
| WebP export | ✅ | width, fps, quality, maxSizeMb (auto-sped-up), S3 cached |
| Error capture | ✅ | `errors[]` with `screenshotUrl` per error |
| Error tracking | ✅ | `errors[]`, `actionNames[]`, `urls[]` per-step in result object |
| Structured output (Zod) | ✅ | `createTask()` supports Zod schema: `schema: z.object({price: z.number()})` → `result.parsed` |
| CI/CD metadata | ✅ | `externalId`, `repoFullName`, `repoId`, `commitId` |
| execute() | ✅ | Sync, ~30-60s, returns `success`, `result`, `error`, `stepsTaken`, `executionTimeMs` |
| createTask() | ✅ | Async, returns debugUrl immediately, `.complete()` for result |
| maxSteps | ✅ | 1-50 (default: 10) |
| viewportWidth/Height params | ✅ | Direct params (not just task text) |
| Agent self-assessment | ✅ | `success` field is real detection, not just completion flag |
| Python SDK | ✅ | OpenAI-compatible, browser-use integration |
| Remote URLs only | ✅ | e2b tunnel / Vercel preview / staging — NOT localhost |
| Beta feature | ⚠️ | Browser automation is in beta; report to founders@morphllm.com |
| Storage TTL | ⚠️ | S3 recordings with 7-day presigned URLs |

**Morph Browser Gaps (must build in skill layer):**

| Gap | Severity | Built-in? | Mitigation |
|---|---|---|---|
| Parallel execution | ★★★★★ | No | Phase 2: sequential only. Phase 6: skill-layer parallel dispatch, max 4 concurrent pool |
| Retry policy | ★★★★ | No | Skill-layer retry on `flaky` classification, max 2 retries |
| API testing | ★★★★★ | Partial | Docs mention "API interactions" coming soon; use browser for now, infer from network logs |
| Cross-browser matrix | ★★★ | No | Iterasi manual per model: `morph-computer-use-v1` → `gemini-3-flash-preview` |
| Visual regression diff | ★★★★ | No | Screenshots per step ada; perlu diff engine (pixelmatch atau z perceptive) |
| Accessibility audit | ★★★★ | No | Tidak ada axe-core bawaan; perlu inject a11y checks via task instructions |
| Self-healing selectors | ★★★★★ | No | NOT healable — broken selectors are real bugs. Self-healing is via task rephrasing only. |
| Scheduled runs | ★★★★ | No | Pi `schedule_prompt` atau external cron trigger |
| Persistent test suite | ★★★★ | No | Run history store di `.morph/autotest/runs/` |
| JSON machine-readable report | ★★★ | No | Build dari `execute()` return object (`success`, `urls`, `actionNames`, `errors`) |
| CI quality gate logic | ★★★★ | No | Metadata passthrough ada; gate logic di skill layer via JSON report |
| Baseline comparison | ★★★★ | No | Run history store + screenshot baseline diff |
| Flaky signature memory | ★★★★ | No | Healing log + pattern store di `.morph/autotest/flaky-signatures.json` |
| Network throttling | ★★★ | No | Tidak ada simulasi network; infer dari `networkUrl` logs saja |
| Cookie export/import | ★★ | No | Manual DevTools export; bisa di-automate dengan browser profile capture |
| Multi-env profile registry | ★★ | No | Auth profile store di `.morph/autotest/auth-profiles.json` |
| File uploads | ⚠️ | Coming soon | "File uploads" tools mentioned coming; skill layer harus adaptif |
| Agent tools (general) | ⚠️ | Beta, expanding | Browser automation in beta — API may expand |
| **Structured output (Zod)** | ✅ **OPPORTUNITY** | Built-in! | Gunakan `schema` di `createTask()` untuk assertions — ini close ke API testing capability |

---

## Phase 0 — Baseline Stabilization (Do First)

> Stabilize what already works. These are small, high-value improvements on top of the existing SKILL.md.

- [x] `skills/morph-autotest/SKILL.md` — done
- [x] Slash command launcher — done
- [x] Preflight guard — done
- [x] Subflow session splitting — done
- [x] Browser + code-search diagnosis — done
- [x] Markdown report schema — done

**Remaining quick wins (low effort, high value):**

- [ ] **Structured PRD internal format.** Lightweight schema (`target`, `criteria[]`, `risk[]`, `scope`, `constraints`) that the skill produces after intake and uses for all downstream decisions.

- [ ] **Auth context normalization + decision tree.** Typed auth object + decision tree (see Phase 2.4) that makes auth strategy machine-readable and resolvable at preflight.

That's it for Phase 0. Don't over-engineer. Run manifest schema is Phase 2.

---

## Phase 1 — Test Synthesis Layer (PRD → Subflow Plan)

> Keep it simple. The agent already reasons about subflows — just structure that reasoning better.

### 1.1 Structured Subflow Schema

Instead of a full test case engine, just structure what the agent already does:

```typescript
interface Subflow {
  id: string;
  name: string;
  mode: "smoke" | "regression" | "journey" | "focused";
  task: string;                  // The actual task passed to morph_browser_test_url
  prdCriteria: string[];         // Which PRD criteria this subflow covers
  riskLevel: "high" | "medium" | "low";
  authRequired: boolean;
  viewport: "desktop" | "mobile" | "tablet";  // Phase 7
  expectedOutcome: string;       // What "pass" looks like
  stopCondition: string;        // When to stop (for agent clarity) — informational only
  codeFiles?: string[];          // Populated by warpgrep_codebase_search before execution
}

interface PRDInternal {
  target: string;
  url: string;
  mode: string;
  criteria: PRDCriterion[];
  riskAreas: string[];
  focus: string;
}

interface PRDCriterion {
  id: string;
  text: string;
  priority: "critical" | "high" | "medium" | "low";
  subflowIds: string[];
  status: "aligned" | "violated" | "untested" | "unclear";
}
```

### 1.2 Synthesis Process (lightweight)

The skill already splits subflows. Just add structure:

1. **Parse** user PRD into `PRDInternal`.
2. **Map** each criterion to a subflow. If user says "focus on checkout validation", the skill creates subflows from the criterion text.
3. **Tag** each subflow with which code files it touches (from `warpgrep_codebase_search`).
4. **Confirm** the subflow list with user before running (unless `--yes` flag).
5. **Write** subflow plan to run manifest.

### 1.3 Deduplication

Before running, compare against previous run manifests for the same target. Skip subflows that already passed last time (unless mode is `regression`).

**No need:** Full test case IDs, step-level test definitions, or algorithm-driven prioritization. The agent is the synthesizer — just give it better input/output structure.

---

## Phase 2 — Execution Abstraction

> Make `morph_browser_test_url` work in a loop reliably. This is the core engine.

### 2.0 Tool Wrapper (execute one Subflow)

Before Phase 2.1, define the execution unit. This wrapper is the foundation everything else depends on:

```typescript
async function executeSubflow(subflow: Subflow, auth: AuthContext, runId: string): Promise<SessionResult> {
  const sessionId = `session-${Date.now()}`;

  const result = await morph_browser_test_url({
    url: subflow.task,           // subflow.task contains target URL + action
    task: buildTaskFromSubflow(subflow),
    maxSteps: subflow.riskLevel === "high" ? 20 : 10,
    // auth injected via profileId/cookies/credentials
    profileId: auth.profileId,
    externalId: runId,
    recordVideo: true,
  });

  return normalizeToSessionResult(result, subflow.id, sessionId);
}

function buildTaskFromSubflow(subflow: Subflow): string {
  // Agent task text derived from Subflow.task (the action description)
  // + Subflow.expectedOutcome (what pass looks like)
  // + Subflow.stopCondition (when to stop)
  // + viewport hint if subflow.viewport !== "desktop"
  return `${subflow.task}. Verify: ${subflow.expectedOutcome}.`;
}

function normalizeToSessionResult(result: MorphResult, subflowId: string, sessionId: string): SessionResult {
  // Maps morph_browser_test_url return shape to SessionResult:
  // result.success -> status: "pass" | "fail"
  // result.result  -> result string
  // result.error   -> error string
  // result.stepsTaken -> stepsTaken
  // result.urls   -> urls array
  // result.actionNames -> actionNames array
  // result.errors  -> errors array (per-step)
  // recordingId from result.recording?.id
  // debugUrl from result.debugUrl
}
```

This wrapper is the only place that calls `morph_browser_test_url`. Every other phase uses `SessionResult`, never the raw Morph result. That's the abstraction.

### 2.1 Run Manifest Schema

```typescript
interface RunManifest {
  runId: string;
  created: string;
  status: "intake" | "planned" | "running" | "partial" | "done" | "blocked";
  prd: PRDInternal;
  subflows: Subflow[];
  sessions: SessionResult[];
  summary: RunSummary;
}

interface SessionResult {
  sessionId: string;
  subflowId: string;
  status: "pass" | "fail" | "flaky" | "env-issue" | "unclear" | "blocked";
  success: boolean;           // from morph_browser_test_url result
  result?: string;            // browser agent summary
  error?: string;             // error message if failed
  stepsTaken: number;
  executionTimeMs: number;
  urls: string[];
  actionNames: string[];
  errors: string[];           // per-step errors
  recordingId?: string;
  debugUrl?: string;
  artifacts: ArtifactRef[];
  codeSuspects: string[];
  diagnosis: string;
  nextActions: NextAction[];
  timestamp: string;
  retryCount: number;
  retryReason?: string;      // why this session was retried
  retryImprovedTask?: string; // task rephrasing used on retry
}

interface ArtifactRef {
  type: "video" | "screenshot" | "webp" | "network" | "console" | "dom-replay";
  url: string;
  sessionId: string;
}

interface RunSummary {
  overall: "PASS" | "PARTIAL" | "FAIL" | "BLOCKED";
  confidence: "HIGH" | "MEDIUM" | "LOW";
  prdAlignment: { aligned: string[]; violated: string[]; unclear: string[]; untested: string[] };
  rootCauses: string[];
}

interface NextAction {
  file: string;
  action: string;            // What to inspect or fix
  reason: string;             // Why this path
}
```

### 2.2 Retry Policy (simple)

- **Flaky:** Retry once. If it passes on retry, mark as `pass-on-retry`. If it fails again, classify as `fail`.
- **Auth transient:** Retry once after 3s wait.
- **Env issue:** Do not retry. Permanent infrastructure problem.
- **Max 2 retries per subflow.** After that, move on.

```typescript
const MAX_RETRIES = 2;

function shouldRetry(result: SessionResult): boolean {
  if (result.retryCount >= MAX_RETRIES) return false;
  return result.status === "flaky" || result.status === "auth-transient";
  // NOT env-issue — that's permanent, not transient
}
```

### 2.3 Sequential Execution (keep it simple)

Don't over-engineer parallelization yet. Run subflows sequentially:

1. **Pre-execution:** For each subflow, run `warpgrep_codebase_search` on `Subflow.codeFiles` to tag relevant routes/components. Skip if `codeFiles` is empty.
   - Limit: top 3 results per search. More noise, not signal.
   - Store results in `Subflow.codeFiles`.

2. **Execute:** Each subflow → one `morph_browser_test_url` call via the wrapper.
3. **Post-failure:** If `status === "fail"` or `status === "unclear"`, run `warpgrep_codebase_search` on relevant files to find `codeSuspects`. Append to `SessionResult.nextActions`.

4. **Collect:** Append `SessionResult` to `sessions[]`.
5. **Loop:** Repeat for all subflows.
6. **Report:** After all subflows, produce the markdown report + JSON report.

**Why sequential first:** Simpler to debug, simpler to report, simpler to retry. Parallelization is Phase 6 territory, not Phase 2.

### 2.4 Auth Decision Tree

Pick the right auth strategy based on what's available:

```
1. Is `profileId` / `profileAlias` available for this target?
   YES → Use it. Morph profiles are the most reliable for persistent login state.
         profileId is scoped to repoId; map repoFullName → repoId if needed.

   NO  ↓

2. Is `auth-profile` stored in `.morph/autotest/auth-profiles.json` for this target?
   YES → Reuse its strategy (profileId/cookies/credentials). Validate cookies are fresh.

   NO  ↓

3. Were cookies provided by user?
   YES → Use cookies. Morph accepts `[{name, value, domain}]` array.
         Best for third-party auth (Clerk, Auth0, Supabase, Firebase).

   NO  ↓

4. Were credentials (`x_user`, `x_pass`) provided?
   YES → Use credentials. Morph will inject placeholders into the task.
         Best for simple username/password flows.

   NO  ↓

5. Is auth required for this subflow?
   YES → Set status = "blocked", reason = "no auth provided". Do not attempt run.
   NO  → Proceed without auth.
```

This decision tree is invoked at preflight for every subflow that has `authRequired: true`. Results are logged to `SessionResult` and `auth-profiles.json` is updated with successful strategies.

### 2.5 Unclear Status Handling

When `SessionResult.status === "unclear"` (browser can't determine outcome):

1. **Do not retry.** Unclear is not flaky — retrying an unclear case wastes time.
2. **Run targeted code search** on the subflow's relevant files.
3. **Map to PRD:** `unclear` subflows → `prdCriteria.status = "unclear"` (not `violated`).
4. **In the report:** explicitly say "could not determine outcome for X subflows — manual review recommended."
5. **Set `RunSummary.confidence = "LOW"`** if any subflows are unclear.

```typescript
function handleUnclear(result: SessionResult, prd: PRDInternal): void {
  result.status = "unclear";
  result.diagnosis = "Browser could not determine outcome. Manual review required.";
  prd.criteria
    .filter(c => result.prdCriteria.includes(c.id))
    .forEach(c => c.status = "unclear");
}
```

### 2.6 State Handoff Between Sessions

When one subflow needs auth state from a previous subflow:

- Use `profileId` / `profileAlias` — this is the right tool for persistent browser state in Morph.
- If no profile, document in the report: "Session N assumes authenticated state from Session N-1, but no profile provided — test may fail if auth state is not preserved."
- Do not assume cookie reuse works automatically.

**Note:** Morph browser profiles are scoped to `repoId`. The skill should map `profileId` → `repoId` automatically when `repoFullName` is available from CI metadata.

---

## Phase 3 — Self-Healing (what Morph can actually heal)

> This is the highest-value differentiator. But keep it realistic — Morph browser doesn't auto-heal selectors, so the skill must do this through task rephrasing and retry logic.

**What we can heal:** Timing issues, auth transients, env glitches — by retrying with a better task description.
**What we can't heal (yet):** Broken selectors, DOM changes. When these happen, report it as a `bug` with file suspects, don't pretend it's fixable.

**Constraint:** Never mask a real product defect. If the browser says "element not found" and the code confirms the element exists, it's a real bug — not a healing opportunity.

### 3.1 What We Can Actually Heal

| Observed Symptom | Likely Cause | Healable? | Action |
|---|---|---|---|
| Timeout on loading | Slow render, animation, network | YES | Retry with `wait for page to settle first`, increase maxSteps |
| Auth transient failure | Session token expired mid-test | YES | Retry after 3s, or use profileId for persistent auth |
| Env 500/503 on first attempt | Backend restart, pod churn | YES | Retry once after 5s |
| Element not found (timing) | Element renders after action | YES | Retry with `wait for element to appear` in task |
| Flaky assertion (race) | Race condition in app | YES | Retry with `verify twice with 1s delay` in task |
| Element not found (DOM change) | App changed, selector broken | NO | Report as `bug`, code search for route/component |
| Form validation error | App validation changed | NO | Report as `bug`, code search for validator |
| Auth redirect loop | Guard logic changed | NO | Report as `bug`, code search for middleware |
| Page 404/500 | Route/endpoint broken | NO | Report as `env-issue` |
| Wrong text/content | i18n change or content bug | NO | Report as `unclear` or `bug` |

### 3.2 Healing Protocol (safe)

1. **Classify first.** Is this a `flaky` (healable) or `bug` (not healable)?
2. **If healable:** Re-run the subflow with an improved task description. Include explicit wait instructions, retry hints, or timing context.
3. **Log the retry.** Record `retryCount`, `retryReason`, and `retryResult` in `SessionResult`.
4. **If healed:** Mark as `pass-on-retry`, done.
5. **If failed again:** Classify as `fail`, run code search, produce diagnosis.
6. **Never modify assertions to match broken behavior.**

### 3.3 Healing via Task Rephrasing

The key healing mechanism with Morph browser is task rephrasing. Instead of auto-fixing selectors (which Morph doesn't expose), the skill improves the task description on retry:

```typescript
// First attempt (failed):
"Add item to cart and verify cart badge updates"

// Retry with better timing hint:
"Add item to cart, wait 2s for animation, then verify the cart badge shows count 1"

// Retry for auth:
"Add item to cart, wait for page to settle, verify cart badge — do not proceed if redirected to login"
```

This works because the Morph browser agent is prompt-driven. Better prompts = better behavior.

### 3.4 Healing Log

Every retry and healing action gets logged:

```typescript
interface HealingLog {
  sessionId: string;
  subflowId: string;
  originalTask: string;
  improvedTask: string;
  symptom: string;
  diagnosis: "timing" | "auth" | "env-transient" | "flaky-assertion";
  result: "healed" | "escalated";
  timestamp: string;
}
```

This goes into the run manifest and is summarized in the markdown report. It proves the system is honest — healing is documented, not hidden.

---

## Phase 4 — API Evidence from Browser Sessions

> Don't build a separate API tester. Extract API evidence from what Morph already records.

### 4.1 API Inference from Network Logs

Morph browser records all HTTP requests/responses in `networkUrl`. The skill can:

1. **Infer API endpoints** from network logs: extract URLs, methods, status codes, response shapes.
2. **Validate expected API behavior** from code: `warpgrep_codebase_search` for `fetch()`, `axios` calls in the subflow's relevant files.
3. **Flag anomalies:** Unexpected status codes, missing fields, contract deviations — all surfaced as part of the browser session diagnosis.

This is not a dedicated API test runner. It's API evidence collection from browser sessions, which is sufficient for E2E validation.

### 4.2 Structured Assertions via Zod (use Morph's built-in capability)

Morph's `createTask()` supports Zod schemas. Use this for structured assertions:

```typescript
// Instead of just "verify dashboard loads", use:
task: "Get the dashboard summary statistics",
schema: z.object({
  totalUsers: z.number(),
  activeProjects: z.number(),
  errorRate: z.number().max(1)
})
```

This gives structured, parseable results instead of freeform text. The skill should use this for key assertion points in each subflow.

### 4.3 Network Anomaly Detection

After each subflow session:

- Pull `networkUrl` from recording.
- Scan for non-2xx responses.
- Flag unexpected API behavior in the diagnosis.

No separate API test runner needed. Browser session + network logs = API coverage.

---

## Phase 5 — Run History & Persistence

> One-shot runners are useless in a dev loop. Store results so the system learns.

**Prerequisite:** Phase 3 (healing log) must be running before `flaky-signatures.json` can be populated with `healTaskHint`. Phase 5 can be implemented after Phase 2 (run manifest schema exists), but the full value requires Phase 3.

### 5.1 Run History Store

Simple file-based storage — no database needed:

```
.morph/autotest/
  runs/
    <run-id>/
      manifest.json      // RunManifest
      prd.md             // original PRD
      report.md          // final markdown report
      healing-log.json   // all retry/healing actions
  auth-profiles.json     // known auth contexts per target
  flaky-signatures.json  // known flaky patterns + healing success rate
```

### 5.2 What This Enables

- **Regression detection:** New run vs latest run for same target. Any subflow that passed before but fails now gets flagged.
- **Rerun without replanning:** "Rerun checkout subflow" → read stored task + auth context, re-execute directly.
- **Healing memory:** Flaky patterns with high healing success rate get preemptive task hints before next run.
- **Auth profile reuse:** `auth-profiles.json` suggests last-used auth strategy for a target.

### 5.3 Baseline Marking

- `morph_autotest --baseline <run-id>` marks a run as baseline.
- Future runs compare against baseline. Differences reported as `regression` or `improvement`.

### 5.4 Auth Profile Memory

```typescript
interface TargetAuthProfile {
  target: string;
  strategy: "profileId" | "cookies" | "credentials";
  profileId?: string;
  notes: string;
  lastValidated: string;
}
```

Auto-suggest auth strategy on future runs. Reduces repeated "do I need login?" questions.

### 5.5 Flaky Signature Memory

```typescript
interface FlakySignature {
  pattern: string;        // "submit button times out after address fill"
  frequency: number;
  healTaskHint: string;    // task rephrasing that usually works
  usuallyHeals: boolean;   // % of times
  lastSeen: string;
}
```

Update after each run. Apply stored `healTaskHint` preemptively when a known flaky pattern is detected.

---

## Phase 6 — CI/CD & Scheduled Integration

> Make `morph-autotest` a pipeline citizen, not just an interactive tool.

### 6.1 Headless Intake Mode

Currently `morph-autotest` uses interactive question flow. Add a headless mode:

- Accept all inputs via flags or a manifest file:
  ```bash
  pi -e . -- morph_autotest \
    --target https://staging.example.com \
    --prd ./prd.md \
    --focus checkout-flow \
    --mode regression \
    --auth-profile default-staging
  ```
- Skip all confirmation questions when `--yes` or `--auto` is passed.
- Produce the same markdown report but also produce a JSON report for CI consumption.

### 6.2 JSON Report for CI

Alongside the markdown report, produce:

```json
{
  "runId": "2025-05-09-checkout-validation",
  "timestamp": "2025-05-09T12:00:00Z",
  "overall": "PARTIAL",
  "confidence": "HIGH",
  "exitCode": 0,
  "sessionCount": 4,
  "passCount": 3,
  "failCount": 1,
  "prdAlignment": {
    "aligned": ["checkout-submit-on-valid", "cart-badge-update"],
    "violated": ["shipping-form-validation"],
    "untested": [],
    "unclear": []
  },
  "nextActions": [
    { "file": "app/checkout/page.tsx", "action": "inspect disabled-state condition" }
  ],
  "artifacts": {
    "session-1": { "video": "url", "screenshot": "url" },
    "session-2": { "video": "url" }
  },
  "ci": {
    "blockMerge": true,
    "qualityGate": "PARTIAL"
  }
}
```

Exit code: `0` = all pass, `1` = partial, `2` = fail/blocked.

### 6.3 CI Quality Gate

In the JSON report, add a `ci.qualityGate` field:

- `"PASS"` — all subflows pass, PRD alignment complete.
- `"PARTIAL"` — some subflows pass, some fail or untested. Merge allowed with warning.
- `"FAIL"` — critical PRD criteria violated. Block merge.
- `"BLOCKED"` — preflight failed or execution could not proceed. Block merge until unblocked.

### 6.4 GitHub Actions Integration

Provide a reusable GitHub Actions workflow:

```yaml
- name: Run morph-autotest
  uses: pi-morphllm-plugin/.github/workflows/autotest@v2
  with:
    target: ${{ env.STAGING_URL }}
    prd: ./prd/checkout.md
    focus: checkout-flow
    mode: regression
    baseline: true
    auth-profile: staging-default
  env:
    MORPH_API_KEY: ${{ secrets.MORPH_API_KEY }}
```

The workflow should:
- Post a check run on the PR with the markdown report.
- Set commit status to `success` / `failure` based on `qualityGate`.
- Attach artifact links to the check run.
- Fail the PR check if `qualityGate` is `FAIL` or `BLOCKED`.

### 6.5 Scheduled Monitoring

Add a `--schedule` flag or config option:

```bash
pi -e . -- morph_autotest --schedule "0 9 * * 1-5" \
  --target https://staging.example.com \
  --focus smoke \
  --mode smoke \
  --auth-profile staging-default
```

Scheduled runs compare against the latest baseline and alert if regressions are detected. Results are stored in the run history store and accessible via a future dashboard command (`/morph_autotest history`).

---

---

## Phase 7 — Viewport Testing (Morph-native)

> Morph supports viewport resizing via task instructions. Use it.

### 7.1 Built-in Viewport Testing

Morph browser accepts `viewportWidth`/`viewportHeight` params. Generate viewport subflows for key flows:

- Desktop: 1280 x 720 (default)
- Mobile: 390 x 844
- Tablet: 768 x 1024

Tag subflows with `viewport: "desktop" | "mobile" | "tablet"`. Group results by viewport in the report.

> No multi-browser matrix — Morph doesn't support it yet. Skip until Morph adds this.

---

## Phase 8 — Visual Evidence & CI Reports (low priority for MVP)

### 8.1 Screenshot Collection

Morph gives per-step screenshots. Store first screenshot of each subflow as visual record. Don't build a diff engine yet — the markdown report + screenshot links are enough for now.

### 8.2 WebP for PR Comments

Use Morph's built-in `getWebp()` to generate compact animated WebP for embedding in PR comments. Prevents reviewers from having to open separate video links.

### 8.3 Accessibility (manual, not automated)

No axe-core integration. The skill instructs the Morph browser agent to check common a11y issues as part of the task: "Verify form labels are present and keyboard navigation works." 80% of the value, 20% of the effort.

---

## Priority Order

```
Phase 0 (baseline)      -> immediate, low effort    <- do first
Phase 1 (synthesis)     -> high impact, low effort   <- do second
Phase 2 (execution)     -> high impact, medium effort <- do third
Phase 3 (self-healing)  -> high impact, medium effort <- do fourth (needs Phase 2 results)
Phase 4 (API evidence)  -> medium impact, low effort  <- do fifth (independent, can parallel with Phase 3)
Phase 5 (persistence)   -> high impact, low effort    <- do sixth (needs Phase 2 + Phase 3 healing log)
Phase 6 (CI/CD)         -> medium impact, medium effort
Phase 7 (viewport)      -> low effort, good demo value
Phase 8 (visual/CI)     -> low priority, future
```

**Dependency note:** Phase 3, 4, and 5 all need Phase 2. Phase 5 also needs Phase 3 healing log before `flaky-signatures.json` can be populated.

---

## Implementation Files

| File | Scope | Notes |
|---|---|---|
| `skills/morph-autotest/SKILL.md` | Update: internal PRD format, auth normalization, healing log | Phase 0 |
| `skills/morph-autotest/synthesis.md` | Subflow schema + deduplication + code file tagging | Phase 1 |
| `skills/morph-autotest/execution.md` | Tool wrapper + run manifest + sequential execution + retry + auth decision tree + unclear handler | Phase 2 |
| `skills/morph-autotest/healing.md` | Safe healing protocol + task rephrasing | Phase 3 |
| `skills/morph-autotest/persistence.md` | Run history store + auth profiles + flaky signatures | Phase 5 |
| `skills/morph-autotest/api-testing.md` | Network log extraction + Zod structured assertions | Phase 4 |
| `skills/morph-autotest/ci-cd.md` | Headless mode + JSON report + GitHub Actions workflow | Phase 6 |
| `skills/morph-autotest/viewport.md` | Viewport subflow generation + grouping | Phase 7 |
| `.github/workflows/autotest.yml` | GitHub Actions workflow template | Phase 6 |
| `extensions/morph/index.js` | Add `--yes`, `--auto`, `--baseline`, `--schedule` flags | Phase 0+6 |
| `prompts/morph-tools.md` | Update tool description | all |

> Skill sub-docs are referenced from the main SKILL.md. Keep them small and focused.

---

## Success Metrics

| Metric | Target |
|---|---|
| Test coverage | >=80% of PRD criteria mapped to subflows |
| Diagnosis quality | >=90% of failed sessions have concrete file suspects |
| Self-healing success rate | >=70% of flaky cases resolved without escalation |
| Run-to-run consistency | Same subflow, same result >=90% of the time |
| CI quality gate accuracy | Zero false passes (real bugs not marked as healed) |
| Time from intake to report | <=5 min for smoke (4 sessions) |
| Rerun efficiency | Baseline comparison available within 30s of run completion |
