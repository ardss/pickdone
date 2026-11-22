# Lane 6 — CLI & MCP Commercialization (feat/lane6-mcp)

## 2026-11-22

### Ported fixes (archive → feat/lane6-mcp, master plan §4.3)
- `dacd136f` (W69-F2): parseArgs boolean-flag space/eq parity; negative `--limit` rejected as USAGE; raw `--limit` passthrough (explicit 0 = zero rows); `log --n` clamped to [1, 200]; `done` already-complete JSON envelope carries `next`; `category add --json` carries next suggestions.
- `9aa177ab` (W64-F4): `category rm --dry-run` priority; `--lists` positive semantics; help/SKILL.md alignment.
- `8475ee83` (W61-F2): `sort`/`deps`/`subtask` `--dry-run` forced read-only previews (P1 isolation-bypass holes closed); `list --on` refuses unsupported filter combos; `importEvents` rolls back its own partial rows on mid-way failure.
- `e2e6d69a` (W60-F2): strict numeric flag parsing for repeat (`--interval`/`--count`/`--monthday`/`--weekdays`, `0` = Sunday normalized to 7); bare-flag usage guards.
- `b295cbc1` (W42-F3): `edit --dry-run` mirrors `desc`/`category`/`difficulty` (0-3 bound) and the reschedule reminder re-anchor; cli-help drift fixes (dead `purge: ['dryRun']` whitelist entry removed).
- Archive tip: `lib-projects.cjs` no longer surfaces empty/whitespace-named categories as project cards.

### New: MCP server
- `cli/mcp-server.mjs` — zero-dependency JSON-RPC 2.0 over stdio; 7 tools (`pickdone_overview`, `pickdone_list_tasks`, `pickdone_search_tasks`, `pickdone_add_task`, `pickdone_complete_task`, `pickdone_update_task`, `pickdone_weekly_review_context`); data access reuses `cli/lib.js`. Read-only by default; writes need `--allow-writes` + isolated `TODO_DB_DIR`. Launch: `node cli/pickdone.js mcp [--allow-writes]`.
- `cli/SKILL.md`: Claude Desktop / Cursor / Windsurf integration configs.

### Size-gate refactor
- `compareVersions` → `cli/lib-semver.cjs`; `parseArgs`/`fail`/`runCategoryCleanupEmpty` → `cli/cli-entry-helpers.cjs` (lib.js 811, pickdone.js 799 — inside the structure ratchet).

### Tests
- `tests/unit/cli/cli-mcp-server.test.mjs` (handshake, 7-tool surface, live stdio session, write gate) and `tests/unit/cli/cli-arg-guard-parity.test.mjs`. Full `tests/unit/cli` suite: 793 pass / 0 fail; `npm run smoke:cli` 16/16.
