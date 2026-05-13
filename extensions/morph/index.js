import { mkdtemp, mkdir, readFile as readFileFs, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	appendStatsEvent,
	buildStableStatsToken,
	buildStatsDashboardConfig,
	buildStatsEvent,
	cleanupExpiredStats,
	createStatsDashboardServer,
	readStatsEvents,
	summarizeStats,
} from "./stats.js";
import {
	DEFAULT_MORPH_BASE_URL,
	ensureGlobalMorphAgentInstruction,
	EXISTING_CODE_MARKER,
	ensureMorphConfigFile,
	getMorphConfig,
	READONLY_AGENTS,
	saveMorphConfig,
} from "./config.js";
import {
	fetchGitHubRepoSuggestions,
	formatPublicRepoResolutionFailure,
	lookupGitHubRepository,
	resolvePublicRepoLocator,
} from "./github.js";
import {
	appendRuntimeNotes,
	buildMorphSystemRoutingHint,
	buildToolRuntimeNotes,
	compactThresholdToChars,
	estimateCharsFromMessages,
	formatWarpGrepResult,
	formatWarpGrepStep,
	normalizeCodeEditInput,
} from "./utils.js";
import {
	buildAutotestCodeSearchQuery,
	buildAutotestExecutionPlan,
	buildAutotestMarkdownReport,
	buildAutotestJSONReport,
	computeAutotestExitCode,
	createAutotestContext,
	mapAutotestToolResult,
} from "./autotest.js";
import {
	buildRegistryEntryFromRemoteProfile,
	createRemoteMorphProfile,
	deleteRemoteMorphProfile,
	ensureMorphProfileRegistryFile,
	listMorphProfileRegistryEntries,
	listRemoteMorphProfiles,
	listRemoteMorphRepos,
	loadMorphProfileRegistry,
	mergeRemoteProfilesIntoRegistry,
	removeProfileRegistryEntry,
	resolveProfileExecution,
	updateRemoteMorphProfile,
	upsertProfileRegistryEntry,
	saveMorphProfileRegistry,
	fingerprintApiKey,
} from "./profiles.js";

const PLUGIN_VERSION = "0.1.9";
const PRIVATE_HOSTNAME_RE = /(^|\.)localhost$|(^|\.)local$|(^|\.)internal$|(^|\.)home\.arpa$/i;

function createApiKeySelector(config) {
	const apiKeys = config.apiKeys || [];
	let roundRobinIndex = 0;

	return () => {
		if (apiKeys.length === 0) {
			return null;
		}
		if (apiKeys.length === 1) {
			return apiKeys[0];
		}
		if (config.apiKeyStrategy === "random") {
			const index = Math.floor(Math.random() * apiKeys.length);
			return apiKeys[index];
		}
		const selected = apiKeys[roundRobinIndex % apiKeys.length];
		roundRobinIndex += 1;
		return selected;
	};
}

