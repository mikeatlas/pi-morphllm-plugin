const DEFAULT_COMPACT_TOKEN_LIMIT = 1_000_000;
const DEFAULT_COMPACT_TOKEN_BUDGET_RATIO = 0.8;
export const ESTIMATED_CHARS_PER_TOKEN = 4;
const MIN_COMPACT_CHUNK_MESSAGE_COUNT = 1;
const MIN_RETRY_CHUNK_TOKENS = 256;

function estimateTokensFromText(text: any) {
	if (!text) return 0;
	return Math.ceil(String(text).length / ESTIMATED_CHARS_PER_TOKEN);
}

function estimateTokensFromCompactMessage(message: any) {
	if (!message) return 0;
	return estimateTokensFromText(message.content) + 12;
}

export function getCompactTokenBudget(config: any) {
	const configuredLimit = Number.isFinite(config.compactTokenLimit)
		? config.compactTokenLimit
		: DEFAULT_COMPACT_TOKEN_LIMIT;
	return Math.max(1, Math.floor(configuredLimit * DEFAULT_COMPACT_TOKEN_BUDGET_RATIO));
}

function splitTextForCompaction(text: any, tokenBudget: number) {
	if (!text) return [];
	const maxChars = Math.max(ESTIMATED_CHARS_PER_TOKEN, tokenBudget * ESTIMATED_CHARS_PER_TOKEN);
	if (text.length <= maxChars) return [text];
	return chunkTextAtBoundaries(text, maxChars);
}

function chunkTextAtBoundaries(text: string, maxChars: number) {
	const chunks = [];
	let start = 0;
	while (start < text.length) {
		const end = findChunkEnd(text, start, maxChars);
		chunks.push(text.slice(start, end));
		start = end;
	}
	return chunks.filter(Boolean);
}

function findChunkEnd(text: string, start: number, maxChars: number) {
	let end = Math.min(text.length, start + maxChars);
	if (end >= text.length) return end;
	const preferred = Math.max(text.lastIndexOf("\n\n", end), text.lastIndexOf("\n", end), text.lastIndexOf(" ", end));
	return preferred > start ? preferred : end;
}

function buildCompactInputChunks(compactInput: any[], tokenBudget: number) {
	const chunks: any[] = [];
	let current: any[] = [];
	let currentTokens = 0;
	for (const message of compactInput) {
		const next = appendCompactMessage(chunks, current, currentTokens, message, tokenBudget);
		current = next.current;
		currentTokens = next.currentTokens;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

function appendCompactMessage(chunks: any[], current: any[], currentTokens: number, message: any, tokenBudget: number) {
	const messageTokens = estimateTokensFromCompactMessage(message);
	if (messageTokens > tokenBudget) return appendSplitMessage(chunks, current, currentTokens, message, tokenBudget);
	if (current.length >= MIN_COMPACT_CHUNK_MESSAGE_COUNT && currentTokens + messageTokens > tokenBudget) {
		chunks.push(current);
		return { current: [message], currentTokens: messageTokens };
	}
	return { current: [...current, message], currentTokens: currentTokens + messageTokens };
}

function appendSplitMessage(chunks: any[], current: any[], currentTokens: number, message: any, tokenBudget: number) {
	let nextCurrent = current;
	let nextTokens = currentTokens;
	for (const part of splitTextForCompaction(message.content, tokenBudget)) {
		const splitMessage = { role: message.role, content: part };
		if (nextCurrent.length > 0) chunks.push(nextCurrent);
		chunks.push([splitMessage]);
		nextCurrent = [];
		nextTokens = 0;
	}
	return { current: nextCurrent, currentTokens: nextTokens };
}

function isMorphCompactTooLargeError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error || "");
	return /input too large|max\s+1000000|too many tokens|token limit|413/i.test(message);
}

function isMorphCompactRetryableServerError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error || "");
	const status = (error as any)?.status || (error as any)?.statusCode || (error as any)?.response?.status;
	return status === 500 || /\b5\d\d\b|internal compaction error|internal server error/i.test(message);
}

function shouldRetryWithSmallerChunks(error: unknown) {
	return isMorphCompactTooLargeError(error) || isMorphCompactRetryableServerError(error);
}

function getNextEmergencyRatio(currentRatio: number) {
	if (!Number.isFinite(currentRatio) || currentRatio <= 0) return 0.05;
	return Math.max(0.05, currentRatio / 2);
}

