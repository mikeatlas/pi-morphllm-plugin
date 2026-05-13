# Self-Healing Layer

> Phase 3 of the morph-autotest roadmap. The highest-value differentiator — but keep it honest.

**Constraint:** Never mask a real product defect. If the browser says "element not found" and the code confirms the element exists, it's a real bug — not a healing opportunity.

## 1. What We Can Heal vs What We Cannot

| Observed Symptom | Likely Cause | Healable? | Action |
|---|---|---|---|
| Timeout on loading | Slow render, animation, network | YES | Retry with wait instructions |
| Auth transient failure | Session token expired mid-test | YES | Retry with auth guard in task |
| Env 500/503 on first attempt | Backend restart, pod churn | YES | Retry once after 5s |
| Element not found (timing) | Element renders after action | YES | Retry with explicit wait |
| Flaky assertion (race) | Race condition in app | YES | Retry with double-verification |
| Element not found (DOM change) | App changed, selector broken | NO | Report as bug |
| Form validation error | App validation changed | NO | Report as bug |
| Auth redirect loop | Guard logic changed | NO | Report as bug |
| Page 404/500 | Route/endpoint broken | NO | Report as env-issue |
| Wrong text/content | i18n change or content bug | NO | Report as unclear or bug |
| Network timeout | Slow API response | YES | Retry with timeout increase |

**Healing applies only to the `flaky` and `auth-transient` categories.** Everything else is a real bug or infrastructure problem.

## 2. Safe Healing Protocol

```
For each SessionResult after initial execution:

1. Classify: Is this healable (flaky | auth-transient) or not (fail | env-issue | unclear | blocked)?

2. IF healable AND retryCount < MAX_RETRIES:
   a. Build improved task (see Section 3)
   b. Log to HealingLog
   c. Execute retry
   d. IF retry passes → status = "pass", result = "healed"
   e. IF retry fails → status = "fail", run diagnosis, result = "escalated"

3. IF not healable OR retryCount >= MAX_RETRIES:
   → Run diagnosis, produce next actions, done

4. Never modify assertions to match broken behavior.
```

## 3. Task Rephrasing Patterns

The healing mechanism is task rephrasing — Morph's browser is prompt-driven. Better prompts = better behavior.

```typescript
/**
 * Rephrase the subflow task for retry based on the observed symptom.
 * Returns an improved task string.
 */
function improveTaskForRetry(
  originalTask: string,
  symptom: "flaky" | "auth-transient",
  subflow: Subflow,
): string {
  if (symptom === "flaky") {
    return [
      originalTask,
      "IMPORTANT:",
      "1. Wait for all animations and transitions to finish before checking the result.",
      "2. Verify the outcome twice, with a 1-second delay between checks.",
      "3. If the expected element is not immediately visible, wait up to 3 seconds before concluding it is missing.",
    ].join(" ");
  }

  if (symptom === "auth-transient") {
    return [
      originalTask,
      "IMPORTANT:",
      "1. If redirected to the login page at any point, wait 3 seconds and then retry from the login step.",
      "2. Do not proceed past the login step if redirected — stop and report auth failure.",
      "3. Verify the authenticated state is stable before proceeding to the main action.",
    ].join(" ");
  }

  return originalTask;
}
```

## 4. Healing Log

Every healing attempt is logged for transparency and pattern learning:

```typescript
interface HealingLog {
  runId: string;
  sessionId: string;
  subflowId: string;
  subflowName: string;
  originalTask: string;
  improvedTask: string;
  symptom: "flaky" | "auth-transient" | "env-transient";
  diagnosis: "timing" | "auth" | "env-transient" | "flaky-assertion";
  result: "healed" | "escalated";
  retryCount: number;
  timestamp: string;
  target: string;
}
```

**Storage:** Append to `.morph/autotest/runs/<run-id>/healing-log.jsonl` (one JSON object per line, easy to parse and append).

**What healing log enables:**
- Pattern learning: after multiple runs, aggregate symptoms → `healTaskHint` for `flaky-signatures.json`.
- Audit trail: prove the system is honest — healing is documented, not hidden.
- Diagnosis quality: tracking healing success rate proves whether task rephrasing actually works.

## 5. Preemptive Healing

After Phase 5 (persistence) is implemented, the healing layer can check `flaky-signatures.json` before execution and apply known `healTaskHint` preemptively:

```typescript
function applyPreemptiveHints(subflow: Subflow, flakySignatures: FlakySignature[]): Subflow {
  const matchingSignature = flakySignatures.find((sig) =>
    sig.pattern.toLowerCase().includes(subflow.name.toLowerCase())
  );

  if (!matchingSignature) return subflow;

  return {
    ...subflow,
    task: `${subflow.task} ${matchingSignature.healTaskHint}`,
  };
}
```

This only applies if `usuallyHeals > 0.5` (pattern heals more often than not).
