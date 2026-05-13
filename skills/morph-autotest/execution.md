# Execution Layer

> Phase 2 of the morph-autotest roadmap. Everything else (healing, persistence, CI/CD) depends on this.

This document defines the execution engine: how a `Subflow[]` plan becomes a `RunManifest` full of `SessionResult[]`, and how each subflow maps to a single `morph_browser_test_url` call.

## 1. Tool Wrapper

The tool wrapper is the **only** place that calls `morph_browser_test_url`. Every other part of the skill reads from `SessionResult`, never from the raw Morph return.

```typescript
/**
 * Execute one subflow in the Morph browser.
 * Returns a normalized SessionResult — never the raw Morph return.
 */
async function executeSubflow(
  subflow: Subflow,
  auth: AuthContext,
  runId: string,
  maxStepsOverride?: number,
): Promise<SessionResult> {
  const sessionId = `session-${Date.now()}-${subflow.id}`;

  const taskText = buildTaskFromSubflow(subflow);
  const steps = maxStepsOverride ?? (subflow.riskLevel === "high" ? 20 : 10);

  let result: MorphBrowserResult;

  try {
    result = await morph_browser_test_url({
      url: auth.target,           // e.g. "https://staging.example.com"
      task: taskText,
      maxSteps: steps,
      profileId: auth.profileId,
      profileAlias: auth.profileAlias,
      cookies: auth.cookies,
      auth: auth.credentials
        ? { username: auth.credentials.username, password: auth.credentials.password }
        : undefined,
      externalId: runId,
      recordVideo: true,
    });
  } catch (err) {
    return makeErrorResult(subflow, sessionId, err);
  }

  return normalizeToSessionResult(result, subflow, sessionId);
}

/**
 * Build the natural-language task string from a Subflow.
 * The task tells the Morph browser agent what to do, how to verify success,
 * and when to stop.
 */
function buildTaskFromSubflow(subflow: Subflow): string {
  let task = `${subflow.task}.`;

  if (subflow.expectedOutcome) {
    task += ` Verify: ${subflow.expectedOutcome}.`;
  }

  if (subflow.stopCondition) {
    task += ` Stop when: ${subflow.stopCondition}`;
  }

  // Viewport hint
  if (subflow.viewport === "mobile") {
    task += " Simulate a mobile browser (375px width).";
  } else if (subflow.viewport === "tablet") {
    task += " Simulate a tablet browser (768px width).";
  }

  return task;
}

/**
 * Normalize the raw Morph result into a SessionResult.
 * Maps Morph's return shape to the skill's internal schema.
 */
function normalizeToSessionResult(
  result: MorphBrowserResult,
  subflow: Subflow,
  sessionId: string,
): SessionResult {
  const status = classifyStatus(result);

  return {
    sessionId,
    subflowId: subflow.id,
    status,
    success: result.success,
    result: result.result,
    error: result.error,
    stepsTaken: result.stepsTaken ?? 0,
    executionTimeMs: result.executionTimeMs ?? 0,
    urls: result.urls ?? [],
    actionNames: result.actionNames ?? [],
    errors: result.errors ?? [],
    recordingId: result.recording?.id,
    debugUrl: result.debugUrl,
    artifacts: collectArtifacts(result),
    codeSuspects: [],
    diagnosis: "",
    nextActions: [],
    timestamp: new Date().toISOString(),
    retryCount: 0,
  };
}

function classifyStatus(result: MorphBrowserResult): SessionResult["status"] {
  if (result.success) return "pass";
  const error = result.error?.toLowerCase() ?? "";
  if (error.includes("timeout")) return "flaky";
  if (error.includes("auth") && error.includes("transient")) return "auth-transient";
  if (error.includes("500") || error.includes("503") || error.includes("network")) return "env-issue";
  if (!result.result && result.errors?.length === 0) return "unclear";
  return "fail";
}

function collectArtifacts(result: MorphBrowserResult): ArtifactRef[] {
  const artifacts: ArtifactRef[] = [];
  if (result.recording?.videoUrl) {
    artifacts.push({ type: "video", url: result.recording.videoUrl, sessionId: "" });
  }
  if (result.recording?.screenshotUrl) {
    artifacts.push({ type: "screenshot", url: result.recording.screenshotUrl, sessionId: "" });
  }
  if (result.recording?.webpUrl) {
    artifacts.push({ type: "webp", url: result.recording.webpUrl, sessionId: "" });
  }
  if (result.recording?.networkUrl) {
    artifacts.push({ type: "network", url: result.recording.networkUrl, sessionId: "" });
  }
  if (result.recording?.consoleUrl) {
    artifacts.push({ type: "console", url: result.recording.consoleUrl, sessionId: "" });
  }
  if (result.recording?.domReplayUrl) {
    artifacts.push({ type: "dom-replay", url: result.recording.domReplayUrl, sessionId: "" });
  }
  return artifacts;
}

function makeErrorResult(subflow: Subflow, sessionId: string, err: unknown): SessionResult {
  return {
    sessionId,
    subflowId: subflow.id,
    status: "env-issue",
    success: false,
    error: String(err),
    stepsTaken: 0,
    executionTimeMs: 0,
    urls: [],
    actionNames: [],
    errors: [],
    artifacts: [],
    codeSuspects: [],
    diagnosis: "Tool execution failed. Check tool configuration.",
    nextActions: [],
    timestamp: new Date().toISOString(),
    retryCount: 0,
  };
}
```

