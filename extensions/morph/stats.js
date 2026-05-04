import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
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

function formatDateTime(value) {
	if (!value) return "-";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "-";
	return new Intl.DateTimeFormat("en-US", {
		year: "numeric",
		month: "short",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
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
		storagePath: normalizeStoragePath(raw.storagePath),
		retentionDays:
			Number.isFinite(Number(raw.retentionDays)) && Number(raw.retentionDays) > 0
				? Number(raw.retentionDays)
				: DEFAULT_STATS_RETENTION_DAYS,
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

export async function writeStatsEvents(storagePath, events) {
	await mkdir(path.dirname(storagePath), { recursive: true });
	const content = events.length
		? `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
		: "";
	await writeFile(storagePath, content, "utf8");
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
		cleanupExpiredStatsUnlocked(storagePath, retentionDays),
	);
}

export async function appendStatsEvent(storagePath, event, retentionDays) {
	return queueStatsFileOperation(storagePath, async () => {
		await cleanupExpiredStatsUnlocked(storagePath, retentionDays);
		await mkdir(path.dirname(storagePath), { recursive: true });
		await appendFile(storagePath, `${JSON.stringify(event)}\n`, "utf8");
	});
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
	summary.recentEvents = [...events]
		.sort((a, b) => new Date(b.ts) - new Date(a.ts))
		.slice(0, 20);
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
						<td>${escapeHtml(formatDateTime(file.lastTouchedAt))}</td>
					</tr>`,
				)
				.join("")
		: `<tr><td colspan="5" class="empty">No edited files recorded.</td></tr>`;

	return `
	<section class="card project-card">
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
				<div class="mini-stat"><span>Last</span><strong>${escapeHtml(formatRelativeTime(project.lastActivityAt))}</strong></div>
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
	if (summary.apiKeys.length <= 1) {
		return `<p class="muted">API key rotation stats appear when multiple keys are configured and used.</p>`;
	}
	return `
		<div class="table-wrap">
			<table>
				<thead>
					<tr><th>Key suffix</th><th>Hits</th><th>OK</th><th>Fail</th><th>Last used</th></tr>
				</thead>
				<tbody>
					${summary.apiKeys
						.map(
							(item) => `
							<tr>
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

function renderRecentRows(summary) {
	if (summary.recentEvents.length === 0) {
		return `<tr><td colspan="6" class="empty">No recent activity yet.</td></tr>`;
	}
	return summary.recentEvents
		.map(
			(event) => `
			<tr>
				<td>${escapeHtml(formatDateTime(event.ts))}</td>
				<td><code>${escapeHtml(event.tool)}</code></td>
				<td>${escapeHtml(event.status)}</td>
				<td>${escapeHtml(event.project)}</td>
				<td><code>${escapeHtml(event.file || event.repository || "-")}</code></td>
				<td><code>${escapeHtml(event.apiKeyId || "-")}</code></td>
			</tr>`,
		)
		.join("");
}

export function renderStatsDashboard(summary, options) {
	const projectCards = summary.projects.length
		? summary.projects.map(renderProjectCard).join("\n")
		: `<section class="card"><p class="muted">No Morph stats recorded yet.</p></section>`;
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>Morph Stats Dashboard</title>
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
		nav .wrap { display:flex; align-items:center; justify-content:space-between; min-height:64px; }
		.brand { display:flex; gap:12px; align-items:center; font-family:'Geist Mono',monospace; letter-spacing:.14em; text-transform:uppercase; font-size:12px; }
		.mark { position:relative; width:18px; height:18px; }
		.mark::before, .mark::after { content:''; position:absolute; border:1px solid var(--hairline-2); width:12px; height:12px; }
		.mark::before { top:0; left:0; }
		.mark::after { right:0; bottom:0; }
		section { padding:32px 0; }
		.hero { padding:44px 0 24px; }
		.hero-grid, .top-grid { display:grid; grid-template-columns:1.2fr .8fr; gap:20px; position:relative; }
		@media (max-width: 900px) { .hero-grid, .top-grid { grid-template-columns:1fr; } }
		h1, h2, h3 { font-family:'Fraunces',serif; font-weight:400; margin:0; text-wrap:balance; }
		h1 { font-size:clamp(2rem, 6.4vw, 3.6rem); line-height:1.02; }
		h2 { font-size:clamp(1.9rem, 3.2vw, 2.7rem); line-height:1.08; }
		h1 em, h2 em { color:var(--accent); font-style:italic; }
		p { color:var(--fg-soft); line-height:1.6; }
		.eyebrow, .muted, code, th { font-family:'Geist Mono',monospace; font-size:12px; letter-spacing:.16em; text-transform:uppercase; }
		.eyebrow { color:var(--accent-2); margin-bottom:10px; }
		.muted { color:var(--fg-muted); text-transform:none; letter-spacing:normal; }
		.card { background:var(--surface); border:1px solid var(--hairline); border-radius:18px; padding:20px; position:relative; overflow:hidden; }
		.status-card .row, .mini-stat { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-top:1px solid var(--hairline); }
		.status-card .row:first-child { border-top:0; }
		.grid-4 { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:16px; }
		@media (max-width: 900px) { .grid-4 { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
		.stat { padding:18px; background:var(--surface); border:1px solid var(--hairline); border-radius:18px; }
		.stat strong { display:block; font-family:'Fraunces',serif; font-size:clamp(2rem, 4vw, 3rem); font-weight:400; margin-top:8px; }
		.segctl { background:var(--surface); border:1px solid var(--hairline-2); border-radius:8px; padding:3px; display:inline-flex; gap:6px; }
		.seg { height:28px; padding:0 14px; border-radius:6px; color:var(--fg-soft); display:flex; align-items:center; }
		.seg.on { background:var(--bg); color:var(--fg); }
		.card-head { display:flex; justify-content:space-between; gap:20px; align-items:flex-start; margin-bottom:16px; }
		@media (max-width: 900px) { .card-head { flex-direction:column; } }
		.stat-group { display:grid; grid-template-columns:repeat(2, minmax(120px, 1fr)); gap:12px; width:min(100%, 420px); }
		.table-wrap { overflow:auto; border:1px solid var(--hairline); border-radius:14px; background:var(--bg-2); }
		table { width:100%; border-collapse:collapse; min-width:760px; }
		th, td { text-align:left; padding:14px 16px; border-top:1px solid var(--hairline); min-width:0; }
		th { color:var(--fg-muted); background:rgba(255,255,255,0.01); }
		td { color:var(--fg-soft); }
		td code, .muted code { text-transform:none; letter-spacing:normal; font-size:12px; color:var(--fg); }
		.empty { color:var(--fg-muted); }
		.stack { display:grid; gap:16px; }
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
			<div class="card status-card">
				<div class="row"><span class="muted">Host</span><strong>${escapeHtml(options.host)}</strong></div>
				<div class="row"><span class="muted">Port</span><strong>${escapeHtml(String(options.port))}</strong></div>
				<div class="row"><span class="muted">Storage</span><strong><code>${escapeHtml(options.storagePath)}</code></strong></div>
				<div class="row"><span class="muted">Last activity</span><strong>${escapeHtml(formatRelativeTime(summary.lastActivityAt))}</strong></div>
			</div>
		</div>
	</section>
	<section>
		<div class="wrap grid-4">
			<div class="stat"><span class="muted">Total calls</span><strong>${formatNumber(summary.totalCalls)}</strong></div>
			<div class="stat"><span class="muted">Success</span><strong>${formatNumber(summary.successCount)}</strong></div>
			<div class="stat"><span class="muted">Compact savings</span><strong>${formatNumber(summary.compactSavingsChars)}</strong></div>
			<div class="stat"><span class="muted">Edited files</span><strong>${formatNumber(summary.totalEditedFiles)}</strong></div>
		</div>
	</section>
	<section>
		<div class="wrap stack">
			<section class="card">
				<div class="card-head">
					<div>
						<p class="eyebrow">API key usage</p>
						<h2>Multiple key <em>rotation</em> and hit counts.</h2>
					</div>
				</div>
				${renderApiKeyRows(summary)}
			</section>
			<section class="card">
				<div class="card-head">
					<div>
						<p class="eyebrow">Recent activity</p>
						<h2>Recent Morph calls across <em>projects</em>.</h2>
					</div>
				</div>
				<div class="table-wrap">
					<table>
						<thead><tr><th>Time</th><th>Tool</th><th>Status</th><th>Project</th><th>Path / Repo</th><th>Key suffix</th></tr></thead>
						<tbody>${renderRecentRows(summary)}</tbody>
					</table>
				</div>
			</section>
			${projectCards}
		</div>
	</section>
	<section class="cta">
		<div class="dotgrid"></div>
		<div class="wrap">
			<p class="footer-note">Access token is provided through the dashboard URL query string. Data older than ${escapeHtml(String(options.retentionDays))} days is automatically removed.</p>
		</div>
	</section>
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
		const html = renderStatsDashboard(summary, statsConfig);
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
