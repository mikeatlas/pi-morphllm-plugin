import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_STATS_HOST = "127.0.0.1";
const DEFAULT_STATS_PORT = 47631;
const DEFAULT_STATS_RETENTION_DAYS = 30;
const DEFAULT_STATS_STORAGE_PATH = path.resolve(
	os.homedir(),
	".pi/agent/morph-stats.jsonl",
);
const statsFileQueues = new Map();
const STATS_LOCK_RETRY_MS = 25;
const STATS_LOCK_TIMEOUT_MS = 5000;
const STATS_STALE_LOCK_MS = 30000;
const SERVER_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function formatNumber(value) {
	return new Intl.NumberFormat("en-US").format(Number(value || 0));
}

function formatDateTime(value, timeZone = SERVER_TIME_ZONE) {
	if (!value) return "-";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "-";
	return new Intl.DateTimeFormat("en-US", {
		year: "numeric",
		month: "short",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		timeZone,
		timeZoneName: "short",
	}).format(date);
}

function formatRelativeTime(value) {
	if (!value) return "-";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "-";
	const diffMs = Date.now() - date.getTime();
	const diffMinutes = Math.round(diffMs / 60000);
	if (Math.abs(diffMinutes) < 1) return "now";
	if (Math.abs(diffMinutes) < 60) return `${diffMinutes}m ago`;
	const diffHours = Math.round(diffMinutes / 60);
	if (Math.abs(diffHours) < 24) return `${diffHours}h ago`;
	const diffDays = Math.round(diffHours / 24);
	return `${diffDays}d ago`;
}

function formatHumanTime(value, options = {}) {
	if (!value) return "-";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "-";
	const maxRelativeHours = Number.isFinite(options.maxRelativeHours)
		? Number(options.maxRelativeHours)
		: 24;
	const diffMs = Math.abs(Date.now() - date.getTime());
	if (diffMs < maxRelativeHours * 60 * 60 * 1000) {
		return formatRelativeTime(date);
	}
	return formatDateTime(date, options.timeZone || SERVER_TIME_ZONE);
}

function suffixKey(apiKey) {
	if (!apiKey) return "unknown";
	const raw = String(apiKey).trim();
	return raw.slice(-10) || raw;
}

function inferProjectName(rootPath) {
	if (!rootPath) return "unknown-project";
	return path.basename(rootPath) || rootPath;
}

function normalizeStoragePath(storagePath) {
	if (!storagePath) return DEFAULT_STATS_STORAGE_PATH;
	if (storagePath.startsWith("~/")) {
		return path.resolve(os.homedir(), storagePath.slice(2));
	}
	return path.isAbsolute(storagePath)
		? storagePath
		: path.resolve(process.cwd(), storagePath);
}

function ensureStatsConfig(raw = {}) {
	return {
		enabled: raw.enabled === true,
		host:
			typeof raw.host === "string" && raw.host.trim().length > 0
				? raw.host.trim()
				: DEFAULT_STATS_HOST,
		port: Number.isInteger(raw.port) && raw.port > 0 ? raw.port : DEFAULT_STATS_PORT,
		token:
			typeof raw.token === "string" && raw.token.trim().length > 0
				? raw.token.trim()
				: "",
		autoOpen: raw.autoOpen !== false,
		storagePath: normalizeStoragePath(raw.storagePath),
		retentionDays:
			Number.isFinite(Number(raw.retentionDays)) && Number(raw.retentionDays) > 0
				? Number(raw.retentionDays)
				: DEFAULT_STATS_RETENTION_DAYS,
		getRuntimeStatus:
			typeof raw.getRuntimeStatus === "function" ? raw.getRuntimeStatus : null,
	};
}

export function buildStatsDashboardConfig(raw = {}) {
	return ensureStatsConfig(raw);
}

export function buildStableStatsToken() {
	return crypto.randomBytes(18).toString("hex");
}

export function buildApiKeyId(apiKey) {
	return `...${suffixKey(apiKey)}`;
}

export function buildProjectInfo(cwd) {
	const root = cwd || process.cwd();
	return {
		project: inferProjectName(root),
		root,
	};
}

export function buildStatsEvent({
	kind,
	tool,
	status,
	cwd,
	apiKey,
	details = {},
	error,
}) {
	const projectInfo = buildProjectInfo(cwd);
	const event = {
		ts: new Date().toISOString(),
		kind,
		tool,
		status,
		project: projectInfo.project,
		root: projectInfo.root,
		apiKeyId: buildApiKeyId(apiKey),
	};

	if (details.path) {
		event.file = details.path;
		event.folder = path.dirname(details.path);
	}
	if (details.repository) {
		event.repository = details.repository;
	}
	if (details.searchTerm) {
		event.searchTerm = details.searchTerm;
	}
	if (details.linesAdded !== undefined) event.linesAdded = details.linesAdded;
	if (details.linesRemoved !== undefined) event.linesRemoved = details.linesRemoved;
	if (details.linesModified !== undefined)
		event.linesModified = details.linesModified;
	if (details.messageCount !== undefined) event.messageCount = details.messageCount;
	if (details.inputChars !== undefined) event.inputChars = details.inputChars;
	if (details.outputChars !== undefined) event.outputChars = details.outputChars;
	if (details.savedChars !== undefined) event.savedChars = details.savedChars;
	if (error) event.error = String(error);

	return event;
}

export async function readStatsEvents(storagePath) {
	try {
		const raw = await readFile(storagePath, "utf8");
		return raw
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => {
				try {
					return JSON.parse(line);
				} catch {
					return null;
				}
			})
			.filter(Boolean);
	} catch {
		return [];
	}
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildStatsLockPath(storagePath) {
	return `${storagePath}.lock`;
}

function buildStatsLockContent() {
	return JSON.stringify({ pid: process.pid, createdAt: Date.now() });
}

function isProcessAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = error && typeof error === "object" ? error.code : undefined;
		return code === "EPERM";
	}
}

async function clearStaleStatsLock(lockPath) {
	try {
		const raw = await readFile(lockPath, "utf8");
		const parsed = JSON.parse(raw);
		const createdAt = Number(parsed?.createdAt);
		const pid = Number(parsed?.pid);
		const isStaleByAge = !Number.isFinite(createdAt) || Date.now() - createdAt > STATS_STALE_LOCK_MS;
		const isStaleByPid = !isProcessAlive(pid);
		if (isStaleByAge || isStaleByPid) {
			await rm(lockPath, { force: true }).catch(() => {});
			return true;
		}
	} catch {
		await rm(lockPath, { force: true }).catch(() => {});
		return true;
	}
	return false;
}

