# Architecture Boundaries — Core Tier, Companion Ecosystem & Quarantine Tier

> Status: normative (updated 2026-12-03). Root `AGENTS.md` and
> `pickdone/AGENTS.md` point here.

## Core Tier (active development)

Primary desktop & AI automation surface:

| Component | Paths |
| --- | --- |
| Desktop app (Electron main + preload) | `pickdone/src/main/`, `pickdone/src/preload/` |
| Renderer (Vue SFC + Vite) | `pickdone/renderer/`, `pickdone/assets/css/`, `pickdone/renderer-dist/` (build output) |
| Persistence (SQLite via better-sqlite3-multiple-ciphers) | `pickdone/src/main/` db layers, vendor prebuilds under `pickdone/vendor/` |
| AI CLI & Native MCP Server (11 tools + 6-platform Agent Skills) | `pickdone/cli/` |
| Shared contracts, design tokens & cross-platform SDK | `pickdone/shared/` (`design-tokens.css`, `cross-platform/`, `ui/`) |
| Gates, tests, release automation | `pickdone/cli/check-*`, `pickdone/tests/`, `pickdone/scripts/`, `pickdone/.githooks/` |

Core changes must pass the repo gates (`npm run check:all` is the merge bar)
and the anti-pattern iron laws in the AGENTS files.

## Companion Ecosystem Tier (unified v1 clients)

Active multi-client surfaces sharing `pickdone/shared/design-tokens.css` and
`pickdone/shared/cross-platform/` (`dto.mjs`, `pomodoro-engine.mjs`, `client-sdk.mjs`, `capability-token.mjs`):

| Client | Paths | Verification gate |
| --- | --- | --- |
| Android / Mobile (Capacitor + SQLite) | `pickdone/mobile/` | `npm test` + `npm run build` + Playwright E2E + `cap sync android` |
| Web PWA (Offline IndexedDB + Bridge sync) | `pickdone/web/` | `npm test` + `npm run build` |
| Browser Extension (Chrome/Edge MV3) | `pickdone/extension/` | `npm test` + `node scripts/pack.mjs` |
| VS Code Extension | `pickdone/vscode-extension/` | `npm test` + `npm run pack:check` |
| Optional Self-Host Encrypted Relay | `pickdone/server/` (`sync-relay.mjs`, `Dockerfile`) | `node --test tests/unit/sync-relay*.mjs` |

Boundary rule: Companion clients depend on `pickdone/shared/` and Desktop HTTP doors
(`http-bridge.mjs` / `capture-endpoint/`); Core must not import client internals.

## Quarantine Tier (frozen maintenance areas)

Frozen areas parked pending future product decisions (bug-fix/security-only, no new features):

| Area | Paths | Reason frozen |
| --- | --- | --- |
| Billing sandbox | `pickdone/server/billing/` | sandbox billing vertical, paused pending monetization decision |

Rules inside the Quarantine Tier:

1. Touch it only to fix a build break caused by a shared-contract change, and
   keep the fix minimal (make it compile/pass gates again; do not "improve" it).
2. No new tests, no refactors, no dependency bumps inside frozen areas.
3. Do not import Quarantine code from Core, and do not add Core dependencies
   into Quarantine code — the boundary is one-directional (Quarantine may read
   shared contracts; Core must not reach in).
4. Structural size gates may grant Quarantine paths leniency; that is an
   allowance, not an invitation to grow them.

## Removal criteria

A Quarantine area is either revived deliberately (with a design doc in
`docs/` and a re-entry review) or deleted wholesale. There is no third state
where it slowly rots: if a frozen area fails to compile against Core for more
than one release cycle without a fix, it gets deleted at the next convergence
pass.

## Enforcement

- Environment/boundary gate: `node cli/check-environment-boundary.mjs`
  (from `pickdone/`) — public repo hygiene.
- Structure gate (`cli/check-structure*.js`) keeps Core file sizes honest;
  the anti-gaming rule (no line-squashing, no parasitic flat files) applies.
- Parallel convergence lanes additionally obey the magnet-file freeze in
  `AGENTS.md`.