async function tryOpenUrl(url) {
	if (!url) {
		return { ok: false, reason: "missing URL" };
	}

	const platform = process.platform;
	let command = null;
	let args = [];

	if (platform === "darwin") {
		command = "open";
		args = [url];
	} else if (platform === "win32") {
		command = "cmd";
		args = ["/c", "start", "", url];
	} else {
		command = "xdg-open";
		args = [url];
	}

	return new Promise((resolve) => {
		let settled = false;
		try {
			const child = spawn(command, args, {
				stdio: "ignore",
				detached: true,
			});
			child.on("error", (error) => {
				if (settled) return;
				settled = true;
				resolve({ ok: false, reason: error.message });
			});
			child.unref();
			queueMicrotask(() => {
				if (settled) return;
				settled = true;
				resolve({ ok: true });
			});
		} catch (error) {
			resolve({
				ok: false,
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	});
}

async function probeExistingStatsDashboard(statsConfig) {
	const baseUrl = `http://${statsConfig.host}:${statsConfig.port}`;
	const snapshotUrl = `${baseUrl}/snapshot?token=${encodeURIComponent(statsConfig.token)}`;
	try {
		const response = await fetch(snapshotUrl, {
			headers: { Accept: "application/json" },
		});
		if (!response.ok) {
			return null;
		}
		const payload = await response.json();
		if (!payload || typeof payload !== "object" || !payload.summary || !payload.options) {
			return null;
		}
		return {
			server: null,
			url: `${baseUrl}/?token=${encodeURIComponent(statsConfig.token)}`,
			close: async () => {},
			external: true,
		};
	} catch {
		return null;
	}
}

function createRotatingMorphClient(ClientClass, buildOptions, selectApiKey) {
	return new Proxy(
		{},
		{
			get(_target, prop) {
				if (prop === "withSelectedApiKey") {
					return (preferredApiKey = null) => {
						const apiKey = preferredApiKey || selectApiKey();
						if (!apiKey) return null;
						const client = new ClientClass(buildOptions(apiKey));
						return { apiKey, client };
					};
				}
				const apiKey = selectApiKey();
				if (!apiKey) return undefined;
				const client = new ClientClass(buildOptions(apiKey));
				const value = client[prop];
				return typeof value === "function" ? value.bind(client) : value;
			},
		},
	);
}

async function createClients(config) {
	if (!config.apiKeys?.length) {
		return {
			morph: null,
			warpGrep: null,
			compact: null,
			loadError: null,
			selectApiKey: () => null,
		};
	}

	try {
		const testClients = globalThis.__PI_MORPH_TEST_CLIENTS__;
		const { CompactClient, MorphClient, WarpGrepClient } = testClients || await import(
			"@morphllm/morphsdk"
		);
		const selectApiKey = createApiKeySelector(config);

		return {
			morph: createRotatingMorphClient(
				MorphClient,
				(apiKey) => ({
					apiKey,
					timeout: config.timeoutMs,
				}),
				selectApiKey,
			),
			warpGrep: createRotatingMorphClient(
				WarpGrepClient,
				(apiKey) => ({
					morphApiKey: apiKey,
					morphApiUrl: config.baseUrl,
					timeout: config.warpGrepTimeoutMs,
				}),
				selectApiKey,
			),
			compact: createRotatingMorphClient(
				CompactClient,
				(apiKey) => ({
					morphApiKey: apiKey,
					morphApiUrl: config.baseUrl,
					timeout: config.compactTimeoutMs,
				}),
				selectApiKey,
			),
			loadError: null,
			selectApiKey,
		};
	} catch (error) {
		return {
			morph: null,
			warpGrep: null,
			compact: null,
			loadError: error instanceof Error ? error.message : String(error),
			selectApiKey: () => null,
		};
	}
}

function truncatePreview(text, maxLength = 96) {
	const normalized = String(text || "").replace(/\s+/g, " ").trim();
	if (!normalized) return "";
	if (normalized.length <= maxLength) return normalized;
	return `${normalized.slice(0, maxLength - 1).trimEnd()}...`;
}

function renderMorphCall(label, args, theme) {
	const path =
		args?.target_filepath ||
		(args?.owner && args?.repo && args?.prNumber
			? `${args.owner}/${args.repo}#${args.prNumber}`
			: null) ||
		args?.owner_repo ||
		args?.github_url ||
		"...";
	const instructions = truncatePreview(args?.instructions || args?.task);
	const lines = [
		`${theme.fg("toolTitle", theme.bold(`${label} `))}${theme.fg("accent", path)}`,
	];
	if (instructions) {
		lines.push(theme.fg("dim", instructions));
	}
	return new Text(lines.join("\n"), 0, 0);
}

function summarizeResultText(result) {
	return result.content
		?.filter((item) => item.type === "text")
		.map((item) => item.text || "")
		.join("\n")
		.trim();
}

function formatUdiffPreview(udiff, theme, expanded) {
	if (!udiff) return "";

	const lines = udiff.split("\n");
	const maxLines = expanded ? 28 : 10;
	const rendered = [];
	let shown = 0;

	for (const line of lines) {
		if (shown >= maxLines) break;
		if (!expanded && (line.startsWith("--- ") || line.startsWith("+++ "))) {
			continue;
		}

		if (line.startsWith("@@")) {
			rendered.push(theme.fg("warning", line));
			shown += 1;
			continue;
		}
		if (line.startsWith("+") && !line.startsWith("+++")) {
			rendered.push(theme.fg("success", `+ ${line.slice(1)}`));
			shown += 1;
			continue;
		}
		if (line.startsWith("-") && !line.startsWith("---")) {
			rendered.push(theme.fg("error", `- ${line.slice(1)}`));
			shown += 1;
			continue;
		}
		if (line.startsWith("--- ") || line.startsWith("+++ ")) {
			rendered.push(theme.fg("accent", line));
			shown += 1;
			continue;
		}
		rendered.push(
			theme.fg("text", `  ${line.startsWith(" ") ? line.slice(1) : line}`),
		);
		shown += 1;
	}

	if (lines.length > shown) {
		rendered.push(theme.fg("dim", `... ${lines.length - shown} more diff lines`));
	}

	return rendered.join("\n");
}

function formatResultHeadline(result, options) {
	const details = result.details || {};
	if (details.created && details.path) {
		return `created ${details.path}`;
	}
	if (details.path && Number.isFinite(details.linesAdded)) {
		return `${details.path} +${details.linesAdded}/-${details.linesRemoved || 0}`;
	}
	if (details.repository) {
		return `${details.repository}`;
	}
	if (options.isError) {
		return "request failed";
	}
	return "completed";
}

function renderMorphResult(result, options, theme) {
	if (options.isPartial) {
		const partialText = summarizeResultText(result) || "Morph working...";
		return new Text(theme.fg("warning", partialText), 0, 0);
	}

	const details = result.details || {};
	const summary = summarizeResultText(result);
	const headline = formatResultHeadline(result, options);
	const tone = options.isError ? "error" : "success";
	const instruction = truncatePreview(details.instruction || details.instructions);
	const stats =
		Number.isFinite(details.linesAdded) || Number.isFinite(details.linesRemoved)
			? `+${details.linesAdded || 0} -${details.linesRemoved || 0} ~${details.linesModified || 0}${details.dryRun ? " dry run" : " applied"}`
			: details.dryRun
				? "dry run"
				: "";
	const fallbackPreview = summary
		? summary
				.split("\n")
				.slice(0, options.expanded ? 8 : 3)
				.join("\n")
		: "Morph completed";
	const body = [theme.fg(tone, headline)];
	if (instruction) {
		body.push(theme.fg("dim", instruction));
	}
	if (stats) {
		body.push(theme.fg(options.isError ? "muted" : "success", stats));
	}
	if (details.udiff) {
		body.push(formatUdiffPreview(details.udiff, theme, options.expanded));
	} else {
		body.push(theme.fg(options.isError ? "muted" : "text", fallbackPreview));
	}
	return new Text(body.join("\n"), 0, 0);
}

function textResult(text, details = {}) {
	return {
		content: [{ type: "text", text }],
		details,
	};
}

function errorResult(text, details = {}) {
	return {
		content: [{ type: "text", text }],
		details,
		isError: true,
	};
}

async function readFile(fsPath) {
	return await readFileFs(fsPath, "utf8");
}

async function pathExists(fsPath) {
	try {
		await readFileFs(fsPath);
		return true;
	} catch {
		return false;
	}
}

function resolvePath(ctx, targetPath) {
	return path.isAbsolute(targetPath)
		? targetPath
		: path.resolve(ctx.cwd, targetPath);
}

function getAgentName(ctx) {
	return ctx.sessionManager?.getSessionName?.() || "";
}

function isReadonlyAgent(ctx, config) {
	if (config.allowReadonlyAgents) return false;
	return READONLY_AGENTS.includes(getAgentName(ctx));
}

function serializeMessageContent(content) {
	if (Array.isArray(content)) {
		return content
			.map((part) => {
				if (!part || typeof part !== "object") return "";
				if (typeof part.text === "string") return part.text;
				if (typeof part.content === "string") return part.content;
				if (part.type === "tool") {
					const toolName = part.toolName || part.name || "tool";
					const input = part.input ? JSON.stringify(part.input) : "";
					const output =
						typeof part.output === "string"
							? part.output
							: part.output
								? JSON.stringify(part.output)
								: "";
					return `[Tool: ${toolName}] ${input}\nOutput: ${output}`.trim();
				}
				return JSON.stringify(part);
			})
			.filter(Boolean)
			.join("\n");
	}

	if (typeof content === "string") return content;
	if (!content || typeof content !== "object") return "";
	if (typeof content.text === "string") return content.text;
	if (typeof content.content === "string") return content.content;
	return JSON.stringify(content);
}

const DEFAULT_COMPACT_TOKEN_LIMIT = 1_000_000;
const DEFAULT_COMPACT_TOKEN_BUDGET_RATIO = 0.8;
const ESTIMATED_CHARS_PER_TOKEN = 4;
const MIN_COMPACT_CHUNK_MESSAGE_COUNT = 1;

function estimateTokensFromText(text) {
	if (!text) return 0;
	return Math.ceil(String(text).length / ESTIMATED_CHARS_PER_TOKEN);
}

function estimateTokensFromCompactMessage(message) {
	if (!message) return 0;
	return estimateTokensFromText(message.content) + 12;
}

function getCompactTokenBudget(config) {
	const configuredLimit = Number.isFinite(config.compactTokenLimit)
		? config.compactTokenLimit
		: DEFAULT_COMPACT_TOKEN_LIMIT;
	return Math.max(
		1,
		Math.floor(configuredLimit * DEFAULT_COMPACT_TOKEN_BUDGET_RATIO),
	);
}

function splitTextForCompaction(text, tokenBudget) {
	if (!text) return [];
	const maxChars = Math.max(
		ESTIMATED_CHARS_PER_TOKEN,
		tokenBudget * ESTIMATED_CHARS_PER_TOKEN,
	);
	if (text.length <= maxChars) return [text];

	const chunks = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(text.length, start + maxChars);
		if (end < text.length) {
			const preferredBreak = Math.max(
				text.lastIndexOf("\n\n", end),
				text.lastIndexOf("\n", end),
				text.lastIndexOf(" ", end),
			);
			if (preferredBreak > start) {
				end = preferredBreak;
			}
		}
		chunks.push(text.slice(start, end));
		start = end;
	}
	return chunks.filter(Boolean);
}

function buildCompactInputChunks(compactInput, tokenBudget) {
	const chunks = [];
	let current = [];
	let currentTokens = 0;

	for (const message of compactInput) {
		const messageTokens = estimateTokensFromCompactMessage(message);
		if (messageTokens > tokenBudget) {
			for (const part of splitTextForCompaction(message.content, tokenBudget)) {
				const splitMessage = { role: message.role, content: part };
				const splitTokens = estimateTokensFromCompactMessage(splitMessage);
				if (
					current.length > 0 &&
					currentTokens + splitTokens > tokenBudget
				) {
					chunks.push(current);
					current = [];
					currentTokens = 0;
				}
				chunks.push([splitMessage]);
			}
			continue;
		}

		if (
			current.length >= MIN_COMPACT_CHUNK_MESSAGE_COUNT &&
			currentTokens + messageTokens > tokenBudget
		) {
			chunks.push(current);
			current = [];
			currentTokens = 0;
		}

		current.push(message);
		currentTokens += messageTokens;
	}

	if (current.length > 0) {
		chunks.push(current);
	}

	return chunks;
}

function isMorphCompactTooLargeError(error) {
	const message = error instanceof Error ? error.message : String(error || "");
	return /input too large|max\s+1000000|too many tokens|token limit|413/i.test(message);
}

function estimateCompactInputChars(compactInput) {
	return compactInput.reduce(
		(total, message) => total + (message.content?.length || 0),
		0,
	);
}

function getNextEmergencyRatio(currentRatio) {
	// Morph Compact API currently rejects compression_ratio below 0.05.
	if (!Number.isFinite(currentRatio) || currentRatio <= 0) return 0.05;
	return Math.max(0.05, currentRatio / 2);
}

function getAssistantText(message) {
	if (!Array.isArray(message?.content)) return "";
	return message.content
		.filter((part) => part?.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function isAssistantQuestionMessage(message) {
	if (message?.role !== "assistant") return false;
	const text = getAssistantText(message);
	if (!text) return false;
	return /\?\s*$/.test(text) || /\b(please confirm|which option|would you like|how would you like|should i|do you want)\b/i.test(text);
}

function isErroredAgentEnd(event) {
	const messages = Array.isArray(event?.messages) ? event.messages : [];
	return messages.some((message) => {
		if (!message || typeof message !== "object") return false;
		if (message.isError === true) return true;
		if (message.role === "assistant" && message.stopReason === "error") return true;
		return typeof message.errorMessage === "string" && message.errorMessage.trim().length > 0;
	});
}

function resolveAgentEndSoundName(config, event) {
	return isErroredAgentEnd(event)
		? (config.errorSoundName || "error1")
		: (config.successSoundName || config.soundName || "complete1");
}

function resolveBundledSoundPath(config, soundNameOverride) {
	const requestedName = soundNameOverride || config.soundName || "complete1";
	const safeName = String(requestedName).replace(/[^a-zA-Z0-9_-]/g, "");
	const soundName = safeName || "complete1";
	const fileName = soundName.endsWith(".mp3") ? soundName : `${soundName}.mp3`;
	return path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../assets/sounds", fileName);
}

function commandExists(command) {
	const checker = process.platform === "win32" ? "where" : "command";
	const args = process.platform === "win32" ? [command] : ["-v", command];
	const found = spawnSync(checker, args, { stdio: "ignore", shell: process.platform !== "win32" });
	return found.status === 0;
}

function resolveSoundCommand(config, soundNameOverride) {
	if (!config.soundCommand || config.soundCommand === "auto") {
		const soundPath = resolveBundledSoundPath(config, soundNameOverride);
		if (process.platform === "darwin") {
			if (commandExists("afplay")) return { command: "afplay", args: [soundPath] };
			if (commandExists("ffplay")) return { command: "ffplay", args: ["-nodisp", "-autoexit", "-loglevel", "quiet", soundPath] };
			return null;
		}
		if (process.platform === "win32") {
			return {
				command: "powershell.exe",
				args: [
					"-NoProfile",
					"-ExecutionPolicy",
					"Bypass",
					"-Command",
					`Add-Type -AssemblyName presentationCore; $player = New-Object System.Windows.Media.MediaPlayer; $player.Open([Uri]'${soundPath.replace(/'/g, "''")}'); $player.Play(); Start-Sleep -Milliseconds 1800; $player.Close();`,
				],
			};
		}
		if (process.platform === "linux") {
			for (const candidate of ["mpg123", "ffplay", "mpv", "paplay", "aplay"]) {
				if (commandExists(candidate)) {
					if (candidate === "mpg123") return { command: candidate, args: ["-q", soundPath] };
					if (candidate === "ffplay") return { command: candidate, args: ["-nodisp", "-autoexit", "-loglevel", "quiet", soundPath] };
					if (candidate === "mpv") return { command: candidate, args: ["--no-video", "--really-quiet", soundPath] };
					return { command: candidate, args: [soundPath] };
				}
			}
		}
		return null;
	}
	const shell = process.platform === "win32" ? "cmd.exe" : "sh";
	const args = process.platform === "win32" ? ["/d", "/s", "/c", config.soundCommand] : ["-c", config.soundCommand];
	return { command: shell, args };
}

function playMorphSound(config, soundNameOverride) {
	if (!config.soundEnabled) return false;
	const resolved = resolveSoundCommand(config, soundNameOverride);
	if (!resolved) return false;
	const child = spawn(resolved.command, resolved.args, {
		detached: true,
		stdio: "ignore",
	});
	child.unref();
	return true;
}

function isSubagentChildProcess() {
	return process.env.PI_SUBAGENT_CHILD === "1";
}

function safeNotify(ctx, message, level = "info") {
	try {
		if (ctx?.hasUI) ctx.ui?.notify?.(message, level);
	} catch {
		// UI contexts can become stale during parallel subagent lifecycle transitions.
	}
}

function safeSetStatus(ctx, key, value) {
	try {
		if (ctx?.hasUI) ctx.ui?.setStatus?.(key, value);
	} catch {
		// UI contexts can become stale during parallel subagent lifecycle transitions.
	}
}

export async function compactMessagesWithBudget(compactClient, compactInput, config, options = {}) {
	const tokenBudget = getCompactTokenBudget(config);
	const compactQuery = options.query || config.compactQuery;
	const rawCompactRatio = Number.isFinite(options.compressionRatio)
		? options.compressionRatio
		: config.compactRatio;
	const compactRatio = Math.max(0.05, rawCompactRatio);
	let chunks = buildCompactInputChunks(compactInput, tokenBudget);
	if (chunks.length === 0) {
		return { output: "", attempts: 0, chunkCount: 0, chunked: false };
	}

	let attempts = 0;
	let chunked = chunks.length > 1;
	let maxChunkTokens = tokenBudget;

	while (true) {
		try {
			if (chunks.length === 1) {
				attempts += 1;
				const result = await compactClient.compact({
					messages: chunks[0],
					query: compactQuery,
					compressionRatio: compactRatio,
					preserveRecent: 0,
					includeMarkers: config.compactIncludeMarkers,
					includeLineRanges: config.compactIncludeLineRanges,
				});
				return {
					output: result.output,
					attempts,
					chunkCount: 1,
					chunked,
				};
			}

			const summaries = [];
			for (const chunk of chunks) {
				attempts += 1;
				const result = await compactClient.compact({
					messages: chunk,
					query: compactQuery,
					compressionRatio: compactRatio,
					preserveRecent: 0,
					includeMarkers: config.compactIncludeMarkers,
					includeLineRanges: config.compactIncludeLineRanges,
				});
				summaries.push({
					role: "assistant",
					content: result.output,
				});
			}

			if (chunks.every((chunk) => chunk.length === 1)) {
				return {
					output: summaries.map((summary) => summary.content).join("\n\n"),
					attempts,
					chunkCount: chunks.length,
					chunked: true,
				};
			}

			const nextResult = await compactMessagesWithBudget(
				compactClient,
				summaries,
				{
					...config,
					compactTokenLimit: maxChunkTokens,
				},
				options,
			);
			return {
				output: nextResult.output,
				attempts: attempts + nextResult.attempts,
				chunkCount: chunks.length,
				chunked: true,
			};
		} catch (error) {
			if (!isMorphCompactTooLargeError(error)) {
				throw error;
			}
			const nextMaxChunkTokens = Math.max(1, Math.floor(maxChunkTokens / 2));
			if (nextMaxChunkTokens === maxChunkTokens) {
				throw error;
			}
			maxChunkTokens = nextMaxChunkTokens;
			chunks = buildCompactInputChunks(compactInput, maxChunkTokens);
			chunked = true;
		}
	}
}

function buildClientUnavailableError(clients, fallbackHint) {
	if (clients.loadError) {
		return `Morph SDK unavailable: ${clients.loadError}${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
	}
	return `MORPH_API_KEY not configured.${fallbackHint ? ` Fallback: ${fallbackHint}` : ""}`;
}

function hasRipgrepAvailable() {
	const result = spawnSync("rg", ["--version"], {
		stdio: "ignore",
		shell: false,
	});
	return result.status === 0;
}

function isPreviewDeployment(deployment) {
	if (!deployment || deployment.state !== "success" || !deployment.url) {
		return false;
	}
	const environment = String(deployment.environment || "").toLowerCase();
	return ["preview", "staging", "deploy-preview", "development"].includes(
		environment,
	);
}

function selectPreviewDeployment(deployments, preferredEnvironment) {
	if (!Array.isArray(deployments) || deployments.length === 0) return null;
	const normalizedPreferred = preferredEnvironment?.trim()?.toLowerCase() || null;
	if (normalizedPreferred) {
		const exact = deployments.find(
			(deployment) =>
				String(deployment.environment || "").toLowerCase() === normalizedPreferred &&
				deployment.state === "success" &&
				deployment.url,
		);
		if (exact) return exact;
	}
	return (
		deployments.find(isPreviewDeployment) ||
		deployments.find((deployment) => deployment.state === "success" && deployment.url) ||
		null
	);
}

function formatRecordingLinks(recording, webp) {
	if (!recording) return [];
	const lines = [];
	if (recording.videoUrl) lines.push(`Video: ${recording.videoUrl}`);
	if (recording.networkUrl) lines.push(`Network: ${recording.networkUrl}`);
	if (recording.consoleUrl) lines.push(`Console: ${recording.consoleUrl}`);
	if (webp?.webpUrl) lines.push(`WebP: ${webp.webpUrl}`);
	return lines;
}

function buildRecordingSummaryLines(recording, webp) {
	const links = formatRecordingLinks(recording, webp);
	return {
		primaryVideoLine: recording?.videoUrl ? `Video URL: ${recording.videoUrl}` : null,
		recordingLinks: links,
	};
}

function buildGlanceCommentBody({ previewUrl, summary, webpUrl, recordingId }) {
	const parts = [
		"## Morph Preview Test",
		previewUrl ? `**Preview URL:** ${previewUrl}` : null,
		"",
		"### Result",
		summary || "Test completed.",
		webpUrl ? `\n### Recording\n![Recording](${webpUrl})` : null,
		recordingId
			? `\n[View full session ->](https://morphllm.com/dashboard/browser-sessions/${recordingId})`
			: null,
		"\n---\n<sub>Automated testing by [Morph](https://morphllm.com)</sub>",
	].filter(Boolean);
	return parts.join("\n");
}

function buildCheckRunText({ pr, previewUrl, summary, recordingLinks, commentPosted }) {
	return [
		`PR: #${pr.number} - ${pr.title}`,
		previewUrl ? `Preview URL: ${previewUrl}` : null,
		summary ? `\nResult\n${summary}` : null,
		recordingLinks.length ? `\nArtifacts\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
		commentPosted ? "\nPR comment: posted" : null,
	].filter(Boolean).join("\n");
}

function isLocalOrPrivateTarget(rawUrl) {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		return { invalid: true, reason: "missing URL" };
	}

	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { invalid: true, reason: "invalid URL" };
	}

	const hostname = parsed.hostname.trim().toLowerCase();
	if (!hostname) {
		return { invalid: true, reason: "invalid hostname" };
	}
	if (PRIVATE_HOSTNAME_RE.test(hostname)) {
		return { blocked: true, reason: `hostname ${hostname} is local-only` };
	}
	if (hostname === "0.0.0.0") {
		return { blocked: true, reason: "0.0.0.0 is not reachable from Morph remote browsers" };
	}
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
		const parts = hostname.split(".").map((part) => Number(part));
		if (parts.some((part) => part < 0 || part > 255)) {
			return { invalid: true, reason: `invalid IPv4 address ${hostname}` };
		}
		const [a, b] = parts;
		if (
			a === 10 ||
			(a === 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168)
		) {
			return { blocked: true, reason: `private IPv4 address ${hostname} is not reachable from Morph remote browsers` };
		}
	}
	if (hostname.includes(":")) {
		const normalized = hostname.replace(/^\[|\]$/g, "");
		if (normalized === "::1") {
			return { blocked: true, reason: "IPv6 loopback ::1 is not reachable from Morph remote browsers" };
		}
		if (/^(?:fc|fd)/i.test(normalized) || /^(?:fe80:)/i.test(normalized)) {
			return { blocked: true, reason: `private IPv6 address ${normalized} is not reachable from Morph remote browsers` };
		}
	}

	return { blocked: false, invalid: false, parsed };
}

async function waitForMorphTaskCompletion(taskHandle, timeout, pollInterval) {
	if (!taskHandle || typeof taskHandle !== "object") {
		return taskHandle;
	}
	if (typeof taskHandle.complete === "function") {
		return await taskHandle.complete({ timeout, pollInterval });
	}
	if (typeof taskHandle.waitForCompletion === "function") {
		return await taskHandle.waitForCompletion({ timeout, pollInterval });
	}
	return taskHandle;
}

function buildUrlExternalId(rawUrl) {
	const normalized = String(rawUrl || "").trim();
	const encoded = Buffer.from(normalized).toString("base64url");
	let hash = 0;
	for (let index = 0; index < normalized.length; index += 1) {
		hash = (hash * 31 + normalized.charCodeAt(index)) >>> 0;
	}
	const hashSuffix = hash.toString(36).padStart(7, "0");
	return `URL-${encoded.slice(0, 48)}-${hashSuffix}`;
}

function summarizeMorphTask(taskResult, recording) {
	const success = Boolean((taskResult?.success ?? !taskResult?.error) && !recording?.error);
	const summary = success
		? recording?.result || taskResult?.result || "Test completed."
		: recording?.error || taskResult?.error || recording?.result || taskResult?.result || "Test completed.";
	return { summary, success };
}

function buildMorphBrowserUrlTool(config, clients) {
	return {
		name: "morph_browser_test_url",
		label: "Morph Browser URL Test",
		description: appendRuntimeNotes(
			"Generic browser verification using Morph managed browser automation. Opens a URL, follows the provided task, and returns a summary plus recording artifacts when available.",
			buildToolRuntimeNotes("morph_browser_test_url", config),
		),
		promptSnippet: "Generic Morph browser verification for a direct URL.",
		promptGuidelines: [
			"Use morph_browser_test_url when you need Morph browser automation for a normal URL instead of a GitHub pull request preview.",
			"Provide url and a concrete task such as navigation, click path, or feature checks.",
			"Set recordVideo to true when you want recording artifacts; it defaults to true.",
			"Use profileId or profileAlias for recurring protected runs when a registry-backed Morph browser profile already exists.",
			"Use auth when the target needs login. Prefer cookies for stable repeated runs, then username/password when cookies are unavailable.",
			"Use model when you need to pin Morph browser execution to a specific supported browser model.",
			"If Morph credentials are unavailable, surface that clearly and fall back to manual browser tools.",
		],
		parameters: Type.Object({
			url: Type.String({ description: "The URL to open in the Morph browser session" }),
			task: Type.String({ description: "Human instructions describing what to test in the page" }),
			profileId: Type.Optional(
				Type.String({
					description: "Optional Morph browser profile ID. Requires a local registry entry with sticky API key affinity.",
				}),
			),
			profileAlias: Type.Optional(
				Type.String({
					description: "Optional local profile alias mapped to a Morph browser profile ID and API key fingerprint.",
				}),
			),
			auth: Type.Optional(
				Type.Any({
					description: "Optional Morph browser auth payload. Supports username/password, cookies, or per-domain auth objects as documented by Morph Browser.",
				}),
			),
			model: Type.Optional(
				Type.String({
					description: "Optional Morph browser model, such as morph-computer-use-v1, morph-computer-use-v0, or gemini-3-flash-preview.",
				}),
			),
			recordVideo: Type.Optional(
				Type.Boolean({
					description: "Whether to record the browser session video. Defaults to true.",
				}),
			),
			maxSteps: Type.Optional(
				Type.Number({
					description: "Maximum browser actions to take during the run.",
				}),
			),
			pollIntervalMs: Type.Optional(
				Type.Number({
					description: "Polling interval in milliseconds while waiting for the recording.",
				}),
			),
		}),
		renderCall(args, theme) {
			return renderMorphCall("morph_browser_test_url", args, theme);
		},
		renderResult(result, options, theme) {
			return renderMorphResult(result, options, theme);
		},
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			if (!config.apiKey || !clients.morph) {
				return errorResult(
					buildClientUnavailableError(
						clients,
						"use manual preview URLs with browser tools until Morph credentials are configured.",
					),
				);
			}

			const targetCheck = isLocalOrPrivateTarget(params.url);
			if (targetCheck.invalid) {
				return errorResult(
					`Morph browser automation needs a valid public URL. Received ${JSON.stringify(params.url)} (${targetCheck.reason}).`,
					{ url: params.url, task: params.task },
				);
			}
			if (targetCheck.blocked) {
				return errorResult(
					`Morph browser automation cannot access ${params.url}: ${targetCheck.reason}. Use a tunnel or preview deployment with a public URL instead.`,
					{ url: params.url, task: params.task, provider: "morph" },
				);
			}

			const profileResolution = resolveProfileExecution(config, params);
			if (!profileResolution.ok) {
				return errorResult(
					`Morph browser profile resolution failed: ${profileResolution.reason}`,
					{
						url: params.url,
						task: params.task,
						profileId: params.profileId || null,
						profileAlias: params.profileAlias || null,
					},
				);
			}

			const selectedMorph = clients.morph.withSelectedApiKey?.(profileResolution.selectedApiKey || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const recordVideo = params.recordVideo !== false;
			const pollInterval = params.pollIntervalMs || 2000;
			const externalId = buildUrlExternalId(params.url);

			let taskHandle;
			let taskResult;
			let recording = null;
			let webp = null;
			try {
				taskHandle = await morphClient.browser.createTask({
					url: params.url,
					task: params.task,
					profileId: profileResolution.profile?.profileId || params.profileId,
					auth: params.auth,
					model: params.model || profileResolution.profile?.preferredModel || undefined,
					recordVideo,
					maxSteps: params.maxSteps,
					externalId,
				});
				taskResult = await waitForMorphTaskCompletion(
					taskHandle,
					config.browserTimeoutMs,
					pollInterval,
				);
				const recordingId = taskResult?.recordingId || taskHandle?.recordingId;
				if (recordingId && recordVideo) {
					recording = await morphClient.browser.waitForRecording(recordingId, {
						timeout: config.browserRecordingTimeoutMs,
						pollInterval,
					});
					try {
						webp = await recording.getWebp({ maxSizeMb: 5 });
					} catch {
						webp = null;
					}
				}
			} catch (error) {
				return errorResult(`Morph browser automation failed: ${error.message}`, {
					url: params.url,
					task: params.task,
					model: params.model || profileResolution.profile?.preferredModel || null,
					hasAuth: Boolean(params.auth),
					profileId: profileResolution.profile?.profileId || params.profileId || null,
					profileAlias: params.profileAlias || profileResolution.profile?.alias || null,
				});
			}

			const { summary, success } = summarizeMorphTask(taskResult, recording);
			const { primaryVideoLine, recordingLinks } = buildRecordingSummaryLines(recording, webp);
			const recordingId = taskResult?.recordingId || taskHandle?.recordingId || null;

			return textResult(
				[
					`Browser URL test ${success ? "passed" : "failed"} for ${params.url}`,
					primaryVideoLine,
					recordingId ? `Recording ID: ${recordingId}` : null,
					recordingLinks.length ? `Artifacts:\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
					"",
					summary,
				].filter(Boolean).join("\n"),
				{
					url: params.url,
					task: params.task,
					model: params.model || profileResolution.profile?.preferredModel || null,
					hasAuth: Boolean(params.auth),
					profileId: profileResolution.profile?.profileId || params.profileId || null,
					profileAlias: params.profileAlias || profileResolution.profile?.alias || null,
					apiKeyFingerprint: profileResolution.apiKeyFingerprint || null,
					recordingId,
					recordingUrl: recording?.videoUrl || null,
					networkUrl: recording?.networkUrl || null,
					consoleUrl: recording?.consoleUrl || null,
					webpUrl: webp?.webpUrl || null,
					success,
					provider: "morph",
					baseUrl: config.baseUrl,
					apiKey: selectedMorph?.apiKey || null,
				},
			);
		},
	};
}

function buildMorphGlancePrTool(config, clients) {
	return {
		name: "morph_preview_test_pr",
		label: "Morph Preview PR Test",
		description: appendRuntimeNotes(
			"PR-native browser verification using Morph GitHub SDK plus managed browser automation. Fetches PR context, finds a preview deployment, runs the test, and updates a GitHub check run by default.",
			buildToolRuntimeNotes("morph_preview_test_pr", config),
		),
		promptSnippet: "PR-aware browser verification with GitHub context and preview deployments.",
		promptGuidelines: [
			"Use morph_preview_test_pr when you need to validate a GitHub pull request preview using Morph GitHub context plus browser automation.",
			"Provide owner, repo, and prNumber; the tool fetches the PR diff and tries to find a successful preview deployment automatically.",
			"By default the tool creates and updates a GitHub check run. Enable postComment when you also want a PR comment with the result.",
			"If the repository is not connected to the Morph GitHub App or has no usable preview deployment, surface that clearly and fall back to manual URL-based testing.",
		],
		parameters: Type.Object({
			owner: Type.String({ description: "Repository owner" }),
			repo: Type.String({ description: "Repository name" }),
			prNumber: Type.Number({ description: "Pull request number" }),
			installationId: Type.Optional(
				Type.String({ description: "Optional Morph GitHub installation ID" }),
			),
			task: Type.Optional(
				Type.String({
					description: "Optional human instructions or focus areas for the browser run",
				}),
			),
			preferredEnvironment: Type.Optional(
				Type.String({
					description: "Optional deployment environment to prefer, such as preview or staging",
				}),
			),
			updateCheckRun: Type.Optional(
				Type.Boolean({
					description: "Whether to create and update a GitHub check run. Defaults to true.",
				}),
			),
			postComment: Type.Optional(
				Type.Boolean({
					description: "Whether to post a PR comment with the result. Defaults to false.",
				}),
			),
			recordVideo: Type.Optional(
				Type.Boolean({
					description: "Whether to record the browser session video. Defaults to true.",
				}),
			),
			maxSteps: Type.Optional(
				Type.Number({
					description: "Maximum browser actions to take during the run.",
				}),
			),
			pollIntervalMs: Type.Optional(
				Type.Number({
					description: "Polling interval in milliseconds while waiting for the recording.",
				}),
			),
		}),
		renderCall(args, theme) {
			return renderMorphCall("morph_preview_test_pr", args, theme);
		},
		renderResult(result, options, theme) {
			return renderMorphResult(result, options, theme);
		},
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			if (!config.previewPrEnabled) {
				return errorResult(
					"morph_preview_test_pr is disabled in morph config. Enable previewPrEnabled to use PR-native browser verification.",
				);
			}
			if (!config.apiKey || !clients.morph) {
				return errorResult(
					buildClientUnavailableError(
						clients,
						"use manual preview URLs with browser tools until Morph credentials are configured.",
					),
				);
			}

			const selectedMorph = clients.morph.withSelectedApiKey?.();
			const morphClient = selectedMorph?.client || clients.morph;
			const installationId = params.installationId;
			const postComment = Boolean(params.postComment);
			const updateCheckRun = params.updateCheckRun !== false;
			const recordVideo = params.recordVideo !== false;
			const taskText = params.task || "Test the changes in this PR";

			let pr;
			try {
				pr = await morphClient.github.pullRequests.get({
					owner: params.owner,
					repo: params.repo,
					number: params.prNumber,
					installationId,
				});
			} catch (error) {
				return errorResult(
					`Morph GitHub PR lookup failed: ${error.message}. Confirm the Morph GitHub App is installed for ${params.owner}/${params.repo} and that the PR exists.`,
					{ owner: params.owner, repo: params.repo, prNumber: params.prNumber },
				);
			}

			let deployments;
			try {
				deployments = await morphClient.github.deployments.list({
					owner: params.owner,
					repo: params.repo,
					sha: pr.headSha,
					installationId,
				});
			} catch (error) {
				return errorResult(
					`Morph GitHub deployment lookup failed: ${error.message}. Confirm preview deployments are available for PR #${params.prNumber}.`,
					{ owner: params.owner, repo: params.repo, prNumber: params.prNumber, headSha: pr.headSha },
				);
			}

			const preview = selectPreviewDeployment(
				deployments,
				params.preferredEnvironment,
			);
			if (!preview?.url) {
				return errorResult(
					`No successful preview deployment found for ${params.owner}/${params.repo}#${params.prNumber}. Next step: confirm your PR deployment finished successfully, or provide a manual preview URL outside this tool.`,
					{
						owner: params.owner,
						repo: params.repo,
						prNumber: params.prNumber,
						headSha: pr.headSha,
						deployments,
					},
				);
			}

			let checkRun = null;
			if (updateCheckRun) {
				try {
					checkRun = await morphClient.github.checkRuns.create({
						owner: params.owner,
						repo: params.repo,
						sha: pr.headSha,
						name: "Morph Preview Test",
						status: "in_progress",
						title: "Testing preview deployment...",
						summary: `Running Morph browser automation against ${preview.url}`,
						installationId,
					});
				} catch (error) {
					return errorResult(
						`Morph GitHub check run creation failed: ${error.message}. Confirm the Morph GitHub App has permission to manage check runs for ${params.owner}/${params.repo}.`,
						{ owner: params.owner, repo: params.repo, prNumber: params.prNumber, headSha: pr.headSha },
					);
				}
			}

			let taskHandle;
			let taskResult;
			let recording = null;
			let webp = null;
			let comment = null;
			const pollInterval = params.pollIntervalMs || 2000;
			try {
				taskHandle = await morphClient.browser.createTask({
					url: preview.url,
					diff: pr.diff,
					task: taskText,
					recordVideo,
					maxSteps: params.maxSteps,
					repoFullName: `${params.owner}/${params.repo}`,
					externalId: `PR-${params.owner}-${params.repo}-${params.prNumber}-${String(pr.headSha || "unknown").slice(0, 12)}`,
				});
				taskResult = await waitForMorphTaskCompletion(
					taskHandle,
					config.previewBrowserTimeoutMs,
					pollInterval,
				);
				const recordingId = taskResult?.recordingId || taskHandle?.recordingId;
				if (recordingId && recordVideo) {
					recording = await morphClient.browser.waitForRecording(recordingId, {
						timeout: config.previewBrowserTimeoutMs,
						pollInterval,
					});
					try {
						webp = await recording.getWebp({ maxSizeMb: 5 });
					} catch {
						webp = null;
					}
				}
			} catch (error) {
				if (checkRun) {
					await morphClient.github.checkRuns.update({
						owner: params.owner,
						repo: params.repo,
						checkRunId: checkRun.id,
						status: "completed",
						conclusion: "failure",
						title: "Preview test failed to run",
						summary: error.message,
						installationId,
					}).catch(() => {});
				}
				return errorResult(
					`Morph browser automation failed: ${error.message}`,
					{
						owner: params.owner,
						repo: params.repo,
						prNumber: params.prNumber,
						previewUrl: preview.url,
						checkRunId: checkRun?.id || null,
					},
				);
			}

			const { summary, success } = summarizeMorphTask(taskResult, recording);
			const { primaryVideoLine, recordingLinks } = buildRecordingSummaryLines(recording, webp);
			const recordingId = taskResult?.recordingId || taskHandle?.recordingId || null;

			if (checkRun) {
				await morphClient.github.checkRuns.update({
					owner: params.owner,
					repo: params.repo,
					checkRunId: checkRun.id,
					status: "completed",
					conclusion: success ? "success" : "failure",
					title: success ? "Preview test passed" : "Preview test failed",
					summary,
					text: buildCheckRunText({
						pr,
						previewUrl: preview.url,
						summary,
						recordingLinks,
						commentPosted: false,
					}),
					installationId,
				}).catch(() => {});
			}

			if (postComment) {
				try {
					comment = await morphClient.github.comments.create({
						owner: params.owner,
						repo: params.repo,
						pr: params.prNumber,
						body: buildGlanceCommentBody({
							previewUrl: preview.url,
							summary,
							webpUrl: webp?.webpUrl,
							recordingId,
						}),
						installationId,
					});
					if (checkRun) {
						await morphClient.github.checkRuns.update({
							owner: params.owner,
							repo: params.repo,
							checkRunId: checkRun.id,
							status: "completed",
							conclusion: success ? "success" : "failure",
							title: success ? "Preview test passed" : "Preview test failed",
							summary,
							text: buildCheckRunText({
								pr,
								previewUrl: preview.url,
								summary,
								recordingLinks,
								commentPosted: true,
							}),
							installationId,
						}).catch(() => {});
					}
				} catch (error) {
					return errorResult(
						`Morph browser test completed, but posting the PR comment failed: ${error.message}`,
						{
							owner: params.owner,
							repo: params.repo,
							prNumber: params.prNumber,
							previewUrl: preview.url,
							success,
							checkRunId: checkRun?.id || null,
							recordingId,
						},
					);
				}
			}

			return textResult(
				[
					`PR preview test ${success ? "passed" : "failed"} for ${params.owner}/${params.repo}#${params.prNumber}`,
					`Preview URL: ${preview.url}`,
					primaryVideoLine,
					`Check run: ${checkRun ? `updated (#${checkRun.id})` : "disabled"}`,
					`PR comment: ${comment ? `posted (#${comment.id})` : postComment ? "failed or unavailable" : "not requested"}`,
					recordingId ? `Recording ID: ${recordingId}` : null,
					recordingLinks.length ? `Artifacts:\n${recordingLinks.map((line) => `- ${line}`).join("\n")}` : null,
					"",
					summary,
				].filter(Boolean).join("\n"),
				{
					owner: params.owner,
					repo: params.repo,
					prNumber: params.prNumber,
					previewUrl: preview.url,
					headSha: pr.headSha,
					checkRunId: checkRun?.id || null,
					commentId: comment?.id || null,
					recordingId,
					recordingUrl: recording?.videoUrl || null,
					networkUrl: recording?.networkUrl || null,
					consoleUrl: recording?.consoleUrl || null,
					webpUrl: webp?.webpUrl || null,
					success,
					provider: "morph",
					baseUrl: config.baseUrl,
					apiKey: selectedMorph?.apiKey || null,
				},
			);
		},
	};
}

function buildMorphFastApplyTool(config, clients) {
	const description = appendRuntimeNotes(
		`Edit existing files using partial code snippets with "${EXISTING_CODE_MARKER}" markers. Morph merges your changes into the full file and supports dry-run previews.`,
		buildToolRuntimeNotes("morph_fastapply", config),
	);

	return {
		name: "morph_fastapply",
		label: "Morph FastApply",
		description,
		promptSnippet:
			"Fast apply for large or scattered edits using lazy existing-code markers.",
		promptGuidelines: [
			"Read the target file before choosing between native edit and morph_fastapply.",
			"Use morph_fastapply for large files, multiple scattered edits, or whitespace-sensitive merges after preparing marker-wrapped anchor snippets.",
			"Use morph_fastapply with // ... existing code ... markers around unchanged regions.",
			"Use dry_run when you want a preview of the merge and diff before writing the file.",
			"If morph_fastapply lacks anchor context, fails, or is unavailable, fall back to native edit for exact replacements or write for new files.",
		],
		parameters: Type.Object({
			target_filepath: Type.String({
				description: "Path of the existing file to modify",
			}),
			instructions: Type.String({
				description:
					"Brief first-person description of what is changing. Used to disambiguate uncertainty in the edit.",
			}),
			code_edit: Type.String({
				description:
					'Code changes wrapped with "// ... existing code ..." markers for unchanged sections',
			}),
			dry_run: Type.Optional(
				Type.Boolean({
					description: "Preview the Morph merge without writing the file.",
				}),
			),
		}),
		renderCall(args, theme) {
			return renderMorphCall("morph_fastapply", args, theme);
		},
		renderResult(result, options, theme) {
			return renderMorphResult(result, options, theme);
		},
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (isReadonlyAgent(ctx, config)) {
				return errorResult(
					"morph_fastapply is blocked in readonly agents. Fallback: read the target file and use native edit for exact replacements, or use native write for new files.",
				);
			}

			if (!config.apiKey || !clients.morph) {
				return errorResult(
					buildClientUnavailableError(
						clients,
						"use native edit for exact replacements or write for new files.",
					),
				);
			}

			const normalizedCodeEdit = normalizeCodeEditInput(params.code_edit);
			const absolutePath = resolvePath(ctx, params.target_filepath);
			const dryRun = Boolean(params.dry_run);

			return withFileMutationQueue(absolutePath, async () => {
				let originalCode = "";
				let exists = true;

				try {
					originalCode = await readFile(absolutePath);
				} catch {
					exists = false;
				}

				if (!exists) {
					return errorResult(
						`File not found: ${params.target_filepath}. Use native write for new files.`,
					);
				}

				const originalLineCount = originalCode.length === 0 ? 0 : originalCode.split("\n").length;
				if (
					originalLineCount > 10 &&
					!normalizedCodeEdit.includes(EXISTING_CODE_MARKER)
				) {
					const smallFileHint =
						originalLineCount < 100
							? ` This file is only ${originalLineCount} lines, so native edit is probably the better tool unless the change is scattered or whitespace-sensitive.`
							: "";
					return errorResult(
						`Missing ${EXISTING_CODE_MARKER} markers for existing ${originalLineCount}-line file: ${params.target_filepath}. Next step: read the file, copy 1-3 exact anchor snippets around the intended edits, wrap unchanged regions with ${EXISTING_CODE_MARKER}, then retry morph_fastapply. If the change is small and exact, use native edit instead.${smallFileHint}`,
					);
				}

				const selectedMorph = clients.morph.withSelectedApiKey?.();
				const morphClient = selectedMorph?.client || clients.morph;
				const result = await morphClient.fastApply.applyEdit(
					{
						originalCode,
						codeEdit: normalizedCodeEdit,
						instruction: params.instructions,
						filepath: params.target_filepath,
					},
					{
						morphApiUrl: config.baseUrl,
						generateUdiff: true,
					},
				);

				if (!result.success || !result.mergedCode) {
					return errorResult(
						`Morph API failed: ${result.error || "unknown error"}. Next step: read the file, tighten code_edit to exact marker-wrapped anchor snippets, then retry morph_fastapply. If the change is small and exact, use native edit instead; use native write only for brand new files.`,
					);
				}

				if (
					normalizedCodeEdit.includes(EXISTING_CODE_MARKER) &&
					!originalCode.includes(EXISTING_CODE_MARKER) &&
					result.mergedCode.includes(EXISTING_CODE_MARKER)
				) {
					return errorResult(
						"Morph API produced unsafe output containing placeholder markers. Next step: read the file, reduce code_edit to tighter anchor snippets, and retry; otherwise use native edit for exact replacements.",
					);
				}

				if (!dryRun) {
					await writeFile(absolutePath, result.mergedCode, "utf8");
				}
				return textResult(
					`${dryRun ? "Previewed" : "Applied"} edit to ${params.target_filepath}\n\n+${result.changes.linesAdded} -${result.changes.linesRemoved} ~${result.changes.linesModified} lines${result.udiff ? `\n\n${result.udiff}` : ""}`,
					{
						path: params.target_filepath,
						instruction: params.instructions,
						dryRun,
						linesAdded: result.changes.linesAdded,
						linesRemoved: result.changes.linesRemoved,
						linesModified: result.changes.linesModified,
						udiff: result.udiff,
						originalCode,
						mergedCode: result.mergedCode,
						provider: "morph",
						baseUrl: config.baseUrl,
						apiKey: selectedMorph?.apiKey || null,
					},
				);
			});
		},
	};
}

function buildWarpGrepTool(config, clients) {
	return {
		name: "warpgrep_codebase_search",
		label: "WarpGrep Codebase Search",
		description: appendRuntimeNotes(
			"Fast agentic codebase search for local workspace questions.",
			buildToolRuntimeNotes("warpgrep_codebase_search", config),
		),
		promptSnippet: "Exploratory local codebase search using Morph WarpGrep.",
		promptGuidelines: [
			"Use warpgrep_codebase_search for exploratory questions about how the current codebase works.",
			"If warpgrep_codebase_search fails or is unavailable, fall back to bash with rg and then read matching files.",
		],
		parameters: Type.Object({
			search_term: Type.String({
				description:
					"Natural language search query describing what to find in the codebase",
			}),
		}),
		renderCall(args, theme) {
			return renderMorphCall("warpgrep_codebase_search", args, theme);
		},
		renderResult(result, options, theme) {
			return renderMorphResult(result, options, theme);
		},
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!config.apiKey || !clients.warpGrep) {
				return errorResult(
					buildClientUnavailableError(
						clients,
						"use bash with rg and then read matching files.",
					),
				);
			}
			if (!hasRipgrepAvailable()) {
				return errorResult(
					"WarpGrep local search requires ripgrep (`rg`) to be installed and available on PATH. Fallback: use bash with rg and then read matching files.",
				);
			}

			try {
				const selectedWarpGrep = clients.warpGrep.withSelectedApiKey?.();
				const warpGrepClient = selectedWarpGrep?.client || clients.warpGrep;
				const generator = warpGrepClient.execute({
					searchTerm: params.search_term,
					repoRoot: ctx.cwd,
					streamSteps: true,
				});

				let result;
				for (;;) {
					const next = await generator.next();
					if (next.done) {
						result = next.value;
						break;
					}
					_onUpdate?.(
						textResult(formatWarpGrepStep(next.value), {
							provider: "morph",
							baseUrl: config.baseUrl,
							searchTerm: params.search_term,
							apiKey: selectedWarpGrep?.apiKey || null,
							streaming: true,
						}),
					);
				}

				return textResult(formatWarpGrepResult(result), {
					provider: "morph",
					baseUrl: config.baseUrl,
					searchTerm: params.search_term,
					apiKey: selectedWarpGrep?.apiKey || null,
				});
			} catch (error) {
				return errorResult(
					`WarpGrep search failed: ${error.message}. Fallback: use bash with rg and then read matching files.`,
				);
			}
		},
	};
}

