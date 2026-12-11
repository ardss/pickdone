# Test Gate Map — stage inventory, dependencies, budgets, load classes

Status: LIVE MAP (v2, 2026-12-09). Purpose: end diagnose-by-archaeology — when a
stage fails, read THIS first.

Related: `AGENTS.md` (iron laws), `CONTRIBUTING.md` (3-command workflow),
`pickdone/cli/check.mjs` (orchestrator), `pickdone/vitest.config.mjs`,
`pickdone/playwright.config.mjs`.

## Three standard commands

| Command | Scope | Runner |
| --- | --- | --- |
| `npm test` | `tests/unit/` + `tests/integration/` | Vitest 3 (`pool: 'forks'`) |
| `npm run test:e2e` | `tests/e2e/*.spec.mjs` (20 Electron desktop journeys + axe + CSSOM) | Playwright (`_electron.launch`) |
| `npm run ci` | Full merge gate (BUILD + STATIC + UNIT + LIVE + local VISUAL) | `node cli/check.mjs` |

## Stage inventory (`npm run ci`)

### 1. BUILD (pre-flight, serial)

- `vite build` (`npm run build:renderer` → `renderer-dist/`). Must succeed before
  typecheck, desktop E2E, and packaging.

### 2. STATIC pool (concurrent, pure compute, load-immune)

21 static gates: environment boundary, fingerprint, licenses, tokens, file-size,
boot-order, css-freeze, cache-stamp, commit-identity, op-feedback,
ipc-op-coverage, command-bus, sync-matrix, dualwrite, schema-manifests,
esm-graph, i18n-unused, media-lang, hover-contrast, scheduler-lru, ESLint
(including test anti-bloat guardrails), `vue-tsc --noEmit`.

- Needs: `node_modules` only.
- Load class: IMMUNE.
- Budget: 15 min per stage ceiling.

### 3. UNIT + INTEGRATION tier (`npm test`, Vitest 3)

Two Vitest projects defined in `vitest.config.mjs`:
- `unit` (`tests/unit/**/*.test.mjs`): fast isolated unit suites (also run by `.githooks/pre-push` via `npm run test:unit`).
- `integration` (`tests/integration/**/*.test.mjs`): real CLI/SQLite/loopback/HTTP-door/relay suites.

- Isolation: `pool: 'forks'`; each file runs in a fresh child process and uses isolated temp dirs (`TODO_DB_DIR` / `os.tmpdir()`).
- Scratch: every run gets one folder (`global-setup.mjs`) that is also the suite's `os.tmpdir()`, removed when the run ends — nothing lands in the system temp directory. `PICKDONE_TEST_TMP=<dir>` moves it to another drive (must exist). The desktop E2E run does the same through `playwright.config.mjs`.
- Diagnosing a timeout: a synchronous file operation held for 2 s or more is printed as `[slow-fs] <op> held <n>s (ended <time>) <path>` next to the test — a stall on the machine, not a slow test, when several processes show the same minute.
- Coverage: `npm run test:coverage` (`@vitest/coverage-v8`).
- Budget: 30 min stage ceiling in `cli/check.mjs`.

### 4. LIVE pool (`cli-smoke` + `npm run test:e2e`)

- `cli-smoke`: isolated CLI round-trip (`node cli/cli-smoke.js`, 5 min ceiling).
- `desktop E2E`: Playwright Electron (`playwright.config.mjs`, `workers: 1`, `retries: 0`, 20 min ceiling).
  - 7 domain spec files (`tests/e2e/*.spec.mjs`, 20 tests) covering core tasks, rail/pomodoro/settings, habits/moments, episodes/capture-drop, attachments, LAN sync pair, and chrome/axe-core/CSSOM integrity.
  - Every test launches an isolated Electron instance with a pre-seeded temp `TODO_USER_DATA_DIR` guarded by `assertIsolatedTempDir` (never touches real user data; never uses fixed CDP ports; zero `sleep()`/`waitForTimeout()` enforced by ESLint).
  - `check.mjs` strips `ELECTRON_RUN_AS_NODE` centrally before spawning.
  - Skipped when `--fast` / `--skip-live` / `CHECK_ALL_SKIP_LIVE=1` is set (e.g. headless Linux jobs without a display).

### 5. VISUAL lane (local-only, skipped when `CI=true`)

- `scripts/visual-web.mjs --spawn`: web-host screenshot diff against local gitignored baselines (`tests/.artifacts/visual-web/`). Automatically skipped in CI.
