# Persistence Layer

> Phase 5 of the morph-autotest roadmap. Run history, auth profiles, and flaky signature memory. File-based, no database.

One-shot runners are useless in a dev loop. This layer makes `morph-autotest` persistent so the system learns from past runs.

## 1. Directory Structure

```
.morph/autotest/
  runs/
    <run-id>/              # e.g. "2025-05-09-checkout-validation"
      manifest.json        # RunManifest (full JSON)
      prd.md               # original user PRD markdown
      report.md            # final markdown report
      healing-log.jsonl    # one HealingLog entry per line
  auth-profiles.json       # TargetAuthProfile[] — one per target
  flaky-signatures.json    # FlakySignature[] — pattern → heal hint
  baseline-run-id          # plain text file: run-id of current baseline
```

**Create on first run:** If `.morph/autotest/` doesn't exist, create it.

**Run ID format:** `{date}-{short-focus}` — e.g. `2025-05-09-checkout-validation`.

## 2. Run Manifest Persistence

```typescript
import { readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";

const RUN_DIR = ".morph/autotest/runs";
const BASE_DIR = ".morph/autotest";

async function saveRunManifest(manifest: RunManifest): Promise<void> {
  const runDir = join(RUN_DIR, manifest.runId);
  await mkdir(runDir, { recursive: true });

  // manifest.json — full run manifest
  await writeFile(
    join(runDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );

  // prd.md — original PRD
  await writeFile(
    join(runDir, "prd.md"),
    manifest.prd.criteria.map((c) => `- [${c.id}] ${c.text}`).join("\n"),
  );
}

async function loadRunManifest(runId: string): Promise<RunManifest | null> {
  try {
    const content = await readFile(join(RUN_DIR, runId, "manifest.json"), "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

async function listRunIds(): Promise<string[]> {
  // Read .morph/autotest/runs/ directory
  // Return sorted by date descending (most recent first)
  return []; // implemented as filesystem read
}
```

## 3. Auth Profile Memory

After a successful run with a given auth strategy, save the profile:

```typescript
interface TargetAuthProfile {
  target: string;                        // hostname + path prefix
  strategy: "profileId" | "profileAlias" | "cookies" | "credentials";
  profileId?: string;
  profileAlias?: string;
  cookies?: Array<{ name: string; value: string; domain: string }>;
  notes?: string;
  lastValidated: string;                 // ISO timestamp
}

const AUTH_PROFILES_FILE = ".morph/autotest/auth-profiles.json";

async function saveAuthProfile(profile: TargetAuthProfile): Promise<void> {
  const profiles = await loadAuthProfiles();
  const existing = profiles.findIndex((p) => p.target === profile.target);

  if (existing >= 0) {
    profiles[existing] = profile;
  } else {
    profiles.push(profile);
  }

  await writeFile(AUTH_PROFILES_FILE, JSON.stringify(profiles, null, 2));
}

async function loadAuthProfiles(): Promise<TargetAuthProfile[]> {
  try {
    const content = await readFile(AUTH_PROFILES_FILE, "utf-8");
    return JSON.parse(content);
  } catch {
    return [];
  }
}

async function getAuthProfile(target: string): Promise<TargetAuthProfile | null> {
  const profiles = await loadAuthProfiles();
  // Match by hostname prefix (e.g. "staging.example.com" matches "staging.example.com/checkout")
  return (
    profiles.find((p) => target.startsWith(p.target)) ??
    profiles.find((p) => new URL(target).hostname === new URL(p.target).hostname)
  ) ?? null;
}
```

**When to save:** After every successful run, update `lastValidated` for the used auth profile. After a blocked run (no auth), do not save.

## 4. Flaky Signature Memory

