# Automation Gates

`mise.toml` is the canonical source for local validation gates.

## Gates

- `mise run dev`: fast local developer suite for small edits.
- `mise run affected`: changed-file validation. It runs changed test files directly, checks changed JavaScript syntax, and falls back to the full test suite when impact cannot be proven safely.
- `mise run release`: deterministic release-readiness suite. This is the `/until-done` verify command.
- `mise run parity`: verifies that the GitHub Agentic Workflow invokes the same release gate.

## Determinism And Caching

The project currently uses deterministic no-cache validation. Node's test runner executes isolated test files without network access unless a test explicitly supplies fake clients. GitHub Actions uses `jdx/mise-action` caching for tool installation and `npm ci` for dependency determinism.

## Parallel Safety

Node's built-in test runner provides safe file-level execution for the current suite. The affected gate avoids shared mutable test selection state by deriving inputs from `git diff --name-only HEAD`.

## GitHub Parity

`.github/workflows/agentic-validation.yml` is the minimal read-only GitHub Agentic Workflow for this scope. It checks out code, installs tools with mise, installs dependencies with `npm ci`, and runs `mise run release`.
