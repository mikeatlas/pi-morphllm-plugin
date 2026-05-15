import assert from "node:assert/strict";
import test from "node:test";

async function loadAutotestModule() {
	return await import(`../extensions/morph/autotest.js?${Date.now()}-${Math.random()}`);
}

test("resolveAutotestAuthPath prefers profile, then cookies, then credentials", async () => {
	const mod = await loadAutotestModule();
	assert.deepEqual(
		mod.resolveAutotestAuthPath({ auth: { profileAlias: "staging-admin" } }),
		{ kind: "profileAlias", value: "staging-admin" },
	);
	assert.deepEqual(
		mod.resolveAutotestAuthPath({ auth: { profileId: "prof_123" } }),
		{ kind: "profileId", value: "prof_123" },
	);
	assert.equal(
		mod.resolveAutotestAuthPath({ auth: { cookies: [{ name: "session" }] } }).kind,
		"cookies",
	);
	assert.deepEqual(
		mod.resolveAutotestAuthPath({ auth: { username: "user", password: "pass" } }),
		{ kind: "credentials", value: { username: "user", password: "pass" } },
	);
	assert.equal(mod.resolveAutotestAuthPath({ auth: {} }).kind, "blocked");
});

test("buildAutotestExecutionPlan creates bounded subflows and browser run inputs", async () => {
	const mod = await loadAutotestModule();
	const context = mod.createAutotestContext({
		targetUrl: "https://staging.example.com/checkout",
		prdMarkdown: `## Checkout\n- User can open checkout\n- User can submit valid form\n\n## Confirmation\n- User sees confirmation`,
		focus: "checkout",
		expectedOutcome: "submit succeeds",
		riskArea: "validation",
		auth: { profileAlias: "staging-admin", preferredModel: "morph-computer-use-v1" },
	});
	const plan = mod.buildAutotestExecutionPlan(context);
	assert.equal(plan.preflight.ok, true);
	assert.equal(plan.authPath.kind, "profileAlias");
	assert.equal(plan.subflows.length, 2);
	assert.equal(plan.runs.length, 2);
	assert.equal(plan.runs[0].id, "run-1");
	assert.equal(plan.runs[0].input.url, "https://staging.example.com/checkout");
	assert.equal(plan.runs[0].input.profileAlias, "staging-admin");
	assert.equal(plan.runs[0].input.model, "morph-computer-use-v1");
	assert.match(plan.runs[0].input.task, /Validate only this subflow/);
});

test("mapAutotestToolResult converts morph browser result into report row", async () => {
	const mod = await loadAutotestModule();
	const mapped = mod.mapAutotestToolResult(
		{ subflow: { name: "Checkout", goal: "Submit valid order", criteria: ["Submit valid order"] } },
		{
			isError: false,
			content: [{ text: "Browser URL test passed" }],
			data: {
				success: true,
				recordingUrl: "https://example.test/video.mp4",
				networkUrl: "https://example.test/network.har",
			},
		},
		{ focus: "checkout", riskArea: "validation", codeHints: ["app/checkout/page.tsx"] },
	);
	assert.equal(mapped.name, "Checkout");
	assert.equal(mapped.status, "PASS");
	assert.equal(mapped.prdAlignment, "aligned");
	assert.equal(mapped.artifacts.length, 2);
	assert.match(mapped.nextAction, /verification baseline/);
	assert.deepEqual(mapped.coveredCriteria, ["Submit valid order"]);
	assert.match(mapped.diagnosis, /app\/checkout\/page.tsx/);
	assert.deepEqual(mapped.codeSuspects, ["app/checkout/page.tsx"]);
	assert.equal(mapped.diagnosisSource, "heuristic");
});

test("mapAutotestToolResult prefers code-search-backed diagnosis when available", async () => {
	const mod = await loadAutotestModule();
	const mapped = mod.mapAutotestToolResult(
		{ subflow: { name: "Checkout", goal: "Submit valid order", criteria: ["Submit valid order"] } },
		{
			isError: true,
			content: [{ text: "Browser URL test failed" }],
			data: { success: false },
		},
		{ focus: "checkout", riskArea: "validation" },
		"src/features/checkout/useCheckoutForm.ts\napp/checkout/page.tsx",
	);
	assert.equal(mapped.status, "FAIL");
	assert.equal(mapped.diagnosisSource, "code-search");
	assert.match(mapped.diagnosis, /Code search suggests/);
	assert.deepEqual(mapped.codeSuspects, [
		"src/features/checkout/useCheckoutForm.ts",
		"app/checkout/page.tsx",
	]);
	assert.match(mapped.nextAction, /useCheckoutForm/);
});

test("buildAutotestCodeSearchQuery combines focus risk and subflow", async () => {
	const mod = await loadAutotestModule();
	const query = mod.buildAutotestCodeSearchQuery(
		{ subflow: { name: "Checkout", goal: "Submit valid order" } },
		{ focus: "checkout", riskArea: "validation" },
	);
	assert.match(query, /focus checkout/);
	assert.match(query, /risk validation/);
	assert.match(query, /subflow Checkout/);
	assert.match(query, /goal Submit valid order/);
});

test("buildAutotestMarkdownReport summarizes alignment buckets", async () => {
	const mod = await loadAutotestModule();
	const report = mod.buildAutotestMarkdownReport({
		context: mod.createAutotestContext({
			targetUrl: "https://staging.example.com/checkout",
			prdMarkdown: "## Checkout\n- Submit succeeds",
			focus: "checkout",
			expectedOutcome: "submit succeeds",
			riskArea: "validation",
			auth: { profileAlias: "staging-admin" },
		}),
		preflight: { ok: true, issues: [] },
		authPath: { kind: "profileAlias", value: "staging-admin" },
		results: [
			{
				name: "Checkout",
				goal: "Submit succeeds",
				status: "PASS",
				summary: "ok",
				artifacts: [],
				prdAlignment: "aligned",
				coveredCriteria: ["Submit succeeds"],
				diagnosis: "Likely suspect area: app/checkout/page.tsx",
				codeSuspects: ["app/checkout/page.tsx"],
				nextAction: "Keep app/checkout/page.tsx as the verification baseline.",
			},
			{
				name: "Confirmation",
				goal: "See confirmation",
				status: "FAIL",
				summary: "failed",
				artifacts: [],
				prdAlignment: "violated",
				coveredCriteria: ["See confirmation"],
				diagnosis: "Likely suspect area: app/confirmation/page.tsx",
				codeSuspects: ["app/confirmation/page.tsx"],
				nextAction: "Inspect app/confirmation/page.tsx.",
			},
		],
	});
	assert.match(report, /Aligned: Checkout/);
	assert.match(report, /Violated: Confirmation/);
	assert.match(report, /Covered criteria: Submit succeeds/);
	assert.match(report, /Code suspects: app\/checkout\/page.tsx/);
	assert.match(report, /Diagnosis: Likely suspect area/);
});

test("buildAutotestMarkdownReport reports blocked preflight clearly", async () => {
	const mod = await loadAutotestModule();
	const context = mod.createAutotestContext({
		targetUrl: "",
		prdMarkdown: "",
		focus: "checkout",
		expectedOutcome: "submit succeeds",
	});
	const plan = mod.buildAutotestExecutionPlan(context);
	const report = mod.buildAutotestMarkdownReport({
		context,
		preflight: plan.preflight,
		authPath: plan.authPath,
		results: [],
	});
	assert.match(report, /Overall result: BLOCKED/);
	assert.match(report, /target URL is missing/);
	assert.match(report, /PRD markdown is missing/);
	assert.match(report, /Resolve preflight blockers/);
});
