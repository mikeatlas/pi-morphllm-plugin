import { Text } from "@earendil-works/pi-tui";
function truncatePreview(text, maxLength = 96) {
    const normalized = String(text || "").replace(/\s+/g, " ").trim();
    if (!normalized)
        return "";
    if (normalized.length <= maxLength)
        return normalized;
    return `${normalized.slice(0, maxLength - 1).trimEnd()}...`;
}
export function renderMorphCall(label, args, theme) {
    const path = args?.target_filepath || previewRepository(args) || "...";
    const instructions = truncatePreview(args?.instructions || args?.task);
    const lines = [`${theme.fg("toolTitle", theme.bold(`${label} `))}${theme.fg("accent", path)}`];
    if (instructions)
        lines.push(theme.fg("dim", instructions));
    return new Text(lines.join("\n"), 0, 0);
}
function previewRepository(args) {
    if (args?.owner && args?.repo && args?.prNumber)
        return `${args.owner}/${args.repo}#${args.prNumber}`;
    return args?.owner_repo || args?.github_url || null;
}
export function summarizeResultText(result) {
    return result.content
        ?.filter((item) => item.type === "text")
        .map((item) => item.text || "")
        .join("\n")
        .trim();
}
function formatUdiffLine(line, theme) {
    if (line.startsWith("@@"))
        return theme.fg("warning", line);
    if (line.startsWith("+") && !line.startsWith("+++"))
        return theme.fg("success", `+ ${line.slice(1)}`);
    if (line.startsWith("-") && !line.startsWith("---"))
        return theme.fg("error", `- ${line.slice(1)}`);
    if (line.startsWith("--- ") || line.startsWith("+++ "))
        return theme.fg("accent", line);
    return theme.fg("text", `  ${line.startsWith(" ") ? line.slice(1) : line}`);
}
function formatUdiffPreview(udiff, theme, expanded) {
    if (!udiff)
        return "";
    const lines = udiff.split("\n");
    const maxLines = expanded ? 28 : 10;
    const rendered = [];
    for (const line of lines) {
        if (rendered.length >= maxLines)
            break;
        if (!expanded && (line.startsWith("--- ") || line.startsWith("+++ ")))
            continue;
        rendered.push(formatUdiffLine(line, theme));
    }
    if (lines.length > rendered.length)
        rendered.push(theme.fg("dim", `... ${lines.length - rendered.length} more diff lines`));
    return rendered.join("\n");
}
function formatResultHeadline(result, options) {
    const details = result.details || {};
    if (details.created && details.path)
        return `created ${details.path}`;
    if (details.path && Number.isFinite(details.linesAdded))
        return `${details.path} +${details.linesAdded}/-${details.linesRemoved || 0}`;
    if (details.repository)
        return `${details.repository}`;
    return options.isError ? "request failed" : "completed";
}
function formatResultStats(details) {
    if (Number.isFinite(details.linesAdded) || Number.isFinite(details.linesRemoved)) {
        return `+${details.linesAdded || 0} -${details.linesRemoved || 0} ~${details.linesModified || 0}${details.dryRun ? " dry run" : " applied"}`;
    }
    return details.dryRun ? "dry run" : "";
}
export function renderMorphResult(result, options, theme) {
    if (options.isPartial)
        return renderPartialResult(result, theme);
    const details = result.details || {};
    const body = [theme.fg(options.isError ? "error" : "success", formatResultHeadline(result, options))];
    const instruction = truncatePreview(details.instruction || details.instructions);
    const stats = formatResultStats(details);
    if (instruction)
        body.push(theme.fg("dim", instruction));
    if (stats)
        body.push(theme.fg(options.isError ? "muted" : "success", stats));
    body.push(renderResultBody(result, options, theme));
    return new Text(body.join("\n"), 0, 0);
}
function renderPartialResult(result, theme) {
    const partialText = summarizeResultText(result) || "Morph working...";
    return new Text(theme.fg("warning", partialText), 0, 0);
}
function renderResultBody(result, options, theme) {
    const details = result.details || {};
    if (details.udiff)
        return formatUdiffPreview(details.udiff, theme, options.expanded);
    const summary = summarizeResultText(result);
    if (!summary)
        return theme.fg(options.isError ? "muted" : "text", "Morph completed");
    const lines = summary.split("\n");
    const maxLines = options.expanded ? 80 : 6;
    const rendered = lines.slice(0, maxLines);
    if (lines.length > rendered.length) {
        rendered.push(options.expanded ? "... preview truncated; full output is available in the tool result" : "... press Ctrl+O to expand full tool output");
    }
    return theme.fg(options.isError ? "muted" : "text", rendered.join("\n"));
}
export function textResult(text, details = {}) {
    return { content: [{ type: "text", text }], details };
}
export function errorResult(text, details = {}) {
    return { content: [{ type: "text", text }], details, isError: true };
}