async function withStatsFileLock(storagePath, operation) {
	const lockPath = buildStatsLockPath(storagePath);
	const start = Date.now();
	let handle = null;
	while (true) {
		try {
			await mkdir(path.dirname(lockPath), { recursive: true });
			handle = await open(lockPath, "wx");
			await handle.writeFile(buildStatsLockContent(), "utf8");
			break;
		} catch (error) {
			if (handle) {
				await handle.close().catch(() => {});
				handle = null;
			}
			const code = error && typeof error === "object" ? error.code : undefined;
			if (code !== "EEXIST") {
				throw error;
			}
			const cleared = await clearStaleStatsLock(lockPath);
			if (!cleared && Date.now() - start >= STATS_LOCK_TIMEOUT_MS) {
				throw new Error(`Timed out waiting for Morph stats lock: ${lockPath}`);
			}
			await sleep(STATS_LOCK_RETRY_MS);
			continue;
		}
	}

	try {
		return await operation();
	} finally {
		if (handle) {
			await handle.close().catch(() => {});
		}
		await rm(lockPath, { force: true }).catch(() => {});
	}
}

export async function writeStatsEvents(storagePath, events) {
	await mkdir(path.dirname(storagePath), { recursive: true });
	const content = events.length
		? `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
		: "";
	const tempPath = `${storagePath}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tempPath, content, "utf8");
	await rename(tempPath, storagePath);
}

function queueStatsFileOperation(storagePath, operation) {
	const previous = statsFileQueues.get(storagePath) || Promise.resolve();
	const next = previous
		.catch(() => {})
		.then(operation)
		.finally(() => {
			if (statsFileQueues.get(storagePath) === next) {
				statsFileQueues.delete(storagePath);
			}
		});
	statsFileQueues.set(storagePath, next);
	return next;
}

async function cleanupExpiredStatsUnlocked(storagePath, retentionDays) {
	const events = await readStatsEvents(storagePath);
	if (events.length === 0) return { removed: 0, kept: 0 };
	const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
	const filtered = events.filter((event) => {
		const ts = new Date(event.ts).getTime();
		return Number.isFinite(ts) && ts >= cutoff;
	});
	if (filtered.length !== events.length) {
		await writeStatsEvents(storagePath, filtered);
	}
	return { removed: events.length - filtered.length, kept: filtered.length };
}

export async function cleanupExpiredStats(storagePath, retentionDays) {
	return queueStatsFileOperation(storagePath, () =>
		withStatsFileLock(storagePath, () =>
			cleanupExpiredStatsUnlocked(storagePath, retentionDays),
		),
	);
}

export async function appendStatsEvent(storagePath, event, retentionDays) {
	return queueStatsFileOperation(storagePath, () =>
		withStatsFileLock(storagePath, async () => {
			const events = await readStatsEvents(storagePath);
			const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
			const filtered = events.filter((entry) => {
				const ts = new Date(entry.ts).getTime();
				return Number.isFinite(ts) && ts >= cutoff;
			});
			filtered.push(event);
			await writeStatsEvents(storagePath, filtered);
			return { removed: events.length - filtered.length, kept: filtered.length };
		}),
	);
}

export function summarizeStats(events) {
	const summary = {
		totalCalls: 0,
		successCount: 0,
		failureCount: 0,
		compactSavingsChars: 0,
		totalEditedFiles: 0,
		lastActivityAt: null,
		projects: [],
		apiKeys: [],
		recentEvents: [],
	};

	const projectMap = new Map();
	const apiKeyMap = new Map();
	const seenFiles = new Set();
	const activityMap = new Map();

	for (const event of events) {
		summary.totalCalls += 1;
		if (event.status === "ok") summary.successCount += 1;
		else summary.failureCount += 1;
		if (event.savedChars) summary.compactSavingsChars += Number(event.savedChars) || 0;
		if (!summary.lastActivityAt || new Date(event.ts) > new Date(summary.lastActivityAt)) {
			summary.lastActivityAt = event.ts;
		}

		const projectKey = `${event.project}::${event.root}`;
		if (!projectMap.has(projectKey)) {
			projectMap.set(projectKey, {
				project: event.project,
				root: event.root,
				totalCalls: 0,
				successCount: 0,
				failureCount: 0,
				compactSavingsChars: 0,
				lastActivityAt: null,
				files: new Map(),
			});
		}
		const project = projectMap.get(projectKey);
		project.totalCalls += 1;
		if (event.status === "ok") project.successCount += 1;
		else project.failureCount += 1;
		if (event.savedChars) project.compactSavingsChars += Number(event.savedChars) || 0;
		if (!project.lastActivityAt || new Date(event.ts) > new Date(project.lastActivityAt)) {
			project.lastActivityAt = event.ts;
		}

		if (event.file) {
			const uniqueFileKey = `${projectKey}::${event.file}`;
			seenFiles.add(uniqueFileKey);
			if (!project.files.has(event.file)) {
				project.files.set(event.file, {
					file: event.file,
					folder: event.folder || path.dirname(event.file),
					editCount: 0,
					lastTouchedAt: null,
					lastStatus: event.status,
				});
			}
			const fileEntry = project.files.get(event.file);
			fileEntry.editCount += 1;
			fileEntry.lastStatus = event.status;
			if (!fileEntry.lastTouchedAt || new Date(event.ts) > new Date(fileEntry.lastTouchedAt)) {
				fileEntry.lastTouchedAt = event.ts;
			}
		}

		if (event.apiKeyId) {
			if (!apiKeyMap.has(event.apiKeyId)) {
				apiKeyMap.set(event.apiKeyId, {
					apiKeyId: event.apiKeyId,
					hits: 0,
					successCount: 0,
					failureCount: 0,
					lastUsedAt: null,
				});
			}
			const keyEntry = apiKeyMap.get(event.apiKeyId);
			keyEntry.hits += 1;
			if (event.status === "ok") keyEntry.successCount += 1;
			else keyEntry.failureCount += 1;
			if (!keyEntry.lastUsedAt || new Date(event.ts) > new Date(keyEntry.lastUsedAt)) {
				keyEntry.lastUsedAt = event.ts;
			}
		}
	}

	const sortedEvents = [...events].sort((a, b) => new Date(b.ts) - new Date(a.ts));
	summary.totalEditedFiles = seenFiles.size;
	summary.projects = [...projectMap.values()]
		.map((project) => ({
			...project,
			files: [...project.files.values()].sort(
				(a, b) => new Date(b.lastTouchedAt || 0) - new Date(a.lastTouchedAt || 0),
			),
		}))
		.sort((a, b) => new Date(b.lastActivityAt || 0) - new Date(a.lastActivityAt || 0));
	summary.apiKeys = [...apiKeyMap.values()].sort((a, b) => b.hits - a.hits);
	summary.recentEvents = sortedEvents;
	return summary;
}

