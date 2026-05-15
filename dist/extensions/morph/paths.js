import path from "node:path";
import { readFile as readFileFs } from "node:fs/promises";
import { READONLY_AGENTS } from "./config.js";
export async function readFile(fsPath) {
    return await readFileFs(fsPath, "utf8");
}
export async function pathExists(fsPath) {
    try {
        await readFileFs(fsPath);
        return true;
    }
    catch {
        return false;
    }
}
export function resolvePath(ctx, targetPath) {
    return path.isAbsolute(targetPath) ? targetPath : path.resolve(ctx.cwd, targetPath);
}
export function getAgentName(ctx) {
    return ctx.sessionManager?.getSessionName?.() || "";
}
export function isReadonlyAgent(ctx, config) {
    if (config.allowReadonlyAgents)
        return false;
    return READONLY_AGENTS.includes(getAgentName(ctx));
}