function buildWarpGrepGithubTool(config, clients) {
	return {
		name: "warpgrep_github_search",
		label: "WarpGrep GitHub Search",
		description: appendRuntimeNotes(
			"Grounded code context search for public GitHub repositories without cloning them locally.",
			buildToolRuntimeNotes("warpgrep_github_search", config),
		),
		promptSnippet: "Public GitHub source search using Morph WarpGrep.",
		promptGuidelines: [
			"Use warpgrep_github_search for public GitHub source questions about external libraries or SDKs.",
			"If warpgrep_github_search fails or is unavailable, fall back to GitHub search/file tools or web search.",
		],
		parameters: Type.Object({
			search_term: Type.String({
				description:
					"Natural language query to run against the public repository",
			}),
			owner_repo: Type.Optional(
				Type.String({
					description: 'GitHub repository in "owner/repo" format',
				}),
			),
			github_url: Type.Optional(
				Type.String({ description: "Full GitHub repository URL" }),
			),
			branch: Type.Optional(
				Type.String({ description: "Optional branch name" }),
			),
		}),
		renderCall(args, theme) {
			return renderMorphCall("warpgrep_github_search", args, theme);
		},
		renderResult(result, options, theme) {
			return renderMorphResult(result, options, theme);
		},
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			if (!config.apiKey || !clients.warpGrep) {
				return errorResult(
					buildClientUnavailableError(
						clients,
						"use GitHub search/file tools or web search.",
					),
				);
			}

			const locator = resolvePublicRepoLocator(params);
			if (locator.error) return errorResult(locator.error);

			const repoLookup = await lookupGitHubRepository(locator.repo);
			if (repoLookup.status === "not_found") {
				const suggestions = await fetchGitHubRepoSuggestions(
					locator.repo,
					params.search_term,
				).catch(() => []);
				return errorResult(
					formatPublicRepoResolutionFailure(
						locator.repo,
						repoLookup.detail,
						suggestions,
					),
				);
			}

			try {
				const selectedWarpGrep = clients.warpGrep.withSelectedApiKey?.();
				const warpGrepClient = selectedWarpGrep?.client || clients.warpGrep;
				const stream = warpGrepClient.searchGitHub({
					searchTerm: params.search_term,
					github: locator.repo,
					branch: params.branch,
					streamSteps: true,
				});
				let result;
				for (;;) {
					const next = await stream.next();
					if (next.done) {
						result = next.value;
						break;
					}
					_onUpdate?.(
						textResult(formatWarpGrepStep(next.value), {
							provider: "morph",
							baseUrl: config.baseUrl,
							repository: locator.repo,
							searchTerm: params.search_term,
							apiKey: selectedWarpGrep?.apiKey || null,
							streaming: true,
						}),
					);
				}

				if (!result.success) {
					const suggestions = await fetchGitHubRepoSuggestions(
						locator.repo,
						params.search_term,
					).catch(() => []);
					return errorResult(
						formatPublicRepoResolutionFailure(
							locator.repo,
							result.error,
							suggestions,
						),
					);
				}

				return textResult(
					`Repository: ${locator.repo}\n\n${formatWarpGrepResult(result)}`,
					{
						provider: "morph",
						baseUrl: config.baseUrl,
						repository: locator.repo,
						searchTerm: params.search_term,
						apiKey: selectedWarpGrep?.apiKey || null,
					},
				);
			} catch (error) {
				const suggestions = await fetchGitHubRepoSuggestions(
					locator.repo,
					params.search_term,
				).catch(() => []);
				return errorResult(
					`${formatPublicRepoResolutionFailure(
						locator.repo,
						error.message,
						suggestions,
					)}\n\nFallback: use GitHub search/file tools or web search.`,
				);
			}
		},
	};
}

