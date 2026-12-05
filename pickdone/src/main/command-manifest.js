/**
 * Command manifest — single source of truth for renderer-reachable write commands
 * (refactor-command-bus.md Phase 1, docs/refactor-command-bus.md).
 *
 * One row per command. Gates (cli/check-command-bus.cjs), the renderer facade mirror and the
 * sync-apply flush routes read this file directly — keep it dependency-free (it must stay
 * loadable outside electron; no electron/ imports may leak in here).
 *
 * Row shape:
 *   entity     – logical entity ('todo' | 'meta' | ...)
 *   verb       – action within the entity
 *   sync       – 'full'  = row participates in device sync via the oplog capture in db.call
 *                'local' = machine-local state, never egresses (identity, per-peer alias)
 *                'none'  = internal GC-marker op, no per-row semantics
 *   lwwField   – the timestamp field the bus stamps (updatedAt source of truth: the bus);
 *                null when the op has no LWW age (pure appends, GC markers)
 *   tombstone  – 'row'    = physical row delete (hardDelete, purgeRecycleBin, deleteMeta —
 *                            the row/entry is REMOVED from its table)
 *                'pointer' = soft delete / tombstone flag on a live row (todo delete,
 *                            filterDelete, planRemoveIds, category upsert with deleted:1,
 *                            settings rows, tomatoRemoveByIds...)
 *                'gc'      = single '*gc*' marker op (planPrune, tomatoMigrateFromMeta)
 *                null      = no deletion semantics
 *                (P2-2, wave-A 2026-09-21: this column was audited against the actual db.js
 *                delete behavior — upsertCategory/filterDelete/planRemoveIds/settingsRowDelete/
 *                tomatoRemoveByIds all SOFT-delete via deleted=1 flags, so they are declared
 *                'pointer'; only ops that physically REMOVE rows declare 'row'.)
 *   localKeys  – optional (key) => boolean classifier for machine-local keys inside the
 *                payload (meta/settings rows that must neither egress nor be overwritten
 *                by a peer — imported from shared/machine-local-keys.mjs, the same module
 *                src/main/sync-apply-hydrate.js gates with, so the copies cannot drift;
 *                the shared filters remain authoritative)
 *   op         – the existing db.js op this command dispatches to (engine untouched)
 *   internal   – optional true = NOT renderer-reachable (no facade row, todo-db:call whitelist
 *                rejects it): main-process / CLI-surface commands added in Phase 2. The gate's
 *                facade-mirror check compares only renderer-scope rows.
 *
 * Phase-1 scope: every op the renderer can reach through the todo-db:call whitelist.
 * Phase-2 scope: the remaining non-renderer write surfaces — the CLI's write door, the main
 * process's purge channels / critical-backup restore / reminder watermark / CLI command-slot
 * bookkeeping, and the sync-apply bulk variants (declared here as internal commands even
 * though the sync engine itself calls them directly — see the gate's explicit ingress
 * exemption for src/main/sync-apply.js + src/main/lan-sync-bootstrap.js).
 */

// Machine-local meta/settings keys: both were hand-maintained mirrors of sync-apply(-hydrate).js
// — now the SHARED module both ends import (settings in domain-1 F-A1 2026-09-23; meta in
// domain-3 2026-09-28; cli/check-command-bus.cjs's mirror-agreement assert holds by
// construction). The shared module stays dependency-free (no electron imports).
const { isMachineLocalSettingKey, isMachineLocalMetaKey } = require('../../shared/machine-local-keys.mjs')

