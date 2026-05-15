#!/usr/bin/env node
import { readFileSync } from "node:fs";

const workflow = readFileSync(".github/workflows/agentic-validation.yml", "utf8");
const mise = readFileSync("mise.toml", "utf8");

const requiredWorkflowSnippets = [
	"mise run typecheck",
	"mise run release",
	"actions/checkout@v4",
	"contents: read",
];
const requiredMiseSnippets = [
	"[tasks.dev]",
	"[tasks.affected]",
	"[tasks.typecheck]",
	"[tasks.release]",
	"[tasks.parity]",
];

const missing = [];
for (const snippet of requiredWorkflowSnippets) {
	if (!workflow.includes(snippet)) missing.push(`workflow:${snippet}`);
}
for (const snippet of requiredMiseSnippets) {
	if (!mise.includes(snippet)) missing.push(`mise:${snippet}`);
}

if (missing.length > 0) {
	console.error(`Parity check failed: ${missing.join(", ")}`);
	process.exit(1);
}

console.log("Local release gate matches GitHub Agentic Workflow command: mise run release");
