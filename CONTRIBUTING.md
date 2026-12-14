# Contributing

Squirrel is under active development and uses the [MIT License](LICENSE). Keep copyright notices with the code and document third-party dependencies and their terms.

## Development setup

1. Install Node.js 24.13+, pnpm 11.25+ and Python 3.10+ for the client integration tests. Set `SQUIRREL_TEST_PYTHON` if the interpreter is unavailable as `python` on Windows or `python3` elsewhere.
2. Run `pnpm install`.
3. Run `pnpm dev` and open `http://127.0.0.1:5173`.
4. Before proposing a change, run `pnpm check`, `pnpm test` and `pnpm build`.

GitHub Actions runs working-tree and reachable Git-history security preflights before dependency installation, then repeats the frozen install, type-check, test suite, web production build and Docker Compose API health smoke test for pushes and pull requests. The history check needs a repository with commits; this checkout currently has none. These heuristic scans do not replace the required release security checklist. The current workflow does not publish artifacts or deploy the application.

Run `node scripts/security-preflight.mjs` on the working tree. After staging and before committing, run `node scripts/security-index-preflight.mjs` on the entire Git index. Repeat after changing the staged selection. Run `node scripts/security-history-preflight.mjs` on the complete release history before publishing. The index and history checks report an error when their respective inputs are empty. Review binary assets separately.

## Engineering rules

- Keep inventory and financial logic deterministic. Do not use a model as an authorization or calculation source.
- Treat the local SQLite app as demo-only; do not expose it or use real business data.
- Every posted stock command needs transaction boundaries, source/actor/reason, exact quantities and idempotent retry behavior.
- New module actions need a versioned schema, permission, error behavior, idempotency and contract tests.
- Never add arbitrary code execution, generic SQL, shell or unrestricted filesystem tools to the Brain.
- Document untested external integrations and distinguish planned work from implemented behavior.
- Do not claim regulatory or security certification without supporting review.

## Issues and changes

Use the feature matrix and implementation plan to describe scope and acceptance evidence. Keep changes focused, include tests for changed behavior, and update `PROGRESS.md`, `CHANGELOG.md` and relevant specs when behavior changes.