## 2. Sequential Execution Loop

Run subflows one at a time. Parallelization is Phase 6 territory.

```typescript
/**
 * Run all subflows sequentially, accumulating SessionResults into a RunManifest.
 */
async function runAllSubflows(
  subflows: Subflow[],
  prd: PRDInternal,
  auth: AuthContext,
  runId: string,
): Promise<RunManifest> {
  const manifest: RunManifest = {
    runId,
    created: new Date().toISOString(),
    status: "intake",
    prd,
    subflows,
    sessions: [],
    summary: emptySummary(),
  };

  // Pre-execution: tag each subflow with relevant code files
  for (const subflow of subflows) {
    if (subflow.codeFiles && subflow.codeFiles.length > 0) {
      const suspects = await warpgrep_codebase_search({
        search_term: `relevant code for ${subflow.name} subflow: ${subflow.task}`,
      });
      subflow.codeFiles = suspects.slice(0, 3).map((s: CodeSearchResult) => s.file);
    }
  }

  // Execute each subflow
  for (const subflow of subflows) {
    const result = await executeSubflow(subflow, auth, runId);

    // Post-failure: diagnose
    if (result.status === "fail" || result.status === "unclear") {
      await diagnoseSession(result, subflow, prd);
    }

    manifest.sessions.push(result);

    // Retry if healable
    if (shouldRetry(result)) {
      const retryResult = await executeSubflow(subflow, auth, runId);
      retryResult.retryCount = 1;
      retryResult.retryReason = result.status;
      retryResult.retryImprovedTask = improveTaskForRetry(result, subflow);

      if (retryResult.success) {
        retryResult.status = "pass"; // pass-on-retry
      } else {
        await diagnoseSession(retryResult, subflow, prd);
        retryResult.status = "fail";
      }

      manifest.sessions.push(retryResult);
    }
  }

  manifest.status = "done";
  manifest.summary = buildRunSummary(manifest.sessions, prd);
  return manifest;
}
```

## 3. Retry Policy

```typescript
const MAX_RETRIES = 2;

function shouldRetry(result: SessionResult): boolean {
  if (result.retryCount >= MAX_RETRIES) return false;
  // Only retry transient failures — not env-issue (permanent) or fail (real bug)
  return result.status === "flaky" || result.status === "auth-transient";
}

function improveTaskForRetry(result: SessionResult, subflow: Subflow): string {
  // Task rephrasing: add timing hints, wait instructions, or context
  const originalTask = subflow.task;

  if (result.status === "flaky") {
    return `${originalTask}. IMPORTANT: Wait for the page to settle and animations to finish before checking the result. Verify the outcome twice with a 1-second delay between checks.`;
  }

  if (result.status === "auth-transient") {
    return `${originalTask}. IMPORTANT: If redirected to login, wait 3 seconds and retry. Do not proceed if redirected to login — stop and report auth is not ready.`;
  }

  return originalTask;
}
```

