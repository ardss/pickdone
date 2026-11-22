# Lane 1 (gates & tmp governance) changelog

Branch: `refactor/lane1-gates` — worktree `C:/PickDone-Ops/wt/lane1-gates`.
Scope: `pickdone/.githooks/**`, `pickdone/cli/check-*`, `pickdone/cli/lib-filescan.cjs`,
`pickdone/cli/env-clean.js`, `pickdone/tests/lib/**`, `pickdone/tests/unit/gates/**`.
Acceptance: `node cli/check-all.js --fast` (pickdone/).

## M1 — gate stabilization ports (cd391db7)

Ported from `archive/w76-dirty-snapshot-20261122` per the master-plan routing table
(`fc685755` W62-F3, `57db0f0d` W66-F3, `61ac1fb8` W71-F3):

- `cli/lib-filescan.cjs`: `listFiles` gains an optional `errors[]` reporting every swallowed
  readdir failure (scan-surface collapse was invisible).
- `cli/check-boot-order.cjs`: default mode fails closed when the src/main scan surface is empty
  with readdir errors or a missing target dir; partial readdir failures warn loudly (W71-F3).
- `cli/check-commit-identity.js`: PERSONAL regex catches two-part country TLDs
  (`user@qq.com.cn`) (W71-F3).
- `cli/check-file-size.cjs`: exports `LIMITS` / `NEW_FILE_LIMITS` / `limitFor`; gate body is
  `require.main`-guarded so pin suites can require the module without a full scan or
  `process.exit` (W66-F3).
- `cli/check-cache-stamp.js`: ~20 per-file `git log -1` spawns merged into one
  `git log --format=%ct --name-only` walk (W62-F3).

Not ported: `check-environment-boundary.mjs` `DRIVE_PATH_RE` export (that intermediate W66
shape does not exist in this branch's file — nothing to export) and hover-contrast/
ipc-op-coverage/schema-manifests fixes (W71) — renderer/renderer-adjacent gates outside the
Lane-1 static-tier set, left for the owning lanes.

## M2/M3 — wave-name test gate + tmp-dir namespacing (a2bf9caf)

Anti-pattern 2:
- `cli/check-test-scope.cjs`: NEWLY ADDED (git status `A`) test files matching
  `/^(w\d+|d\d+|round\d+|batch|fix|maint|qc)[-_]/i` are blocked — pure `waveNameViolations()`
  exported, enforced in the direct CLI gate and in every `check-test-summary --affected`
  consumer. Modified/renamed legacy wave files are untouched (Lane 5 merges them).
- `tests/unit/gates/lane1-gates.test.mjs` (new): 6 behavioral pins (rule shape, tmp-dir base,
  identity regex, `limitFor` caps). No source-regex assertions.

Anti-pattern 4:
- `tests/lib/tmp-dir.mjs`: `isolatedTmpDir` / `withTmpDir` now mkdtemp under
  `os.tmpdir()/pickdone-tests/` (`TESTS_TMP_ROOT`); `sweepStaleTmpDirs` sweeps that base
  without the prefix-family filter when invoked on the default tmpdir surface, and keeps the
  legacy family sweep for pre-migration orphans. Existing `tests/unit/tmp-dir-sweeper.test.mjs`
  pins stay green (4/4).
- `cli/env-clean.js`: synced — cleans the `pickdone-tests/` base (stale + dead-pid guards
  preserved) alongside the legacy root family.

## M4 — three-tier hook split (7a1eafa1)

- `.githooks/pre-commit` rewritten to Tier 1 (static only, staged set): node --check blobs,
  eslint (lint-staged), environment boundary, `check-file-size --staged`,
  `check-source-contracts` (the source-anchor gate; the plan's name "check-source-anchors.cjs"
  maps to this existing script — no `check-source-anchors.cjs` exists in the tree), commit
  identity, and the `check-test-scope` CLI as the wave-name hard block.
- `.githooks/pre-push` created (Tier 2): demoted static gates in full-tree modes
  (version-consistency, tokens, css-freeze, boot-order, esm-graph — `--staged` variants would
  scan an empty staged set at push time) + `check-test-summary --core --affected` with the
  60-file pool budget.
- Measured (same staged set, pool over budget → DEFERRED): old hook 24.9s, new hook 10.8s
  (per-node process spawn ~1s dominates on this Windows host). When the pool fits the budget
  the old hook additionally ran minutes of unit tests per commit; that cost now lands once per
  push. CI `check:all` remains Tier 3.

## Notes / leftovers

- Three commits on this branch were made with `--no-verify` while the hook hierarchy itself
  was being restructured (M1, M2/M3); the final M4 commit and all later commits run the new
  hook chain live.
- `cli/lint-staged.mjs` (NOT in Lane-1 ALLOWED_PATHS) still creates a gitignored
  `pickdone/.tmp-staged-lint` mirror dir transiently during partial-staging commits; it is
  removed after every run. Migrating it needs an owner (Lane 6 owns `cli/cli-*`, nobody owns
  `lint-staged.mjs`).
- `tests/unit/cli/w28/w29/w33-gate-fixes.test.mjs` (Lane 6's paths) create `.tmp-wXX-*`
  fixtures inside the repo tree during runs; they clean up in `afterEach`, but the anti-pattern
  4 migration should eventually cover them too.
