# Architecture Boundaries — Core Tier vs Quarantine Tier

> Status: normative (2026-11-22, AI convergence Lane 2). Root `AGENTS.md` and
> `pickdone/AGENTS.md` point here.

## Core Tier (active development)

The only surface where day-to-day feature work happens:

| Component | Paths |
| --- | --- |
| Desktop app (Electron main + preload) | `pickdone/src/main/`, `pickdone/src/preload/` |
| Renderer (Vue SFC + Vite) | `pickdone/renderer/`, `pickdone/assets/css/`, `pickdone/renderer-dist/` (build output) |
| Persistence (SQLite via better-sqlite3-multiple-ciphers) | `pickdone/src/main/` db layers, vendor prebuilds under `pickdone/resources/vendor/` |
| AI CLI | `pickdone/cli/` |
| MCP Server | `pickdone/cli/` (native MCP entry) |
| Shared contracts | `pickdone/shared/` |
| Gates, tests, release automation | `pickdone/cli/check-*`, `pickdone/tests/`, `pickdone/scripts/`, `pickdone/.githooks/` |

Core changes must pass the repo gates (`npm run check:all` is the merge bar)
and the anti-pattern iron laws in the AGENTS files.

## Quarantine Tier (frozen maintenance areas)

These directories are **frozen**: bug-fix-only, no new features, no
architecture work, no dependency churn. They exist so the monetization
experiments
are not deleted but also do not tax daily development (monetization
side-tracks stay parked without blocking the core product):

| Area | Paths | Reason frozen |
| --- | --- | --- |
| Billing sandbox | `pickdone/server/billing/` | sandbox billing vertical, paused pending monetization decision |
| Mobile | `pickdone/mobile/` | Capacitor/Android exploration, not on the release train |
| Web | `pickdone/web/` | web bridge demo, not on the release train |
| Browser extension | `pickdone/extension/` | MV3 exploration, dormant |
| VS Code extension | `pickdone/vscode-extension/` | dormant |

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
