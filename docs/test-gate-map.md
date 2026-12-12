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
| `npm run ci` | Full merge gate (BUILD + STATIC + UNIT + COVERAGE + LIVE + local VISUAL) | `node cli/check.mjs` |

## Stage inventory (`npm run ci`)

### 1. BUILD (pre-flight, serial)

- `vite build` (`npm run build:renderer` → `renderer-dist/`). Must succeed before
  typecheck, desktop E2E, and packaging.

### 2. STATIC pool (concurrent, pure compute, load-immune)

22 static gates: environment boundary, commit identity, version consistency, file size,
boot-order, module graph, design tokens, css-freeze, cache-stamp, i18n, media-lang,
hover-contrast, release fingerprint, licenses, op-feedback, ipc-op-coverage, command-bus,
sync-matrix, dual-write, schema-manifests, ESLint (including test anti-bloat guardrails),
`vue-tsc --noEmit`.

- Needs: `node_modules` only.
- Load class: IMMUNE.
- Budget: 15 min per stage ceiling.

### 3. UNIT + INTEGRATION tier (`npm test`, Vitest 3)

Two Vitest projects defined in `vitest.config.mjs`:
The tier is decided by what a test touches, not by its size:
- `unit` (`tests/unit/**/*.test.mjs`, 370 files, ~75 s): in-memory only. **Enforced:** the
  effect guard (`tests/support/effect-guard.mjs`, preloaded into every fork by
  `vitest.config.mjs`) fails any unit test that writes to the disk, starts a process, listens on
  a socket, opens a worker thread or loads a native addon with `EffectViolation` — at the line
  that reached out, named imports of builtins included. So a red in this tier is never the
  machine (a held file operation, a slow process start): it is the code. `npm run test:unit`
  runs just this tier. Two conveniences the tier provides: electron-log's file transport is off
  (a log line is an ambient channel; a test that reads the log file is an integration test), and
  `fixtureDir(prefix)` from `tests/support/fixture-dir.mjs` hands out a directory path that is
  never created — what a test of pure logic needs when the code under test takes a path.
- `integration` (`tests/integration/**/*.test.mjs`, 467 files): everything whose subject is a
  real effect — the SQLite store (on disk or `:memory:`), durable writes and renames, backup
  and attachment files, audit rotation, the real CLI process, loopback HTTP, relay and
  LAN-sync sockets. 120 s budget per test.
- Which tier a new test goes to: does the behaviour under test exist only when something is
  really written, spawned, listened on or linked? Then `tests/integration/<same sub-path>`.
  Otherwise `tests/unit`, with the `fsMod` / `deps` seams the product code exposes and
  `fixtureDir` for paths. Never work around the guard (re-importing a builtin, restoring the
  original function, `PICKDONE_TIER` tricks) — move the file or inject a fake.
- `.githooks/pre-push` runs both tiers (`npm test`).

- Isolation: `pool: 'forks'`; each file runs in a fresh child process and uses isolated temp dirs (`TODO_DB_DIR` / `os.tmpdir()`).
- Scratch: every run gets one folder (`global-setup.mjs`) that is also the suite's `os.tmpdir()`, removed when the run ends — nothing lands in the system temp directory. `PICKDONE_TEST_TMP=<dir>` moves it to another drive (must exist). The desktop E2E run does the same through `playwright.config.mjs`.
- Diagnosing a timeout: a synchronous file operation held for 2 s or more is printed as `[slow-fs] <op> held <n>s (ended <time>) <path>` next to the test — a stall on the machine, not a slow test, when several processes show the same minute.
- Coverage: `npm run test:coverage` (`@vitest/coverage-v8`).
- Budget: 30 min stage ceiling in `cli/check.mjs`.

### 3b. Coverage floor (`cli/check-coverage-ratchet.cjs`, full gate only)

- Runs after the tier above, on its own: the suite again under coverage (`json-summary`), its
  exit code known, so the totals of a failed run never reach the comparison.
- Lines / branches / functions over `src/`, `cli/`, `shared/`, `server/`, `renderer/js/`, both
  tiers feeding one reading; test files do not count. `.vue` files do not count either: no test
  mounts a component, so all 84 would read as a permanent zero. That is a known blind spot (the
  desktop E2E journeys are what exercise them) — add `@vitejs/plugin-vue` to `vitest.config.mjs`
  and drop the exclusion together with the first mounted-component test.
- The floor lives in `pickdone/cli/.coverage-baseline.json`, one entry per `platform@nodeMajor`
  (V8 attributes differently across node versions; CI runs node 22 on windows-latest and
  ubuntu-latest). Whole percent, per metric.
- Red when any metric is below its floor: the fix is tests. The floor goes up by itself on a
  green reading that is higher; nothing lowers it by hand.
- A platform with no entry is red too — it prints the reading and asks for a deliberate
  `node cli/check-coverage-ratchet.cjs --update-baseline` on a clean green tree.
- Not in `ci:fast` and not in the pre-push hook (which already runs both tiers).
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
