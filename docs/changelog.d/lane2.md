# Lane 2 (Directory & Norms) Change Summary — chore/lane2-hygiene

Scope: AGENTS.md, pickdone/AGENTS.md, docs/**, pickdone/docs/**,
.gitignore files, pickdone/scripts/release*.mjs, pickdone/scripts/verify-packaged*.

## 1. Release-gate hardening ported from archive/w76 snapshot (commits be4f6ab5, 7955e90c, ade3b611)

Adapted to the post-PR-#232 main structure (not a verbatim cherry-pick):

- `scripts/verify-packaged.cjs`: linux `latest-linux*.yml` reconcile now audits
  the dist root (`path.dirname(unpacked)`, the real electron-builder emission
  point) in addition to the legacy in-unpacked layout — the old lookup was
  permanently SKIP-green in real dists and never caught dangling auto-update
  pointers.
- `scripts/verify-packaged.cjs`: js-yaml absence no longer silently degrades
  the sha512 reconcile (explicit `SKIP-weak` line); `--require-installer`
  fails closed on weakened verification (`requireInstaller` hoisted to module
  scope, shared by the linux loop and the Windows trio block).
- `scripts/verify-packaged.cjs` Windows release-trio: `latest.yml` version
  reconciles against packaged `resources/package.json`; `--require-installer`
  additionally asserts repo package.json version == resources/package.json.
- `scripts/release.mjs` / `release-finalize.mjs`: CHANGELOG header and website
  `dateModified` stamped with Asia/Shanghai local date (UTC toISOString gave
  the previous day for 16:00Z-24:00Z releases).
- Bug fix found during the port: `release-finalize.mjs` lost the
  `import { patchJsonLd } from './site-jsonld.mjs'` in the PR #232 refactor
  (latent ReferenceError at the website patch step). Restored.

## 2. AGENTS dual-pointer sync

- New repo-root `AGENTS.md` with the Four Iron Laws (no wave-test files, no
  source-regex tests, no size-gate gaming, parallel-lane magnet-file freeze),
  Core/Quarantine one-liner and hygiene baseline.
- `pickdone/AGENTS.md` mirrors the Four Iron Laws verbatim and declares the
  dual-pointer sync contract.

## 3. Twin docs directory merge (pickdone/docs/ retired)

Migrated via `git mv` (history preserved) into root `docs/`: journey-audit.md,
perf-debt-ledger.md, test-gate-map.md, sync-matrix.md, sync-coverage-matrix.md,
refactor-command-bus.md, vendor-native-rebuild.md,
test-runner-modernization-design.md, sync-v2-acceptance-matrix.md,
lan-sync-live-drill.md, lane-a-226-single-machine-regression-20261110.md,
design/ux-contract-20261110.md, journey-findings/ (merged without collisions
as `docs/journey-findings/pd-audit-evidence/`), blog post (was 博客/).
Archived to `docs/archive/`: integration-20261107.md,
pd20-independent-qa-20261106.md, pd20-web-bridge-e2e-20261108.md.

Reference updates: LR-REPORT.md, lan-sync-live-drill.md canonical-copy note,
archived QA self-reference. The many bare `docs/<name>` references in cli/,
src/, renderer/, scripts/ and tests/ now resolve correctly for the first time.
Runtime path fixes (fence exceptions, see below):
`cli/check-sync-matrix.cjs` default doc path and
`tests/unit/cli/w31-sync-matrix-gate.test.mjs` fixture anchor moved one level up.

## 4. New docs/ARCHITECTURE-BOUNDARIES.md

Normative Core Tier (desktop Electron+SQLite + AI CLI/MCP) vs Quarantine Tier
(server/billing, mobile, web, extension, vscode-extension) boundary, with
freeze rules and revive-or-delete removal criteria.

## Fence exceptions (for the hub AI to arbitrate at merge)

1. `pickdone/.eslintrc.cjs` (+1 line): extended the existing Node-side lint
   override to `scripts/**/*.{js,cjs,mjs}` — without it the pre-commit lint
   blocks ANY change to scripts/release*.mjs with pre-existing no-undef
   errors. The config file is in no lane's ALLOWED_PATHS.
2. `pickdone/cli/check-sync-matrix.cjs` (Lane 1 owns cli/check-*): default
   `SYNC_MATRIX_DOC` path follows the migrated docs/sync-matrix.md.
3. `pickdone/tests/unit/cli/w31-sync-matrix-gate.test.mjs` (Lane 6 owns
   tests/unit/cli): fixture anchor follows the same migration.

All three are minimal, mechanical consequences of allowed Lane 2 actions; if
they conflict with Lane 1/Lane 6 work, keep their version and re-apply the
one-line path/config change.

## Acceptance

`node cli/check-environment-boundary.mjs` PASS (805 tracked source files).
Also green: node --check on all touched scripts;
tests/verify-packaged-linux-sha.test.mjs + verify-packaged-skillmd-guard
(4/4); tests/unit/cli/w31-sync-matrix-gate.test.mjs (7/7);
node cli/check-sync-matrix.cjs.

## Leftovers for the hub

- `docs/AI-CONVERGENCE-MASTER-PLAN.md` stays untracked (the boundary gate
  correctly rejects its private LAN address; it is the ops handbook, not repo
  content).
- `pickdone/scripts/visual-smoke-capture.mjs` and other scripts/*.mjs have
  pre-existing latent lint errors surfaced by the .eslintrc override widening
  (they only fail when those files are next edited); owners should clean them
  up lane by lane.