function renderProjectCard(project) {
	const fileRows = project.files.length
		? project.files
				.map(
					(file) => `
					<tr>
						<td><code>${escapeHtml(file.file)}</code></td>
						<td><code>${escapeHtml(file.folder)}</code></td>
						<td>${formatNumber(file.editCount)}</td>
						<td>${escapeHtml(file.lastStatus)}</td>
						<td title="${escapeHtml(formatDateTime(file.lastTouchedAt))}">${escapeHtml(formatHumanTime(file.lastTouchedAt))}</td>
					</tr>`,
				)
				.join("")
		: `<tr><td colspan="5" class="empty">No edited files recorded.</td></tr>`;

	const searchBlob = [
		project.project,
		project.root,
		...project.files.flatMap((file) => [file.file, file.folder, file.lastStatus]),
	]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
	const statuses = [...new Set(project.files.map((file) => file.lastStatus).filter(Boolean))].join(" ");

	return `
	<section
		class="card project-card"
		data-project="${escapeHtml(project.project || "")}" 
		data-search="${escapeHtml(searchBlob)}"
		data-statuses="${escapeHtml(statuses)}"
		data-total-calls="${escapeHtml(String(project.totalCalls || 0))}"
		data-file-count="${escapeHtml(String(project.files.length || 0))}"
		data-last-activity-ts="${escapeHtml(project.lastActivityAt || "")}" 
	>
		<div class="card-head">
			<div>
				<p class="eyebrow">Project / Repo / Folder</p>
				<h2>${escapeHtml(project.project)}</h2>
				<p class="muted"><code>${escapeHtml(project.root)}</code></p>
			</div>
			<div class="stat-group">
				<div class="mini-stat"><span>Calls</span><strong>${formatNumber(project.totalCalls)}</strong></div>
				<div class="mini-stat"><span>Files</span><strong>${formatNumber(project.files.length)}</strong></div>
				<div class="mini-stat"><span>Saved</span><strong>${formatNumber(project.compactSavingsChars)}</strong></div>
				<div class="mini-stat"><span>Last</span><strong>${escapeHtml(formatHumanTime(project.lastActivityAt))}</strong></div>
			</div>
		</div>
		<div class="table-wrap">
			<table>
				<thead>
					<tr><th>Edited file</th><th>Folder</th><th>Edits</th><th>Status</th><th>Last touched</th></tr>
				</thead>
				<tbody>${fileRows}</tbody>
			</table>
		</div>
	</section>`;
}

function renderApiKeyRows(summary) {
	if (summary.apiKeys.length === 0) {
		return `<p class="muted">No API key usage recorded yet.</p>`;
	}
	return `
		<div class="table-wrap">
			<table>
				<thead>
					<tr><th>Key suffix</th><th>Hits</th><th>OK</th><th>Fail</th><th>Last used</th></tr>
				</thead>
				<tbody id="api-keys-body">
					${summary.apiKeys
						.map(
							(item) => `
							<tr
								data-key="${escapeHtml(item.apiKeyId)}"
								data-hits="${escapeHtml(String(item.hits || 0))}"
								data-ok="${escapeHtml(String(item.successCount || 0))}"
								data-fail="${escapeHtml(String(item.failureCount || 0))}"
								data-last-used-ts="${escapeHtml(item.lastUsedAt || "")}" 
							>
								<td><code>${escapeHtml(item.apiKeyId)}</code></td>
								<td>${formatNumber(item.hits)}</td>
								<td>${formatNumber(item.successCount)}</td>
								<td>${formatNumber(item.failureCount)}</td>
								<td>${escapeHtml(formatDateTime(item.lastUsedAt))}</td>
							</tr>`,
						)
						.join("")}
				</tbody>
			</table>
		</div>`;
}

function buildRecentRowSearchBlob(event) {
	const target = event.file || event.repository || "-";
	return [
		event.tool,
		event.status,
		event.project,
		target,
		event.apiKeyId,
		event.searchTerm,
	]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
}

function buildRecentRowMarkup(event) {
	const target = event.file || event.repository || "-";
	const searchBlob = buildRecentRowSearchBlob(event);
	return `
		<tr
			data-tool="${escapeHtml(event.tool || "")}" 
			data-status="${escapeHtml(event.status || "")}" 
			data-project="${escapeHtml(event.project || "")}" 
			data-key="${escapeHtml(event.apiKeyId || "")}" 
			data-search="${escapeHtml(searchBlob)}"
			data-ts="${escapeHtml(event.ts || "")}" 
		>
			<td>${escapeHtml(formatDateTime(event.ts))}</td>
			<td><code>${escapeHtml(event.tool)}</code></td>
			<td>${escapeHtml(event.status)}</td>
			<td>${escapeHtml(event.project)}</td>
			<td><code>${escapeHtml(target)}</code></td>
			<td><code>${escapeHtml(event.apiKeyId || "-")}</code></td>
		</tr>`;
}

function renderRecentRows(summary) {
	if (summary.recentEvents.length === 0) {
		return `<tr><td colspan="6" class="empty">No recent activity yet.</td></tr>`;
	}
	return summary.recentEvents.map(buildRecentRowMarkup).join("");
}

function renderSummarySnapshot(summary, options) {
	return JSON.stringify({ summary, options }).replace(/</g, "\\u003c");
}

