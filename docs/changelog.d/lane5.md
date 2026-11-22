# Lane 5 — Wave-Test Slimdown (utils / billing / unit root)

Branch: `refactor/lane5-tests` · Scope: `pickdone/tests/unit/utils/**`, `pickdone/tests/unit/billing/**`, `pickdone/tests/unit/*.test.mjs` (root), `pickdone/tests/unit/*.contracts.mjs` (root), `pickdone/tests/run-all.mjs`.

## Pre-slim inventory (2026-11-22, read-only audit)

- In-scope test files: **27** (utils 11, billing 5, unit-root 11), **0** `.contracts.mjs` files.
- In-scope test blocks: utils **41**, billing **32** (billing-service-e2e uses subtests via a helper; counted at run time), unit-root **68**.
- Wave/fragment-named files in scope (`d*`/`h*`/`w*`/`anchor*` legacy naming): **8**, all in `utils/`:
  `cross-day-move-anchor3`, `d7-utils-fixes`, `h1-tomato-estimate-gc`, `w16-sync-degraded-toast`,
  `w27-editsave-partial-batch-failure`, `w27-repeat-id-sentinel-guard`, `w29-backfill-endtime-clamp`,
  `w29-nldate-explicit-year`.
- `billing/**` is already consolidated into 5 domain files (entitlements-ledger, ledger-failclosed,
  plans-orders, service-e2e, webhook-security) with real behavior tests — no wave fragments, left intact.
- Unit-root `*.test.mjs` files are already domain/meta gates (contract-mirrors, parity-cli-ui,
  perf-regression, release-*, source-anchor-registry, sync-apply-*, tmp-dir-sweeper, unit-*-gate) —
  no wave fragments; `readFileSync` usage there targets CI YAML / package.json / ledger fixtures,
  not business-source typography, and stays.
- Source-regex (fragile typography) assertions found: `utils/d7-utils-fixes.test.mjs` —
  `dbMirror` (3 regex asserts on renderer/js/utils/dbMirror.js) and `onboardingTours`
  (6 regex asserts on renderer/js/utils/onboardingTours.js). Plan: migrate to
  `tests/unit/utils/renderer-utils.contracts.mjs` (static contract class, out of the core
  runtime pool until the static anchor checker lands).

## Result (after slimdown, 2026-11-22)

### File counts (in scope)
| Area | Before | After |
| :--- | :--- | :--- |
| `tests/unit/utils/**` | 11 test files (8 wave-fragment-named) | 7 domain test files + 1 `.contracts.mjs` |
| `tests/unit/billing/**` | 5 domain files | 5 (already consolidated, untouched) |
| unit-root `*.test.mjs` | 11 domain/meta gates | 11 (no wave fragments; `readFileSync` targets CI YAML / package.json / anchor registry metadata, not business-source typography — kept) |
| **In-scope total** | **27** | **24** (fragment-named: 8 → **0**, −100%) |

### Assertion preservation (merge ≠ delete)
- utils test blocks before: **41**; after: **39 runtime** (all green) + **2 static contracts**
  (dbMirror / onboardingTours source-text assertions migrated to
  `utils/renderer-utils.contracts.mjs`) = **41/41 preserved, none dropped**.
- Full acceptance pool: before 6240 tests (1 foreign-lane flake red), after **6238 pass / 0 fail / 0 skipped**, `node tests/run-all.mjs --tier=core` exit 0.

### Timing (core tier, this worktree, warm node_modules)
- Before slimdown: wall ~5m13s (child duration 320.6s).
- After slimdown: wall ~5m08s. Net effect inside the pool is small (utils is ~0.5% of the
  6238-test pool); the main win is structural: 8 fragment files → 0, one file per domain,
  no source-text assertions left in runtime tests.

### Disposition list
- **Merged** (behavior tests into domain files):
  `cross-day-move-anchor3` → `cross-day-move`; `domainA-estimate-batch` + `h1-tomato-estimate-gc` →
  `tomato-estimate`; `d7-utils-fixes` (editSave half) + `w27-editsave-partial-batch-failure` →
  `edit-save`; `d7-utils-fixes` (milestones + nlDate halves) + `w29-nldate-explicit-year` →
  `date-parsing`; `d7-utils-fixes` (repeat half) + `w27-repeat-id-sentinel-guard` → `repeat`.
- **Renamed** (wave prefix dropped, content unchanged): `w16-sync-degraded-toast` →
  `sync-degraded-toast`; `w29-backfill-endtime-clamp` → `task-menu-backfill`.
- **Migrated to contracts**: `d7-utils-fixes` dbMirror + onboardingTours source-text regex
  assertions → `renderer-utils.contracts.mjs` (runnable via `node --test`; out of the
  run-all discovery by design until the static anchor checker wires `.contracts.mjs` up).
- **Deleted outright**: nothing (all assertions preserved).
- **Untouched (already clean)**: all of `billing/**`, all unit-root `*.test.mjs`.

### Source bugs found (NOT fixed — reported only)
1. `tests/unit/main/capture-endpoint/read-door.test.mjs` (Lane 3 scope): "GET /projects
   filters deleted rows…" failed with `ECONNRESET` twice (full core run + in isolation),
   then passed on the final full run — fixed port 7812 + live-server flake, likely
   cross-lane port contention on this host. Watch it on Lane 3.
2. Pre-existing environment note: `tests/unit/main/domainA-protocol-hardening.test.mjs` and
   `tests/unit/components/structure.test.mjs` require `renderer-dist/`; a fresh worktree
   must run `npm run build:renderer` first (done once here, not a source issue).

### Leftovers / follow-ups
- `tests/run-all.mjs` was left unchanged: its DEEP_FILES roster still carries historical
  wave names, but every entry lives in other lanes' directories (cli/main) and is out of
  Lane 5's file scope.
- `.contracts.mjs` files are not yet discovered by any automated gate
  (`cli/check-source-anchors.cjs` does not exist in this baseline); until a static scanner
  consumes them, `renderer-utils.contracts.mjs` runs only on explicit
  `node --test` invocation. Recommended Phase 2 follow-up.