## 4. Auth Decision Tree

Pick the right auth strategy before running anything:

```typescript
/**
 * Resolve the best available auth strategy for a target.
 * Returns a resolved AuthContext — never ambiguous.
 */
function resolveAuth(target: string, provided?: Partial<AuthContext>): AuthContext {
  const defaultContext: AuthContext = {
    target,
    strategy: "blocked",
  };

  if (!provided) return defaultContext;

  // 1. profileId / profileAlias — most reliable for persistent state
  if (provided.profileId || provided.profileAlias) {
    return {
      target,
      strategy: provided.profileAlias ? "profileAlias" : "profileId",
      profileId: provided.profileId,
      profileAlias: provided.profileAlias,
      notes: provided.notes ?? "profile-first auth",
    };
  }

  // 2. Reuse stored auth profile for this target
  const stored = loadAuthProfile(target);
  if (stored) return stored;

  // 3. User-provided cookies
  if (provided.cookies?.length) {
    return {
      target,
      strategy: "cookies",
      cookies: provided.cookies,
      notes: provided.notes ?? "user-provided cookies",
    };
  }

  // 4. User-provided credentials
  if (provided.credentials?.username && provided.credentials?.password) {
    return {
      target,
      strategy: "credentials",
      credentials: provided.credentials,
      notes: provided.notes ?? "user-provided username/password",
    };
  }

  // 5. No usable auth — blocked
  return {
    target,
    strategy: "blocked",
    notes: provided.notes ?? "no auth provided",
  };
}

function loadAuthProfile(target: string): AuthContext | null {
  // Read from .morph/autotest/auth-profiles.json
  // Match by target hostname prefix
  // Return null if no matching profile
  return null; // implemented in persistence.md
}
```

## 5. Unclear Status Handling

```typescript
function handleUnclear(result: SessionResult, prd: PRDInternal): void {
  result.diagnosis =
    "The browser could not determine a clear outcome for this subflow. " +
    "Manual review is required to assess whether the expected behavior is met.";

  result.nextActions = [
    {
      file: "manual-review",
      action: "Review the session recording and determine if the subflow passed or failed.",
      reason: "Browser result was unclear — automated verdict is not possible.",
    },
  ];

  // Downgrade confidence if any subflow is unclear
  if (!result.subflowId) return;

  // Mark PRD criteria as unclear (not violated)
  // Done in buildRunSummary
}

function buildRunSummary(sessions: SessionResult[], prd: PRDInternal): RunSummary {
  const passCount = sessions.filter((s) => s.status === "pass").length;
  const failCount = sessions.filter((s) => s.status === "fail").length;
  const flakyCount = sessions.filter((s) => s.status === "flaky").length;
  const unclearCount = sessions.filter((s) => s.status === "unclear").length;

  const overall: RunSummary["overall"] =
    failCount === 0 && unclearCount === 0 ? "PASS" :
    failCount === 0 && unclearCount > 0 ? "PARTIAL" :
    "FAIL";

  const confidence: RunSummary["confidence"] =
    unclearCount === 0 ? "HIGH" :
    unclearCount <= sessions.length / 2 ? "MEDIUM" :
    "LOW";

  const aligned = prd.criteria
    .filter((c) => sessions.some((s) =>
      s.status === "pass" && s.prdCriteria?.includes(c.id)
    ))
    .map((c) => c.id);

  const violated = prd.criteria
    .filter((c) => sessions.some((s) =>
      (s.status === "fail" || s.status === "flaky") && s.prdCriteria?.includes(c.id)
    ))
    .map((c) => c.id);

  const unclear = prd.criteria
    .filter((c) => sessions.some((s) =>
      s.status === "unclear" && s.prdCriteria?.includes(c.id)
    ))
    .map((c) => c.id);

  const rootCauses = [...new Set(
    sessions.flatMap((s) => s.codeSuspects ?? [])
  )];

  return { overall, confidence, prdAlignment: { aligned, violated, unclear, untested: [] }, rootCauses };
}

function emptySummary(): RunSummary {
  return {
    overall: "BLOCKED",
    confidence: "LOW",
    prdAlignment: { aligned: [], violated: [], unclear: [], untested: [] },
    rootCauses: [],
  };
}
```

