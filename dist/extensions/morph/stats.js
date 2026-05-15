import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
const DEFAULT_STATS_HOST = "127.0.0.1";
const DEFAULT_STATS_PORT = 47631;
const DEFAULT_STATS_RETENTION_DAYS = 30;
const DEFAULT_STATS_STORAGE_PATH = path.resolve(os.homedir(), ".pi/agent/morph-stats.jsonl");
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
    if (!value)
        return "-";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime()))
        return "-";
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
    if (!value)
        return "-";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime()))
        return "-";
    const diffMs = Date.now() - date.getTime();
    const diffMinutes = Math.round(diffMs / 60000);
    if (Math.abs(diffMinutes) < 1)
        return "now";
    if (Math.abs(diffMinutes) < 60)
        return `${diffMinutes}m ago`;
    const diffHours = Math.round(diffMinutes / 60);
    if (Math.abs(diffHours) < 24)
        return `${diffHours}h ago`;
    const diffDays = Math.round(diffHours / 24);
    return `${diffDays}d ago`;
}
function formatHumanTime(value, options = {}) {
    if (!value)
        return "-";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime()))
        return "-";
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
    if (!apiKey)
        return "unknown";
    const raw = String(apiKey).trim();
    return raw.slice(-10) || raw;
}
function inferProjectName(rootPath) {
    if (!rootPath)
        return "unknown-project";
    return path.basename(rootPath) || rootPath;
}
function normalizeStoragePath(storagePath) {
    if (!storagePath)
        return DEFAULT_STATS_STORAGE_PATH;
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
        host: typeof raw.host === "string" && raw.host.trim().length > 0
            ? raw.host.trim()
            : DEFAULT_STATS_HOST,
        port: Number.isInteger(raw.port) && raw.port > 0 ? raw.port : DEFAULT_STATS_PORT,
        token: typeof raw.token === "string" && raw.token.trim().length > 0
            ? raw.token.trim()
            : "",
        autoOpen: raw.autoOpen !== false,
        storagePath: normalizeStoragePath(raw.storagePath),
        retentionDays: Number.isFinite(Number(raw.retentionDays)) && Number(raw.retentionDays) > 0
            ? Number(raw.retentionDays)
            : DEFAULT_STATS_RETENTION_DAYS,
        getRuntimeStatus: typeof raw.getRuntimeStatus === "function" ? raw.getRuntimeStatus : null,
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
export function buildStatsEvent({ kind, tool, status, cwd, apiKey, details = {}, error, }) {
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
    if (details.linesAdded !== undefined)
        event.linesAdded = details.linesAdded;
    if (details.linesRemoved !== undefined)
        event.linesRemoved = details.linesRemoved;
    if (details.linesModified !== undefined)
        event.linesModified = details.linesModified;
    if (details.messageCount !== undefined)
        event.messageCount = details.messageCount;
    if (details.inputChars !== undefined)
        event.inputChars = details.inputChars;
    if (details.outputChars !== undefined)
        event.outputChars = details.outputChars;
    if (details.savedChars !== undefined)
        event.savedChars = details.savedChars;
    if (details.url)
        event.url = details.url;
    if (details.previewUrl)
        event.previewUrl = details.previewUrl;
    if (details.recordingId)
        event.recordingId = details.recordingId;
    if (details.recordingUrl)
        event.recordingUrl = details.recordingUrl;
    if (details.networkUrl)
        event.networkUrl = details.networkUrl;
    if (details.consoleUrl)
        event.consoleUrl = details.consoleUrl;
    if (details.webpUrl)
        event.webpUrl = details.webpUrl;
    if (error)
        event.error = String(error);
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
            }
            catch {
                return null;
            }
        })
            .filter(Boolean);
    }
    catch {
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
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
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
            await rm(lockPath, { force: true }).catch(() => { });
            return true;
        }
    }
    catch {
        await rm(lockPath, { force: true }).catch(() => { });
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
        }
        catch (error) {
            if (handle) {
                await handle.close().catch(() => { });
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
    }
    finally {
        if (handle) {
            await handle.close().catch(() => { });
        }
        await rm(lockPath, { force: true }).catch(() => { });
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
        .catch(() => { })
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
    if (events.length === 0)
        return { removed: 0, kept: 0 };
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
    return queueStatsFileOperation(storagePath, () => withStatsFileLock(storagePath, () => cleanupExpiredStatsUnlocked(storagePath, retentionDays)));
}
export async function appendStatsEvent(storagePath, event, retentionDays) {
    return queueStatsFileOperation(storagePath, () => withStatsFileLock(storagePath, async () => {
        const events = await readStatsEvents(storagePath);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const filtered = events.filter((entry) => {
            const ts = new Date(entry.ts).getTime();
            return Number.isFinite(ts) && ts >= cutoff;
        });
        filtered.push(event);
        await writeStatsEvents(storagePath, filtered);
        return { removed: events.length - filtered.length, kept: filtered.length };
    }));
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
        browserRecordings: [],
    };
    const projectMap = new Map();
    const apiKeyMap = new Map();
    const seenFiles = new Set();
    for (const event of events) {
        summary.totalCalls += 1;
        if (event.status === "ok")
            summary.successCount += 1;
        else
            summary.failureCount += 1;
        if (event.savedChars)
            summary.compactSavingsChars += Number(event.savedChars) || 0;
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
        if (event.status === "ok")
            project.successCount += 1;
        else
            project.failureCount += 1;
        if (event.savedChars)
            project.compactSavingsChars += Number(event.savedChars) || 0;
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
            if (event.status === "ok")
                keyEntry.successCount += 1;
            else
                keyEntry.failureCount += 1;
            if (!keyEntry.lastUsedAt || new Date(event.ts) > new Date(keyEntry.lastUsedAt)) {
                keyEntry.lastUsedAt = event.ts;
            }
        }
    }
    const sortedEvents = [...events].sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
    summary.totalEditedFiles = seenFiles.size;
    summary.projects = [...projectMap.values()]
        .map((project) => ({
        ...project,
        files: [...project.files.values()].sort((a, b) => new Date(b.lastTouchedAt || 0).getTime() - new Date(a.lastTouchedAt || 0).getTime()),
    }))
        .sort((a, b) => new Date(b.lastActivityAt || 0).getTime() - new Date(a.lastActivityAt || 0).getTime());
    summary.apiKeys = [...apiKeyMap.values()].sort((a, b) => b.hits - a.hits);
    summary.recentEvents = sortedEvents;
    summary.browserRecordings = sortedEvents.filter((event) => (event.tool === "morph_browser_test_url" || event.tool === "morph_preview_test_pr") &&
        (event.recordingUrl || event.webpUrl || event.networkUrl || event.consoleUrl));
    return summary;
}
function renderProjectCard(project) {
    const fileRows = project.files.length
        ? project.files
            .map((file) => `
					<tr>
						<td><code>${escapeHtml(file.file)}</code></td>
						<td><code>${escapeHtml(file.folder)}</code></td>
						<td>${formatNumber(file.editCount)}</td>
						<td>${escapeHtml(file.lastStatus)}</td>
						<td title="${escapeHtml(formatDateTime(file.lastTouchedAt))}">${escapeHtml(formatHumanTime(file.lastTouchedAt))}</td>
					</tr>`)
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
		class="project-card"
		data-project="${escapeHtml(project.project || "")}" 
		data-search="${escapeHtml(searchBlob)}"
		data-statuses="${escapeHtml(statuses)}"
		data-total-calls="${escapeHtml(String(project.totalCalls || 0))}"
		data-file-count="${escapeHtml(String(project.files.length || 0))}"
		data-last-activity-ts="${escapeHtml(project.lastActivityAt || "")}" 
	>
		<div class="project-header">
			<div class="project-info">
				<h3>${escapeHtml(project.project)}</h3>
				<p>${escapeHtml(project.root)}</p>
			</div>
			<div class="project-stats">
				<div class="project-stat">
					<div class="project-stat-value">${formatNumber(project.totalCalls)}</div>
					<div class="project-stat-label">Calls</div>
				</div>
				<div class="project-stat">
					<div class="project-stat-value">${formatNumber(project.files.length)}</div>
					<div class="project-stat-label">Files</div>
				</div>
				<div class="project-stat">
					<div class="project-stat-value">${formatNumber(project.compactSavingsChars)}</div>
					<div class="project-stat-label">Saved</div>
				</div>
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
        .map((item) => `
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
							</tr>`)
        .join("")}
				</tbody>
			</table>
		</div>`;
}
function buildRecentRowSearchBlob(event) {
    const target = event.file || event.repository || event.previewUrl || event.url || "-";
    return [
        event.tool,
        event.status,
        event.project,
        target,
        event.apiKeyId,
        event.searchTerm,
        event.recordingId,
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}
function buildRecentRowMarkup(event) {
    const target = event.file || event.repository || event.previewUrl || event.url || "-";
    const statusClass = event.status === "ok" ? "status-ok" : "status-error";
    return `
		<tr
			data-tool="${escapeHtml(event.tool || "")}" 
			data-status="${escapeHtml(event.status || "")}" 
			data-project="${escapeHtml(event.project || "")}" 
			data-key="${escapeHtml(event.apiKeyId || "")}" 
			data-search="${escapeHtml(buildRecentRowSearchBlob(event))}"
			data-ts="${escapeHtml(event.ts || "")}" 
		>
			<td><span class="mono" style="font-size:12px;">${escapeHtml(formatDateTime(event.ts))}</span></td>
			<td><code>${escapeHtml(event.tool)}</code></td>
			<td><span class="status-badge ${statusClass}"><span class="status-dot"></span>${escapeHtml(event.status)}</span></td>
			<td>${escapeHtml(event.project)}</td>
			<td><code>${escapeHtml(target)}</code></td>
			<td><code>${escapeHtml(event.apiKeyId || "-")}</code></td>
		</tr>`;
}
function renderRecentRows(summary) {
    if (summary.recentEvents.length === 0) {
        return `<tr><td colspan="6" class="empty-state"><p>No recent activity yet</p></td></tr>`;
    }
    return summary.recentEvents.map(buildRecentRowMarkup).join("");
}
function buildBrowserRecordingSearchBlob(event) {
    return [
        event.tool,
        event.status,
        event.project,
        event.url,
        event.previewUrl,
        event.recordingId,
        event.apiKeyId,
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}
function buildArtifactLink(url, label) {
    if (!url)
        return ``;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer" class="artifact-link">${escapeHtml(label)}</a>`;
}
function buildBrowserRecordingRowMarkup(event) {
    const target = event.previewUrl || event.url || "-";
    const statusClass = event.status === "ok" ? "status-ok" : "status-error";
    const artifacts = [
        buildArtifactLink(event.recordingUrl, "Video"),
        buildArtifactLink(event.webpUrl, "WebP"),
        buildArtifactLink(event.networkUrl, "Network"),
        buildArtifactLink(event.consoleUrl, "Console"),
    ].filter(Boolean).join("");
    const copyBtn = event.recordingUrl
        ? `<button type="button" class="btn btn-secondary" data-copy-url="${escapeHtml(event.recordingUrl)}">Copy</button>`
        : ``;
    return `
		<tr
			data-tool="${escapeHtml(event.tool || "")}"
			data-status="${escapeHtml(event.status || "")}"
			data-project="${escapeHtml(event.project || "")}"
			data-key="${escapeHtml(event.apiKeyId || "")}"
			data-search="${escapeHtml(buildBrowserRecordingSearchBlob(event))}"
			data-ts="${escapeHtml(event.ts || "")}"
		>
			<td><span class="mono" style="font-size:12px;">${escapeHtml(formatDateTime(event.ts))}</span></td>
			<td><code>${escapeHtml(event.tool)}</code></td>
			<td><span class="status-badge ${statusClass}"><span class="status-dot"></span>${escapeHtml(event.status)}</span></td>
			<td>${escapeHtml(event.project)}</td>
			<td><code>${escapeHtml(target)}</code></td>
			<td><code>${escapeHtml(event.recordingId || "-")}</code></td>
			<td>${artifacts || '<span class="no-artifact">—</span>'}</td>
			<td><div class="action-group">${copyBtn}</div></td>
		</tr>`;
}
function renderBrowserRecordingRows(summary) {
    if (summary.browserRecordings.length === 0) {
        return `<tr><td colspan="8" class="empty-state"><p>No browser recordings recorded yet</p></td></tr>`;
    }
    return summary.browserRecordings.map(buildBrowserRecordingRowMarkup).join("");
}
function renderSummarySnapshot(summary, options) {
    return JSON.stringify({ summary, options }).replace(/</g, "\\u003c");
}
function renderBrowserRecordingsPage(summary, options) {
    const serverTimeZone = options.timeZone || SERVER_TIME_ZONE;
    const projectOptions = summary.browserRecordings
        .map((event) => event.project)
        .filter(Boolean)
        .filter((value, index, list) => list.indexOf(value) === index)
        .sort((a, b) => a.localeCompare(b))
        .map((project) => `<option value="${escapeHtml(project)}">${escapeHtml(project)}</option>`)
        .join("");
    const toolOptions = summary.browserRecordings
        .map((event) => event.tool)
        .filter(Boolean)
        .filter((value, index, list) => list.indexOf(value) === index)
        .sort((a, b) => a.localeCompare(b))
        .map((tool) => `<option value="${escapeHtml(tool)}">${escapeHtml(tool)}</option>`)
        .join("");
    const keyOptions = summary.browserRecordings
        .map((event) => event.apiKeyId)
        .filter(Boolean)
        .filter((value, index, list) => list.indexOf(value) === index)
        .sort((a, b) => a.localeCompare(b))
        .map((key) => `<option value="${escapeHtml(key)}">${escapeHtml(key)}</option>`)
        .join("");
    return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>Morph Browser Recordings</title>
	<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23010120'/%3E%3Crect x='14' y='14' width='22' height='22' fill='none' stroke='%23bdbbff' stroke-width='3'/%3E%3Crect x='28' y='28' width='22' height='22' fill='none' stroke='%23ffffff' stroke-width='3'/%3E%3C/svg%3E" />
	<link rel="preconnect" href="https://fonts.googleapis.com">
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
	<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
	<style>
		:root {
			--dark-blue: #010120;
			--pure-white: #ffffff;
			--white-12: rgba(255, 255, 255, 0.12);
			--white-08: rgba(255, 255, 255, 0.08);
			--white-42: rgba(255, 255, 255, 0.42);
			--white-66: rgba(255, 255, 255, 0.66);
			--lavender: #bdbbff;
			--green: #6bd29a;
			--red: #ff6b6b;
			--surface: rgba(1, 1, 32, 0.6);
			--surface-2: rgba(1, 1, 32, 0.8);
			--shadow: rgba(1, 1, 32, 0.1) 0px 4px 10px;
			--radius-sm: 4px;
			--radius-md: 8px;
		}
		* { box-sizing: border-box; margin:0; padding:0; }
		html { scroll-behavior: smooth; }
		body { background:var(--dark-blue); color:var(--pure-white); font-family:'Outfit', 'The Future', Arial, sans-serif; min-height:100vh; line-height:1.4; }
		a { color:var(--lavender); text-decoration:none; transition:opacity 0.2s; }
		a:hover { opacity:0.8; }
		::selection { background:var(--lavender); color:var(--dark-blue); }
		
		/* Layout */
		.container { max-width:1400px; margin:0 auto; padding:0 24px; }
		.page-header { padding:32px 0 24px; }
		
		/* Navigation */
		.nav { position:sticky; top:0; z-index:100; backdrop-filter:blur(12px); background:rgba(1,1,32,0.88); border-bottom:1px solid var(--white-12); }
		.nav-inner { display:flex; align-items:center; justify-content:space-between; min-height:60px; gap:20px; }
		.nav-brand { display:flex; align-items:center; gap:12px; }
		.nav-logo { width:28px; height:28px; }
		.nav-title { font-family:'JetBrains Mono', monospace; font-size:13px; font-weight:500; letter-spacing:0.12em; text-transform:uppercase; }
		.nav-links { display:flex; gap:20px; align-items:center; }
		.nav-link { font-family:'JetBrains Mono', monospace; font-size:11px; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; color:var(--white-66); transition:color 0.2s; }
		.nav-link:hover { color:var(--pure-white); }
		.nav-link.active { color:var(--lavender); }
		.nav-badge { background:rgba(107,210,154,0.15); color:var(--green); padding:3px 8px; border-radius:var(--radius-sm); font-size:10px; margin-left:6px; }
		
		/* Hero Section */
		.hero { padding:48px 0 32px; position:relative; }
		.hero::before { content:''; position:absolute; inset:0; background:radial-gradient(ellipse 70% 50% at 50% 0%, rgba(189,187,255,0.08) 0%, transparent 70%); pointer-events:none; }
		.hero-content { position:relative; z-index:1; display:grid; grid-template-columns:1fr 280px; gap:32px; align-items:start; }
		@media (max-width: 900px) { .hero-content { grid-template-columns:1fr; } }
		.hero-text { min-width:0; }
		.eyebrow { font-family:'JetBrains Mono', monospace; font-size:10px; font-weight:500; letter-spacing:0.12em; text-transform:uppercase; color:var(--white-42); margin-bottom:12px; }
		.hero h1 { font-size:clamp(1.8rem, 4vw, 2.8rem); font-weight:500; letter-spacing:-1.92px; line-height:1.05; margin-bottom:16px; }
		.hero h1 em { color:var(--lavender); font-style:italic; }
		.hero p { color:var(--white-66); font-size:14px; letter-spacing:-0.16px; max-width:56ch; line-height:1.5; }
		
		/* Stats Grid */
		.stats-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:16px; padding:24px 0; }
		.stat-card { background:var(--surface); border:1px solid var(--white-12); border-radius:var(--radius-md); padding:20px 24px; transition:border-color 0.2s; }
		.stat-card:hover { border-color:rgba(189,187,255,0.3); }
		.stat-label { font-family:'JetBrains Mono', monospace; font-size:10px; font-weight:500; letter-spacing:0.1em; text-transform:uppercase; color:var(--white-42); margin-bottom:12px; display:flex; align-items:center; gap:8px; }
		.stat-value { font-family:'Outfit', sans-serif; font-size:28px; font-weight:500; letter-spacing:-1.92px; color:var(--pure-white); }
		.stat-meta { font-family:'JetBrains Mono', monospace; font-size:11px; color:var(--white-42); margin-top:8px; }
		
		/* Section Cards */
		.section-card { background:var(--surface); border:1px solid var(--white-12); border-radius:var(--radius-md); overflow:hidden; margin-bottom:24px; }
		.section-header { display:flex; justify-content:space-between; align-items:center; padding:16px 20px; border-bottom:1px solid var(--white-08); flex-wrap:wrap; gap:12px; }
		.section-title-group { display:flex; flex-direction:column; gap:4px; }
		.section-title { font-family:'Outfit', sans-serif; font-size:18px; font-weight:500; letter-spacing:-0.22px; color:var(--pure-white); }
		.section-subtitle { font-family:'JetBrains Mono', monospace; font-size:10px; color:var(--white-42); text-transform:uppercase; letter-spacing:0.08em; }
		.section-meta { font-family:'JetBrains Mono', monospace; font-size:11px; color:var(--white-42); display:flex; align-items:center; gap:8px; }
		.live-indicator { display:inline-flex; align-items:center; gap:6px; }
		.live-indicator::before { content:''; width:8px; height:8px; border-radius:50%; background:var(--green); animation:pulse 2s infinite; }
		@keyframes pulse { 0%, 100% { opacity:1; } 50% { opacity:0.5; } }
		
		/* Search Bar */
		.search-section { background:var(--surface); border:1px solid var(--white-12); border-radius:var(--radius-md); padding:20px; margin-bottom:24px; }
		.search-row { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
		.search-input-wrap { flex:1; min-width:240px; position:relative; }
		.search-input { width:100%; height:48px; background:rgba(255,255,255,0.06); border:1px solid var(--white-12); border-radius:var(--radius-sm); padding:0 16px 0 48px; color:var(--pure-white); font-family:'Outfit', sans-serif; font-size:14px; letter-spacing:-0.16px; transition:border-color 0.2s, background 0.2s; }
		.search-input:focus { outline:none; border-color:var(--lavender); background:rgba(255,255,255,0.08); }
		.search-input::placeholder { color:var(--white-42); }
		.search-icon { position:absolute; left:16px; top:50%; transform:translateY(-50%); color:var(--white-42); font-size:18px; }
		.filters-row { display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:12px; margin-top:16px; }
		.filter-group { display:flex; flex-direction:column; gap:6px; }
		.filter-label { font-family:'JetBrains Mono', monospace; font-size:10px; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; color:var(--white-42); }
		.filter-select { height:38px; background:rgba(255,255,255,0.06); border:1px solid var(--white-12); border-radius:var(--radius-sm); padding:0 32px 0 12px; color:var(--pure-white); font-family:'JetBrains Mono', monospace; font-size:11px; letter-spacing:0.04em; cursor:pointer; appearance:none; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23ffffff66' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 10px center; transition:border-color 0.2s; }
		.filter-select:focus { outline:none; border-color:var(--lavender); }
		.filter-select option { background:var(--dark-blue); }
		
		/* Summary Pills */
		.summary-pills { display:flex; gap:12px; flex-wrap:wrap; margin-top:16px; padding-top:16px; border-top:1px solid var(--white-08); }
		.summary-pill { background:rgba(255,255,255,0.04); border:1px solid var(--white-08); border-radius:var(--radius-sm); padding:10px 14px; flex:1; min-width:120px; }
		.summary-pill span { display:block; font-family:'JetBrains Mono', monospace; font-size:9px; font-weight:500; letter-spacing:0.1em; text-transform:uppercase; color:var(--white-42); margin-bottom:4px; }
		.summary-pill strong { display:block; font-family:'Outfit', sans-serif; font-size:14px; font-weight:500; color:var(--pure-white); }
		
		/* Table */
		.table-wrap { overflow-x:auto; }
		table { width:100%; border-collapse:collapse; min-width:800px; }
		thead { background:rgba(255,255,255,0.02); }
		th { font-family:'JetBrains Mono', monospace; font-size:10px; font-weight:500; letter-spacing:0.1em; text-transform:uppercase; color:var(--white-42); text-align:left; padding:14px 16px; border-bottom:1px solid var(--white-08); white-space:nowrap; }
		td { padding:14px 16px; border-bottom:1px solid var(--white-08); color:var(--white-66); font-size:13px; }
		tr:last-child td { border-bottom:none; }
		tr:hover td { background:rgba(255,255,255,0.02); }
		td code { font-family:'JetBrains Mono', monospace; font-size:11px; color:var(--pure-white); background:rgba(255,255,255,0.06); padding:3px 8px; border-radius:3px; }
		.empty-state { text-align:center; padding:48px 24px; color:var(--white-42); }
		.empty-state p { font-family:'JetBrains Mono', monospace; font-size:12px; letter-spacing:0.08em; text-transform:uppercase; }
		
		/* Status Badges */
		.status-badge { display:inline-flex; align-items:center; gap:6px; font-family:'JetBrains Mono', monospace; font-size:10px; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; padding:4px 10px; border-radius:var(--radius-sm); }
		.status-ok { background:rgba(107,210,154,0.12); color:var(--green); border:1px solid rgba(107,210,154,0.2); }
		.status-error { background:rgba(255,107,107,0.12); color:var(--red); border:1px solid rgba(255,107,107,0.2); }
		.status-dot { width:6px; height:6px; border-radius:50%; background:currentColor; }
		
		/* Artifact Links */
		.artifact-links { display:flex; gap:6px; flex-wrap:wrap; }
		.artifact-link { font-family:'JetBrains Mono', monospace; font-size:9px; font-weight:500; letter-spacing:0.06em; color:var(--lavender); padding:3px 8px; background:rgba(189,187,255,0.1); border:1px solid rgba(189,187,255,0.2); border-radius:var(--radius-sm); transition:background 0.2s; }
		.artifact-link:hover { background:rgba(189,187,255,0.18); text-decoration:none; }
		
		/* Pagination */
		.pagination { display:flex; justify-content:space-between; align-items:center; padding:14px 20px; border-top:1px solid var(--white-08); flex-wrap:wrap; gap:12px; }
		.pagination-info { font-family:'JetBrains Mono', monospace; font-size:11px; color:var(--white-42); }
		.pagination-controls { display:flex; gap:8px; align-items:center; }
		.pagination-select { height:34px; padding:0 32px 0 12px; background:rgba(255,255,255,0.06); border:1px solid var(--white-12); border-radius:var(--radius-sm); color:var(--pure-white); font-family:'JetBrains Mono', monospace; font-size:11px; appearance:none; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23ffffff66' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 10px center; cursor:pointer; }
		.pagination-select option { background:var(--dark-blue); }
		.pagination-btn { height:34px; min-width:70px; padding:0 14px; background:rgba(255,255,255,0.08); border:1px solid var(--white-12); border-radius:var(--radius-sm); color:var(--pure-white); font-family:'JetBrains Mono', monospace; font-size:11px; cursor:pointer; transition:all 0.2s; }
		.pagination-btn:hover:not(:disabled) { background:rgba(255,255,255,0.12); }
		.pagination-btn:disabled { opacity:0.4; cursor:not-allowed; }
		
		/* Project Cards */
		.project-card { background:var(--surface); border:1px solid var(--white-12); border-radius:var(--radius-md); overflow:hidden; margin-bottom:16px; transition:border-color 0.2s; }
		.project-card:hover { border-color:rgba(189,187,255,0.3); }
		.project-header { display:grid; grid-template-columns:1fr auto; gap:20px; padding:16px 20px; border-bottom:1px solid var(--white-08); align-items:center; }
		@media (max-width: 640px) { .project-header { grid-template-columns:1fr; gap:12px; } }
		.project-info h3 { font-family:'Outfit', sans-serif; font-size:16px; font-weight:500; letter-spacing:-0.16px; color:var(--pure-white); margin:0 0 6px 0; }
		.project-info p { font-family:'JetBrains Mono', monospace; font-size:10px; color:var(--white-42); margin:0; }
		.project-stats { display:flex; gap:24px; align-items:center; }
		@media (max-width: 480px) { .project-stats { gap:16px; flex-wrap:wrap; } }
		.project-stat { text-align:center; min-width:60px; }
		.project-stat-value { font-family:'Outfit', sans-serif; font-size:18px; font-weight:500; color:var(--pure-white); line-height:1; }
		.project-stat-label { font-family:'JetBrains Mono', monospace; font-size:9px; color:var(--white-42); text-transform:uppercase; letter-spacing:0.08em; margin-top:4px; }
		
		/* Status Card */
		.status-card { background:var(--surface); border:1px solid var(--white-12); border-radius:var(--radius-md); padding:20px; }
		.status-row { display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--white-08); font-size:12px; }
		.status-row:last-child { border-bottom:none; }
		.status-row-label { font-family:'JetBrains Mono', monospace; font-size:10px; color:var(--white-42); text-transform:uppercase; letter-spacing:0.08em; }
		.status-row-value { font-family:'Outfit', sans-serif; font-size:13px; color:var(--pure-white); }
		
		/* Footer */
		.footer { padding:32px 0; border-top:1px solid var(--white-08); margin-top:32px; }
		.footer p { font-family:'JetBrains Mono', monospace; font-size:11px; color:var(--white-42); text-align:center; }
		
		/* Utilities */
		.hidden { display:none !important; }
		.mono { font-family:'JetBrains Mono', monospace; }
		.text-lavender { color:var(--lavender); }
		.text-muted { color:var(--white-42); }
		
		/* Responsive */
		@media (max-width: 768px) {
			.container { padding:0 16px; }
			.search-row { flex-direction:column; }
			.search-input-wrap { width:100%; }
			.filters-row { grid-template-columns:1fr 1fr; }
			.pagination { flex-direction:column; align-items:stretch; }
			.pagination-controls { justify-content:center; }
			.hero h1 { font-size:clamp(1.8rem, 7vw, 2.5rem); }
		}
		@media (max-width: 480px) {
			.filters-row { grid-template-columns:1fr; }
			.project-header { flex-direction:column; }
			.project-stats { width:100%; justify-content:space-between; }
		}
	</style>
</head>
<body>
	<nav class="nav">
		<div class="container nav-inner">
			<div class="nav-brand">
				<svg class="nav-logo" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
					<rect width="64" height="64" rx="14" fill="#010120"/>
					<rect x="14" y="14" width="22" height="22" stroke="#bdbbff" stroke-width="3"/>
					<rect x="28" y="28" width="22" height="22" stroke="#ffffff" stroke-width="3"/>
				</svg>
				<span class="nav-title">Morph Stats</span>
			</div>
			<div class="nav-links">
				<span class="nav-link active">Dashboard</span>
				<a href="/browser-recordings?token=${encodeURIComponent(options.token)}" class="nav-link">Recordings</a>
			</div>
		</div>
	</nav>

	<main class="container">
		<header class="hero">
			<div class="hero-content">
				<div class="hero-text">
					<p class="eyebrow">Operational dashboard</p>
					<h1>Track <em>Morph</em> usage, compaction savings, and edited files by project.</h1>
					<p>Auto-run dashboard for local and SSH workflows. Tokenized access, 30-day retention, and project-first grouping keep the data readable without turning the plugin into a full monitoring stack.</p>
				</div>
				<div class="status-card" id="status-card">
					<div class="status-row"><span class="status-row-label">Host</span><span class="status-row-value">${escapeHtml(options.host)}</span></div>
					<div class="status-row"><span class="status-row-label">Port</span><span class="status-row-value">${escapeHtml(String(options.port))}</span></div>
					<div class="status-row"><span class="status-row-label">Storage</span><span class="status-row-value mono" style="font-size:11px;">${escapeHtml(options.storagePath)}</span></div>
					<div class="status-row"><span class="status-row-label">Auto compact</span><span class="status-row-value">${escapeHtml("proactiveAutoCompact")}</span></div>
					<div class="status-row"><span class="status-row-label">Last activity</span><span class="status-row-value">${escapeHtml(formatHumanTime(summary.lastActivityAt, { timeZone: serverTimeZone }))}</span></div>
					<div class="status-row"><span class="status-row-label">Timezone</span><span class="status-row-value">${escapeHtml(serverTimeZone)}</span></div>
				</div>
			</div>
		</header>

		<section>
			<div class="stats-grid" id="stats-metrics-grid">
				<div class="stat-card">
					<div class="stat-label">Total calls</div>
					<div class="stat-value">${formatNumber(summary.totalCalls)}</div>
				</div>
				<div class="stat-card">
					<div class="stat-label">Success</div>
					<div class="stat-value">${formatNumber(summary.successCount)}</div>
				</div>
				<div class="stat-card">
					<div class="stat-label">Compact savings</div>
					<div class="stat-value">${formatNumber(summary.compactSavingsChars)}</div>
				</div>
				<div class="stat-card">
					<div class="stat-label">Edited files</div>
					<div class="stat-value">${formatNumber(summary.totalEditedFiles)}</div>
				</div>
			</div>
		</section>

		<section class="search-section">
			<div class="search-row">
				<div class="search-input-wrap">
					<span class="search-icon">⌕</span>
					<input id="stats-search" type="search" class="search-input" placeholder="Search project, file, repo, key suffix, or tool..." />
				</div>
			</div>
			<div class="filters-row">
				<div class="filter-group">
					<label class="filter-label" for="stats-project-filter">Project</label>
					<select id="stats-project-filter" class="filter-select">
						<option value="">All projects</option>
						${projectOptions}
					</select>
				</div>
				<div class="filter-group">
					<label class="filter-label" for="stats-tool-filter">Tool</label>
					<select id="stats-tool-filter" class="filter-select">
						<option value="">All tools</option>
						${toolOptions}
					</select>
				</div>
				<div class="filter-group">
					<label class="filter-label" for="stats-status-filter">Status</label>
					<select id="stats-status-filter" class="filter-select">
						<option value="">All statuses</option>
						<option value="ok">ok</option>
						<option value="error">error</option>
					</select>
				</div>
				<div class="filter-group">
					<label class="filter-label" for="stats-key-filter">Key suffix</label>
					<select id="stats-key-filter" class="filter-select">
						<option value="">All keys</option>
						${keyOptions}
					</select>
				</div>
			</div>
			<div class="summary-pills">
				<div class="summary-pill"><span>Scope</span><strong id="summary-scope">All activity</strong></div>
				<div class="summary-pill"><span>Projects</span><strong id="summary-projects">0 matched</strong></div>
				<div class="summary-pill"><span>Events</span><strong id="summary-events">0 matched</strong></div>
				<div class="summary-pill"><span>Mode</span><strong id="summary-mode">Live</strong></div>
			</div>
		</section>

		<section class="section-card">
			<div class="section-header">
				<div class="section-title-group">
					<span class="section-subtitle">Activity stream</span>
					<h2 class="section-title">Recent events</h2>
				</div>
				<span class="section-meta">
					<span class="live-indicator"></span>
					${formatNumber(summary.recentEvents.length)} events
				</span>
			</div>
			<div class="table-wrap">
				<table>
					<thead><tr><th>Time</th><th>Tool</th><th>Status</th><th>Project</th><th>Path / Repo</th><th>Key</th></tr></thead>
					<tbody id="recent-events-body">${renderRecentRows(summary)}</tbody>
				</table>
			</div>
			<div class="pagination">
				<div class="pagination-controls">
					<select id="recent-page-size" class="pagination-select">
						<option value="5">5 / page</option>
						<option value="10" selected>10 / page</option>
						<option value="20">20 / page</option>
						<option value="50">50 / page</option>
					</select>
				</div>
				<span class="pagination-info" id="recent-page-info">Page 1 / 1</span>
				<div class="pagination-controls">
					<button class="pagination-btn" id="recent-prev" type="button" disabled>Prev</button>
					<button class="pagination-btn" id="recent-next" type="button" disabled>Next</button>
				</div>
			</div>
		</section>

		<section class="section-card">
			<div class="section-header">
				<div class="section-title-group">
					<span class="section-subtitle">API keys</span>
					<h2 class="section-title">Key usage</h2>
				</div>
				<span class="section-meta">${formatNumber(summary.apiKeys.length)} keys</span>
			</div>
			<div class="table-wrap">
				<table>
					<thead><tr><th>Key suffix</th><th>Hits</th><th>OK</th><th>Fail</th><th>Last used</th></tr></thead>
					<tbody id="api-keys-body">
						${summary.apiKeys.map(item => `
						<tr data-key="${escapeHtml(item.apiKeyId)}" data-hits="${item.hits}">
							<td><code>${escapeHtml(item.apiKeyId)}</code></td>
							<td>${formatNumber(item.hits)}</td>
							<td>${formatNumber(item.successCount)}</td>
							<td>${formatNumber(item.failureCount)}</td>
							<td>${escapeHtml(formatDateTime(item.lastUsedAt))}</td>
						</tr>`).join('')}
					</tbody>
				</table>
			</div>
		</section>

		<div id="projects-list">${"projectCards"}</div>

		<footer class="footer">
			<p>Data older than ${escapeHtml(String(options.retentionDays))} days is automatically removed</p>
		</footer>
	</main>
	<script>
		(() => {
			const rows = Array.from(document.querySelectorAll("#browser-recordings-page-body tr[data-search]"));
			const searchInput = document.getElementById("browser-recordings-search");
			const projectFilter = document.getElementById("browser-recordings-project-filter");
			const toolFilter = document.getElementById("browser-recordings-tool-filter");
			const statusFilter = document.getElementById("browser-recordings-status-filter");
			const keyFilter = document.getElementById("browser-recordings-key-filter");
			const sortSelect = document.getElementById("browser-recordings-sort");
			const resultsNode = document.getElementById("browser-recordings-results");
			const tbody = document.getElementById("browser-recordings-page-body");
			const normalize = (value) => String(value || "").trim().toLowerCase();
			const compareText = (a, b) => String(a || "").localeCompare(String(b || ""));
			const compareTime = (a, b) => new Date(a || 0).getTime() - new Date(b || 0).getTime();
			const openUrls = (urls) => {
				for (const url of urls) {
					if (!url) continue;
					window.open(url, "_blank", "noopener,noreferrer");
				}
			};

			const sortRows = (items) => {
				const sorted = [...items];
				switch (sortSelect.value) {
					case "time-asc":
						sorted.sort((a, b) => compareTime(a.dataset.ts, b.dataset.ts));
						break;
					case "project-asc":
						sorted.sort((a, b) => compareText(a.dataset.project, b.dataset.project));
						break;
					case "tool-asc":
						sorted.sort((a, b) => compareText(a.dataset.tool, b.dataset.tool));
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

			const applyFilters = () => {
				const search = normalize(searchInput.value);
				const project = projectFilter.value;
				const tool = toolFilter.value;
				const status = statusFilter.value;
				const key = keyFilter.value;
				const matchedRows = [];
				let matched = 0;
				for (const row of rows) {
					const matchesSearch = !search || (row.dataset.search || "").includes(search);
					const matchesProject = !project || row.dataset.project === project;
					const matchesTool = !tool || row.dataset.tool === tool;
					const matchesStatus = !status || row.dataset.status === status;
					const matchesKey = !key || row.dataset.key === key;
					const visible = matchesSearch && matchesProject && matchesTool && matchesStatus && matchesKey;
					row.classList.toggle("hidden", !visible);
					if (visible) {
						matched += 1;
						matchedRows.push(row);
					}
				}
				for (const row of sortRows(matchedRows)) {
					tbody.appendChild(row);
				}
				resultsNode.textContent = matched + " recording" + (matched === 1 ? "" : "s");
			};

			for (const element of [searchInput, projectFilter, toolFilter, statusFilter, keyFilter, sortSelect]) {
				element.addEventListener("input", applyFilters);
				element.addEventListener("change", applyFilters);
			}

			document.addEventListener("click", async (event) => {
				const copyButton = event.target.closest("[data-copy-url]");
				if (copyButton) {
					const url = copyButton.getAttribute("data-copy-url") || "";
					if (!url) return;
					try {
						await navigator.clipboard.writeText(url);
						const previous = copyButton.textContent;
						copyButton.textContent = "Copied";
						window.setTimeout(() => {
							copyButton.textContent = previous;
						}, 1200);
					} catch {
						window.prompt("Copy video URL", url);
					}
					return;
				}

				const openAllButton = event.target.closest("[data-open-all]");
				if (openAllButton) {
					const raw = openAllButton.getAttribute("data-open-all") || "{}";
					try {
						const parsed = JSON.parse(raw);
						openUrls([parsed.video, parsed.webp, parsed.network, parsed.console]);
					} catch {
						// Ignore malformed payloads and keep the page usable.
					}
				}
			});

			applyFilters();
		})();
	</script>
</body>
</html>`;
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
	<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23010120'/%3E%3Crect x='14' y='14' width='22' height='22' fill='none' stroke='%23bdbbff' stroke-width='3'/%3E%3Crect x='28' y='28' width='22' height='22' fill='none' stroke='%23ffffff' stroke-width='3'/%3E%3C/svg%3E" />
	<link rel="preconnect" href="https://fonts.googleapis.com">
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
	<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
	<style>
		:root {
			--dark-blue: #010120;
			--pure-white: #ffffff;
			--pure-black: #000000;
			--white-12: rgba(255, 255, 255, 0.12);
			--white-08: rgba(255, 255, 255, 0.08);
			--white-42: rgba(255, 255, 255, 0.42);
			--white-66: rgba(255, 255, 255, 0.66);
			--lavender: #bdbbff;
			--black-08: rgba(0, 0, 0, 0.08);
			--black-04: rgba(0, 0, 0, 0.04);
			--surface: rgba(1, 1, 32, 0.6);
			--surface-2: rgba(1, 1, 32, 0.8);
			--shadow: rgba(1, 1, 32, 0.1) 0px 4px 10px;
		}
		* { box-sizing: border-box; }
		body { margin:0; background:var(--dark-blue); color:var(--pure-white); font-family:'Outfit', 'The Future', Arial, sans-serif; }
		.wrap { max-width:1200px; margin:0 auto; padding:0 24px; width:100%; }
		@media (max-width: 640px) { .wrap { padding:0 18px; } }
		.hero, .cta { position:relative; }
		nav { position:sticky; top:0; z-index:10; backdrop-filter: blur(10px); background:rgba(1, 1, 32, 0.86); border-bottom:1px solid var(--white-12); }
		nav .wrap { display:flex; align-items:center; justify-content:space-between; min-height:64px; gap:16px; }
		.brand { display:flex; gap:12px; align-items:center; font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; letter-spacing:0.14em; text-transform:uppercase; font-size:12px; font-weight:500; }
		.mark { position:relative; width:18px; height:18px; }
		.mark::before, .mark::after { content:''; position:absolute; border:1px solid var(--white-12); width:12px; height:12px; }
		.mark::before { top:0; left:0; }
		.mark::after { right:0; bottom:0; }
		.actions { display:flex; gap:16px; flex-wrap:wrap; align-items:center; }
		section { padding:22px 0; }
		.hero { padding:30px 0 18px; }
		.hero-grid, .top-grid { display:grid; grid-template-columns:1.2fr .8fr; gap:20px; position:relative; }
		@media (max-width: 900px) { .hero-grid, .top-grid { grid-template-columns:1fr; } }
		h1, h2, h3 { font-family:'Outfit', 'The Future', Arial, sans-serif; font-weight:500; margin:0; text-wrap:balance; }
		h1 { font-size:clamp(2rem, 6.4vw, 3.6rem); line-height:1.02; letter-spacing:-1.92px; }
		h2 { font-size:clamp(1.9rem, 3.2vw, 2.7rem); line-height:1.08; letter-spacing:-0.8px; }
		h3 { font-size:clamp(1.2rem, 2vw, 1.5rem); line-height:1.15; letter-spacing:-0.22px; }
		h1 em, h2 em { color:var(--lavender); font-style:italic; }
		p { color:var(--white-66); line-height:1.30; letter-spacing:-0.16px; }
		.eyebrow { font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; color:var(--white-42); margin-bottom:10px; font-size:11px; font-weight:500; letter-spacing:0.055px; text-transform:uppercase; }
		.muted, code, th, label, select, input, button { font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; font-size:12px; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; }
		.muted { color:var(--white-42); text-transform:none; letter-spacing:normal; }
		.card { background:var(--surface); border:1px solid var(--white-12); border-radius:8px; padding:24px 32px; position:relative; overflow:hidden; box-shadow:var(--shadow); }
		.status-card .row, .mini-stat { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-top:1px solid var(--white-08); }
		.status-card .row:first-child { border-top:0; }
		.status-card .row strong { font-family:'Outfit', 'The Future', Arial, sans-serif; font-weight:500; font-size:14px; }
		.status-card .row .muted { font-size:12px; }
		.grid-4 { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:16px; }
		@media (max-width: 900px) { .grid-4 { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
		.stat { padding:18px 24px; background:var(--surface); border:1px solid var(--white-12); border-radius:8px; box-shadow:var(--shadow); }
		.stat > span { font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; font-size:11px; font-weight:500; letter-spacing:0.055px; text-transform:uppercase; color:var(--white-42); }
		.stat strong { display:block; font-family:'Outfit', 'The Future', Arial, sans-serif; font-size:clamp(2rem, 4vw, 3rem); font-weight:500; margin-top:8px; letter-spacing:-1.92px; }
		.segctl { background:var(--surface); border:1px solid var(--white-12); border-radius:4px; padding:3px; display:inline-flex; gap:6px; }
		.seg { height:28px; padding:0 14px; border-radius:4px; color:var(--white-66); display:flex; align-items:center; cursor:pointer; }
		.seg.on { background:rgba(255, 255, 255, 0.12); color:var(--pure-white); }
		.card-head { display:flex; justify-content:space-between; gap:16px; align-items:flex-start; margin-bottom:12px; }
		@media (max-width: 900px) { .card-head { flex-direction:column; } }
		.stat-group { display:grid; grid-template-columns:repeat(2, minmax(120px, 1fr)); gap:12px; width:min(100%, 420px); }
		.mini-stat { flex-direction:column; gap:4px; align-items:flex-start; }
		.mini-stat span { font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; font-size:10px; font-weight:400; letter-spacing:0.05px; text-transform:uppercase; color:var(--white-42); }
		.mini-stat strong { font-family:'Outfit', 'The Future', Arial, sans-serif; font-size:14px; font-weight:500; color:var(--pure-white); }
		.table-wrap { overflow:auto; border:1px solid var(--white-12); border-radius:8px; background:var(--surface-2); }
		table { width:100%; border-collapse:collapse; min-width:760px; }
		th, td { text-align:left; padding:14px 16px; border-top:1px solid var(--white-08); min-width:0; }
		th { color:var(--white-42); background:rgba(255,255,255,0.02); }
		td { color:var(--white-66); }
		td code, .muted code { text-transform:none; letter-spacing:normal; font-size:12px; color:var(--pure-white); }
		.empty { color:var(--white-42); }
		.stack { display:grid; gap:16px; }
		.control-matrix { display:grid; grid-template-columns:1.15fr .85fr; gap:12px; }
		@media (max-width: 980px) { .control-matrix { grid-template-columns:1fr; } }
		.command-bar {
			display:flex; align-items:center; gap:12px; min-height:54px; padding:8px 12px;
			background:rgba(255, 255, 255, 0.12); border:1px solid var(--white-12); border-radius:4px;
		}
		.command-icon {
			width:34px; height:34px; border-radius:4px; display:grid; place-items:center;
			background:rgba(255, 255, 255, 0.08); border:1px solid var(--white-12); color:var(--lavender); font-size:14px;
		}
		.command-bar input {
			flex:1; min-width:0; background:transparent; border:0; outline:none; color:var(--pure-white);
			font-family:'Outfit', 'The Future', Arial, sans-serif; font-size:15px; letter-spacing:-0.16px;
		}
		.command-hint { white-space:nowrap; color:var(--white-42); font-size:12px; }
		@media (max-width: 640px) { .command-hint { display:none; } }
		.control-card { display:grid; gap:12px; padding:14px; background:var(--surface); border:1px solid var(--white-12); border-radius:8px; box-shadow:var(--shadow); }
		.control-card-head { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; }
		.control-card-head p { margin:0; max-width:44ch; }
		.filters { display:grid; gap:10px; grid-template-columns:repeat(2, minmax(0, 1fr)); }
		@media (max-width: 640px) { .filters { grid-template-columns:1fr; } }
		.control { display:grid; gap:8px; min-width:0; }
		.control label { color:var(--white-42); transition: color 180ms ease; font-size:11px; letter-spacing:0.055px; }
		.control input, .control select {
			width:100%; height:40px; background:rgba(255, 255, 255, 0.08); color:var(--pure-white); border:1px solid var(--white-12);
			border-radius:4px; padding:0 12px; text-transform:none; letter-spacing:0.03em; font-size:13px;
			transition: border-color 180ms ease, background 180ms ease, box-shadow 180ms ease;
		}
		.control.active label { color:var(--lavender); }
		.control.active input, .control.active select {
			background:rgba(255, 255, 255, 0.12);
			border-color:rgba(189, 187, 255, 0.4);
			box-shadow:0 0 0 1px rgba(189, 187, 255, 0.12) inset;
		}
		.toolbar { display:flex; justify-content:space-between; gap:16px; align-items:flex-end; flex-wrap:wrap; }
		.results-meta { color:var(--white-42); font-size:14px; }
		.live-dot { display:inline-flex; align-items:center; gap:8px; }
		.live-dot::before {
			content:""; width:8px; height:8px; border-radius:4px; background:#6bd29a;
			box-shadow:0 0 0 4px rgba(107,210,154,0.12);
		}
		.active-summary {
			display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:12px;
		}
		@media (max-width: 900px) { .active-summary { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
		@media (max-width: 520px) { .active-summary { grid-template-columns:1fr; } }
		.summary-pill {
			padding:10px 12px; border-radius:4px; background:rgba(255, 255, 255, 0.08); border:1px solid var(--white-12);
		}
		.summary-pill span { display:block; font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; color:var(--white-42); font-size:10px; font-weight:400; letter-spacing:0.05px; text-transform:uppercase; }
		.summary-pill strong { display:block; margin-top:8px; font-family:'Outfit', 'The Future', Arial, sans-serif; color:var(--pure-white); font-size:14px; font-weight:500; letter-spacing:-0.16px; }
		.section-shell { display:grid; gap:16px; }
		#projects-list { display:grid; gap:14px; }
		.pagination-bar { display:flex; justify-content:space-between; gap:10px; align-items:center; flex-wrap:wrap; margin-top:10px; }
		.pagination-group { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
		.pagination-label { color:var(--white-42); font-size:12px; }
		.pagination-select {
			height:34px; min-width:72px; background:rgba(255, 255, 255, 0.08); color:var(--pure-white); border:1px solid var(--white-12);
			border-radius:4px; padding:0 30px 0 10px; text-transform:none; letter-spacing:0.03em; font-size:12px;
		}
		.pagination-button {
			height:34px; min-width:56px; background:rgba(255, 255, 255, 0.12); color:var(--pure-white); border:1px solid var(--white-12); border-radius:4px; padding:0 10px; cursor:pointer;
			transition: border-color 180ms ease, background 180ms ease, color 180ms ease; font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace;
		}
		.pagination-button[disabled] { opacity:.45; cursor:not-allowed; }
		.dotgrid {
			position:absolute; inset:0; pointer-events:none; z-index:0; opacity:0.06;
			background-image:radial-gradient(circle, var(--white-66) 1px, transparent 1px);
			background-size:24px 24px; mask-image:radial-gradient(ellipse 80% 80% at 50% 50%, black 40%, transparent 100%);
		}
		.hero-grid > * { position:relative; z-index:1; }
		.hidden { display:none !important; }
		.footer-note { color:var(--white-42); font-size:14px; }
		a { color: var(--lavender); text-decoration: none; }
		a:hover { text-decoration: underline; }
		/* Project card specific styles */
		.project-card { display:block; }
		.project-card .card-head h2 { font-size:clamp(1.2rem, 2vw, 1.5rem); letter-spacing:-0.22px; color:var(--pure-white); }
		.project-card .card-head .muted { font-family:'JetBrains Mono', 'PP Neue Montreal Mono', Georgia, monospace; font-size:12px; color:var(--white-42); letter-spacing:normal; text-transform:none; }
	</style>
</head>
<body>
	<nav>
		<div class="wrap">
			<div class="brand"><span class="mark"></span> Morph Stats</div>
			<div class="actions" style="display:flex; align-items:center; gap:16px; flex-wrap:wrap;">
				<a href="/browser-recordings?token=${encodeURIComponent(options.token)}">Browser recordings</a>
				<div class="segctl"><span class="seg on">Live</span><span class="seg">30d retention</span></div>
			</div>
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
				<div class="row"><span class="muted">Auto compact</span><strong>${escapeHtml("proactiveAutoCompact")}</strong></div>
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
			<section class="card">
				<div class="card-head">
					<div>
						<p class="eyebrow">Browser recordings</p>
						<h2>Recent <em>Morph browser</em> sessions and artifact links.</h2>
					</div>
				</div>
				<div class="table-wrap">
					<table>
						<thead><tr><th>Time</th><th>Tool</th><th>Status</th><th>Project</th><th>Target URL</th><th>Recording ID</th><th>Video</th><th>WebP</th><th>Network</th><th>Console</th></tr></thead>
						<tbody id="browser-recordings-body">${renderBrowserRecordingRows(summary)}</tbody>
					</table>
				</div>
				<div class="pagination-bar">
					<div class="pagination-group">
						<span class="pagination-label">Browser recordings per page</span>
						<select id="browser-recordings-page-size" class="pagination-select">
							<option value="5">5</option>
							<option value="10" selected>10</option>
							<option value="20">20</option>
							<option value="50">50</option>
						</select>
					</div>
					<div class="pagination-group">
						<button class="pagination-button" id="browser-recordings-prev" type="button">Prev</button>
						<span class="pagination-label" id="browser-recordings-page-info">Page 1 / 1</span>
						<button class="pagination-button" id="browser-recordings-next" type="button">Next</button>
					</div>
				</div>
			</section>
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
			<div id="projects-list">${"projectCards"}</div>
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
			const "projectCards" = Array.from(document.querySelectorAll(".project-card"));
			const recentRows = Array.from(document.querySelectorAll("#recent-events-body tr[data-search]"));
			const browserRecordingRows = Array.from(document.querySelectorAll("#browser-recordings-body tr[data-search]"));
			const browserRecordingsPageSize = document.getElementById("browser-recordings-page-size");
			const browserRecordingsPrev = document.getElementById("browser-recordings-prev");
			const browserRecordingsNext = document.getElementById("browser-recordings-next");
			const browserRecordingsPageInfo = document.getElementById("browser-recordings-page-info");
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
				browserRecordingsPage: 1,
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

				const matchingProjects = "projectCards".filter((card) => {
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

				const matchingBrowserRows = browserRecordingRows.filter((row) => {
					const matchesSearch = !search || (row.dataset.search || "").includes(search);
					const matchesProject = !project || row.dataset.project === project;
					const matchesTool = !tool || row.dataset.tool === tool;
					const matchesStatus = !status || row.dataset.status === status;
					const matchesKey = !key || row.dataset.key === key;
					return matchesSearch && matchesProject && matchesTool && matchesStatus && matchesKey;
				});

				const sortedBrowserRows = sortRecentRows(matchingBrowserRows);
				const browserPaging = paginate(sortedBrowserRows, state.browserRecordingsPage, Number(browserRecordingsPageSize.value || 10));
				state.browserRecordingsPage = browserPaging.page;
				for (const row of browserRecordingRows) {
					const visible = browserPaging.visibleSet.has(row);
					row.classList.toggle("hidden", !visible);
				}
				for (const row of sortedBrowserRows) {
					row.parentNode.appendChild(row);
				}
				browserRecordingsPageInfo.textContent = "Page " + browserPaging.page + " / " + browserPaging.totalPages;
				browserRecordingsPrev.disabled = browserPaging.page <= 1;
				browserRecordingsNext.disabled = browserPaging.page >= browserPaging.totalPages;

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
				for (const card of "projectCards") {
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
				filterMeta.textContent = "Showing " + matchingProjects.length + " matching project card(s), " + matchingRows.length + " matching recent event(s), and " + matchingBrowserRows.length + " browser recording(s).";
				summaryScope.textContent = scopeText;
				summaryProjects.textContent = matchingProjects.length + " matched";
				summaryEvents.textContent = matchingRows.length + " matched";
				summaryMode.textContent = nextModeText;
			};

			const resetPagesAndApply = () => {
				state.recentPage = 1;
				state.browserRecordingsPage = 1;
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
				'<div class="row"><span class="muted">Auto compact</span><strong>' + escapeHtml((options.runtimeStatus && options.runtimeStatus."proactiveAutoCompact") || 'unknown') + '</strong></div>',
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

			const rebuildBrowserRecordingRowDom = (event) => {
				const tbody = document.createElement("tbody");
				tbody.innerHTML = buildBrowserRecordingRowMarkup(event).trim();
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

				const browserRecordingsBody = document.getElementById("browser-recordings-body");
				browserRecordingsBody.innerHTML = nextSummary.browserRecordings?.length
					? ""
					: '<tr><td colspan="10" class="empty">No browser recordings recorded yet.</td></tr>';
				const nextBrowserRows = nextSummary.browserRecordings?.length
					? nextSummary.browserRecordings.map(rebuildBrowserRecordingRowDom)
					: [];
				for (const row of nextBrowserRows) browserRecordingsBody.appendChild(row);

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
				"projectCards".length = 0;
				"projectCards".push(...Array.from(document.querySelectorAll(".project-card")));
				recentRows.length = 0;
				recentRows.push(...Array.from(document.querySelectorAll("#recent-events-body tr[data-search]")));
				browserRecordingRows.length = 0;
				browserRecordingRows.push(...Array.from(document.querySelectorAll("#browser-recordings-body tr[data-search]")));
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

			for (const element of [searchInput, projectFilter, toolFilter, statusFilter, keyFilter, recentPageSize, browserRecordingsPageSize, projectsPageSize, recentSort, projectsSort, apiKeysPageSize]) {
				element.addEventListener("input", resetPagesAndApply);
				element.addEventListener("change", resetPagesAndApply);
			}

			browserRecordingsPrev.addEventListener("click", () => {
				state.browserRecordingsPage = Math.max(1, state.browserRecordingsPage - 1);
				applyFilters();
			});
			browserRecordingsNext.addEventListener("click", () => {
				state.browserRecordingsPage += 1;
				applyFilters();
			});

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
        if (url.pathname === "/browser-recordings") {
            const html = renderBrowserRecordingsPage(summary, renderOptions);
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(html);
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
        close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve(undefined)))),
    };
}
export { DEFAULT_STATS_HOST, DEFAULT_STATS_PORT, DEFAULT_STATS_RETENTION_DAYS, DEFAULT_STATS_STORAGE_PATH, };
