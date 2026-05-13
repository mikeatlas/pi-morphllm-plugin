# CI/CD Integration Layer

> Phase 6 of the morph-autotest roadmap. Headless mode, JSON report, GitHub Actions workflow.

## 1. Headless Intake Mode

The interactive question flow is for human-in-the-loop use. CI mode skips all questions:

```bash
pi -e . -- morph_autotest \
  --target https://staging.example.com \
  --prd ./prd/checkout.md \
  --focus checkout-flow \
  --mode regression \
  --auth-profile staging-default \
  --yes \
  --output json
```

### Flag Reference

| Flag | Description |
|---|---|
| `--target <url>` | Public URL to test |
| `--prd <path>` | Path to PRD markdown file |
| `--focus <name>` | Focus area (subflow name or pattern) |
| `--mode <mode>` | `smoke`, `regression`, `journey`, `focused` |
| `--auth-profile <name>` | Named auth profile from `auth-profiles.json` |
| `--yes` | Skip confirmation, run immediately |
| `--output <format>` | `markdown` (default) or `json` |
| `--baseline` | Compare against current baseline |
| `--baseline-run <id>` | Compare against specific run-id |
| `--mark-baseline` | Mark this run as baseline after completion |
| `--exit-zero` | Exit code 0 even on partial/fail (for optional runs) |

### PRD File Loading in Headless Mode

The `--prd` flag loads the PRD from a file path rather than from conversation. The file should be plain markdown.

```
# Acceptance Criteria

## Checkout Submit
- [ ] Submit button enables when all required fields are valid
- [ ] Submit redirects to confirmation page on success
- [ ] Shows inline validation errors for invalid fields

## Cart Badge
- [ ] Badge shows correct count after adding item
- [ ] Badge updates immediately after add-to-cart action
```

## 2. JSON Report Schema

The JSON report is the machine-readable output consumed by CI pipelines and dashboards:

```typescript
interface JSONReport {
  runId: string;
  timestamp: string;                // ISO 8601
  target: string;
  mode: string;
  overall: "PASS" | "PARTIAL" | "FAIL" | "BLOCKED";
  confidence: "HIGH" | "MEDIUM" | "LOW";
  exitCode: 0 | 1 | 2;              // 0=all pass, 1=partial, 2=fail/blocked
  sessionCount: number;
  passCount: number;
  failCount: number;
  flakyCount: number;
  unclearCount: number;
  blockedCount: number;
  prdAlignment: {
    aligned: string[];
    violated: string[];
    unclear: string[];
    untested: string[];
  };
  sessions: JSONSessionResult[];
  nextActions: JSONNextAction[];
  artifacts: Record<string, SessionArtifacts>;
  baseline?: {
    compared: boolean;
    baselineRunId?: string;
    regressions?: number;
    improvements?: number;
  };
  ci: {
    blockMerge: boolean;
    qualityGate: "PASS" | "PARTIAL" | "FAIL" | "BLOCKED";
    reportUrl?: string;
  };
}

interface JSONSessionResult {
  sessionId: string;
  subflowId: string;
  subflowName: string;
  status: string;
  success: boolean;
  prdCriteria: string[];
  diagnosis: string;
  codeSuspects: string[];
  stepsTaken: number;
  executionTimeMs: number;
}

interface JSONNextAction {
  file: string;
  action: string;
  reason: string;
  priority: "high" | "medium" | "low";
}

interface SessionArtifacts {
  video?: string;
  screenshot?: string;
  webp?: string;
  network?: string;
  console?: string;
  domReplay?: string;
}
```

### Exit Code Mapping

```typescript
function computeExitCode(overall: RunSummary["overall"]): 0 | 1 | 2 {
  switch (overall) {
    case "PASS":    return 0;
    case "PARTIAL": return 1;
    case "FAIL":    return 2;
    case "BLOCKED": return 2;
  }
}
```

### CI Quality Gate

```typescript
function computeQualityGate(manifest: RunManifest): JSONReport["ci"] {
  const { overall, summary } = manifest;

  if (overall === "BLOCKED") {
    return { blockMerge: true, qualityGate: "BLOCKED" };
  }

  if (overall === "FAIL") {
    // Check if violations include critical PRD criteria
    const hasCriticalViolation = manifest.prd.criteria.some(
      (c) => c.priority === "critical" && summary.prdAlignment.violated.includes(c.id)
    );
    return {
      blockMerge: hasCriticalViolation,
      qualityGate: hasCriticalViolation ? "FAIL" : "PARTIAL",
    };
  }

  if (overall === "PARTIAL") {
    return { blockMerge: false, qualityGate: "PARTIAL" };
  }

  return { blockMerge: false, qualityGate: "PASS" };
}
```

## 3. GitHub Actions Workflow Template

See `.github/workflows/autotest.yml` for the reusable workflow. Below is the invocation pattern:

```yaml
# .github/workflows/test.yml — example consumer workflow
name: E2E Validation

on:
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  morph-autotest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Run morph-autotest
        uses: ./.github/workflows/autotest  # local reusable workflow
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

### What the Workflow Does

1. **Posts a check run** on the PR with the markdown report.
2. **Sets commit status** to `success` / `failure` based on `qualityGate`.
3. **Attaches artifact links** (video, screenshots) to the check run.
4. **Fails the PR check** if `qualityGate` is `FAIL` or `BLOCKED`.
5. **Comments on PR** with a summary (optional, enabled via `post-comment: true`).

## 4. Scheduled Runs

```bash
# Via pi schedule_prompt or external cron
pi -e . -- morph_autotest \
  --target https://staging.example.com \
  --prd ./prd/smoke.md \
  --mode smoke \
  --auth-profile staging-default \
  --yes \
  --baseline \
  --output json
```

Scheduled runs compare against the latest baseline. If regressions are detected, the JSON report includes `baseline.regressions > 0` and the CI quality gate blocks on critical regressions.