## 6. Diagnosis (post-failure)

```typescript
async function diagnoseSession(
  result: SessionResult,
  subflow: Subflow,
  prd: PRDInternal,
): Promise<void> {
  const codeSuspects: string[] = [];

  if (subflow.codeFiles?.length) {
    // Search relevant files for the failing component/handler
    for (const file of subflow.codeFiles) {
      const search = await warpgrep_codebase_search({
        search_term: `how ${subflow.name} fails — look for validation, disabled state, auth guard, or API call in ${file}`,
      });
      codeSuspects.push(...search.slice(0, 2).map((r: CodeSearchResult) => r.file));
    }
  }

  result.codeSuspects = [...new Set(codeSuspects)];

  // Build diagnosis from browser error + code suspects
  const browserSummary = result.result ?? result.error ?? "No browser summary";
  const suspectList = result.codeSuspects.length
    ? `Likely code suspects: ${result.codeSuspects.join(", ")}.`
    : "No code suspects found — code search returned no results.";

  result.diagnosis = `${browserSummary} ${suspectList}`;

  result.nextActions = result.codeSuspects.map((file) => ({
    file,
    action: `Inspect ${file} for the ${subflow.name} subflow failure`,
    reason: result.diagnosis,
  }));
}
```

## 7. Data Schemas

```typescript
// --- PRDInternal (from synthesis.md) ---
interface PRDInternal {
  target: string;
  url: string;
  mode: "smoke" | "regression" | "journey" | "focused";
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

// --- Subflow (from synthesis.md) ---
interface Subflow {
  id: string;
  name: string;
  mode: "smoke" | "regression" | "journey" | "focused";
  task: string;
  prdCriteria: string[];
  riskLevel: "high" | "medium" | "low";
  authRequired: boolean;
  viewport: "desktop" | "mobile" | "tablet";
  expectedOutcome: string;
  stopCondition: string;
  codeFiles?: string[];
}

// --- AuthContext ---
interface AuthContext {
  target: string;
  strategy: "profileId" | "profileAlias" | "cookies" | "credentials" | "blocked";
  profileId?: string;
  profileAlias?: string;
  cookies?: Array<{ name: string; value: string; domain: string }>;
  credentials?: { username: string; password: string };
  notes?: string;
}

// --- RunManifest ---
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
  status: "pass" | "fail" | "flaky" | "env-issue" | "auth-transient" | "unclear" | "blocked";
  success: boolean;
  result?: string;
  error?: string;
  stepsTaken: number;
  executionTimeMs: number;
  urls: string[];
  actionNames: string[];
  errors: string[];
  recordingId?: string;
  debugUrl?: string;
  artifacts: ArtifactRef[];
  codeSuspects: string[];
  diagnosis: string;
  nextActions: NextAction[];
  timestamp: string;
  retryCount: number;
  retryReason?: string;
  retryImprovedTask?: string;
}

interface ArtifactRef {
  type: "video" | "screenshot" | "webp" | "network" | "console" | "dom-replay";
  url: string;
  sessionId: string;
}

interface NextAction {
  file: string;
  action: string;
  reason: string;
}

interface RunSummary {
  overall: "PASS" | "PARTIAL" | "FAIL" | "BLOCKED";
  confidence: "HIGH" | "MEDIUM" | "LOW";
  prdAlignment: {
    aligned: string[];
    violated: string[];
    unclear: string[];
    untested: string[];
  };
  rootCauses: string[];
}
```
