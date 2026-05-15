#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const run = (command, args) => {
	const result = spawnSync(command, args, { stdio: "inherit" });
	if (result.error) throw result.error;
	return result.status ?? 1;
};

const changed = spawnSync("git", ["diff", "--name-only", "--diff-filter=ACMR", "HEAD"], {
	encoding: "utf8",
});

if (changed.status !== 0) process.exit(run("node", ["--test", "dist-test/test/**/*.test.js"]));

const files = changed.stdout
	.split("\n")
	.map((item) => item.trim())
	.filter(Boolean);

const testFiles = files.filter((item) => item.startsWith("test/") && item.endsWith(".test.ts"));
if (testFiles.length > 0) {
	const compiledTests = testFiles.map((item) => `dist-test/${item.replace(/\.ts$/, ".js")}`);
	process.exit(run("node", ["--test", ...compiledTests]));
}

const codeFiles = files.filter((item) => item.endsWith(".ts"));
for (const file of codeFiles) {
	if (existsSync(file)) {
		const status = run("npm", ["exec", "--", "tsc", "--noEmit"]);
		if (status !== 0) process.exit(status);
	}
}

process.exit(run("node", ["--test", "dist-test/test/**/*.test.js"]));