export function trimMessagesForCompaction(messages, preserveRecent) {
	if (preserveRecent <= 0) {
		return {
			older: [...messages],
			recent: [],
		};
	}
	if (messages.length <= preserveRecent) return null;
	return {
		older: messages.slice(0, -preserveRecent),
		recent: messages.slice(-preserveRecent),
	};
}

function getMessagesFromBranchEntries(branchEntries) {
	return branchEntries
		.filter((entry) => entry.type === "message")
		.map((entry) => entry.message);
}

function getMessagesFromSessionBranch(ctx) {
	const branch = ctx?.sessionManager?.getBranch?.();
	if (!Array.isArray(branch)) return [];
	return getMessagesFromBranchEntries(branch);
}

function readAutoCompactSnapshot({
	config,
	clients,
	ctx,
	modelContextTokens,
	branchEntries,
}) {
	const entriesSource = Array.isArray(branchEntries)
		? "event.branchEntries"
		: "ctx.sessionManager.getBranch";
	const entries = Array.isArray(branchEntries)
		? branchEntries
		: ctx?.sessionManager?.getBranch?.();
	const normalizedEntries = Array.isArray(entries) ? entries : [];
	const messages = getMessagesFromBranchEntries(normalizedEntries);
	const charThreshold = compactThresholdToChars(config, modelContextTokens);
	const charCount = estimateCharsFromMessages(messages);
	const skipReason = buildMorphCompactionSkipReason(
		config,
		clients,
		messages,
		modelContextTokens,
	);
	return {
		source: Array.isArray(entries) ? entriesSource : "none",
		entryCount: normalizedEntries.length,
		messageCount: messages.length,
		messages,
		charCount,
		charThreshold,
		skipReason,
	};
}

function updateAutoCompactStateSnapshot(state, snapshot, decision, triggerReason = "threshold") {
	state.lastSnapshotSource = snapshot.source;
	state.lastEntryCount = snapshot.entryCount;
	state.lastMessageCount = snapshot.messageCount;
	state.lastMeasuredChars = snapshot.charCount;
	state.lastThresholdChars = snapshot.charThreshold;
	state.lastSkipReason = snapshot.skipReason || "";
	state.lastDecision = decision;
	state.lastTriggerReason = triggerReason;
}

function getSessionKey(ctx) {
	return (
		ctx?.sessionManager?.getSessionFile?.() ||
		ctx?.sessionManager?.getLeafId?.() ||
		ctx?.cwd ||
		"global"
	);
}

function createAutoCompactState() {
	return {
		inFlight: false,
		compactionInProgress: false,
		scheduled: false,
		lastAttemptAt: 0,
		lastCompletionAt: 0,
		lastSkipAt: 0,
		lastMeasuredChars: 0,
		lastThresholdChars: 0,
		lastSnapshotSource: "none",
		lastEntryCount: 0,
		lastMessageCount: 0,
		lastSkipReason: "",
		lastDecision: "initialized",
		lastTriggerReason: "",
		lastError: "",
		lastCompactStats: null,
		armed: true,
	};
}

function finishAutoCompactAttempt(state, outcome = "skip", detail = "") {
	state.inFlight = false;
	state.compactionInProgress = false;
	if (outcome === "complete") {
		state.lastCompletionAt = Date.now();
		state.armed = false;
		state.lastDecision = "completed";
		state.lastError = "";
		return;
	}
	state.lastSkipAt = Date.now();
	state.lastDecision = "skipped";
	state.lastError = detail || state.lastError || "";
}

function queueAutoCompactContinue(pi, ctx, prompt = "continue") {
	if (ctx?.hasPendingMessages?.()) return false;
	try {
		pi.sendUserMessage(prompt, { deliverAs: "followUp", triggerTurn: true });
		return true;
	} catch {
		return false;
	}
}

function buildMorphAutotestLauncherPrompt() {
	return [
		"Start the morph-autotest intake using the morph-autotest skill as the reasoning engine.",
		"Do not run any browser test yet.",
		"Keep the tone short, direct, and operational.",
		"Act like a code-aware QA investigator, not a form wizard.",
		"Collect only the missing preflight information.",
		"Start with the app URL that should be tested.",
		"If the user gives a local or private URL, stop at preflight and ask for a public tunnel or staging URL.",
		"Request PRD or acceptance criteria in markdown as early as possible.",
		"If the user has no PRD, draft a short temporary markdown PRD and ask for approval before continuing.",
		"If the PRD is already available, read it first and infer focus, expected outcome, and risk area before asking follow-up questions.",
		"Ask auth questions only if the flow is gated.",
		"For recurring protected flows, ask whether a profileId or profileAlias already exists before falling back to cookies or username/password.",
		"If the requested scope is too broad, narrow it to the highest-value subflows and say what will not be covered.",
		"When preflight is complete, summarize readiness briefly and propose the subflow-based run plan before execution.",
		"Avoid generic assistant phrases, parameter language, or long checklists in one message.",
	].join(" ");
}

function buildMorphProfileCommandPrompt(mode) {
	const base = [
		"Help the user complete a Morph browser profile workflow with a short interactive intake.",
		"Be concise and operational, not verbose.",
		"Collect only the minimum missing information, then give the exact slash command JSON they should run next if needed.",
		"Prefer alias-based language when possible so the workflow feels human-friendly.",
	];

	if (mode === "create") {
		return [
			...base,
			"Goal: create a remote Morph profile and bind it into the local sticky registry.",
			"Ask for: repoId, profile name, local alias, optional hostPattern, optional preferredModel, optional notes.",
			"Explain that the command will use a deterministic API key and auto-bind the real fingerprint locally.",
		].join(" ");
	}
	if (mode === "update") {
		return [
			...base,
			"Goal: update an existing remote Morph profile without pretending local metadata is already confirmed.",
			"Ask for: profileAlias or profileId first, then only the metadata fields they want changed.",
			"Explain that after the remote update flow is actually completed, they should run morph_profile_register or morph_profiles_sync if they want local sticky metadata to match the final remote state.",
		].join(" ");
	}
	if (mode === "delete") {
		return [
			...base,
			"Goal: delete a remote Morph profile and remove its local sticky metadata.",
			"Ask for: profileAlias or profileId.",
			"Make sure the user understands this removes the remote Morph profile, not just the local binding.",
		].join(" ");
	}
	if (mode === "sync") {
		return [
			...base,
			"Goal: sync remote Morph profiles for a repo into the local sticky registry.",
			"Ask for: repoId first, then optional repoFullName, hostPattern, preferredModel, and notes defaults.",
			"Explain that sync preserves existing local alias and affinity metadata where possible.",
		].join(" ");
	}
	if (mode === "register") {
		return [
			...base,
			"Goal: register local sticky metadata for an existing remote profile.",
			"Ask for: profileId, alias, createdWithApiKeyFingerprint, and optional hostPattern/repo/model metadata.",
		].join(" ");
	}
	if (mode === "remove") {
		return [
			...base,
			"Goal: remove only the local sticky binding while leaving the remote Morph profile untouched.",
			"Ask for: profileAlias or profileId.",
		].join(" ");
	}
	return base.join(" ");
}

function queueProfileCommandIntake(pi, mode) {
	try {
		pi.sendUserMessage(buildMorphProfileCommandPrompt(mode), {
			deliverAs: "followUp",
			triggerTurn: true,
		});
		return true;
	} catch {
		return false;
	}
}

async function runAutoCompactInternal(
	pi,
	ctx,
	state,
	updateFooterStatus = () => {},
	options = {},
) {
	const reason = options.reason || "threshold";
	state.scheduled = false;
	state.inFlight = true;
	state.compactionInProgress = true;
	state.lastAttemptAt = Date.now();
	updateFooterStatus(ctx);
	if (ctx.hasUI && reason === "context-overflow") {
		safeNotify(
			ctx,
			"Morph auto-compact triggered after context length overflow.",
			"warning",
		);
	}
	let settled = false;
	await new Promise((resolve) => {
		const maybePromise = ctx.compact({
			onComplete: () => {
				settled = true;
				finishAutoCompactAttempt(state, "complete");
				updateFooterStatus(ctx);
				queueAutoCompactContinue(pi, ctx, "continue the previous task");
				resolve();
			},
			onError: () => {
				settled = true;
				finishAutoCompactAttempt(state, "skip");
				updateFooterStatus(ctx);
				resolve();
			},
		});
		if (maybePromise && typeof maybePromise.then === "function") {
			maybePromise.finally(() => {
				if (!settled) resolve();
			});
			return;
		}
		queueMicrotask(() => {
			if (!settled) resolve();
		});
	});
	if (!settled) {
		finishAutoCompactAttempt(state, "skip");
		updateFooterStatus(ctx);
	}
}

function scheduleProactiveCompact(
	pi,
	state,
	ctx,
	updateFooterStatus = () => {},
	options = {},
) {
	if (state.scheduled || state.compactionInProgress || state.inFlight) return false;
	state.scheduled = true;
	queueMicrotask(() => {
		runAutoCompactInternal(pi, ctx, state, updateFooterStatus, options).catch(() => {
			state.scheduled = false;
			finishAutoCompactAttempt(state, "skip");
			updateFooterStatus(ctx);
		});
	});
	return true;
}