export async function compactMessagesWithBudget(compactClient: any, compactInput: any[], config: any, options: any = {}) {
	const tokenBudget = getCompactTokenBudget(config);
	const compactQuery = options.query || config.compactQuery;
	const compactRatio = Math.max(0.05, Number.isFinite(options.compressionRatio) ? options.compressionRatio : config.compactRatio);
	let chunks = buildCompactInputChunks(compactInput, tokenBudget);
	if (chunks.length === 0) return { output: "", attempts: 0, chunkCount: 0, chunked: false };
	return await compactChunksWithRetry(compactClient, compactInput, config, options, chunks, compactQuery, compactRatio, tokenBudget);
}

async function compactChunksWithRetry(compactClient: any, input: any[], config: any, options: any, chunks: any[], query: string, ratio: number, tokenBudget: number) {
	let attempts = 0;
	let maxChunkTokens = tokenBudget;
	let chunked = chunks.length > 1;
	for (;;) {
		try {
			return await compactChunks(compactClient, chunks, config, options, query, ratio, attempts, chunked, maxChunkTokens);
		} catch (error) {
			if (!shouldRetryWithSmallerChunks(error) || maxChunkTokens <= MIN_RETRY_CHUNK_TOKENS) throw error;
			maxChunkTokens = Math.max(MIN_RETRY_CHUNK_TOKENS, Math.floor(maxChunkTokens / 2));
			chunks = buildCompactInputChunks(input, maxChunkTokens);
			chunked = true;
		}
	}
}

async function compactChunks(compactClient: any, chunks: any[], config: any, options: any, query: string, ratio: number, attempts: number, chunked: boolean, maxChunkTokens: number): Promise<any> {
	if (chunks.length === 1) return await compactSingleChunk(compactClient, chunks[0], config, query, ratio, attempts, chunked);
	const summaries = await summarizeChunks(compactClient, chunks, config, query, ratio);
	if (chunks.every((chunk) => chunk.length === 1)) return { output: summaries.map((summary) => summary.content).join("\n\n"), attempts: attempts + chunks.length, chunkCount: chunks.length, chunked: true };
	const next = await compactMessagesWithBudget(compactClient, summaries, { ...config, compactTokenLimit: maxChunkTokens }, options);
	return { output: next.output, attempts: attempts + chunks.length + next.attempts, chunkCount: chunks.length, chunked: true };
}

async function compactSingleChunk(compactClient: any, messages: any[], config: any, query: string, ratio: number, attempts: number, chunked: boolean) {
	const result = await compactChunk(compactClient, messages, config, query, ratio);
	return { output: result.output, attempts: attempts + 1, chunkCount: 1, chunked };
}

async function summarizeChunks(compactClient: any, chunks: any[], config: any, query: string, ratio: number) {
	const summaries = [];
	for (const chunk of chunks) summaries.push({ role: "assistant", content: (await compactChunk(compactClient, chunk, config, query, ratio)).output });
	return summaries;
}

async function compactChunk(compactClient: any, messages: any[], config: any, query: string, ratio: number) {
	return await compactClient.compact({ messages, query, compressionRatio: ratio, preserveRecent: 0, includeMarkers: config.compactIncludeMarkers, includeLineRanges: config.compactIncludeLineRanges });
}

export function estimateCompactInputChars(compactInput: any[]) {
	return compactInput.reduce((total, message) => total + (message.content?.length || 0), 0);
}

export function buildEmergencyCompactOptions(config: any) {
	return { query: buildEmergencyCompactQuery(config), compressionRatio: getNextEmergencyRatio(config.compactRatio) };
}

function buildEmergencyCompactQuery(config: any) {
	return [
		config.compactQuery,
		"Emergency context recovery mode: produce a very short operational memory, not a transcript.",
		"Keep only the current user goal, hard constraints, files touched, important decisions, unresolved errors, and next concrete steps.",
		"Drop old tool output, repeated logs, stale exploration, greetings, reasoning detours, and obsolete alternatives.",
		"Prefer compact bullets. Preserve exact file paths, commands, IDs, and user-approved decisions only when still needed.",
	].join("\n");
}

export function trimMessagesForCompaction(messages: any[], preserveRecent: number) {
	if (preserveRecent <= 0) return { older: [...messages], recent: [] };
	if (messages.length <= preserveRecent) return null;
	return { older: messages.slice(0, -preserveRecent), recent: messages.slice(-preserveRecent) };
}
