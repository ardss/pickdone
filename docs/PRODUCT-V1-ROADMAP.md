# PickDone — Product V1.0 Commercialization Roadmap

> Status: DRAFT for the V1.0 convergence (Lane 6, 2026-11)
> Language: English (repo discipline). User-facing product copy may be bilingual (EN/中文).

## 1. Strategic Position

PickDone V1.0 is a **local-first todo / focus / review desktop app** (Electron + SQLite)
with an **AI-native automation surface** (native CLI + MCP server). Everything is built
on three pillars:

1. **Local SQLite, zero account.** One encrypted `todos.db` under the user's own disk.
   No sign-up, no telemetry gate, no cloud dependency for a single core feature.
   LAN sync (peer-to-peer) remains optional and accountless.
2. **Native MCP/CLI as the automation API.** The CLI (`pickdone/cli/pickdone.js`) and the
   zero-dependency MCP server (`pickdone/cli/mcp-server.mjs`, 7 AI tools) expose the same
   SQLite single source the desktop UI uses. Any AI host (Claude Desktop, Cursor,
   Windsurf, ZCode) can drive the user's task system safely behind the read-only-by-default
   isolation gate.
3. **Pomodoro timeline + AI deep review.** The tomato ledger (focus records, task
   attachment, backfill) plus `pickdone_weekly_review_context` give AI agents the data they
   need for genuine weekly retrospectives — the differentiating workflow competitors ship
   as a dumb chart.

## 2. Freeze: No Proprietary Cloud, No Server Debt

- `pickdone/server/billing/` (the sandboxed billing service) is moved to the
  **Quarantine Tier**: frozen, maintained only for security fixes, no feature work.
- **We will not operate a paid hosted cloud.** No accounts database, no subscription
  infrastructure, no uptime SLA, no scaling cost. Server liabilities = 0.
- Anything that previously implied "cloud" is re-scoped as either (a) local-only,
  (b) user-supplied storage (backup dir of the user's choice), or (c) optional
  peer-to-peer LAN sync.

## 3. Business Model: MIT Base + Buy-Once

| Layer | License | Content | Price |
| :-- | :-- | :-- | :-- |
| **Open base** | MIT | Full desktop app: tasks, categories, quadrants, repeat rules, plan chips, tomato ledger, CLI, MCP server (read-only tools), LAN sync, CSV import | Free |
| **Pro desktop pack** | Proprietary add-on (buy-once, per-user, perpetual) | Advanced views, extra themes, premium import mappings, priority support | One-time purchase (target: mid-double-digit USD) |
| **AI Deep Review pack** | Proprietary add-on (buy-once) | AI 复盘增值包: weekly/monthly deep review prompt library, review report export, goal-vs-actual drift analytics, MCP write-tool entitlements for team flows | One-time purchase |

Why this model works:

- **Zero marginal server cost** — both paid packs are local code/asset unlocks; downloads
  ride on the existing release channel (GitHub Releases / updater).
- **Buy-once (买断)** fits the local-first brand: the user's data and the user's tool,
  purchased once. No subscription churn mechanics to feed.
- MIT base maximizes adoption and contribution surface; the CLI/MCP layer stays open so
  agents can always *drive* PickDone, while commercial value concentrates in the
  human-facing polish (Pro) and the AI review content/analytics (Deep Review).
- Entitlement checks are **offline license keys** (signed, verified locally). No license
  server, no phoning home.

## 4. V1.0 Scope (what must be true to ship)

### Free core (MIT)
- [x] Desktop app: tasks/quadrants/repeat/plan/Project V2/Pomodoro pause & workload capacity tracking
- [x] CLI with isolation gate + audit trail (`pickdone/cli/pickdone.js`)
- [x] Native MCP server, 11 tools (6 read + 5 write), read-only by default + in-app AI write switch (`pickdone/cli/mcp-server.mjs`)
- [x] 6-platform Agent Skills (`pickdone skill install`: Claude Code, ZCode, Cursor, Codex, OpenCode, Gemini CLI)
- [x] Unified v1 Companion Ecosystem sharing `--pd-*` tokens & `shared/cross-platform/` SDK (Android/Capacitor, Web PWA, Chrome/Edge MV3 Extension, VS Code Extension, optional self-host encrypted relay)
- [ ] License-key unlock shim (offline verification only)
- [ ] Packaged builds: installer + portable (Win + Linux active; macOS planned / MIT source build)

### Pro pack (buy-once)
- [ ] Premium themes + advanced saved views
- [ ] Extended import mappings (source-app parity packs)
- [ ] Priority issue queue

### AI Deep Review pack (buy-once)
- [ ] Weekly/monthly deep review prompt library on top of `pickdone_weekly_review_context`
- [ ] Review report export (Markdown/PDF)
- [ ] Cross-period AI coaching & multi-week estimation drift diagnostics (core single-day workload & planned-vs-actual tracking stays free in MIT core)

### Explicitly out of scope for V1.0
- Hosted cloud, accounts, subscriptions (frozen with `server/billing`)
- Any feature requiring us to operate proprietary cloud infrastructure

## 5. Milestones

| Milestone | Definition of done |
| :-- | :-- |
| **M1 Convergence** | 6 lanes merged; smoke:cli + unit cli suite green; CLI/MCP fixes ported from the archive (this lane) |
| **M2 Monetization skeleton** | Offline license shim, pack manifests, buy-once storefront page (static, no backend) |
| **M3 Deep Review pack** | Review prompt library + report export shipped as unlockable pack |
| **M4 V1.0 release** | Packaged installers, MIT repo public, pricing page live, docs bilingual |

## 6. Risks & Punting Rules

- **Paid features leak into the MIT base** → enforce with a pack-manifest check in the
  release gate; packs live in separate asset dirs, not conditionals sprinkled in core.
- **Offline licensing cracked** → acceptable at this price point; treat as marketing cost,
  never as a reason to add a server.
- **MCP write safety** → the read-only-by-default + isolated-TODO_DB_DIR contract is the
  security boundary; any future write-capable product surface must reuse
  `lib.assertIsolationForWrite`, never a new ad-hoc gate.
