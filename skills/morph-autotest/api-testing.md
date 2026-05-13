# API Evidence Layer

> Phase 4 of the morph-autotest roadmap. Extract API evidence from Morph's network recordings. No separate API test runner needed.

## 1. Network Log Inference

Morph browser records all HTTP requests and responses in `networkUrl`. After each session, infer API behavior from these recordings.

```typescript
interface NetworkEvidence {
  endpoints: EndpointCall[];
  anomalies: NetworkAnomaly[];
}

interface EndpointCall {
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  statusCode: number;
  responseShape?: Record<string, unknown>;
  latencyMs: number;
}

interface NetworkAnomaly {
  url: string;
  type: "non-2xx" | "slow" | "missing-field" | "contract-deviation";
  severity: "high" | "medium" | "low";
  description: string;
}

async function extractNetworkEvidence(session: SessionResult): Promise<NetworkEvidence> {
  const networkRef = session.artifacts.find((a) => a.type === "network");
  if (!networkRef?.url) return { endpoints: [], anomalies: [] };

  // Fetch and parse network log
  const log = await fetchNetworkLog(networkRef.url);
  return analyzeNetworkLog(log);
}

function analyzeNetworkLog(log: NetworkLog): NetworkEvidence {
  const endpoints: EndpointCall[] = [];
  const anomalies: NetworkAnomaly[] = [];

  for (const entry of log.entries) {
    if (!isApiCall(entry.url)) continue;

    const endpoint: EndpointCall = {
      url: entry.url,
      method: entry.method,
      statusCode: entry.statusCode,
      responseShape: entry.responseBody,
      latencyMs: entry.durationMs,
    };
    endpoints.push(endpoint);

    // Detect anomalies
    if (entry.statusCode >= 400) {
      anomalies.push({
        url: entry.url,
        type: "non-2xx",
        severity: entry.statusCode >= 500 ? "high" : "medium",
        description: `API returned ${entry.statusCode}: ${entry.statusText}`,
      });
    }

    if (entry.durationMs > 3000) {
      anomalies.push({
        url: entry.url,
        type: "slow",
        severity: "low",
        description: `API response took ${entry.durationMs}ms (threshold: 3000ms)`,
      });
    }
  }

  return { endpoints, anomalies };
}

function isApiCall(url: string): boolean {
  // Filter out static assets, fonts, images
  const staticExts = [".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".woff", ".woff2", ".ico"];
  if (staticExts.some((ext) => url.toLowerCase().includes(ext))) return false;
  if (url.includes("/_next/") || url.includes("/static/")) return false;
  return true;
}
```

## 2. Code-Backed API Validation

After extracting API calls from the network log, validate them against the code:

```typescript
async function validateApiAgainstCode(
  session: SessionResult,
  subflow: Subflow,
): Promise<NetworkAnomaly[]> {
  const anomalies: NetworkAnomaly[] = [];

  if (!subflow.codeFiles?.length) return anomalies;

  for (const file of subflow.codeFiles) {
    const search = await warpgrep_codebase_search({
      search_term: `API calls, fetch, axios, or mutation in ${file}`,
    });

    // Compare code-defined API calls with network log
    for (const result of search) {
      // Extract API endpoints from code (simple regex)
      const codeEndpoints = extractApiEndpointsFromCode(result.content);
      for (const codeEndpoint of codeEndpoints) {
        const networkMatch = session.artifacts.find((a) =>
          a.type === "network" && a.url.includes(codeEndpoint.path)
        );
        if (!networkMatch) {
          anomalies.push({
            url: codeEndpoint.path,
            type: "contract-deviation",
            severity: "medium",
            description: `Endpoint ${codeEndpoint.path} found in code but not called in this session`,
          });
        }
      }
    }
  }

  return anomalies;
}
```

## 3. Zod Structured Assertions

Use Morph's built-in Zod schema support in `createTask()` for structured assertion points. This gives parseable, typed results instead of freeform text.

```typescript
import { z } from "zod";

/**
 * For key assertion subflows, wrap the task in a Zod-structured createTask call.
 * The schema defines what the Morph browser agent should extract and return.
 */
function buildStructuredSubflowTask(
  subflow: Subflow,
  assertionSchema: z.ZodSchema,
): { task: string; schema: z.ZodSchema } {
  return {
    task: `${subflow.task}. Extract and return: ${describeSchema(assertionSchema)}.`,
    schema: assertionSchema,
  };
}

// Example: dashboard stats subflow
const dashboardStatsSchema = z.object({
  totalUsers: z.number(),
  activeProjects: z.number(),
  errorRate: z.number().max(1),
  lastUpdated: z.string(),
});

function describeSchema(schema: z.ZodSchema): string {
  const shape = schema._def.shape();
  return Object.keys(shape).join(", ");
}

/**
 * Validate the structured result against the schema.
 * Mismatches are reported as "unclear" or "violated", not silently ignored.
 */
function validateStructuredResult(
  result: unknown,
  schema: z.ZodSchema,
): { valid: boolean; parsed?: unknown; error?: string } {
  const parsed = schema.safeParse(result);
  if (parsed.success) {
    return { valid: true, parsed: parsed.data };
  }
  return {
    valid: false,
    error: `Schema mismatch: ${parsed.error.message}`,
  };
}
```

**When to use Zod assertions:**
- Dashboard stats / metrics display
- Form validation error messages
- API response shape validation
- State persistence checks (e.g. "cart count = 3")

**When to use freeform tasks:**
- Happy-path user journeys
- Navigation flows
- Complex UI interactions

## 4. Network Evidence in the Report

After each session, include network findings in the diagnosis:

```typescript
function appendNetworkEvidenceToDiagnosis(
  session: SessionResult,
  evidence: NetworkEvidence,
): void {
  if (evidence.anomalies.length === 0) return;

  const anomalySummary = evidence.anomalies
    .map((a) => `[${a.severity.toUpperCase()}] ${a.description} (${a.url})`)
    .join("\n");

  session.diagnosis += `\n\nNetwork anomalies detected:\n${anomalySummary}`;
}
```
