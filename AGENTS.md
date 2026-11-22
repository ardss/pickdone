# AGENTS — Repository-level Engineering Iron Laws

This file is the repository-wide entry point for humans and AI agents. The
package-level companion `pickdone/AGENTS.md` mirrors it (dual-pointer sync):
keep the two files' iron-law sections identical when either changes. Detailed
engineering norms live in `docs/开发规范.md`; on conflict, that document wins.

## Architecture in one line

Core Tier = desktop app (Electron + SQLite) + native MCP Server / AI CLI.
Everything else (`pickdone/server/billing`, `pickdone/mobile`, `pickdone/web`,
`pickdone/extension`, `pickdone/vscode-extension`) is the frozen Quarantine
Tier. See `docs/ARCHITECTURE-BOUNDARIES.md`.

## Four Iron Laws (mandatory for every code change)

1. **No wave-test files.** Do not create `wXX-*` wave-numbered test files
   (the 600+ `wXX-*` test cancer is banned). New tests go into the existing
   tiered suites under `pickdone/tests/` with behavior-descriptive names.
2. **No source-regex tests.** Do not write tests that assert on source code
   via regex/string matching (regex-matching source is not a test, it is a
   mirror that breaks on every refactor). Test observable behavior instead.
3. **No size-gate gaming.** Do not squash lines, minify, or create flat
   parasitic side files just to keep a file under the 800-line structural
   gate. Split along real responsibility boundaries, or record the debt in
   the ledger — never fake compliance.
4. **Parallel-lane magnet-file freeze.** While convergence lanes run in
   parallel, never touch the 7 magnet files: `CHANGELOG.md`,
   `CHANGELOG.zh.md`, `pickdone/package.json`, `pickdone/package-lock.json`,
   `pickdone/cli/structure-baseline.json`, `pickdone/tests/dualwrite-ledger.json`,
   `pickdone/renderer/index.html` / `pickdone/browser-dev/index.html`.
   Lane notes go to `docs/changelog.d/lane-<N>.md`; the hub writes the
   magnet files once at merge time.

## Hygiene baseline

- Documentation lives in the root `docs/` (single home; `pickdone/docs/` is
  retired). AI rules are this file + `pickdone/AGENTS.md`, kept in sync.
- Commit messages / code comments / identifiers in English; Chinese only in
  `i18n` language-pack copy. Commit in small verified batches; during
  parallel lanes never `git add -u` — always add by explicit pathspec and
  verify with `git show --stat`.
- Boundary gate: `node cli/check-environment-boundary.mjs` (from `pickdone/`).