```typescript
interface FlakySignature {
  pattern: string;            // "submit button times out after address fill"
  subflowName: string;        // which subflow pattern this applies to
  healTaskHint: string;        // task rephrasing that usually works
  usuallyHeals: number;        // 0.0–1.0, proportion of times healing worked
  frequency: number;          // total times this pattern was seen
  lastSeen: string;           // ISO timestamp
}

const FLAKY_FILE = ".morph/autotest/flaky-signatures.json";

async function loadFlakySignatures(): Promise<FlakySignature[]> {
  try {
    const content = await readFile(FLAKY_FILE, "utf-8");
    return JSON.parse(content);
  } catch {
    return [];
  }
}

async function updateFlakySignatures(
  healingLog: HealingLog[],
): Promise<void> {
  const signatures = await loadFlakySignatures();

  for (const entry of healingLog) {
    if (entry.result === "healed") {
      await recordHealedPattern(entry, signatures);
    }
  }

  await writeFile(FLAKY_FILE, JSON.stringify(signatures, null, 2));
}

async function recordHealedPattern(
  entry: HealingLog,
  signatures: FlakySignature[],
): Promise<void> {
  const pattern = generatePatternKey(entry);
  const existing = signatures.find((s) => s.pattern === pattern);

  if (existing) {
    existing.frequency++;
    // Update rolling average
    existing.usuallyHeals =
      (existing.usuallyHeals * (existing.frequency - 1) + 1) / existing.frequency;
    existing.lastSeen = entry.timestamp;
    // Keep the better heal hint if the new one is longer (more specific)
    if (entry.improvedTask.length > (existing.healTaskHint.length || 0)) {
      existing.healTaskHint = extractHealHint(entry.improvedTask);
    }
  } else {
    signatures.push({
      pattern,
      subflowName: entry.subflowName,
      healTaskHint: extractHealHint(entry.improvedTask),
      usuallyHeals: 1.0,
      frequency: 1,
      lastSeen: entry.timestamp,
    });
  }
}

function generatePatternKey(entry: HealingLog): string {
  // Normalize: remove dynamic parts (timestamps, session IDs) to create a stable key
  return `${entry.subflowName}::${entry.symptom}::${entry.diagnosis}`;
}

function extractHealHint(task: string): string {
  // Strip the original task, keep only the "IMPORTANT" hints
  const match = task.match(/IMPORTANT:(.+)$/s);
  return match ? match[1].trim() : task;
}
```

## 5. Baseline System

```typescript
const BASELINE_FILE = ".morph/autotest/baseline-run-id";

async function markBaseline(runId: string): Promise<void> {
  // Verify the run exists
  const manifest = await loadRunManifest(runId);
  if (!manifest) throw new Error(`Run ${runId} not found`);

  await writeFile(BASELINE_FILE, runId);
}

async function loadBaseline(): Promise<RunManifest | null> {
  try {
    const runId = (await readFile(BASELINE_FILE, "utf-8")).trim();
    return await loadRunManifest(runId);
  } catch {
    return null;
  }
}

async function compareToBaseline(
  current: RunManifest,
): Promise<BaselineComparison> {
  const baseline = await loadBaseline();
  if (!baseline) {
    return {
      hasBaseline: false,
      regressions: [],
      improvements: [],
    };
  }

  const regressions: Regression[] = [];
  const improvements: Regression[] = [];

  for (const currentSession of current.sessions) {
    const baselineSession = baseline.sessions.find(
      (s) => s.subflowId === currentSession.subflowId,
    );

    if (!baselineSession) continue;

    if (baselineSession.status === "pass" && currentSession.status !== "pass") {
      regressions.push({
        subflowId: currentSession.subflowId,
        subflowName: currentSession.subflowId,
        baselineStatus: baselineSession.status,
        currentStatus: currentSession.status,
        severity: "high",
      });
    } else if (baselineSession.status !== "pass" && currentSession.status === "pass") {
      improvements.push({
        subflowId: currentSession.subflowId,
        subflowName: currentSession.subflowId,
        baselineStatus: baselineSession.status,
        currentStatus: currentSession.status,
      });
    }
  }

  return {
    hasBaseline: true,
    baselineRunId: baseline.runId,
    regressions,
    improvements,
  };
}

interface BaselineComparison {
  hasBaseline: boolean;
  baselineRunId?: string;
  regressions: Array<{
    subflowId: string;
    subflowName: string;
    baselineStatus: string;
    currentStatus: string;
    severity: "high" | "medium" | "low";
  }>;
  improvements: Array<{
    subflowId: string;
    subflowName: string;
    baselineStatus: string;
    currentStatus: string;
  }>;
}

interface Regression {
  subflowId: string;
  subflowName: string;
  baselineStatus: string;
  currentStatus: string;
  severity: "high" | "medium" | "low";
}
```

## 6. Integration Points

The persistence layer is called at specific points in the execution lifecycle:

```
BEFORE RUN:
  loadAuthProfile(target)          → resolveAuth() in execution.md
  loadBaseline()                   → compareToBaseline() in runAllSubflows()

AFTER EACH SUBFLOW:
  saveRunManifest(partial)        → incremental manifest save

AFTER COMPLETE RUN:
  saveRunManifest(full manifest)
  saveAuthProfile(if successful)   → if auth was used
  updateFlakySignatures(healing log)
  markBaseline(runId)             → if --baseline flag set
```