export function renderStatsDashboard(summary, options) {
	const serverTimeZone = options.timeZone || SERVER_TIME_ZONE;
	const proactiveAutoCompact = options.runtimeStatus?.proactiveAutoCompact || "unknown";
	const projectCards = summary.projects.length
		? summary.projects.map(renderProjectCard).join("\n")
		: `<section class="card"><p class="muted">No Morph stats recorded yet.</p></section>`;
	const projectOptions = summary.projects
		.map((project) => project.project)
		.filter(Boolean)
		.filter((value, index, list) => list.indexOf(value) === index)
		.sort((a, b) => a.localeCompare(b))
		.map((project) => `<option value="${escapeHtml(project)}">${escapeHtml(project)}</option>`)
		.join("");
	const toolOptions = summary.recentEvents
		.map((event) => event.tool)
		.filter(Boolean)
		.filter((value, index, list) => list.indexOf(value) === index)
		.sort((a, b) => a.localeCompare(b))
		.map((tool) => `<option value="${escapeHtml(tool)}">${escapeHtml(tool)}</option>`)
		.join("");
	const keyOptions = summary.apiKeys
		.map((item) => item.apiKeyId)
		.filter(Boolean)
		.map((key) => `<option value="${escapeHtml(key)}">${escapeHtml(key)}</option>`)
		.join("");
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>Morph Stats Dashboard</title>
	<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230b0d10'/%3E%3Crect x='14' y='14' width='22' height='22' fill='none' stroke='%23c8d4e3' stroke-width='3'/%3E%3Crect x='28' y='28' width='22' height='22' fill='none' stroke='%23f4f5f7' stroke-width='3'/%3E%3C/svg%3E" />
	<style>
		@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,ital,wght@9..144,0,400;9..144,1,400&family=Geist:wght@400;500&family=Geist+Mono:wght@400;500&display=swap');
		:root {
			--bg:#0b0d10; --bg-2:#0f1216; --surface:#14181d; --surface-2:#1a1f25;
			--fg:#f4f5f7; --fg-soft:rgba(244,245,247,0.66); --fg-muted:rgba(244,245,247,0.42);
			--hairline:rgba(244,245,247,0.08); --hairline-2:rgba(244,245,247,0.16);
			--accent:#c8d4e3; --accent-2:#7c8a9d; --ok:#6bd29a; --warn:#e8b66a; --bad:#e98091; --info:#8fb6e8;
		}
		* { box-sizing: border-box; }
		body { margin:0; background:var(--bg); color:var(--fg); font-family:'Geist',sans-serif; }
		.wrap { max-width:1200px; margin:0 auto; padding:0 24px; width:100%; }
		@media (max-width: 640px) { .wrap { padding:0 18px; } }
		.hero, .quote, .cta { position:relative; }
		.dotgrid {
			position:absolute; inset:0; pointer-events:none;
			background-image: radial-gradient(circle, rgba(244,245,247,0.08) 1px, transparent 1px);
			background-size:22px 22px;
			mask-image: radial-gradient(ellipse 80% 70% at 50% 40%, black 40%, transparent 100%);
		}
		nav { position:sticky; top:0; z-index:10; backdrop-filter: blur(10px); background:rgba(11,13,16,0.86); border-bottom:1px solid var(--hairline); }
		nav .wrap { display:flex; align-items:center; justify-content:space-between; min-height:64px; gap:16px; }
		.brand { display:flex; gap:12px; align-items:center; font-family:'Geist Mono',monospace; letter-spacing:.14em; text-transform:uppercase; font-size:12px; }
		.mark { position:relative; width:18px; height:18px; }
		.mark::before, .mark::after { content:''; position:absolute; border:1px solid var(--hairline-2); width:12px; height:12px; }
		.mark::before { top:0; left:0; }
		.mark::after { right:0; bottom:0; }
		section { padding:22px 0; }
		.hero { padding:30px 0 18px; }
		.hero-grid, .top-grid { display:grid; grid-template-columns:1.2fr .8fr; gap:20px; position:relative; }
		@media (max-width: 900px) { .hero-grid, .top-grid { grid-template-columns:1fr; } }
		h1, h2, h3 { font-family:'Fraunces',serif; font-weight:400; margin:0; text-wrap:balance; }
		h1 { font-size:clamp(2rem, 6.4vw, 3.6rem); line-height:1.02; }
		h2 { font-size:clamp(1.9rem, 3.2vw, 2.7rem); line-height:1.08; }
		h1 em, h2 em { color:var(--accent); font-style:italic; }
		p { color:var(--fg-soft); line-height:1.6; }
		.eyebrow, .muted, code, th, label, select, input, button { font-family:'Geist Mono',monospace; font-size:12px; letter-spacing:.16em; text-transform:uppercase; }
		.eyebrow { color:var(--accent-2); margin-bottom:10px; }
		.muted { color:var(--fg-muted); text-transform:none; letter-spacing:normal; }
		.card { background:var(--surface); border:1px solid var(--hairline); border-radius:18px; padding:16px; position:relative; overflow:hidden; }
		.status-card .row, .mini-stat { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-top:1px solid var(--hairline); }
		.status-card .row:first-child { border-top:0; }
		.grid-4 { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:16px; }
		@media (max-width: 900px) { .grid-4 { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
		.stat { padding:18px; background:var(--surface); border:1px solid var(--hairline); border-radius:18px; }
		.stat strong { display:block; font-family:'Fraunces',serif; font-size:clamp(2rem, 4vw, 3rem); font-weight:400; margin-top:8px; }
		.segctl { background:var(--surface); border:1px solid var(--hairline-2); border-radius:8px; padding:3px; display:inline-flex; gap:6px; }
		.seg { height:28px; padding:0 14px; border-radius:6px; color:var(--fg-soft); display:flex; align-items:center; }
		.seg.on { background:var(--bg); color:var(--fg); }
		.card-head { display:flex; justify-content:space-between; gap:16px; align-items:flex-start; margin-bottom:12px; }
		@media (max-width: 900px) { .card-head { flex-direction:column; } }
		.stat-group { display:grid; grid-template-columns:repeat(2, minmax(120px, 1fr)); gap:12px; width:min(100%, 420px); }
		.table-wrap { overflow:auto; border:1px solid var(--hairline); border-radius:14px; background:var(--bg-2); }
		table { width:100%; border-collapse:collapse; min-width:760px; }
		th, td { text-align:left; padding:14px 16px; border-top:1px solid var(--hairline); min-width:0; }
		th { color:var(--fg-muted); background:rgba(255,255,255,0.01); }
		td { color:var(--fg-soft); }
		td code, .muted code { text-transform:none; letter-spacing:normal; font-size:12px; color:var(--fg); }
		.empty { color:var(--fg-muted); }
		.stack { display:grid; gap:12px; }
		.control-matrix { display:grid; grid-template-columns:1.15fr .85fr; gap:12px; }
		@media (max-width: 980px) { .control-matrix { grid-template-columns:1fr; } }
		.command-bar {
			display:flex; align-items:center; gap:12px; min-height:54px; padding:8px 12px;
			background:var(--bg-2); border:1px solid var(--hairline-2); border-radius:16px;
		}
		.command-icon {
			width:34px; height:34px; border-radius:10px; display:grid; place-items:center;
			background:linear-gradient(180deg, rgba(200,212,227,0.1), rgba(200,212,227,0.03));
			border:1px solid var(--hairline-2); color:var(--accent); font-size:14px;
		}
		.command-bar input {
			flex:1; min-width:0; background:transparent; border:0; outline:none; color:var(--fg);
			font-family:'Geist',sans-serif; font-size:15px; letter-spacing:-0.01em;
		}
		.command-hint { white-space:nowrap; color:var(--fg-muted); font-size:12px; }
		@media (max-width: 640px) { .command-hint { display:none; } }
		.control-card { display:grid; gap:12px; padding:14px; background:var(--surface); border:1px solid var(--hairline); border-radius:18px; }
		.control-card-head { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; }
		.control-card-head p { margin:0; max-width:44ch; }
		.filters { display:grid; gap:10px; grid-template-columns:repeat(2, minmax(0, 1fr)); }
		@media (max-width: 640px) { .filters { grid-template-columns:1fr; } }
		.control { display:grid; gap:8px; min-width:0; }
		.control label { color:var(--fg-muted); transition: color 180ms ease; }
		.control input, .control select {
			width:100%; height:40px; background:var(--bg-2); color:var(--fg); border:1px solid var(--hairline-2);
			border-radius:12px; padding:0 12px; text-transform:none; letter-spacing:.03em; font-size:13px;
			transition: border-color 180ms ease, background 180ms ease, box-shadow 180ms ease;
		}
		.control.active label { color:var(--accent); }
		.control.active input, .control.active select {
			background:linear-gradient(180deg, rgba(200,212,227,0.08), rgba(200,212,227,0.02));
			border-color:rgba(200,212,227,0.4);
			box-shadow:0 0 0 1px rgba(200,212,227,0.12) inset;
		}
		.toolbar { display:flex; justify-content:space-between; gap:16px; align-items:flex-end; flex-wrap:wrap; }
		.results-meta { color:var(--fg-muted); font-size:13px; }
		.live-dot { display:inline-flex; align-items:center; gap:8px; }
		.live-dot::before {
			content:""; width:8px; height:8px; border-radius:999px; background:var(--ok);
			box-shadow:0 0 0 4px rgba(107,210,154,0.12);
		}
		.active-summary {
			display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:12px;
		}
		@media (max-width: 900px) { .active-summary { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
		@media (max-width: 520px) { .active-summary { grid-template-columns:1fr; } }
		.summary-pill {
			padding:10px 12px; border-radius:14px; background:var(--bg-2); border:1px solid var(--hairline);
		}
		.summary-pill span { display:block; color:var(--fg-muted); font-size:11px; letter-spacing:.14em; text-transform:uppercase; }
		.summary-pill strong { display:block; margin-top:8px; color:var(--fg); font-size:14px; font-weight:500; }
		.section-shell { display:grid; gap:16px; }
		#projects-list { display:grid; gap:14px; }
		.pagination-bar { display:flex; justify-content:space-between; gap:10px; align-items:center; flex-wrap:wrap; margin-top:10px; }
		.pagination-group { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
		.pagination-label { color:var(--fg-muted); font-size:12px; }
		.pagination-select {
			height:34px; min-width:72px; background:var(--bg-2); color:var(--fg); border:1px solid var(--hairline-2);
			border-radius:10px; padding:0 30px 0 10px; text-transform:none; letter-spacing:.03em; font-size:12px;
		}
		.pagination-button {
			height:34px; min-width:56px; background:var(--bg-2); color:var(--fg); border:1px solid var(--hairline-2); border-radius:10px; padding:0 10px; cursor:pointer;
			transition: border-color 180ms ease, background 180ms ease, color 180ms ease;
		}
		.pagination-button[disabled] { opacity:.45; cursor:not-allowed; }
		.hidden { display:none !important; }
		.footer-note { color:var(--fg-muted); font-size:14px; }
	</style>
</head>
<body>
	<nav>
		<div class="wrap">
			<div class="brand"><span class="mark"></span> Morph Stats</div>
			<div class="segctl"><span class="seg on">Live</span><span class="seg">30d retention</span></div>
		</div>
	</nav>
	<section class="hero">
		<div class="dotgrid"></div>
		<div class="wrap hero-grid">
			<div>
				<p class="eyebrow">Operational dashboard</p>
				<h1>Track <em>Morph</em> usage, compaction savings, and edited files by project.</h1>
				<p>Auto-run dashboard for local and SSH workflows. Tokenized access, 30-day retention, and project-first grouping keep the data readable without turning the plugin into a full monitoring stack.</p>
			</div>
			<div class="card status-card" id="status-card">
				<div class="row"><span class="muted">Host</span><strong>${escapeHtml(options.host)}</strong></div>
				<div class="row"><span class="muted">Port</span><strong>${escapeHtml(String(options.port))}</strong></div>
				<div class="row"><span class="muted">Storage</span><strong><code>${escapeHtml(options.storagePath)}</code></strong></div>
				<div class="row"><span class="muted">Auto compact</span><strong>${escapeHtml(proactiveAutoCompact)}</strong></div>
				<div class="row"><span class="muted">Last activity</span><strong title="${escapeHtml(formatDateTime(summary.lastActivityAt, serverTimeZone))}">${escapeHtml(formatHumanTime(summary.lastActivityAt, { timeZone: serverTimeZone }))}</strong></div>
				<div class="row"><span class="muted">Timezone</span><strong>${escapeHtml(serverTimeZone)}</strong></div>
			</div>
		</div>
	</section>
	<section>
		<div class="wrap grid-4" id="stats-metrics-grid">
			<div class="stat"><span class="muted">Total calls</span><strong>${formatNumber(summary.totalCalls)}</strong></div>
			<div class="stat"><span class="muted">Success</span><strong>${formatNumber(summary.successCount)}</strong></div>
			<div class="stat"><span class="muted">Compact savings</span><strong>${formatNumber(summary.compactSavingsChars)}</strong></div>
			<div class="stat"><span class="muted">Edited files</span><strong>${formatNumber(summary.totalEditedFiles)}</strong></div>
		</div>
	</section>
	<section>
		<div class="wrap stack">
			<section class="card section-shell">
				<div class="toolbar">
					<div>
						<p class="eyebrow">Explore activity</p>
						<h2>Operate the <em>dashboard</em> like a query surface.</h2>
						<p>Search first, then tighten the view with scoped filters and sorting. The layout is optimized for scanning large activity logs without losing the editorial rhythm.</p>
					</div>
					<p class="results-meta live-dot" id="filter-meta">Showing all projects and recent events.</p>
				</div>
				<div class="command-bar">
					<div class="command-icon">/</div>
					<input id="stats-search" type="search" placeholder="Search project, file, repo, key suffix, or tool" />
					<div class="command-hint">type to refine live</div>
				</div>
				<div class="control-matrix">
					<section class="control-card">
						<div class="control-card-head">
							<div>
								<p class="eyebrow">Filter scope</p>
								<h3>Limit the active <em>slice</em>.</h3>
							</div>
							<p class="muted">Narrow by project, tool, status, or key suffix before paging through results.</p>
						</div>
						<div class="filters">
							<div class="control">
								<label for="stats-project-filter">Project</label>
								<select id="stats-project-filter">
									<option value="">All projects</option>
									${projectOptions}
								</select>
							</div>
							<div class="control">
								<label for="stats-tool-filter">Tool</label>
								<select id="stats-tool-filter">
									<option value="">All tools</option>
									${toolOptions}
								</select>
							</div>
							<div class="control">
								<label for="stats-status-filter">Status</label>
								<select id="stats-status-filter">
									<option value="">All statuses</option>
									<option value="ok">ok</option>
									<option value="error">error</option>
								</select>
							</div>
							<div class="control">
								<label for="stats-key-filter">Key suffix</label>
								<select id="stats-key-filter">
									<option value="">All keys</option>
									${keyOptions}
								</select>
							</div>
						</div>
					</section>
					<section class="control-card">
						<div class="control-card-head">
							<div>
								<p class="eyebrow">View controls</p>
								<h3>Shape the reading <em>order</em>.</h3>
							</div>
							<p class="muted">Adjust sort order independently for grouped projects and the recent event stream.</p>
						</div>
						<div class="filters">
							<div class="control">
								<label for="projects-sort">Project sort</label>
								<select id="projects-sort">
									<option value="last-activity-desc">Last activity</option>
									<option value="calls-desc">Most calls</option>
									<option value="files-desc">Most files</option>
									<option value="name-asc">Name A-Z</option>
								</select>
							</div>
							<div class="control">
								<label for="recent-sort">Recent sort</label>
								<select id="recent-sort">
									<option value="time-desc">Newest first</option>
									<option value="time-asc">Oldest first</option>
									<option value="tool-asc">Tool A-Z</option>
									<option value="project-asc">Project A-Z</option>
									<option value="status-asc">Status A-Z</option>
								</select>
							</div>
						</div>
					</section>
				</div>
				<div class="active-summary">
					<div class="summary-pill"><span>Scope</span><strong id="summary-scope">All activity</strong></div>
					<div class="summary-pill"><span>Projects</span><strong id="summary-projects">0 matched</strong></div>
					<div class="summary-pill"><span>Events</span><strong id="summary-events">0 matched</strong></div>
					<div class="summary-pill"><span>Mode</span><strong id="summary-mode">Live filtering</strong></div>
				</div>
			</section>
			<section class="card">
				<div class="card-head">
					<div>
						<p class="eyebrow">API key usage</p>
						<h2>Multiple key <em>rotation</em> and hit counts.</h2>
					</div>
				</div>
				<div id="api-keys-panel">${renderApiKeyRows(summary)}</div>
				<div class="pagination-bar">
					<div class="pagination-group">
						<span class="pagination-label">API keys per page</span>
						<select id="api-keys-page-size" class="pagination-select">
							<option value="5">5</option>
							<option value="10" selected>10</option>
							<option value="20">20</option>
							<option value="50">50</option>
						</select>
					</div>
					<div class="pagination-group">
						<button class="pagination-button" id="api-keys-prev" type="button">Prev</button>
						<span class="pagination-label" id="api-keys-page-info">Page 1 / 1</span>
						<button class="pagination-button" id="api-keys-next" type="button">Next</button>
					</div>
				</div>
			</section>
			<section class="card">
				<div class="card-head">
					<div>
						<p class="eyebrow">Recent stream</p>
						<h2>The latest <em>Morph</em> calls across projects.</h2>
					</div>
				</div>
				<div class="table-wrap">
					<table>
						<thead><tr><th>Time</th><th>Tool</th><th>Status</th><th>Project</th><th>Path / Repo</th><th>Key suffix</th></tr></thead>
						<tbody id="recent-events-body">${renderRecentRows(summary)}</tbody>
					</table>
				</div>
				<div class="pagination-bar">
					<div class="pagination-group">
						<span class="pagination-label">Recent events per page</span>
						<select id="recent-page-size" class="pagination-select">
							<option value="5">5</option>
							<option value="10" selected>10</option>
							<option value="20">20</option>
							<option value="50">50</option>
						</select>
					</div>
					<div class="pagination-group">
						<button class="pagination-button" id="recent-prev" type="button">Prev</button>
						<span class="pagination-label" id="recent-page-info">Page 1 / 1</span>
						<button class="pagination-button" id="recent-next" type="button">Next</button>
					</div>
				</div>
			</section>
			<div id="projects-list">${projectCards}</div>
			<section class="card">
				<div class="pagination-bar">
					<div class="pagination-group">
						<span class="pagination-label">Project cards per page</span>
						<select id="projects-page-size" class="pagination-select">
							<option value="3">3</option>
							<option value="5">5</option>
							<option value="10" selected>10</option>
							<option value="20">20</option>
						</select>
					</div>
					<div class="pagination-group">
						<button class="pagination-button" id="projects-prev" type="button">Prev</button>
						<span class="pagination-label" id="projects-page-info">Page 1 / 1</span>
						<button class="pagination-button" id="projects-next" type="button">Next</button>
					</div>
				</div>
			</section>
		</div>
	</section>
	<section class="cta">
		<div class="dotgrid"></div>
		<div class="wrap">
			<p class="footer-note">Access token is provided through the dashboard URL query string. Data older than ${escapeHtml(String(options.retentionDays))} days is automatically removed.</p>
		</div>
	</section>
	<script id="stats-snapshot" type="application/json">${renderSummarySnapshot(summary, options)}</script>
	<script>
		(() => {
			const snapshot = JSON.parse(document.getElementById("stats-snapshot").textContent);
			let activeTimeZone = (snapshot.options && snapshot.options.timeZone) || ${JSON.stringify(SERVER_TIME_ZONE)};
			const searchInput = document.getElementById("stats-search");
			const projectFilter = document.getElementById("stats-project-filter");
			const toolFilter = document.getElementById("stats-tool-filter");
			const statusFilter = document.getElementById("stats-status-filter");
			const keyFilter = document.getElementById("stats-key-filter");
			const filterMeta = document.getElementById("filter-meta");
			const summaryScope = document.getElementById("summary-scope");
			const summaryProjects = document.getElementById("summary-projects");
			const summaryEvents = document.getElementById("summary-events");
			const summaryMode = document.getElementById("summary-mode");
			const controlWrappers = Array.from(document.querySelectorAll(".control"));
			const projectCards = Array.from(document.querySelectorAll(".project-card"));
			const recentRows = Array.from(document.querySelectorAll("#recent-events-body tr[data-search]"));
			const recentPageSize = document.getElementById("recent-page-size");
			const recentPrev = document.getElementById("recent-prev");
			const recentNext = document.getElementById("recent-next");
			const recentPageInfo = document.getElementById("recent-page-info");
			const recentSort = document.getElementById("recent-sort");
			const projectsPageSize = document.getElementById("projects-page-size");
			const projectsPrev = document.getElementById("projects-prev");
			const projectsNext = document.getElementById("projects-next");
			const projectsPageInfo = document.getElementById("projects-page-info");
			const projectsSort = document.getElementById("projects-sort");
			const apiKeysPageSize = document.getElementById("api-keys-page-size");
			const apiKeysPrev = document.getElementById("api-keys-prev");
			const apiKeysNext = document.getElementById("api-keys-next");
			const apiKeysPageInfo = document.getElementById("api-keys-page-info");

			const state = {
				recentPage: 1,
				projectsPage: 1,
				apiKeysPage: 1,
				autoRefreshMs: 3000,
				refreshInFlight: false,
			};

			const snapshotNode = document.getElementById("stats-snapshot");
			const statusCard = document.getElementById("status-card");
			const metricsGrid = document.getElementById("stats-metrics-grid");
			const apiKeysPanel = document.getElementById("api-keys-panel");
			const refreshUrl = new URL(window.location.href);
			refreshUrl.pathname = "/snapshot";
			const apiKeyRows = () => Array.from(document.querySelectorAll("#api-keys-body tr[data-key]"));

			const normalize = (value) => String(value || "").trim().toLowerCase();

			const paginate = (items, page, pageSize) => {
				const safeSize = Math.max(1, Number(pageSize) || 1);
				const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
				const safePage = Math.min(Math.max(1, page), totalPages);
				const start = (safePage - 1) * safeSize;
				return {
					page: safePage,
					totalPages,
					visibleSet: new Set(items.slice(start, start + safeSize)),
				};
			};

			const compareText = (a, b) => String(a || "").localeCompare(String(b || ""));
			const compareNumber = (a, b) => Number(a || 0) - Number(b || 0);
			const compareTime = (a, b) => new Date(a || 0).getTime() - new Date(b || 0).getTime();

			const sortProjects = (items) => {
				const sorted = [...items];
				switch (projectsSort.value) {
					case "calls-desc":
						sorted.sort((a, b) => compareNumber(b.dataset.totalCalls, a.dataset.totalCalls));
						break;
					case "files-desc":
						sorted.sort((a, b) => compareNumber(b.dataset.fileCount, a.dataset.fileCount));
						break;
					case "name-asc":
						sorted.sort((a, b) => compareText(a.dataset.project, b.dataset.project));
						break;
					case "last-activity-desc":
					default:
						sorted.sort((a, b) => compareTime(b.dataset.lastActivityTs, a.dataset.lastActivityTs));
						break;
				}
				return sorted;
			};

			const sortRecentRows = (items) => {
				const sorted = [...items];
				switch (recentSort.value) {
					case "time-asc":
						sorted.sort((a, b) => compareTime(a.dataset.ts, b.dataset.ts));
						break;
					case "tool-asc":
						sorted.sort((a, b) => compareText(a.dataset.tool, b.dataset.tool));
						break;
					case "project-asc":
						sorted.sort((a, b) => compareText(a.dataset.project, b.dataset.project));
						break;
					case "status-asc":
						sorted.sort((a, b) => compareText(a.dataset.status, b.dataset.status));
						break;
					case "time-desc":
					default:
						sorted.sort((a, b) => compareTime(b.dataset.ts, a.dataset.ts));
						break;
				}
				return sorted;
			};

			const sortApiKeyRows = (items) => {
				const sorted = [...items];
				sorted.sort((a, b) => compareNumber(b.dataset.hits, a.dataset.hits));
				return sorted;
			};

			const applyControlStates = () => {
				for (const wrapper of controlWrappers) {
					const field = wrapper.querySelector("input, select");
					if (!field) continue;
					const isSearch = field === searchInput;
					const active = isSearch
						? normalize(field.value).length > 0
						: field.selectedIndex > 0;
					wrapper.classList.toggle("active", active);
				}
			};

			const applyFilters = () => {
				const search = normalize(searchInput.value);
				const project = projectFilter.value;
				const tool = toolFilter.value;
				const status = statusFilter.value;
				const key = keyFilter.value;

				applyControlStates();

				const matchingProjects = projectCards.filter((card) => {
					const matchesSearch = !search || (card.dataset.search || "").includes(search);
					const matchesProject = !project || card.dataset.project === project;
					const matchesStatus = !status || (card.dataset.statuses || "").split(/\s+/).includes(status);
					return matchesSearch && matchesProject && matchesStatus;
				});

				const matchingRows = recentRows.filter((row) => {
					const matchesSearch = !search || (row.dataset.search || "").includes(search);
					const matchesProject = !project || row.dataset.project === project;
					const matchesTool = !tool || row.dataset.tool === tool;
					const matchesStatus = !status || row.dataset.status === status;
					const matchesKey = !key || row.dataset.key === key;
					return matchesSearch && matchesProject && matchesTool && matchesStatus && matchesKey;
				});

				const sortedRows = sortRecentRows(matchingRows);
				const recentPaging = paginate(sortedRows, state.recentPage, Number(recentPageSize.value || 10));
				state.recentPage = recentPaging.page;
				for (const row of recentRows) {
					const visible = recentPaging.visibleSet.has(row);
					row.classList.toggle("hidden", !visible);
				}
				for (const row of sortedRows) {
					row.parentNode.appendChild(row);
				}
				recentPageInfo.textContent = "Page " + recentPaging.page + " / " + recentPaging.totalPages;
				recentPrev.disabled = recentPaging.page <= 1;
				recentNext.disabled = recentPaging.page >= recentPaging.totalPages;

				const sortedProjects = sortProjects(matchingProjects);
				const projectPaging = paginate(sortedProjects, state.projectsPage, Number(projectsPageSize.value || 10));
				state.projectsPage = projectPaging.page;
				for (const card of projectCards) {
					const visible = projectPaging.visibleSet.has(card);
					card.classList.toggle("hidden", !visible);
				}
				const projectsList = document.getElementById("projects-list");
				for (const card of sortedProjects) {
					projectsList.appendChild(card);
				}
				projectsPageInfo.textContent = "Page " + projectPaging.page + " / " + projectPaging.totalPages;
				projectsPrev.disabled = projectPaging.page <= 1;
				projectsNext.disabled = projectPaging.page >= projectPaging.totalPages;

				const allApiKeyRows = apiKeyRows();
				const sortedApiKeys = sortApiKeyRows(allApiKeyRows);
				const apiKeyPaging = paginate(sortedApiKeys, state.apiKeysPage, Number(apiKeysPageSize.value || 10));
				state.apiKeysPage = apiKeyPaging.page;
				for (const row of allApiKeyRows) {
					const visible = apiKeyPaging.visibleSet.has(row);
					row.classList.toggle("hidden", !visible);
				}
				const apiKeysBody = document.getElementById("api-keys-body");
				if (apiKeysBody) {
					for (const row of sortedApiKeys) {
						apiKeysBody.appendChild(row);
					}
				}
				apiKeysPageInfo.textContent = "Page " + apiKeyPaging.page + " / " + apiKeyPaging.totalPages;
				apiKeysPrev.disabled = apiKeyPaging.page <= 1;
				apiKeysNext.disabled = apiKeyPaging.page >= apiKeyPaging.totalPages;

				const scopeParts = [];
				if (project) scopeParts.push("project " + project);
				if (tool) scopeParts.push("tool " + tool);
				if (status) scopeParts.push("status " + status);
				if (key) scopeParts.push("key " + key);
				if (search) scopeParts.push('query "' + search + '"');
				const activeControlCount = [search, project, tool, status, key, recentSort.selectedIndex > 0 ? recentSort.value : "", projectsSort.selectedIndex > 0 ? projectsSort.value : ""].filter(Boolean).length;
				const scopeText = scopeParts.length ? scopeParts.join(" / ") : "All activity";
				const modePrefix = activeControlCount > 0 ? activeControlCount + " active control" + (activeControlCount === 1 ? "" : "s") : "Live filtering";
				const recentMode = recentSort.options[recentSort.selectedIndex].text;
				const projectMode = projectsSort.options[projectsSort.selectedIndex].text;
				const modeText = activeControlCount > 0 ? modePrefix + " / " + recentMode + " / " + projectMode : recentMode + " / " + projectMode;
				const nextModeText = modeText;
				filterMeta.textContent = "Showing " + matchingProjects.length + " matching project card(s) and " + matchingRows.length + " matching recent event(s).";
				summaryScope.textContent = scopeText;
				summaryProjects.textContent = matchingProjects.length + " matched";
				summaryEvents.textContent = matchingRows.length + " matched";
				summaryMode.textContent = nextModeText;
			};

			const resetPagesAndApply = () => {
				state.recentPage = 1;
				state.projectsPage = 1;
				state.apiKeysPage = 1;
				applyFilters();
			};

			const canAutoRefresh = () => {
				if (document.hidden) return false;
				const active = document.activeElement;
				if (!active) return true;
				return !["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName);
			};

			const renderMetricsMarkup = (summary) => [
				'<div class="stat"><span class="muted">Total calls</span><strong>' + summary.totalCalls + '</strong></div>',
				'<div class="stat"><span class="muted">Success</span><strong>' + summary.successCount + '</strong></div>',
				'<div class="stat"><span class="muted">Compact savings</span><strong>' + summary.compactSavingsChars + '</strong></div>',
				'<div class="stat"><span class="muted">Edited files</span><strong>' + summary.totalEditedFiles + '</strong></div>',
			].join('');

			const renderStatusCardMarkup = (summary, options) => [
				'<div class="row"><span class="muted">Host</span><strong>' + options.host + '</strong></div>',
				'<div class="row"><span class="muted">Port</span><strong>' + options.port + '</strong></div>',
				'<div class="row"><span class="muted">Storage</span><strong><code>' + options.storagePath + '</code></strong></div>',
				'<div class="row"><span class="muted">Auto compact</span><strong>' + escapeHtml((options.runtimeStatus && options.runtimeStatus.proactiveAutoCompact) || 'unknown') + '</strong></div>',
				'<div class="row"><span class="muted">Last activity</span><strong title="' + escapeHtml(formatDateTime(summary.lastActivityAt, activeTimeZone)) + '">' + escapeHtml(formatHumanTime(summary.lastActivityAt, { timeZone: activeTimeZone })) + '</strong></div>',
				'<div class="row"><span class="muted">Timezone</span><strong>' + escapeHtml(options.timeZone || activeTimeZone) + '</strong></div>',
			].join('');

			const updateSelectOptions = (select, values, fallbackLabel) => {
				if (!select) return;
				const previousValue = select.value;
				const uniqueValues = Array.from(new Set((values || []).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b)));
				select.innerHTML = '<option value="">' + fallbackLabel + '</option>' + uniqueValues
					.map((value) => '<option value="' + escapeHtml(value) + '">' + escapeHtml(value) + '</option>')
					.join('');
				select.value = uniqueValues.includes(previousValue) ? previousValue : '';
			};

			const refreshFilterOptions = (summary) => {
				updateSelectOptions(projectFilter, (summary.projects || []).map((project) => project.project), 'All projects');
				updateSelectOptions(toolFilter, (summary.recentEvents || []).map((event) => event.tool), 'All tools');
				updateSelectOptions(keyFilter, (summary.apiKeys || []).map((item) => item.apiKeyId), 'All keys');
			};

			const rebuildProjectCardDom = (project) => {
				const wrapper = document.createElement("div");
				wrapper.innerHTML = renderProjectCard(project).trim();
				return wrapper.firstElementChild;
			};

			const rebuildRecentRowDom = (event) => {
				const tbody = document.createElement("tbody");
				tbody.innerHTML = buildRecentRowMarkup(event).trim();
				return tbody.firstElementChild;
			};

			const updateLiveData = (payload) => {
				const nextSummary = payload.summary || {};
				const nextOptions = payload.options || {};
				activeTimeZone = nextOptions.timeZone || activeTimeZone;
				metricsGrid.innerHTML = renderMetricsMarkup(nextSummary);
				statusCard.innerHTML = renderStatusCardMarkup(nextSummary, nextOptions);
				apiKeysPanel.innerHTML = renderApiKeyRows(nextSummary);
				refreshFilterOptions(nextSummary);

				const recentBody = document.getElementById("recent-events-body");
				recentBody.innerHTML = nextSummary.recentEvents?.length
					? ""
					: '<tr><td colspan="6" class="empty">No recent activity yet.</td></tr>';
				const nextRows = nextSummary.recentEvents?.length
					? nextSummary.recentEvents.map(rebuildRecentRowDom)
					: [];
				for (const row of nextRows) recentBody.appendChild(row);

				const projectsList = document.getElementById("projects-list");
				projectsList.innerHTML = "";
				const nextCards = nextSummary.projects?.length
					? nextSummary.projects.map(rebuildProjectCardDom)
					: [];
				if (nextCards.length === 0) {
					projectsList.innerHTML = '<section class="card"><p class="muted">No Morph stats recorded yet.</p></section>';
				} else {
					for (const card of nextCards) projectsList.appendChild(card);
				}

				snapshotNode.textContent = JSON.stringify(payload).replace(/</g, "\\u003c");
				controlWrappers.length = 0;
				controlWrappers.push(...Array.from(document.querySelectorAll(".control")));
				projectCards.length = 0;
				projectCards.push(...Array.from(document.querySelectorAll(".project-card")));
				recentRows.length = 0;
				recentRows.push(...Array.from(document.querySelectorAll("#recent-events-body tr[data-search]")));
				applyFilters();
			};

			const refreshPage = async () => {
				if (!canAutoRefresh() || state.refreshInFlight) return;
				state.refreshInFlight = true;
				try {
					const requestUrl = new URL(refreshUrl.toString());
					requestUrl.searchParams.set("_ts", String(Date.now()));
					const response = await fetch(requestUrl.toString(), {
						cache: "no-store",
						headers: { "Accept": "application/json", "Cache-Control": "no-cache" },
					});
					if (!response.ok) return;
					const payload = await response.json();
					if (!payload || typeof payload !== "object") return;
					updateLiveData(payload);
				} catch {
					// Ignore transient refresh failures and keep the current view stable.
				} finally {
					state.refreshInFlight = false;
				}
			};

			for (const element of [searchInput, projectFilter, toolFilter, statusFilter, keyFilter, recentPageSize, projectsPageSize, recentSort, projectsSort, apiKeysPageSize]) {
				element.addEventListener("input", resetPagesAndApply);
				element.addEventListener("change", resetPagesAndApply);
			}

			recentPrev.addEventListener("click", () => {
				state.recentPage = Math.max(1, state.recentPage - 1);
				applyFilters();
			});
			recentNext.addEventListener("click", () => {
				state.recentPage += 1;
				applyFilters();
			});
			projectsPrev.addEventListener("click", () => {
				state.projectsPage = Math.max(1, state.projectsPage - 1);
				applyFilters();
			});
			projectsNext.addEventListener("click", () => {
				state.projectsPage += 1;
				applyFilters();
			});
			apiKeysPrev.addEventListener("click", () => {
				state.apiKeysPage = Math.max(1, state.apiKeysPage - 1);
				applyFilters();
			});
			apiKeysNext.addEventListener("click", () => {
				state.apiKeysPage += 1;
				applyFilters();
			});

			window.setInterval(refreshPage, state.autoRefreshMs);
			applyFilters();
		})();
	</script>
</body>
</html>`;
}

export async function createStatsDashboardServer(config) {
	const statsConfig = ensureStatsConfig(config);
	let cleaned = false;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url || "/", `http://${req.headers.host || `${statsConfig.host}:${statsConfig.port}`}`);
		if (url.searchParams.get("token") !== statsConfig.token) {
			res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			res.end("Forbidden");
			return;
		}
		if (!cleaned) {
			await cleanupExpiredStats(statsConfig.storagePath, statsConfig.retentionDays);
			cleaned = true;
		}
		const events = await readStatsEvents(statsConfig.storagePath);
		const summary = summarizeStats(events);
		const runtimeStatus = statsConfig.getRuntimeStatus?.() || {};
		const renderOptions = { ...statsConfig, runtimeStatus };
		if (url.pathname === "/snapshot") {
			res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
			res.end(JSON.stringify({ summary, options: renderOptions }));
			return;
		}
		const html = renderStatsDashboard(summary, renderOptions);
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		res.end(html);
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(statsConfig.port, statsConfig.host, () => {
			server.off("error", reject);
			resolve();
		});
	});
	server.unref();

	return {
		server,
		url: `http://${statsConfig.host}:${statsConfig.port}/?token=${encodeURIComponent(statsConfig.token)}`,
		close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
	};
}

export {
	DEFAULT_STATS_HOST,
	DEFAULT_STATS_PORT,
	DEFAULT_STATS_RETENTION_DAYS,
	DEFAULT_STATS_STORAGE_PATH,
};
