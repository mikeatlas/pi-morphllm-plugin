export function buildMorphAutotestLauncherPrompt() {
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
export function buildMorphProfileCommandPrompt(mode) {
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
            "Explain that after the remote update flow is actually completed, they should run /morph_profile register or /morph_profile sync if they want local sticky metadata to match the final remote state.",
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
export function queueProfileCommandIntake(pi, mode) {
    try {
        pi.sendUserMessage(buildMorphProfileCommandPrompt(mode), {
            deliverAs: "followUp",
            streamingBehavior: "followUp",
            triggerTurn: true,
        });
        return true;
    }
    catch {
        return false;
    }
}
