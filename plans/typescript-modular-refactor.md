# TypeScript Modular Refactor Plan

## Goal

Refactor `extensions/morph/index.js` into a modular TypeScript codebase without changing runtime behavior. Keep `index` as a thin Pi extension composition root, isolate pure helpers for focused tests, and migrate leaf modules before runtime hook glue.

## Constraints

- Preserve existing extension behavior and public tool/command names.
- Keep all existing tests passing after each phase.
- Avoid a big-bang rewrite; each phase should be reviewable and revertible.
- Do not update `CHANGELOG.md` until the change is confirmed final.
- Keep package-first Pi usage and bundled skill/package metadata intact.

## Phase 0: Baseline And Build Decision

- Run `npm test` on the worktree and record current pass/skip counts.
- Decide TS execution strategy:
  - Preferred: TypeScript source compiled to `dist/` or package-local JS before publish.
  - Alternative: stay ESM JS with JSDoc types if Pi package loading must remain source-direct.
- Add minimal TS config only after confirming package entry behavior.
- Add a smoke test that imports the final extension entrypoint exactly as Pi does.

Validation:

```bash
npm test
node --check extensions/morph/index.js
```

## Phase 1: Extract Pure Utilities In JS

Move low-risk pure helpers out of `index.js` while staying in JS.

Target modules:

```text
extensions/morph/result.js
extensions/morph/paths.js
extensions/morph/clients.js
extensions/morph/sound.js
```

Scope:

- `textResult`, `errorResult`, render helpers, result summary formatting.
- `resolvePath`, `pathExists`, `readFile`.
- API key selection and rotating Morph client creation.
- Sound command resolution/playback helpers.

Validation:

```bash
npm test test/utils.test.mjs test/extension.test.mjs
npm test
```

## Phase 2: Extract Existing Feature Modules

Keep JS and extract cohesive feature builders.

Target modules:

```text
extensions/morph/tools/fastapply.js
extensions/morph/tools/warpgrep.js
extensions/morph/tools/browser-url.js
extensions/morph/tools/preview-pr.js
extensions/morph/compact/budget.js
extensions/morph/compact/proactive.js
extensions/morph/compact/session.js
extensions/morph/runtime/status.js
extensions/morph/runtime/selftest.js
extensions/morph/runtime/stats-dashboard.js
```

Scope:

- Tool builders accept explicit dependencies: `{ config, clients, helpers }`.
- Compact modules expose pure decision helpers separately from Pi hook registration.
- Runtime status/selftest return structured status first, UI rendering second.

Validation:

```bash
npm test test/extension.test.mjs test/config.test.mjs
npm test
```

## Phase 3: Thin Entrypoint

Reduce `extensions/morph/index.js` to composition only.

Target responsibilities:

- Load config.
- Create clients.
- Register tools, commands, hooks, and skills.
- Wire shared runtime state.
- Export compatibility helpers currently imported by tests.

Desired shape:

```js
export default async function extension(pi) {
  const runtime = await createMorphRuntime(pi);
  registerMorphTools(pi, runtime);
  registerMorphCommands(pi, runtime);
  registerMorphHooks(pi, runtime);
}
```

Validation:

```bash
wc -l extensions/morph/index.js
npm test
```

Acceptance target: `index.js` under 500 lines.

## Phase 4: Introduce TypeScript For Leaf Modules

Convert pure modules first.

Initial TS candidates:

```text
extensions/morph/result.ts
extensions/morph/paths.ts
extensions/morph/compact/budget.ts
extensions/morph/autotest.ts
extensions/morph/profiles.ts
extensions/morph/stats.ts
```

Type boundaries:

- Define local types for Morph config, tool result, browser recording, profile registry, and compaction stats.
- Avoid over-typing Pi context initially; use narrow local interfaces for the members actually used.
- Keep runtime SDK/client types behind small adapter interfaces to avoid tight coupling.

Validation:

```bash
npm test
npm run typecheck
```

Add `typecheck` only when TS config lands.

## Phase 5: Convert Tool Builders And Runtime Glue

Convert feature modules after leaf types settle.

Candidates:

```text
extensions/morph/tools/*.ts
extensions/morph/compact/proactive.ts
extensions/morph/runtime/*.ts
```

Scope:

- Replace ad hoc object shapes with typed runtime dependencies.
- Ensure renderer imports come from the same Pi/TUI scope as package peers.
- Preserve existing JSON schema objects for tool parameters.

Validation:

```bash
npm test
npm run typecheck
```

## Phase 6: Convert Entrypoint Last

Convert `index.js` to `index.ts` only after package entry/build is proven.

Checklist:

- Package `exports` points at built JS, not TS source, unless Pi supports TS loading here.
- Extension import smoke test uses package entry.
- Peer deps stay aligned with active Pi scope: `@earendil-works/*`.
- Tests do not rely on private module paths unless intentionally exported.

Validation:

```bash
npm test
npm run typecheck
node -e "import('./extensions/morph/index.js').then(() => console.log('ok'))"
```

Adjust the final smoke command if build output moves the entrypoint.

## Risk Register

- Pi extension loader may expect source JS entrypoints; avoid TS entry until build semantics are proven.
- TUI renderer component classes must come from the runtime-compatible `@earendil-works/pi-tui` package.
- Test skips can hide regressions if the extension import fails; keep a dedicated import smoke test unskipped.
- Config defaults are cross-cutting; centralize types and defaults before converting tool modules.
- Stats dashboard uses server lifecycle state; extract with care and keep port-collision tests.

## Suggested Commit Series

1. `refactor: extract Morph result helpers`
2. `refactor: isolate Morph client creation`
3. `refactor: move Morph tool builders`
4. `refactor: split Morph compaction runtime`
5. `build: add TypeScript config`
6. `refactor: convert Morph leaf modules to TS`
7. `refactor: convert Morph tools to TS`
8. `refactor: convert Morph extension entrypoint`

## Done Criteria

- `extensions/morph/index.*` is a thin composition root.
- All current tests pass.
- Typecheck passes if TS build is introduced.
- Package manifest and README reflect any build/entrypoint changes.
- No behavior changes beyond explicitly documented refactor cleanup.