const COMMANDS = {
  // ---- todos ----
  // BESPOKE MERGE (docs/refactor-command-bus.md §Sync ingress): todos are the only entity with
  // recycle-bin conflict copies (merge.mjs mergeTodoRows → -conflict- rows), ghost-tombstone
  // guards and a userId normalizer. The engine ingress (src/main/sync-apply.js applyRowInner)
  // hand-rolls the todo branches on purpose — read them there before touching these rows.
  // Bus-stamps fix (2026-09-22): lwwField is 'updateTime' — the todo row's REAL LWW age is
  // updateTime (db-rows.js todoToRow binds `updatedAt: t.updateTime || 0`; db.js upsert never
  // re-stamps and IGNORES a payload.updatedAt). The old 'updatedAt' here made the bus stamp
  // (and clamp) a field the todo table does not read, so a forged future updateTime sailed
  // through the IPC door and won LWW forever. Hydration/egress reads the same column
  // (sync-apply.js hydrateRow `updatedAt: t.updateTime`).
  'todo.put':          { entity: 'todo', verb: 'put', sync: 'full', lwwField: 'updateTime', tombstone: 'pointer', op: 'upsert' },
  'todo.putMany':      { entity: 'todo', verb: 'putMany', sync: 'full', lwwField: 'updateTime', tombstone: 'pointer', op: 'upsertMany' },
  // Sync-ack echo path: db.call deliberately skips oplog capture for it (see db-oplog.js header).
  // Arch review 2026-09-22 rec #2: capture:'none' DECLARES that suppression in the manifest —
  // the command participates in sync (sync:'full') but its commit mints NO oplog rows, so the
  // bus/gates can reason about capture without reading db-oplog.js. lwwField:'updateTime' stays:
  // rows arrive with wire-carried ages the db layer preserves via todoToRow.
  'todo.commitBatch':  { entity: 'todo', verb: 'commitBatch', sync: 'full', capture: 'none', lwwField: 'updateTime', tombstone: null, op: 'commitSyncBatch' },
  'todo.hardDelete':   { entity: 'todo', verb: 'hardDelete', sync: 'full', lwwField: null, tombstone: 'row', op: 'hardDelete' },
  'todo.hardDeleteMany': { entity: 'todo', verb: 'hardDeleteMany', sync: 'full', lwwField: null, tombstone: 'row', op: 'hardDeleteMany' },
  // Arch review 2026-09-22 rec #2: bumpSnow's db impl (db.js) destructures ONLY
  // { taskId, minutes, dedupKey } and stamps the row's updatedAt with its OWN now — a
  // caller-supplied age (including a bus-stamped one) is provably ignored.
  // lwwField:'updateTime' stays so the bus still clamps a forged explicit future stamp on the
  // payload before dispatch (defense in depth, same window as the ingress clamp).
  'todo.bump':         { entity: 'todo', verb: 'bump', sync: 'full', lwwField: 'updateTime', tombstone: null, op: 'bumpSnow' },

  // ---- meta (key/value rows) ----
  // Arch review 2026-09-22 rec #2: lwwField is null on BOTH meta rows. Meta is a KV table with
  // no age column (the ingress LWW age is derived from the oplog — see sync-apply.js metaTs);
  // 'updatedAt' here was inert-but-harmful: every real caller passes a ['key','value'] array or
  // a bare string key (which the bus passes verbatim), but a PLAIN-OBJECT payload would have
  // been silently stamped with an updatedAt field the db layer ignores. null = the bus can
  // never reshape a meta payload.
  'meta.put':          { entity: 'meta', verb: 'put', sync: 'full', lwwField: null, tombstone: null, localKeys: isMachineLocalMetaKey, op: 'setMeta' },
  'meta.delete':       { entity: 'meta', verb: 'delete', sync: 'full', lwwField: null, tombstone: 'row', localKeys: isMachineLocalMetaKey, op: 'deleteMeta' },

  // ---- categories ----
  'category.put':      { entity: 'category', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'upsertCategory' },

  // ---- smart filters ----
  'filter.put':        { entity: 'filter', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'filterUpsert' },
  'filter.delete':     { entity: 'filter', verb: 'delete', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'filterDelete' },

  // ---- plan chips (schedule-chip row storage) ----
  'plan.putMany':      { entity: 'plan', verb: 'putMany', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'planAddMany' },
  'plan.put':          { entity: 'plan', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'planUpdateChip' },
  'plan.removeIds':    { entity: 'plan', verb: 'removeIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'planRemoveIds' },
  'plan.moveTask':     { entity: 'plan', verb: 'moveTask', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'planMoveTask' },
  'plan.deleteTask':   { entity: 'plan', verb: 'deleteTask', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'planDeleteTask' },
  'plan.deleteTaskDay': { entity: 'plan', verb: 'deleteTaskDay', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'planDeleteTaskDay' },
  'plan.prune':        { entity: 'plan', verb: 'prune', sync: 'none', lwwField: null, tombstone: 'gc', op: 'planPrune' },

  // ---- pomodoro ledger (row storage, append-mostly) ----
  // BESPOKE MERGE (docs/refactor-command-bus.md §Sync ingress): tomato rows merge via
  // merge.mjs mergeTomatoRows (dedicated recency rules, no recycle-bin conflict copy) and read
  // their local tombstones from a separate tombstone read (tomatoTombstones) — see the
  // TOMB_FALLBACK_LOOKUP table in src/main/sync-apply.js.
  'tomato.appendMany': { entity: 'tomato', verb: 'appendMany', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'tomatoAppendMany' },
  // Bus-stamps fix (2026-09-22): tomatoUpdateById's real LWW age arrives inside payload.patch
  // (db.js Object.assigns the patch over the current record and preserves patch.updatedAt) —
  // the bus clamps a forged future stamp there (see stampPayload's nested-patch branch).
  'tomato.updateById': { entity: 'tomato', verb: 'updateById', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'tomatoUpdateById' },
  'tomato.removeByIds': { entity: 'tomato', verb: 'removeByIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'tomatoRemoveByIds' },
  'tomato.migrateFromMeta': { entity: 'tomato', verb: 'migrateFromMeta', sync: 'none', lwwField: null, tombstone: 'gc', op: 'tomatoMigrateFromMeta' },

  // ---- settings/habits rows (P2 blob split, docs/sync §4.2) ----
  // W53 F2a: put/putMany are PURE upserts (no delete semantics) — tombstone null (the meta.put
  // caliber); only setting.delete soft-deletes via deleted=1, so it stays 'pointer'.
  'setting.put':       { entity: 'setting', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, localKeys: isMachineLocalSettingKey, op: 'settingsRowPut' },
  'setting.putMany':   { entity: 'setting', verb: 'putMany', sync: 'full', lwwField: 'updatedAt', tombstone: null, localKeys: isMachineLocalSettingKey, op: 'settingsRowPutMany' },
  'setting.delete':    { entity: 'setting', verb: 'delete', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', localKeys: isMachineLocalSettingKey, op: 'settingsRowDelete' },

  // ---- LAN sync identity/device ops (machine-local: sync:'local') ----
  'sync.setEnabled':   { entity: 'sync', verb: 'setEnabled', sync: 'local', lwwField: null, tombstone: null, op: 'syncSetEnabled' },
  'sync.setName':      { entity: 'sync', verb: 'setName', sync: 'local', lwwField: null, tombstone: null, op: 'syncSetName' },
  'sync.pairWithCode': { entity: 'sync', verb: 'pairWithCode', sync: 'local', lwwField: null, tombstone: null, op: 'syncPairWithCode' },
  'sync.pairRespond':  { entity: 'sync', verb: 'pairRespond', sync: 'local', lwwField: null, tombstone: null, op: 'syncPairRespond' },
  'sync.pairRequest':  { entity: 'sync', verb: 'pairRequest', sync: 'local', lwwField: null, tombstone: null, op: 'syncPairRequest' },
  'sync.unpairPeer':   { entity: 'sync', verb: 'unpairPeer', sync: 'local', lwwField: null, tombstone: null, op: 'syncUnpairPeer' },
  'sync.setPeerAlias': { entity: 'sync', verb: 'setPeerAlias', sync: 'local', lwwField: null, tombstone: null, op: 'syncSetPeerAlias' },
  'sync.conflictBackupRestore': { entity: 'sync', verb: 'conflictBackupRestore', sync: 'local', lwwField: null, tombstone: null, op: 'syncConflictBackupRestore' },

  // ---- work episodes / source refs / task-source links (S1 vertical slice, migration v11) ----
  // pd20 (2026-11-03): renderer-writable via the SAME bus door (commandBus.js facade rows mirror
  // these keys). pd20 (2026-11-05): sync:'full' — work handoff history must follow the task to
  // the paired device (P0-3 cross-device takeover). Safety boundary: `file`-provider source refs
  // (local absolute paths) are machine-local and filtered at BOTH egress (hydrate/allRows) and
  // ingress (sync-apply) via shared isMachineLocalSourceRef — a portable http(s)/capture ref
  // syncs, a filesystem path never leaves the device. Pair-unique dedupe is enforced on ingress
  // by the sync-apply pair-collapse rule (merge onto the local pair id; see sync-apply.js).
  // lwwField 'updatedAt': the bus stamps the age local callers omit; the domain ops preserve an
  // explicit age (sync-apply parity).
  'episode.put':        { entity: 'episode', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'episodePut' },
  'episode.removeIds':  { entity: 'episode', verb: 'removeIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'episodeRemoveIds' },
  // pd20 S1 closure (migration v14): Finding/Decision ride the same full-sync row contract.
  // Cross-entity sync ingress (sync-apply hydrate lists) stays the S2 transport line's scope —
  // these rows make the bus door valid locally (manifest validation + oplog capture) today.
  'finding.put':        { entity: 'finding', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'findingPut' },
  'finding.removeIds':  { entity: 'finding', verb: 'removeIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'findingRemoveIds' },
  'decision.put':       { entity: 'decision', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'decisionPut' },
  'decision.removeIds': { entity: 'decision', verb: 'removeIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'decisionRemoveIds' },
  'source.put':         { entity: 'source', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'sourcePut' },
  'source.removeByIds': { entity: 'source', verb: 'removeByIds', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'sourceRemoveByIds' },
  // Note: the task-source entity key is ALL-LOWERCASE (`tasksource.*`) per the manifest's
  // existing naming convention (every entity is lowercase; the row-hygiene gate enforces it) —
  // only the op names are camelCase.
  'tasksource.put':     { entity: 'tasksource', verb: 'put', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'taskSourcePut' },
  'tasksource.remove':  { entity: 'tasksource', verb: 'remove', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'taskSourceRemove' },

  // ---- Phase 2: internal (non-renderer-surface) commands ----
  // Dangerous purge channels (db:purge-recycle-bin / db:purge-seed-todos): main-window-only IPC
  // + the CLI's `purge` command. oplog captures per-id todo tombstones (db-oplog.js), so sync:'full'.
  'todo.purgeBin':     { entity: 'todo', verb: 'purgeBin', sync: 'full', lwwField: null, tombstone: 'row', op: 'purgeRecycleBin', internal: true },
  'todo.purgeSeed':    { entity: 'todo', verb: 'purgeSeed', sync: 'full', lwwField: null, tombstone: 'row', op: 'purgeSeedTodos', internal: true },
  // Sync-apply bulk variants: called directly by the engine ingress (sync-apply.js) with
  // wire-carried LWW stamps; declared here so every write op in db.js WRITE_OPS has a manifest
  // row and the gate's census is total. Payloads are row arrays — the bus passes them verbatim.
  // W33 fix: setMetaMany was the last WRITE_OPS entry with no manifest row — via the bus its
  // commitOp threw USAGE, but a direct db.call import-path bypass was silent (two outcomes for
  // one write path). Declared internal (never renderer-reachable, sync-kick surface only),
  // lwwField null + localKeys mirrored from meta.put (KV table: no age column, machine-local
  // filtering per key — see the meta section above).
  'category.putMany':  { entity: 'category', verb: 'putMany', sync: 'full', lwwField: 'updatedAt', tombstone: 'pointer', op: 'upsertCategoryMany', internal: true },
  'filter.putMany':    { entity: 'filter', verb: 'putMany', sync: 'full', lwwField: 'updatedAt', tombstone: null, op: 'filterUpsertMany', internal: true },

  // W33 fix: bulk meta write (sync-kick / engine surface only, not on the renderer whitelist).
  // Semantics mirror meta.put (KV rows, no LWW age column, per-key machine-local filtering) but
  // with NO facade row — internal commands are main-process/CLI-surface by design.
  'meta.putMany':      { entity: 'meta', verb: 'putMany', sync: 'full', lwwField: null, tombstone: null, localKeys: isMachineLocalMetaKey, op: 'setMetaMany', internal: true },
  // ---- capture endpoint (S4 browser-extension track, 2026-11-03) ----
  // The local HTTP capture door (src/main/capture-endpoint/) routes its DEDUPE-INDEX meta pair —
  // 'taskSourceLink:<fingerprint>' → JSON {taskId, sourceRefId} — through this internal row in
  // ONE setMetaMany commit. That pair IS the capture dedupe index: a re-sent fingerprint reads
  // it back and resolves to the original task without writing. The inbox task itself goes via
  // the existing todo.put row; the SourceRef/TaskSourceLink rows go via S1's source.put /
  // tasksource.put rows. Machine-local filter on the pair keys is deliberate bookkeeping parity
  // with the capture door's per-device state. lwwField null: meta pairs carry no age column.
  'capture.ingest':    { entity: 'capture', verb: 'ingest', sync: 'local', lwwField: null, tombstone: null, localKeys: isMachineLocalMetaKey, op: 'captureIngest', internal: true }
}

// op → command reverse index (derived, not hand-maintained). Multiple commands per op is
// forbidden by construction here — one row per op keeps the dbCall-alias routing total.
const OP_TO_COMMAND = {}
for (const [key, row] of Object.entries(COMMANDS)) {
  if (row.op in OP_TO_COMMAND) throw new Error('[command-manifest] duplicate op mapping: ' + row.op)
  OP_TO_COMMAND[row.op] = key
}

const keyOf = (entity, verb) => entity + '.' + verb
const lookup = (entity, verb) => COMMANDS[keyOf(entity, verb)] || null

module.exports = { COMMANDS, OP_TO_COMMAND, keyOf, lookup, isMachineLocalMetaKey, isMachineLocalSettingKey }