function getAssistantErrorText(message) {
	if (!message || typeof message !== "object") return "";
	if (typeof message.errorMessage === "string" && message.errorMessage.trim()) {
		return message.errorMessage.trim();
	}
	if (!Array.isArray(message.content)) return "";
	return message.content
		.filter((part) => part?.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function isContextLengthExceededError(message) {
	const text = typeof message === "string" ? message : String(message || "");
	return /context_length_exceeded|maximum context length|requested token count exceeds|input messages or the completion to fit within the limit/i.test(
		text,
	);
}

function shouldForceCompactForAssistantError({
	config,
	clients,
	message,
	state,
	forceMorphCompactRef,
	strictMorphCompactRef,
	now = Date.now(),
}) {
	if (!config.autoCompactEnabled || !config.apiKey || !clients.compact) return false;
	if (message?.role !== "assistant" || message?.stopReason !== "error") return false;
	if (forceMorphCompactRef.value || strictMorphCompactRef.value) return false;
	if (state.scheduled || state.compactionInProgress || state.inFlight) return false;
	if (now - state.lastAttemptAt < 5000) return false;
	if (now - state.lastCompletionAt < 5000) return false;
	if (now - state.lastSkipAt < 5000) return false;
	return isContextLengthExceededError(getAssistantErrorText(message));
}

function shouldRearmAutoCompact(state, charCount, threshold) {
	if (state.armed) return true;
	const rearmThreshold = Math.max(0, Math.floor(threshold * 0.75));
	if (charCount <= rearmThreshold) {
		state.armed = true;
		return true;
	}
	return false;
}

function shouldTriggerProactiveCompact({
	config,
	clients,
	ctx,
	modelContextTokens,
	state,
	forceMorphCompactRef,
	strictMorphCompactRef,
	now = Date.now(),
}) {
	if (!config.autoCompactEnabled || !config.apiKey || !clients.compact) return false;
	if (forceMorphCompactRef.value || strictMorphCompactRef.value) return false;
	if (state.scheduled || state.compactionInProgress || state.inFlight) return false;
	if (now - state.lastAttemptAt < 5000) return false;
	if (now - state.lastCompletionAt < 5000) return false;
	if (now - state.lastSkipAt < 5000) return false;

	const snapshot = readAutoCompactSnapshot({
		config,
		clients,
		ctx,
		modelContextTokens,
	});
	updateAutoCompactStateSnapshot(state, snapshot, "checking", "threshold");
	shouldRearmAutoCompact(state, snapshot.charCount, snapshot.charThreshold);
	if (!state.armed) {
		state.lastDecision = "blocked: waiting to re-arm";
		return false;
	}
	if (snapshot.charCount < snapshot.charThreshold) {
		state.lastDecision = "blocked: below threshold";
		return false;
	}
	const minimumTriggerRatio = Number.isFinite(config.compactMinimumTriggerRatio)
		? config.compactMinimumTriggerRatio
		: 0.8;
	const estimatedModelWindowChars = Math.max(1, modelContextTokens * ESTIMATED_CHARS_PER_TOKEN);
	const modelWindowRatio = snapshot.charCount / estimatedModelWindowChars;
	if (modelWindowRatio < minimumTriggerRatio) {
		state.lastDecision = `blocked: below model-window guard (${Math.round(modelWindowRatio * 100)}% < ${Math.round(minimumTriggerRatio * 100)}%)`;
		return false;
	}

	if (snapshot.skipReason) {
		state.lastSkipAt = now;
		state.lastDecision = `skipped: ${snapshot.skipReason}`;
		return false;
	}

	state.lastDecision = "scheduled: threshold";
	state.lastSkipReason = "";
	state.lastError = "";
	return true;
}

function buildEmergencyCompactQuery(config) {
	return [
		config.compactQuery,
		"Emergency context recovery mode: produce a very short operational memory, not a transcript.",
		"Keep only the current user goal, hard constraints, files touched, important decisions, unresolved errors, and next concrete steps.",
		"Drop old tool output, repeated logs, stale exploration, greetings, reasoning detours, and obsolete alternatives.",
		"Prefer compact bullets. Preserve exact file paths, commands, IDs, and user-approved decisions only when still needed.",
	].join("\n");
}

function getCompactionMode(config, charCount, charThreshold) {
	const emergencyThreshold = Number.isFinite(config.compactEmergencyThreshold)
		? config.compactEmergencyThreshold
		: 1.0;
	if (charThreshold > 0 && charCount >= charThreshold * emergencyThreshold) {
		return "emergency";
	}
	return "normal";
}

function buildMorphCompactionSkipReason(
	config,
	clients,
	messages,
	modelContextTokens,
	options = {},
) {
	const respectCompactEnabled = options.respectCompactEnabled !== false;
	if (respectCompactEnabled && !config.autoCompactEnabled) {
		return "Morph compaction is disabled.";
	}
	if (!config.apiKey) return "Morph API key is not configured.";
	if (!clients.compact) return "Morph compact client is unavailable.";

	const charThreshold = compactThresholdToChars(config, modelContextTokens);
	if (estimateCharsFromMessages(messages) < charThreshold) {
		return `Conversation is not long enough to compact yet (needs about ${charThreshold} chars).`;
	}

	const split = trimMessagesForCompaction(messages, config.compactPreserveRecent);
	if (!split || split.older.length === 0) {
		return "There are no older messages available to compact after preserving recent context.";
	}

	const compactInput = split.older
		.map((message) => serializeMessageContent(message.content))
		.filter((content) => content.length > 0);
	if (compactInput.length === 0) {
		return "There is no serializable message content available for Morph compaction.";
	}

	return null;
}

async function runMorphCompaction(
	event,
	ctx,
	config,
	clients,
	modelContextTokens,
	options = {},
) {
	const force = options.force === true;
	const strict = options.strict === true;

	const messages = getMessagesFromBranchEntries(event.branchEntries);

	if (!force) {
		if (!config.autoCompactEnabled || !config.apiKey || !clients.compact) return;
		const charThreshold = compactThresholdToChars(config, modelContextTokens);
		if (estimateCharsFromMessages(messages) < charThreshold) {
			return;
		}
	} else {
		const reason = buildMorphCompactionSkipReason(
			config,
			clients,
			messages,
			modelContextTokens,
			{ respectCompactEnabled: false },
		);
		if (reason) {
			if (strict) throw new Error(reason);
			if (ctx.hasUI) {
				safeNotify(ctx, `Morph compact skipped: ${reason}`, "warning");
			}
			return;
		}
	}

	const charThreshold = compactThresholdToChars(config, modelContextTokens);
	const split = trimMessagesForCompaction(
		messages,
		config.compactPreserveRecent,
	);
	if (!split || split.older.length === 0) {
		if (strict) {
			throw new Error(
				"There are no older messages available to compact after preserving recent context.",
			);
		}
		return;
	}

	const compactInput = split.older
		.map((message) => ({
			role: message.role,
			content: serializeMessageContent(message.content),
		}))
		.filter((message) => message.content.length > 0);

	if (compactInput.length === 0) {
		if (strict) {
			throw new Error(
				"There is no serializable message content available for Morph compaction.",
			);
		}
		return;
	}

	try {
		const selectedCompact = clients.compact.withSelectedApiKey?.();
		const compactClient = selectedCompact?.client || clients.compact;
		const inputChars = estimateCompactInputChars(compactInput);
		const totalChars = estimateCharsFromMessages(messages);
		const keptChars = Math.max(0, totalChars - inputChars);
		const targetChars = Math.floor(charThreshold * config.compactTargetThreshold);
		const mode = getCompactionMode(config, totalChars, charThreshold);
		const maxPasses =
			mode === "emergency"
				? Math.max(1, Math.floor(config.compactMaxEmergencyPasses || 3))
				: 1;
		const passStats = [];
		let workingInput = compactInput;
		let compressionRatio = mode === "emergency" ? config.compactEmergencyRatio : config.compactRatio;
		let result = null;
		let outputChars = 0;
		for (let pass = 1; pass <= maxPasses; pass += 1) {
			result = await compactMessagesWithBudget(
				compactClient,
				workingInput,
				config,
				mode === "emergency"
					? {
						query: buildEmergencyCompactQuery(config),
						compressionRatio,
					}
					: {},
			);
			outputChars = result.output?.length || 0;
			const estimatedPostCompactChars = keptChars + outputChars;
			passStats.push({
				pass,
				inputChars: estimateCompactInputChars(workingInput),
				outputChars,
				estimatedPostCompactChars,
				compressionRatio,
				attempts: result.attempts,
				chunkCount: result.chunkCount,
				chunked: result.chunked,
			});
			if (mode !== "emergency" || estimatedPostCompactChars <= targetChars) {
				break;
			}
			if (pass >= maxPasses) break;
			workingInput = [{ role: "assistant", content: result.output || "" }];
			compressionRatio = getNextEmergencyRatio(compressionRatio);
		}

		const preparedTokensBefore = event.preparation?.tokensBefore;
		const tokensBefore =
			Number.isFinite(preparedTokensBefore) && preparedTokensBefore > 0
				? preparedTokensBefore
				: Math.ceil(inputChars / ESTIMATED_CHARS_PER_TOKEN);
		return {
			compaction: {
				summary: result.output,
				firstKeptEntryId: event.preparation.firstKeptEntryId,
				tokensBefore,
			},
			stats: {
				messageCount: split.older.length,
				charThreshold,
				totalChars,
				inputChars,
				keptChars,
				outputChars,
				estimatedPostCompactChars: keptChars + outputChars,
				savedChars: Math.max(0, inputChars - outputChars),
				apiKey: selectedCompact?.apiKey || null,
				chunkCount: result.chunkCount,
				chunked: result.chunked,
				attempts: passStats.reduce((total, pass) => total + (pass.attempts || 0), 0),
				tokenBudget: getCompactTokenBudget(config),
				mode,
				targetChars,
				compressionRatio,
				passes: passStats.length,
				passStats,
				aboveTarget: keptChars + outputChars > targetChars,
				limitReason: keptChars > targetChars
					? "kept context exceeds target"
					: keptChars + outputChars > targetChars
						? "summary remains above target after max passes"
						: "target reached",
			},
		};
	} catch (error) {
		if (strict) throw error;
		if (ctx.hasUI) {
			safeNotify(ctx, `Morph compact failed: ${error.message}`, "warning");
		}
		return;
	}
}

function shouldForceMorphEdit(config) {
	return config.routing?.editMode === "force";
}

function shouldForceCodebaseSearch(config) {
	return config.routing?.codebaseSearchMode === "force";
}

function shouldForceGithubSearch(config) {
	return config.routing?.githubSearchMode === "force";
}

function ensureGlobalMorphAgentInstructionSafely(config) {
	if (!config.fastApplyEnabled || !shouldForceMorphEdit(config)) {
		return { updated: false, skipped: true };
	}

	try {
		return ensureGlobalMorphAgentInstruction();
	} catch {
		return { updated: false, skipped: true };
	}
}

function isExpectedMorphCompactionSkip(message) {
	return typeof message === "string" && (
		message.startsWith("Conversation is not long enough to compact yet") ||
		message === "Already compacted" ||
		message === "Morph compaction is disabled." ||
		message === "Morph compact client is unavailable." ||
		message === "There are no older messages available to compact after preserving recent context." ||
		message === "There is no serializable message content available for Morph compaction."
	);
}

function createMorphCompactHandler(forceMorphCompactRef, strictMorphCompactRef) {
	return async (_args, ctx) => {
		forceMorphCompactRef.value = true;
		strictMorphCompactRef.value = true;
		let settled = false;
		try {
			const maybePromise = ctx.compact({
				onComplete: (result) => {
					settled = true;
					forceMorphCompactRef.value = false;
					strictMorphCompactRef.value = false;
					if (!ctx.hasUI) return;
					const summary = result.summary || "Compaction finished.";
					safeNotify(
						ctx,
						`Morph compact complete: ${summary.slice(0, 240)}`,
						"info",
					);
				},
				onError: (error) => {
					settled = true;
					forceMorphCompactRef.value = false;
					strictMorphCompactRef.value = false;
					if (!ctx.hasUI) return;
					const message = error?.message || "Compaction failed.";
					safeNotify(
						ctx,
						isExpectedMorphCompactionSkip(message)
							? `Morph compact skipped: ${message}`
							: `Morph compact failed: ${message}`,
						"warning",
					);
				},
			});
			if (maybePromise && typeof maybePromise.then === "function") {
				await maybePromise;
			}
			if (!settled && !ctx.hasUI) {
				return;
			}
			if (ctx.hasUI && !settled) {
				safeNotify(
					ctx,
					"Triggered Morph compaction for the current session.",
					"info",
				);
			}
		} catch (error) {
			forceMorphCompactRef.value = false;
			strictMorphCompactRef.value = false;
			if (ctx.hasUI) {
				const message = error?.message || "Compaction failed.";
				safeNotify(
					ctx,
					isExpectedMorphCompactionSkip(message)
						? `Morph compact skipped: ${message}`
						: `Morph compact failed: ${message}`,
					"warning",
				);
			}
		}
	};
}

function resolveStatsApiKey(config, details = {}) {
	return details.apiKey || config.apiKeys?.[0] || config.apiKey || null;
}

function formatApiKeySource(config) {
	if (config.apiKeys?.length > 1) {
		return `${config.apiKeys.length} keys (${config.apiKeyStrategy})`;
	}
	if (config.apiKeys?.length === 1) {
		return "single key";
	}
	if (config.apiKeyFile) {
		return `key file: ${config.apiKeyFile}`;
	}
	return "none";
}

function formatMorphFooterStatus(config, proactiveAutoCompactStatus = null) {
	const keyCount = config.apiKeys?.length || 0;
	const base =
		keyCount === 1
			? "MorphLLM (1 key)"
			: keyCount > 1
				? `MorphLLM (${keyCount} keys)`
				: "MorphLLM (0 keys)";
	return proactiveAutoCompactStatus
		? `${base} | auto: ${proactiveAutoCompactStatus}`
		: base;
}

function formatMorphProbeError(error) {
	const message = error instanceof Error ? error.message : String(error);
	const normalized = message.toLowerCase();

	if (normalized.includes("401") || normalized.includes("403")) {
		return `failed (authentication error: ${message})`;
	}
	if (
		normalized.includes("timeout") ||
		normalized.includes("timed out") ||
		normalized.includes("abort")
	) {
		return `failed (request timeout: ${message})`;
	}
	if (
		normalized.includes("fetch failed") ||
		normalized.includes("econnrefused") ||
		normalized.includes("enotfound") ||
		normalized.includes("getaddrinfo") ||
		normalized.includes("network")
	) {
		return `failed (network/base URL error: ${message})`;
	}
	return `failed (unexpected error: ${message})`;
}

async function probeMorphApi(config, clients) {
	if (!config.apiKey) {
		return "skipped (missing API key)";
	}
	if (clients.loadError || !clients.compact) {
		return "skipped (SDK unavailable)";
	}

	try {
		const result = await clients.compact.compact({
			input: "status probe",
			query: config.compactQuery,
			compressionRatio: 0.9,
			preserveRecent: 0,
			includeMarkers: config.compactIncludeMarkers,
			includeLineRanges: config.compactIncludeLineRanges,
		});
		return typeof result?.output === "string"
			? "ok"
			: "failed (unexpected response shape)";
	} catch (error) {
		return formatMorphProbeError(error);
	}
}

function formatProactiveAutoCompactStatus(state) {
	if (!state) return "inactive (no active session state)";
	if (state.compactionInProgress || state.inFlight) return "running";
	if (!state.armed) return "cooldown / waiting to re-arm";
	return "armed";
}

function formatProactiveAutoCompactDetails(state) {
	if (!state) return "none";
	const measured = Number.isFinite(state.lastMeasuredChars)
		? state.lastMeasuredChars
		: 0;
	const threshold = Number.isFinite(state.lastThresholdChars)
		? state.lastThresholdChars
		: 0;
	const percent = threshold > 0 ? Math.round((measured / threshold) * 100) : 0;
	const parts = [
		`status=${formatProactiveAutoCompactStatus(state)}`,
		`source=${state.lastSnapshotSource || "none"}`,
		`entries=${state.lastEntryCount || 0}`,
		`messages=${state.lastMessageCount || 0}`,
		`chars=${measured}/${threshold}${threshold > 0 ? ` (${percent}%)` : ""}`,
		`decision=${state.lastDecision || "unknown"}`,
	];
	if (state.lastTriggerReason) parts.push(`trigger=${state.lastTriggerReason}`);
	if (state.lastSkipReason) parts.push(`skip=${state.lastSkipReason}`);
	if (state.lastError) parts.push(`error=${state.lastError}`);
	if (state.lastCompactStats) {
		const stats = state.lastCompactStats;
		parts.push(
			`lastCompact=${stats.mode || "normal"} passes ${stats.passes || 1}, total ${stats.totalChars || 0}, compactable ${stats.inputChars || 0}, kept ${stats.keptChars || 0}, output ${stats.outputChars || 0}, estimatedPost ${stats.estimatedPostCompactChars || 0}, saved ${stats.savedChars || 0}, target ${stats.targetChars || 0}, limit=${stats.limitReason || "unknown"}`,
		);
	}
	return parts.join(" | ");
}

function buildStatusLines(
	config,
	clients,
	configFile,
	apiProbeStatus = "not run",
	proactiveAutoCompactStatus = "inactive (no active session state)",
) {
	return [
		`Morph plugin version: ${PLUGIN_VERSION}`,
		`Morph config: ${config.configPath || configFile.path || "none"}`,
		`Morph config auto-created: ${Boolean(configFile.created)}`,
		`Morph API key: ${config.apiKey ? "configured" : "missing"}`,
		`Morph API key source: ${formatApiKeySource(config)}`,
		`Morph API live test: ${apiProbeStatus}`,
		`Morph SDK: ${clients.loadError ? `unavailable (${clients.loadError})` : "ready"}`,
		`Morph base URL: ${config.baseUrl}`,
		`Morph FastApply enabled: ${config.fastApplyEnabled}`,
		`WarpGrep enabled: ${config.warpgrepEnabled}`,
		`WarpGrep GitHub enabled: ${config.warpgrepGithubEnabled}`,
		`Morph Browser URL enabled: ${config.browserUrlEnabled}`,
		`Preview PR enabled: ${config.previewPrEnabled}`,
		`Auto Morph compaction enabled: ${config.autoCompactEnabled}`,
		`Proactive auto compact: ${proactiveAutoCompactStatus}`,
		`Auto compaction policy: Morph first, Pi fallback`,
		`Manual /morph-compact policy: Morph required`,
		`Readonly agents allowed: ${config.allowReadonlyAgents}`,
		`Routing edit mode: ${config.routing?.editMode || "strong"}`,
		`Routing codebase search mode: ${config.routing?.codebaseSearchMode || "prefer"}`,
		`Routing GitHub search mode: ${config.routing?.githubSearchMode || "prefer"}`,
		`Morph FastApply-first guidance active: ${config.routing?.editMode === "force"}`,
		`Morph-first local search guidance active: ${config.routing?.codebaseSearchMode === "force"}`,
		`Morph-first GitHub search guidance active: ${config.routing?.githubSearchMode === "force"}`,
		`Fallback to native tools: ${config.routing?.fallbackToNativeTools !== false}`,
	];
}

function formatStatusMessage(lines) {
	return `Morph status\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

function formatSelfTestMessage(results) {
	return `Morph self-test\n${results.map((line) => `- ${line}`).join("\n")}`;
}

async function runMorphSelfTest(config, clients, cwd) {
	const results = [`Morph plugin version: ${PLUGIN_VERSION}`];

	results.push(`API probe: ${await probeMorphApi(config, clients)}`);

	if (!config.apiKey || clients.loadError) {
		results.push("FastApply: skipped (Morph client unavailable)");
		results.push("WarpGrep local: skipped (WarpGrep client unavailable)");
		results.push("WarpGrep GitHub: skipped (WarpGrep client unavailable)");
		results.push("Compact: skipped (Compact client unavailable)");
		results.push(
			config.browserUrlEnabled
				? "Browser URL: skipped (self-test requires a real reachable URL and browser session)"
				: "Browser URL: skipped (disabled in config)",
		);
		results.push(
			config.previewPrEnabled
				? "Preview PR: skipped (requires connected GitHub installation and preview deployment)"
				: "Preview PR: skipped (disabled in config)",
		);
		return results;
	}

	const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-morph-selftest-"));
	const tempFile = path.join(tempDir, "selftest.js");

	try {
		await writeFile(
			tempFile,
			[
				"export function add(a, b) {",
				"\treturn a + b;",
				"}",
			].join("\n"),
			"utf8",
		);

		try {
			const fastApplyResult = await clients.morph.fastApply.applyEdit(
				{
					originalCode: await readFile(tempFile),
					codeEdit: [
						"export function add(a, b) {",
						"\tif (typeof a !== 'number' || typeof b !== 'number') {",
						"\t\tthrow new TypeError('Arguments must be numbers');",
						"\t}",
						`\t${EXISTING_CODE_MARKER}`,
						"}",
					].join("\n"),
					instruction: "I am adding input validation to the add function.",
					filepath: tempFile,
				},
				{
					morphApiUrl: config.baseUrl,
					generateUdiff: true,
				},
			);
			results.push(
				fastApplyResult.success && fastApplyResult.mergedCode?.includes("TypeError")
					? "FastApply: ok"
					: `FastApply: failed (${fastApplyResult.error || "unexpected response"})`,
			);
		} catch (error) {
			results.push(`FastApply: ${formatMorphProbeError(error)}`);
		}

		try {
			const generator = clients.warpGrep.execute({
				searchTerm: "find the add function in the self-test file",
				repoRoot: tempDir,
				streamSteps: true,
			});
			let warpLocalResult;
			for (;;) {
				const next = await generator.next();
				if (next.done) {
					warpLocalResult = next.value;
					break;
				}
			}
			const formatted = formatWarpGrepResult(warpLocalResult);
			results.push(
				formatted.includes("selftest.js") ? "WarpGrep local: ok" : "WarpGrep local: failed (target file not found)",
			);
		} catch (error) {
			results.push(`WarpGrep local: ${formatMorphProbeError(error)}`);
		}

		try {
			const warpGithubResult = await clients.warpGrep.searchGitHub({
				searchTerm: "find package metadata in package.json",
				github: "vercel/next.js",
			});
			const formatted = formatWarpGrepResult(warpGithubResult);
			const hasPackageJson = formatted.includes("package.json");
			const hasPackageMetadata =
				formatted.includes('"name"') ||
				formatted.includes('"version"') ||
				formatted.includes('"private"');
			results.push(
				warpGithubResult?.success && hasPackageJson && hasPackageMetadata
					? "WarpGrep GitHub: ok"
					: warpGithubResult?.success
						? "WarpGrep GitHub: failed (package.json metadata not found)"
						: `WarpGrep GitHub: failed (${warpGithubResult?.error || "unexpected response"})`,
			);
		} catch (error) {
			results.push(`WarpGrep GitHub: ${formatMorphProbeError(error)}`);
		}

		try {
			const compactResult = await clients.compact.compact({
				messages: [
					{ role: "user", content: "Please compact this short self-test message." },
					{ role: "assistant", content: "This is a sample response used for Morph compact self-testing." },
				],
				query: config.compactQuery,
				compressionRatio: 0.5,
				preserveRecent: 0,
				includeMarkers: config.compactIncludeMarkers,
				includeLineRanges: config.compactIncludeLineRanges,
			});
			results.push(
				typeof compactResult?.output === "string" ? "Compact: ok" : "Compact: failed (unexpected response shape)",
			);
		} catch (error) {
			results.push(`Compact: ${formatMorphProbeError(error)}`);
		}

		results.push(
			config.browserUrlEnabled
				? "Browser URL: skipped (self-test requires a real reachable URL and browser session)"
				: "Browser URL: skipped (disabled in config)",
		);
		results.push(
			config.previewPrEnabled
				? "Preview PR: skipped (self-test requires a real connected GitHub PR preview)"
				: "Preview PR: skipped (disabled in config)",
		);
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}

	return results;
}

async function updateMorphSettingInteractively(ctx, cwd) {
	const choice = await ctx.ui.select("Morph settings", [
		"Routing edit mode",
		"Routing codebase search mode",
		"Routing GitHub search mode",
		"Fallback to native tools",
	]);
	if (!choice) return null;

	if (choice === "Fallback to native tools") {
		const next = await ctx.ui.select("Fallback to native tools", ["true", "false"]);
		if (!next) return null;
		const path = saveMorphConfig(
			{ routing: { fallbackToNativeTools: next === "true" } },
			cwd,
		);
		return `Updated ${path}: routing.fallbackToNativeTools = ${next}`;
	}

	const next = await ctx.ui.select(choice, ["prefer", "strong", "force"]);
	if (!next) return null;
	const key =
		choice === "Routing edit mode"
			? "editMode"
			: choice === "Routing codebase search mode"
				? "codebaseSearchMode"
				: "githubSearchMode";
	const path = saveMorphConfig({ routing: { [key]: next } }, cwd);
	return `Updated ${path}: routing.${key} = ${next}`;
}

export default async function morphExtension(pi) {
	const configFile = ensureMorphConfigFile(process.cwd());
	let config = getMorphConfig(process.cwd());
	const runningInSubagentChild = isSubagentChildProcess();
	const runtimeConfig = runningInSubagentChild
		? { ...config, autoCompactEnabled: false, soundEnabled: false }
		: config;
	const statsEnabled = !runningInSubagentChild && runtimeConfig.statsDashboard?.enabled === true;
	if (statsEnabled && !runtimeConfig.statsDashboard.token) {
		saveMorphConfig(
			{ statsDashboard: { token: buildStableStatsToken() } },
			process.cwd(),
		);
		config = getMorphConfig(process.cwd());
	}
	if (!runningInSubagentChild) {
		ensureGlobalMorphAgentInstructionSafely(config);
	}
	const clients = await createClients(runtimeConfig);
	const autoCompactStates = new Map();
	const getRuntimeStatus = () => {
		let proactiveAutoCompact = "inactive";
		let proactiveAutoCompactDetails = "none";
		for (const state of autoCompactStates.values()) {
			const status = formatProactiveAutoCompactStatus(state);
			const details = formatProactiveAutoCompactDetails(state);
			if (status === "running") {
				proactiveAutoCompact = status;
				proactiveAutoCompactDetails = details;
				break;
			}
			if (status === "armed") {
				proactiveAutoCompact = status;
				proactiveAutoCompactDetails = details;
				continue;
			}
			if (
				status === "cooldown / waiting to re-arm" &&
				proactiveAutoCompact !== "armed"
			) {
				proactiveAutoCompact = status;
				proactiveAutoCompactDetails = details;
			}
		}
		return { proactiveAutoCompact, proactiveAutoCompactDetails };
	};
	const statsConfig = buildStatsDashboardConfig({
		...(runtimeConfig.statsDashboard || {}),
		getRuntimeStatus,
	});
	let statsServer = null;
	let statsServerError = null;
	let activeSessionCount = 0;
	let statsServerStarting = null;

	// State machine: stopped | starting | running | external | dead
	let statsServerState = "stopped";
	const STATS_RESTART_DELAY_MS = 200; // Delay to avoid TIME_WAIT

	const setMorphFooterStatus = (ctx) => {
		if (!ctx?.hasUI) return;
		safeSetStatus(
			ctx,
			"morph",
			formatMorphFooterStatus(runtimeConfig, getRuntimeStatus().proactiveAutoCompact),
		);
	};
	const setStatsServerError = (error) => {
		const detail = error instanceof Error ? error.message : String(error);
		statsServerError = `Morph stats dashboard failed: ${detail}`;
	};

	pi.on("agent_end", async (event) => {
		if (runningInSubagentChild || !runtimeConfig.soundEnabled || !runtimeConfig.soundOnAgentEnd) return;
		const lastMessage = Array.isArray(event.messages)
			? event.messages[event.messages.length - 1]
			: null;
		if (isAssistantQuestionMessage(lastMessage) && !runtimeConfig.soundOnQuestion) return;
		playMorphSound(runtimeConfig, resolveAgentEndSoundName(runtimeConfig, event));
	});

	if (runningInSubagentChild) {
		if (runtimeConfig.fastApplyEnabled) {
			pi.registerTool(buildMorphFastApplyTool(runtimeConfig, clients));
		}
		if (runtimeConfig.warpgrepEnabled) {
			pi.registerTool(buildWarpGrepTool(runtimeConfig, clients));
		}
		if (runtimeConfig.warpgrepGithubEnabled) {
			pi.registerTool(buildWarpGrepGithubTool(runtimeConfig, clients));
		}
		if (runtimeConfig.browserUrlEnabled) {
			pi.registerTool(buildMorphBrowserUrlTool(runtimeConfig, clients));
		}
		if (runtimeConfig.previewPrEnabled) {
			pi.registerTool(buildMorphGlancePrTool(runtimeConfig, clients));
		}
		return;
	}

	// Internal: create new server instance
	const createStatsServer = async () => {
		const server = await createStatsDashboardServer(statsConfig);
		statsServerState = "running";
		return server;
	};

	// Internal: mark as external (port already in use by another process)
	const markStatsServerExternal = () => {
		statsServer = {
			url: `http://${statsConfig.host}:${statsConfig.port}/?token=${encodeURIComponent(statsConfig.token)}`,
			external: true,
		};
		statsServerError = null;
		statsServerState = "external";
		return statsServer;
	};

	// Start server if not running (for initial auto-startup, non-blocking)
	const ensureStatsServerStarted = async () => {
		if (!statsEnabled) {
			return null;
		}
		// Already running or has pending start - wait for it
		if (statsServer || statsServerStarting) {
			if (statsServerStarting) {
				return statsServerStarting;
			}
			return statsServer;
		}
		if (statsServerStarting) {
			return statsServerStarting;
		}

		// Acquire mutex lock
		statsServerState = "starting";
		statsServerStarting = (async () => {
			try {
				statsServer = await createStatsServer();
				return statsServer;
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				if (detail.includes("EADDRINUSE")) {
					// Port busy = another instance running, attach to it
					return markStatsServerExternal();
				}
				statsServerState = "dead";
				setStatsServerError(error);
				return null;
			} finally {
				statsServerStarting = null;
			}
		})();

		return statsServerStarting;
	};

	// Restart server - close existing and start fresh (for /morph_stats command)
	const restartStatsServer = async () => {
		if (!statsEnabled) {
			return null;
		}
		// Wait for any in-progress start to complete first (acquire mutex)
		if (statsServerStarting) {
			await statsServerStarting;
		}
		// Close existing server if we own it
		if (statsServer && !statsServer.external) {
			await statsServer.close().catch(() => {});
		}
		// Reset state
		statsServer = null;
		statsServerError = null;
		statsServerState = "starting";
		statsServerStarting = null;

		// Small delay to allow port to be released (TIME_WAIT)
		await new Promise((resolve) => setTimeout(resolve, STATS_RESTART_DELAY_MS));

		// Acquire mutex and start fresh
		statsServerStarting = (async () => {
			try {
				statsServer = await createStatsServer();
				return statsServer;
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				if (detail.includes("EADDRINUSE")) {
					// Port busy after restart = another instance running, attach to it
					return markStatsServerExternal();
				}
				statsServerState = "dead";
				setStatsServerError(error);
				return null;
			} finally {
				statsServerStarting = null;
			}
		})();

		return statsServerStarting;
	};

	// Get current stats server status (for debugging)
	const getStatsServerStatus = () => {
		return {
			state: statsServerState,
			url: statsServer?.url || null,
			isExternal: statsServer?.external || false,
			isStarting: !!statsServerStarting,
			error: statsServerError,
		};
	};

	if (statsEnabled) {
		// Run cleanup non-blocking in background
		cleanupExpiredStats(statsConfig.storagePath, statsConfig.retentionDays).catch(
			(error) => {
				// Silently log - don't show error for background cleanup
				console.error("[Morph] Stats cleanup error:", error.message);
			},
		);
		// Start stats server non-blocking
		ensureStatsServerStarted().catch((error) => {
			setStatsServerError(error);
		});
	}
	const forceMorphCompactRef = { value: false };
	const strictMorphCompactRef = { value: false };
	const morphCompactHandler = createMorphCompactHandler(
		forceMorphCompactRef,
		strictMorphCompactRef,
	);
	let modelContextTokens = 128000;

	if (config.fastApplyEnabled) {
		pi.registerTool(buildMorphFastApplyTool(config, clients));
	}
	if (config.warpgrepEnabled) {
		pi.registerTool(buildWarpGrepTool(config, clients));
	}
	if (config.warpgrepGithubEnabled) {
		pi.registerTool(buildWarpGrepGithubTool(config, clients));
	}
	if (config.browserUrlEnabled) {
		pi.registerTool(buildMorphBrowserUrlTool(config, clients));
	}
	if (config.previewPrEnabled) {
		pi.registerTool(buildMorphGlancePrTool(config, clients));
	}

	pi.on("session_start", async (_event, ctx) => {
		activeSessionCount += 1;
		if (statsEnabled && !statsServer) {
			// Start stats server non-blocking on session start
			ensureStatsServerStarted().catch((error) => {
				setStatsServerError(error);
			});
		}
		autoCompactStates.set(getSessionKey(ctx), createAutoCompactState());
		if (ctx.hasUI) {
			setMorphFooterStatus(ctx);
			if (configFile.created && configFile.path) {
				safeNotify(ctx, `Created Morph config at ${configFile.path}`, "info");
			}
			if (statsServerError) {
				safeNotify(ctx, statsServerError, "warning");
			}
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (ctx.hasUI) {
			safeSetStatus(ctx, "morph", undefined);
		}
		activeSessionCount = Math.max(0, activeSessionCount - 1);
		autoCompactStates.delete(getSessionKey(ctx));
		// Don't stop stats server - keep it running for next session
	});

	pi.on("before_agent_start", async (event) => {
		modelContextTokens = event.model?.contextWindow || modelContextTokens;
		const hint = buildMorphSystemRoutingHint(config);
		if (!hint || event.systemPrompt.includes("Morph plugin routing hints:")) {
			return;
		}
		return {
			systemPrompt: `${event.systemPrompt}\n\n${hint}`,
		};
	});

	pi.on("tool_call", async (event) => {
		if (event.toolName === "morph_fastapply") {
			event.input.code_edit = normalizeCodeEditInput(
				event.input.code_edit || "",
			);
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		if (
			![
				"morph_fastapply",
				"morph_browser_test_url",
				"morph_preview_test_pr",
				"warpgrep_codebase_search",
				"warpgrep_github_search",
			].includes(event.toolName)
		) {
			return;
		}

		const mergedDetails = {
			...(event.details || {}),
			provider: "morph",
			baseUrl: config.baseUrl || DEFAULT_MORPH_BASE_URL,
		};
		if (
			statsEnabled &&
			!(event.toolName === "morph_fastapply" && mergedDetails.dryRun)
		) {
			const eventStatus = event.isError ? "error" : "ok";
			await appendStatsEvent(
				statsConfig.storagePath,
				buildStatsEvent({
					kind: "tool",
					tool: event.toolName,
					status: eventStatus,
					cwd: ctx?.cwd || process.cwd(),
					apiKey: resolveStatsApiKey(config, mergedDetails),
					details: mergedDetails,
					error: event.isError ? summarizeResultText(event) : undefined,
				}),
				statsConfig.retentionDays,
			);
		}

		return {
			details: mergedDetails,
		};
	});

	pi.on("model_select", async (event) => {
		modelContextTokens = event.model?.contextWindow || modelContextTokens;
	});

	pi.on("message_end", async (event, ctx) => {
		if (!["assistant", "toolResult"].includes(event.message?.role)) return;
		const sessionKey = getSessionKey(ctx);
		const autoCompactState =
			autoCompactStates.get(sessionKey) || createAutoCompactState();
		autoCompactStates.set(sessionKey, autoCompactState);

		const shouldForceForError = event.message?.role === "assistant" && shouldForceCompactForAssistantError({
			config,
			clients,
			message: event.message,
			state: autoCompactState,
			forceMorphCompactRef,
			strictMorphCompactRef,
		});
		if (shouldForceForError) {
			autoCompactState.lastDecision = "scheduled: context-overflow";
			autoCompactState.lastTriggerReason = "context-overflow";
			autoCompactState.lastSkipReason = "";
			autoCompactState.lastError = "";
		}
		if (
			!shouldForceForError &&
			!shouldTriggerProactiveCompact({
				config,
				clients,
				ctx,
				modelContextTokens,
				state: autoCompactState,
				forceMorphCompactRef,
				strictMorphCompactRef,
			})
		) {
			return;
		}

		scheduleProactiveCompact(pi, autoCompactState, ctx, setMorphFooterStatus, {
			reason: shouldForceForError ? "context-overflow" : "threshold",
		});
		setMorphFooterStatus(ctx);
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const forceMorphCompact = forceMorphCompactRef.value;
		const strictMorphCompact = strictMorphCompactRef.value;
		const sessionKey = getSessionKey(ctx);
		const autoCompactState =
			autoCompactStates.get(sessionKey) || createAutoCompactState();
		autoCompactStates.set(sessionKey, autoCompactState);
		autoCompactState.compactionInProgress = true;
		setMorphFooterStatus(ctx);
		try {
			const result = await runMorphCompaction(
				event,
				ctx,
				config,
				clients,
				modelContextTokens,
				{ force: forceMorphCompact, strict: strictMorphCompact },
			);
			forceMorphCompactRef.value = false;
			strictMorphCompactRef.value = false;
			autoCompactState.inFlight = false;
			autoCompactState.compactionInProgress = false;
			autoCompactState.lastCompletionAt = Date.now();
			updateAutoCompactStateSnapshot(
				autoCompactState,
				readAutoCompactSnapshot({
					config,
					clients,
					ctx,
					modelContextTokens,
					branchEntries: event.branchEntries,
				}),
				result ? "completed" : "skipped: no compaction result",
				forceMorphCompact ? "manual" : "auto",
			);
			autoCompactState.armed = false;
			if (result?.stats) {
				autoCompactState.lastCompactStats = result.stats;
				if (ctx.hasUI) {
					safeNotify(
						ctx,
						`Morph compact saved ${result.stats.savedChars} chars; total ${result.stats.totalChars}, compactable ${result.stats.inputChars}, kept ${result.stats.keptChars}, estimated post-compact ${result.stats.estimatedPostCompactChars}, target ${result.stats.targetChars}, mode ${result.stats.mode}, passes ${result.stats.passes}, limit ${result.stats.limitReason}.`,
						result.stats.aboveTarget ? "warning" : "info",
					);
				}
			}
			setMorphFooterStatus(ctx);
			if (!result) return;
			if (statsEnabled) {
				await appendStatsEvent(
					statsConfig.storagePath,
					buildStatsEvent({
						kind: "compact",
						tool: "compact",
						status: "ok",
						cwd: ctx?.cwd || process.cwd(),
						apiKey: resolveStatsApiKey(config, result.stats),
						details: result.stats,
					}),
					statsConfig.retentionDays,
				);
			}
			return {
				compaction: result.compaction,
			};
		} catch (error) {
			const message = error?.message || String(error);
			forceMorphCompactRef.value = false;
			strictMorphCompactRef.value = false;
			autoCompactState.inFlight = false;
			autoCompactState.compactionInProgress = false;
			autoCompactState.lastSkipAt = Date.now();
			autoCompactState.lastDecision = `error: ${message}`;
			autoCompactState.lastError = message;
			setMorphFooterStatus(ctx);
			if (forceMorphCompact && isExpectedMorphCompactionSkip(message)) {
				if (ctx.hasUI) {
					safeNotify(ctx, `Morph compact skipped: ${message}`, "info");
				}
				return;
			}
			throw error;
		}
	});

	pi.registerCommand("morph_status", {
		description: "Show Morph plugin configuration status and test the configured Morph API key",
		handler: async (_args, ctx) => {
			if (ctx.hasUI) {
				safeNotify(ctx, "Running Morph API live test...", "info");
			}
			const apiProbeStatus = await probeMorphApi(config, clients);
			const runtimeStatus = getRuntimeStatus();
			const proactiveAutoCompactStatus = runtimeStatus.proactiveAutoCompact;
			const lines = buildStatusLines(
				config,
				clients,
				configFile,
				apiProbeStatus,
				proactiveAutoCompactStatus,
			);
			lines.push(
				`Proactive auto compact details: ${runtimeStatus.proactiveAutoCompactDetails}`,
			);
			const message = formatStatusMessage(lines);
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
			}
		},
	});

	if (statsEnabled) {
		pi.registerCommand("morph_stats", {
			description: "Restart Morph stats server and open dashboard in browser",
			handler: async (_args, ctx) => {
				// Use dedicated restart function
				statsServer = await restartStatsServer();

				const events = await readStatsEvents(statsConfig.storagePath);
				const summary = summarizeStats(events);
				const message = statsServer
					? [
						"Morph stats dashboard",
						`- URL: ${statsServer.url}`,
						`- Host: ${statsConfig.host}`,
						`- Port: ${statsConfig.port}`,
						`- Storage: ${statsConfig.storagePath}`,
						`- Total calls: ${summary.totalCalls}`,
						`- Edited files: ${summary.totalEditedFiles}`,
						`- Compact savings chars: ${summary.compactSavingsChars}`,
						statsConfig.host === "127.0.0.1"
							? `- SSH: forward with ssh -L ${statsConfig.port}:127.0.0.1:${statsConfig.port} <host>`
							: `- Network bind: ${statsConfig.host}`,
					].join("\n")
					: [
						"Morph stats dashboard",
						`- Status: unavailable`,
						`- Reason: ${statsServerError || "server failed to start"}`,
						`- Storage: ${statsConfig.storagePath}`,
						`- Total calls: ${summary.totalCalls}`,
						`- Edited files: ${summary.totalEditedFiles}`,
						`- Compact savings chars: ${summary.compactSavingsChars}`,
					].join("\n");
				// Always open browser when command is run
				if (statsServer) {
					const openResult = await tryOpenUrl(statsServer.url);
					if (!openResult.ok && ctx.hasUI) {
						safeNotify(ctx, `Could not auto-open browser: ${openResult.reason}`, "warning");
					}
				}
				if (ctx.hasUI) {
					safeNotify(ctx, message, "info");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			},
		});
	}

	pi.registerCommand("morph_settings", {
		description: "Interactively update Morph routing settings",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				return;
			}
			const result = await updateMorphSettingInteractively(ctx, process.cwd());
			if (result) {
				safeNotify(ctx, result, "info");
				safeNotify(
					ctx,
					"Restart or reload the extension/session to pick up updated Morph settings and refresh Morph clients if credentials or key files changed.",
					"info",
				);
			}
		},
	});

	pi.registerCommand("morph_selftest", {
		description: "Run real Morph self-tests against FastApply, WarpGrep, GitHub search, and compact",
		handler: async (_args, ctx) => {
			if (ctx.hasUI) {
				safeNotify(ctx, "Running Morph self-test...", "info");
			}
			const results = await runMorphSelfTest(config, clients, process.cwd());
			const message = formatSelfTestMessage(results);
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
			}
		},
	});

	pi.registerCommand("morph_profiles_list", {
		description: "List local Morph browser profile registry entries",
		handler: async (_args, ctx) => {
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const entries = listMorphProfileRegistryEntries(registry);
			const message = entries.length
				? [
					"Morph profile registry",
					`- Path: ${config.profileRegistryPath}`,
					...entries.map((entry, index) =>
						[
							`- ${index + 1}. ${entry.alias || entry.profileId}`,
							`  profileId: ${entry.profileId}`,
							entry.hostPattern ? `  hostPattern: ${entry.hostPattern}` : null,
							entry.repoFullName ? `  repoFullName: ${entry.repoFullName}` : null,
							entry.createdWithApiKeyFingerprint
								? `  apiKeyFingerprint: ${entry.createdWithApiKeyFingerprint}`
								: null,
							entry.preferredModel ? `  preferredModel: ${entry.preferredModel}` : null,
							entry.notes ? `  notes: ${entry.notes}` : null,
						]
							.filter(Boolean)
							.join("\n"),
					),
				].join("\n")
				: [
					"Morph profile registry",
					`- Path: ${config.profileRegistryPath}`,
					"- No local profile entries registered yet.",
				].join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profile_register", {
		description: "Register or update local Morph browser profile metadata for sticky-key reuse",
		handler: async (args, ctx) => {
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const started = queueProfileCommandIntake(pi, "register");
				const message = started
					? "Morph profile register intake started. I will gather the minimum fields, then give you the exact register command."
					: "Could not start interactive intake automatically. Next step: provide profileId, alias, createdWithApiKeyFingerprint, and any optional host/model metadata.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profile_register: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			ensureMorphProfileRegistryFile(config.profileRegistryPath);
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const nextRegistry = upsertProfileRegistryEntry(registry, payload);
			saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
			const message = [
				"Morph profile registered",
				`- Path: ${config.profileRegistryPath}`,
				`- profileId: ${payload.profileId}`,
				payload.alias ? `- alias: ${payload.alias}` : null,
				payload.hostPattern ? `- hostPattern: ${payload.hostPattern}` : null,
				payload.createdWithApiKeyFingerprint
					? `- apiKeyFingerprint: ${payload.createdWithApiKeyFingerprint}`
					: null,
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profile_remove", {
		description: "Remove only the local sticky-profile registry entry without touching the remote Morph profile",
		handler: async (args, ctx) => {
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const started = queueProfileCommandIntake(pi, "remove");
				const message = started
					? "Morph profile remove intake started. I will confirm which local binding should be removed before forming the command."
					: "Could not start interactive intake automatically. Next step: provide profileAlias or profileId for the local binding you want to remove.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profile_remove: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const nextRegistry = removeProfileRegistryEntry(registry, payload);
			if (nextRegistry.removedCount === 0) {
				const message = [
					"Morph local profile remove",
					`- Path: ${config.profileRegistryPath}`,
					"- No local entry matched the requested profileId/profileAlias.",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
			const message = [
				"Morph local profile removed",
				`- Path: ${config.profileRegistryPath}`,
				payload.profileId ? `- profileId: ${payload.profileId}` : null,
				payload.profileAlias ? `- profileAlias: ${payload.profileAlias}` : null,
				`- removedLocalEntries: ${nextRegistry.removedCount}`,
				"- Remote Morph profile was not touched.",
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profiles_list_remote", {
		description: "List remote Morph browser repos and profiles using a sticky API key",
		handler: async (_args, ctx) => {
			if (!config.apiKey || !clients.morph) {
				const message = buildClientUnavailableError(
					clients,
					"configure Morph credentials before listing remote browser profiles.",
				);
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const activeFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
			let repos;
			try {
				repos = await listRemoteMorphRepos(morphClient);
			} catch (error) {
				const message = [
					"Morph remote profiles",
					`- apiKeyFingerprint: ${activeFingerprint || "unknown"}`,
					`- listRepos failed: ${error.message}`,
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const repoBlocks = [];
			for (const repo of repos) {
				const repoId = repo.repoId || repo.id;
				let profileBlock = "  - No remote profiles";
				if (repoId) {
					try {
						const profiles = await listRemoteMorphProfiles(morphClient, repoId);
						profileBlock = profiles.length
							? profiles
								.map((profile) => `  - ${profile.name || profile.id} (${profile.id})`)
								.join("\n")
							: "  - No remote profiles";
					} catch (error) {
						profileBlock = `  - listProfiles failed: ${error.message}`;
					}
				}
				repoBlocks.push([
					`- Repo: ${repo.repoFullName || repo.fullName || repoId || "unknown"}`,
					repoId ? `  repoId: ${repoId}` : null,
					profileBlock,
				].filter(Boolean).join("\n"));
			}
			const message = [
				"Morph remote profiles",
				`- apiKeyFingerprint: ${activeFingerprint || "unknown"}`,
				repoBlocks.length ? repoBlocks.join("\n") : "- No remote repos returned",
			].join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profile_create", {
		description: "Create a remote Morph browser profile and bind it into the local sticky-key registry",
		handler: async (args, ctx) => {
			if (!String(args || "").trim()) {
				const started = queueProfileCommandIntake(pi, "create");
				const message = started
					? "Morph profile create intake started. I will gather the minimum fields, then give you the exact create command."
					: "Could not start interactive intake automatically. Next step: provide repoId, profile name, alias, and optional hostPattern/preferredModel so I can form the create command.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			if (!config.apiKey || !clients.morph) {
				const message = buildClientUnavailableError(
					clients,
					"configure Morph credentials before creating remote browser profiles.",
				);
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const usage = [
					"Usage: /morph_profile_create '{\"name\":\"Staging\",\"repoId\":\"repo_xxx\",\"alias\":\"staging-admin\"}'",
					"Required: name, repoId",
					"Optional: alias, hostPattern, repoFullName, preferredModel, notes",
					"Policy: remote create uses the first configured API key deterministically, then persists its real fingerprint into local sticky metadata.",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, usage, "warning");
					return;
				}
				return { content: [{ type: "text", text: usage }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profile_create: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
			let setup;
			try {
				setup = await createRemoteMorphProfile(morphClient, {
					name: payload.name,
					repoId: payload.repoId,
				});
			} catch (error) {
				const message = [
					"Morph remote profile create failed",
					`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
					`- error: ${error.message}`,
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const profile = setup?.profile;
			if (!profile?.id) {
				const message = [
					"Morph remote profile create failed",
					`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
					"- error: Morph profile creation returned no profile id.",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			ensureMorphProfileRegistryFile(config.profileRegistryPath);
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const entry = buildRegistryEntryFromRemoteProfile({
				profile,
				alias: payload.alias,
				hostPattern: payload.hostPattern,
				repoFullName: payload.repoFullName,
				repoId: payload.repoId,
				preferredModel: payload.preferredModel,
				notes: payload.notes,
				createdWithApiKeyFingerprint: apiKeyFingerprint,
			});
			const nextRegistry = upsertProfileRegistryEntry(registry, entry);
			saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
			const message = [
				"Morph remote profile created",
				`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
				`- profileId: ${profile.id}`,
				profile.name ? `- name: ${profile.name}` : null,
				payload.alias ? `- alias: ${payload.alias}` : null,
				setup?.session?.debugUrl ? `- setupUrl: ${setup.session.debugUrl}` : null,
				`- registryPath: ${config.profileRegistryPath}`,
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profile_update", {
		description: "Open a remote Morph browser profile update flow without treating local registry changes as confirmed yet",
		handler: async (args, ctx) => {
			if (!String(args || "").trim()) {
				const started = queueProfileCommandIntake(pi, "update");
				const message = started
					? "Morph profile update intake started. I will ask for the target profile and only the fields you want changed."
					: "Could not start interactive intake automatically. Next step: provide profileAlias or profileId and the fields you want changed.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			if (!config.apiKey || !clients.morph) {
				const message = buildClientUnavailableError(
					clients,
					"configure Morph credentials before updating remote browser profiles.",
				);
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const usage = [
					"Usage: /morph_profile_update '{\"profileId\":\"prof_xxx\"}'",
					"Required: profileId or profileAlias",
					"Optional: alias, hostPattern, repoFullName, preferredModel, notes",
					"Note: this opens the remote Morph edit/setup flow first; local registry metadata is not treated as confirmed until you explicitly register or sync afterward.",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, usage, "warning");
					return;
				}
				return { content: [{ type: "text", text: usage }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profile_update: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const resolution = resolveProfileExecution(config, payload);
			if (!resolution.ok) {
				const message = `Morph remote profile update failed: ${resolution.reason}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const selectedMorph = clients.morph.withSelectedApiKey?.(resolution.selectedApiKey || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const editSession = await updateRemoteMorphProfile(morphClient, resolution.profile.profileId);
			const requestedChanges = [
				payload.alias !== undefined ? `alias -> ${payload.alias}` : null,
				payload.hostPattern !== undefined ? `hostPattern -> ${payload.hostPattern}` : null,
				payload.repoFullName !== undefined ? `repoFullName -> ${payload.repoFullName}` : null,
				payload.preferredModel !== undefined ? `preferredModel -> ${payload.preferredModel}` : null,
				payload.notes !== undefined ? `notes -> ${payload.notes}` : null,
			].filter(Boolean);
			const message = [
				"Morph remote profile update session ready",
				`- profileId: ${resolution.profile.profileId}`,
				resolution.profile.alias ? `- alias: ${resolution.profile.alias}` : null,
				editSession?.session?.debugUrl ? `- setupUrl: ${editSession.session.debugUrl}` : null,
				requestedChanges.length ? `- pendingLocalMetadata: ${requestedChanges.join(", ")}` : null,
				`- registryPath: ${config.profileRegistryPath}`,
				"- Local registry was not rewritten yet. After the remote update is confirmed, run /morph_profile_register or /morph_profiles_sync to persist matching local metadata.",
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profiles_sync", {
		description: "Sync remote Morph profiles for a repo into the local sticky registry",
		handler: async (args, ctx) => {
			if (!String(args || "").trim()) {
				const started = queueProfileCommandIntake(pi, "sync");
				const message = started
					? "Morph profile sync intake started. I will gather the repo context, then give you the exact sync command."
					: "Could not start interactive intake automatically. Next step: provide repoId and any optional defaults like repoFullName or hostPattern.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			if (!config.apiKey || !clients.morph) {
				const message = buildClientUnavailableError(
					clients,
					"configure Morph credentials before syncing remote browser profiles.",
				);
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const usage = [
					"Usage: /morph_profiles_sync '{\"repoId\":\"repo_xxx\",\"repoFullName\":\"owner/repo\"}'",
					"Required: repoId",
					"Optional: repoFullName, hostPattern, preferredModel, notes",
					"Policy: remote sync uses the first configured API key deterministically, then stamps its real fingerprint into newly merged local entries.",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, usage, "warning");
					return;
				}
				return { content: [{ type: "text", text: usage }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profiles_sync: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const selectedMorph = clients.morph.withSelectedApiKey?.(config.apiKeys?.[0] || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
			let profiles;
			try {
				profiles = await listRemoteMorphProfiles(morphClient, payload.repoId);
			} catch (error) {
				const message = [
					"Morph profiles sync failed",
					`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
					`- repoId: ${payload.repoId}`,
					`- error: ${error.message}`,
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			ensureMorphProfileRegistryFile(config.profileRegistryPath);
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const nextRegistry = mergeRemoteProfilesIntoRegistry(registry, profiles, {
				repoId: payload.repoId,
				repoFullName: payload.repoFullName,
				hostPattern: payload.hostPattern,
				preferredModel: payload.preferredModel,
				notes: payload.notes,
				createdWithApiKeyFingerprint: apiKeyFingerprint,
			});
			saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
			const message = [
				"Morph profiles synced",
				`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
				`- repoId: ${payload.repoId}`,
				payload.repoFullName ? `- repoFullName: ${payload.repoFullName}` : null,
				`- remoteProfiles: ${profiles.length}`,
				`- registryPath: ${config.profileRegistryPath}`,
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_profile_delete", {
		description: "Delete a remote Morph browser profile and remove local sticky metadata",
		handler: async (args, ctx) => {
			if (!String(args || "").trim()) {
				const started = queueProfileCommandIntake(pi, "delete");
				const message = started
					? "Morph profile delete intake started. I will confirm which profile should be removed before forming the delete command."
					: "Could not start interactive intake automatically. Next step: provide profileAlias or profileId for the profile you want to delete.";
				if (ctx.hasUI) {
					safeNotify(ctx, message, started ? "info" : "warning");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			if (!config.apiKey || !clients.morph) {
				const message = buildClientUnavailableError(
					clients,
					"configure Morph credentials before deleting remote browser profiles.",
				);
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const trimmed = String(args || "").trim();
			if (!trimmed) {
				const usage = [
					"Usage: /morph_profile_delete '{\"profileId\":\"prof_xxx\"}'",
					"Required: profileId or profileAlias",
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, usage, "warning");
					return;
				}
				return { content: [{ type: "text", text: usage }] };
			}
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				const message = `Invalid JSON for morph_profile_delete: ${error.message}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const resolution = resolveProfileExecution(config, payload);
			if (!resolution.ok) {
				const message = `Morph remote profile delete failed: ${resolution.reason}`;
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const selectedMorph = clients.morph.withSelectedApiKey?.(resolution.selectedApiKey || null);
			const morphClient = selectedMorph?.client || clients.morph;
			const apiKeyFingerprint = fingerprintApiKey(selectedMorph?.apiKey);
			try {
				await deleteRemoteMorphProfile(morphClient, resolution.profile.profileId);
			} catch (error) {
				const message = [
					"Morph remote profile delete failed",
					`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
					`- profileId: ${resolution.profile.profileId}`,
					`- error: ${error.message}`,
				].join("\n");
				if (ctx.hasUI) {
					safeNotify(ctx, message, "error");
					return;
				}
				return { content: [{ type: "text", text: message }] };
			}
			const registry = loadMorphProfileRegistry(config.profileRegistryPath);
			const nextRegistry = removeProfileRegistryEntry(registry, payload);
			saveMorphProfileRegistry(nextRegistry, config.profileRegistryPath);
			const message = [
				"Morph remote profile deleted",
				`- apiKeyFingerprint: ${apiKeyFingerprint || "unknown"}`,
				`- profileId: ${resolution.profile.profileId}`,
				resolution.profile.alias ? `- alias: ${resolution.profile.alias}` : null,
				`- removedLocalEntries: ${nextRegistry.removedCount}`,
			].filter(Boolean).join("\n");
			if (ctx.hasUI) {
				safeNotify(ctx, message, "info");
				return;
			}
			return { content: [{ type: "text", text: message }] };
		},
	});

	pi.registerCommand("morph_autotest", {
		description: "Start interactive Morph autotest intake or build and optionally execute a browser autotest plan. Supports JSON context or CLI-style flags: --target, --prd, --focus, --mode, --yes, --output, --baseline, --mark-baseline, --exit-zero, --auth-profile, --execute.",
		handler: async (args, _ctx) => {
			const trimmed = String(args || "").trim();

			// Empty args → interactive question flow
			if (!trimmed) {
				const prompt = buildMorphAutotestLauncherPrompt();
				try {
					pi.sendUserMessage(prompt, { deliverAs: "followUp", triggerTurn: true });
					return {
						content: [{
							type: "text",
							text: "Morph autotest intake started. I will collect only the missing preflight context, confirm the PRD baseline, and stop before any browser run until the target is ready.",
						}],
					};
				} catch (error) {
					return {
						content: [{
							type: "text",
							text: `Could not start morph_autotest intake automatically: ${error?.message || String(error)}. Next step: invoke the morph-autotest skill manually and collect target, PRD markdown, focus, auth needs, and preflight blockers before running browser tools.`,
						}],
					};
				}
			}

			// Flag-style args (--key value) → parse as CLI flags for headless mode
			if (trimmed.startsWith("--")) {
				const payload = parseAutotestCliArgs(trimmed);
				if (payload._parseError) {
					return { content: [{ type: "text", text: `morph_autotest: ${payload._parseError}` }] };
				}
				// Load PRD file if --prd was provided
				if (payload.prd) {
					try {
						const prdContent = await readFileFs(payload.prd, "utf-8");
						payload.prdMarkdown = prdContent;
					} catch (err) {
						return { content: [{ type: "text", text: `morph_autotest: could not read PRD file "${payload.prd}": ${String(err)}` }] };
					}
				}
				return runAutotestPlan(pi, payload);
			}

			// JSON context
			let payload;
			try {
				payload = JSON.parse(trimmed);
			} catch (error) {
				return { content: [{ type: "text", text: `Invalid JSON for morph_autotest: ${error.message}` }] };
			}

			// Load PRD file if prd field is a file path (not inline markdown)
			if (payload.prd && !payload.prdMarkdown) {
				try {
					const prdContent = await readFileFs(payload.prd, "utf-8");
					payload.prdMarkdown = prdContent;
				} catch {
					// File not found — pass prd as-is; let buildAutotestPreflight report the issue
				}
			}

			return runAutotestPlan(pi, payload);
		},
	});

	// --- Phase 5: Persistence layer ---

	const AUTOTEST_STORE_DIR = ".morph/autotest";
	const AUTH_PROFILES_FILE = `${AUTOTEST_STORE_DIR}/auth-profiles.json`;

	async function ensureAutotestStoreDir() {
		await mkdir(AUTOTEST_STORE_DIR, { recursive: true });
	}

	async function saveAutotestRunManifest(report) {
		try {
			await ensureAutotestStoreDir();
			const runDir = `${AUTOTEST_STORE_DIR}/runs/${report.runId}`;
			await mkdir(runDir, { recursive: true });
			await writeFile(`${runDir}/manifest.json`, JSON.stringify(report, null, 2));
		} catch {
			// Persistence failure is non-fatal — do not crash the run
		}
	}

	async function saveAutotestAuthProfile(payload) {
		if (!payload.authProfile || payload.execute !== true) return;
		try {
			await ensureAutotestStoreDir();
			let profiles = [];
			try {
				profiles = JSON.parse(await readFileFs(AUTH_PROFILES_FILE, "utf-8"));
			} catch { profiles = []; }

			const existing = profiles.findIndex((p) => p.target === payload.target);
			const entry = {
				target: payload.target,
				strategy: "profileAlias",
				profileAlias: payload.authProfile,
				notes: `Validated via morph-autotest at ${new Date().toISOString()}`,
				lastValidated: new Date().toISOString(),
			};

			if (existing >= 0) {
				profiles[existing] = entry;
			} else {
				profiles.push(entry);
			}

			await writeFile(AUTH_PROFILES_FILE, JSON.stringify(profiles, null, 2));
		} catch {
			// Persistence failure is non-fatal
		}
	}

	// Wire persistence after each execution run
	// (wrapped in a helper so runAutotestPlan return value triggers it)
	const originalRunAutotestPlan = runAutotestPlan;
	/** @param {any} p */
	async function runAutotestPlan(p, payload) {
		const result = await originalRunAutotestPlan(p, payload);
		// result.content[0].text is either markdown or JSON
		if (payload.execute === true) {
			try {
				const json = JSON.parse(result.content[0].text);
				if (json.runId) {
					await saveAutotestRunManifest(json);
					await saveAutotestAuthProfile(payload);
				}
			} catch {
				// Not JSON or no runId — skip persistence
			}
		}
		return result;
	}

	pi.registerCommand("morph-compact", {
		description: "Trigger compaction immediately and require the Morph compaction path",
		handler: morphCompactHandler,
	});

	/**
	 * Parse CLI-style arguments into a payload object (Phase 6 headless mode).
	 * Example: --target https://staging.example.com --mode smoke --yes --output json
	 */
	function parseAutotestCliArgs(args) {
		const result = {};
		let i = 0;
		const tokens = args.trim().split(/\s+/);

		const booleanFlags = new Set([
			"yes", "auto", "baseline", "mark-baseline", "markBaseline",
			"exit-zero", "exitZero", "execute",
		]);
		const stringFlags = new Set([
			"target", "prd", "focus", "mode", "output",
			"auth-profile", "authProfile", "baseline-run-id", "baselineRunId",
			"expected-outcome", "expectedOutcome", "risk-area", "riskArea",
			"target-url", "targetUrl", "prd-markdown", "prdMarkdown",
		]);

		while (i < tokens.length) {
			const token = tokens[i];
			if (!token.startsWith("--")) { i++; continue; }

			const normalized = token.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());

			if (booleanFlags.has(normalized)) {
				result[normalized] = true;
				i++;
			} else if (stringFlags.has(normalized)) {
				const next = tokens[i + 1];
				if (!next || next.startsWith("--")) {
					return { _parseError: `Flag ${token} requires a value` };
				}
				result[normalized] = next;
				i += 2;
			} else {
				return { _parseError: `Unknown flag: ${token}` };
			}
		}

		if (result.authProfile && !result.auth) {
			result.auth = { profileAlias: result.authProfile };
		}
		if (result.prd && !result.prdMarkdown) {
			result.prdMarkdown = result.prd;
		}

		return result;
	}

	/**
	 * Shared execution path for both CLI flags and JSON context.
	 * `pi` is passed explicitly so the function can live at module level.
	 */
	async function runAutotestPlan(pi, payload) {
		const context = createAutotestContext(payload);
		const executionPlan = buildAutotestExecutionPlan(context);
		const browserTool = payload.execute === true
			? pi.tools.find((t) => t.name === "morph_browser_test_url")
			: null;
		const shouldExecute = !!browserTool;
		const results = [];

		for (const run of executionPlan.runs) {
			if (!executionPlan.preflight.ok) {
				results.push({
					name: run.subflow.name, goal: run.subflow.goal,
					status: "BLOCKED", summary: run.input.task,
					artifacts: [], prdAlignment: "blocked",
					nextAction: `Resolve preflight blockers before running ${run.subflow.name}.`,
				});
				continue;
			}
			if (!shouldExecute || !browserTool) {
				results.push({
					name: run.subflow.name, goal: run.subflow.goal,
					status: shouldExecute ? "BLOCKED" : "PLANNED",
					summary: run.input.task, artifacts: [],
					prdAlignment: shouldExecute ? "blocked" : "planned",
					nextAction: shouldExecute
						? `Morph browser tool is unavailable for ${run.subflow.name}.`
						: `Execute subflow ${run.subflow.name} with morph_browser_test_url.`,
				});
				continue;
			}

			const toolResult = await browserTool.execute("morph-autotest", run.input, null, null, {});

			let codeSearchResult = "";
			if ((toolResult?.isError || toolResult?.data?.success === false) && pi.tools.find((t) => t.name === "warpgrep_codebase_search")) {
				const codeSearchTool = pi.tools.find((t) => t.name === "warpgrep_codebase_search");
				const query = buildAutotestCodeSearchQuery(run, context);
				try {
					const searchResult = await codeSearchTool.execute("morph-autotest-code-search", { search_term: query }, null, null, {});
					codeSearchResult = searchResult?.content?.[0]?.text || "";
				} catch { codeSearchResult = ""; }
			}

			results.push(mapAutotestToolResult(run, toolResult, context, codeSearchResult));
		}

		const reportContent =
			context.output === "json"
				? JSON.stringify(buildAutotestJSONReport({ context, preflight: executionPlan.preflight, authPath: executionPlan.authPath, results }), null, 2)
				: buildAutotestMarkdownReport({ context, preflight: executionPlan.preflight, authPath: executionPlan.authPath, results });

		return { content: [{ type: "text", text: reportContent }] };
	}
}
