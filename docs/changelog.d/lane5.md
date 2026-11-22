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

## Result (after slimdown)

TBD — filled at final acceptance.
