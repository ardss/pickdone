'use strict'
/**
 * Built-in schema migrations v1..v7, extracted from db.js (structure size ratchet, 2026-09-29 —
 * the v7 provenance column pushed db.js over the 800-line error cap). Pure data + closures over
 * the injected syncSchema; the C2 test seam (migrationsOverride) flows through unchanged.
 * Contract with the db.js migrator loop: fn(db) === false -> abort WITHOUT advancing
 * schemaVersion (retried next boot); a throw is caught by the loop (same semantics).
 */
const log = require('electron-log')
require('../log-isolation') // test isolation: redirect electron-log file transport

// W76-F2 (P2): machine-local attempt counter for the v3 dayPlanState migration — the
// db-sync-schema.js BLOB_MIGRATION_ATTEMPTS_KEY pattern (mig-v6-corrupt-blob-freezes-schema-forever)
// back-fitted to v3, which never had an escalation policy: a persistently unparseable
// dayPlanState blob (disk bit-rot, truncated write) used to freeze schemaVersion at v2
// across boots forever, blocking v4..v10 on every device that hit it.
const DAYPLAN_MIGRATION_ATTEMPTS_KEY = 'db.dayPlanStateMigrationAttempts'
const DAYPLAN_MIGRATION_ESCALATE_AT = 5

module.exports = function buildMigrations (syncSchema, migrationsOverride) {
  const BUILT_IN = [
    { v: 1, fn: d => { d.exec('UPDATE todos SET remindAt = 0 WHERE remindAt IS NULL') } },
    { v: 2, fn: d => {
      // data-layer important/urgent for the Eisenhower matrix (2026-08-29) + multi-reminder list
      const cols = d.prepare('PRAGMA table_info(todos)').all().map(c => c.name)
      if (!cols.includes('important')) d.exec('ALTER TABLE todos ADD COLUMN important INTEGER NOT NULL DEFAULT 0')
      if (!cols.includes('urgent')) d.exec('ALTER TABLE todos ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0')
      if (!cols.includes('reminders')) d.exec('ALTER TABLE todos ADD COLUMN reminders TEXT')
    } },
    { v: 3, fn: d => {
      // Plan chips: meta.dayPlanState JSON → plan_chips row storage (2026-09-03 root fix). The original JSON key is renamed and kept as backup.
      // Failure handling: return false → schemaVersion not advanced → retried on next startup (INSERT OR IGNORE is idempotent; the original key remains).
      const r = d.prepare("SELECT value FROM meta WHERE key='dayPlanState'").get()
      if (!r) {
        // W76-F2: a success/no-blob boot clears the escalation counter (success-clears convention).
        try { d.prepare('DELETE FROM meta WHERE key = ?').run(DAYPLAN_MIGRATION_ATTEMPTS_KEY) } catch { /* counter is best-effort */ }
        return true
      }
      try {
        const doc = JSON.parse(r.value)
        const ins = d.prepare('INSERT OR IGNORE INTO plan_chips (id, taskId, day, mm, sort) VALUES (?,?,?,?,?)')
        // W76-F2 (M): the chips commit, the meta backup and the source delete now ride ONE
        // transaction. Previously the backup + delete ran after the chips transaction had
        // already committed, so a failure/crash in between left committed chips with the
        // source key still in place and retry idempotency resting solely on the fragile
        // deterministic-id invariant (pl_mig_<n> + INSERT OR IGNORE). Wrapping is behavior
        // -preserving for every prior observable state (the statements were already in this
        // order; INSERT OR IGNORE + DO NOTHING keep retries no-op) while making a mid-way
        // failure fully atomic: either chips + backup + delete all land, or nothing does.
        const tr = d.transaction(() => {
          let n = 0
          for (const day of Object.keys(doc)) {
            if (day.startsWith('_')) continue
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
            for (const [taskId, arr] of Object.entries(doc[day])) {
              if (!Array.isArray(arr)) continue
              for (const e of arr) {
                if (!e || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(e.mm || ''))) continue
                const id = (e && typeof e === 'object' && e.id) ? String(e.id) : ('pl_mig_' + n)
                ins.run(id, taskId, day, String(e.mm), n); n++
              }
            }
          }
          // W76-F2 (M): the chips commit, the meta backup and the source delete now ride ONE
          // transaction — a tail-statement failure used to leave committed chips with the
          // source key still present. Wrapping is behavior-preserving (same statement order,
          // OR IGNORE / DO NOTHING keeps retries no-op).
          d.prepare("INSERT INTO meta (key, value) VALUES ('dayPlanState.bak', ?) ON CONFLICT(key) DO NOTHING").run(r.value) // the first backup is never overwritten
          d.prepare("DELETE FROM meta WHERE key='dayPlanState'").run()
        }); tr()
        try { d.prepare('DELETE FROM meta WHERE key = ?').run(DAYPLAN_MIGRATION_ATTEMPTS_KEY) } catch { /* counter is best-effort */ }
        return true
      } catch (e) {
        // W76-F2 (P2): escalation policy (port of mig-v6-corrupt-blob-freezes-schema-forever).
        // After DAYPLAN_MIGRATION_ESCALATE_AT failed boots: advance the version so v4..v10 are
        // no longer blocked forever; the original meta key stays untouched (only deleted inside
        // the success transaction above), leaving the blob backup-recoverable on a later boot.
        let attempts = 1
        try {
          const prev = d.prepare('SELECT value FROM meta WHERE key = ?').get(DAYPLAN_MIGRATION_ATTEMPTS_KEY)
          attempts = (Number(prev && prev.value) || 0) + 1
          d.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run(DAYPLAN_MIGRATION_ATTEMPTS_KEY, String(attempts))
        } catch { /* counter is best-effort: lose it and the retry window simply restarts */ }
        if (attempts > DAYPLAN_MIGRATION_ESCALATE_AT) {
          log.error(`[TodoDB] dayPlanState migration: still failing after ${attempts} boots — advancing schemaVersion, corrupt blob left untouched (recovered blobs migrate on a later boot)`)
          return true
        }
        log.error('[TodoDB] dayPlanState migration failed (source key kept, schemaVersion not advanced, retry next boot; attempt ' + attempts + '):', e)
        return false
      }
    } },
    { v: 4, fn: d => { const c=d.prepare('PRAGMA table_info(todos)').all().map(x=>x.name); if(!c.includes('predecessors')) d.exec('ALTER TABLE todos ADD COLUMN predecessors TEXT'); return true } },
    { v: 5, fn: d => {
      // P1 sync groundwork (2026-09-15): tombstone + updatedAt columns on every synced table. Only todos carried updatedAt/deletedAt before; filters/plan_chips/tomato_records deletes were physical (unpropagatable) and categories had no change timestamp. Defaults keep existing rows.
      const want = {
        categories: ['deletedAt INTEGER NOT NULL DEFAULT 0', 'updatedAt INTEGER NOT NULL DEFAULT 0'],
        filters: ['deleted INTEGER NOT NULL DEFAULT 0', 'deletedAt INTEGER NOT NULL DEFAULT 0', 'updatedAt INTEGER NOT NULL DEFAULT 0'],
        plan_chips: ['deleted INTEGER NOT NULL DEFAULT 0', 'deletedAt INTEGER NOT NULL DEFAULT 0', 'updatedAt INTEGER NOT NULL DEFAULT 0'],
        tomato_records: ['deleted INTEGER NOT NULL DEFAULT 0', 'deletedAt INTEGER NOT NULL DEFAULT 0', 'updatedAt INTEGER NOT NULL DEFAULT 0']
      }
      for (const [table, cols] of Object.entries(want)) {
        const have = new Set(d.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name))
        for (const col of cols) {
          const name = col.split(' ')[0]
          if (!have.has(name)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`)
        }
      }
      return true
    } },
    { v: 6, fn: d => syncSchema.migrateV6(d) },
    { v: 7, fn: d => {
      // Provenance (protocol v3, 2026-09-29): author of each row's current version. Probe-guarded
      // like every schema side — re-runs on retry-after-failure must be exact no-ops.
      const cols = d.prepare('PRAGMA table_info(todos)').all().map(c => c.name)
      if (!cols.includes('syncAuthor')) d.exec('ALTER TABLE todos ADD COLUMN syncAuthor TEXT')
      return true
    } },
    { v: 8, fn: d => {
      // Sync v2 revision store (docs/sync-v2-core-design.md step 3): immutable revisions +
      // write-time payloads + per-entity current pointer. Written only while the
      // sync.revisions.v2 flag is on; the tables existing changes nothing at v1 runtime.
      d.exec(`CREATE TABLE IF NOT EXISTS sync_revisions (
        revisionId TEXT PRIMARY KEY,
        entity TEXT NOT NULL,
        entityId TEXT NOT NULL,
        authorDeviceId TEXT NOT NULL,
        hlcPhysical INTEGER NOT NULL,
        hlcLogical INTEGER NOT NULL,
        parents TEXT NOT NULL DEFAULT '[]',
        payloadHash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        createdAt INTEGER NOT NULL
      )`)
      d.exec('CREATE INDEX IF NOT EXISTS idx_sync_revisions_entity ON sync_revisions(entityId, hlcPhysical, hlcLogical)')
      // perf-sync-revisions-prune-inline-write-stall: prunePayloads picks the recent-keep window
      // with ORDER BY hlcPhysical DESC, hlcLogical DESC — without this index every prune sorts
      // the whole revisions table (TEMP B-TREE per write).
      d.exec('CREATE INDEX IF NOT EXISTS idx_sync_revisions_hlc ON sync_revisions(hlcPhysical DESC, hlcLogical DESC)')
      d.exec(`CREATE TABLE IF NOT EXISTS sync_revision_payloads (
        revisionId TEXT PRIMARY KEY,
        payload TEXT NOT NULL
      )`)
      d.exec(`CREATE TABLE IF NOT EXISTS sync_revision_current (
        entityId TEXT PRIMARY KEY,
        revisionId TEXT NOT NULL
      )`)
      return true
    } },
    { v: 9, fn: d => {
      // D13 #10: repeat-renewal idempotency at the DB layer. The renderer's check-then-insert
      // guard cannot close the query→write window (multi-window + CLI triggering the same renewal
      // concurrently minted duplicate instances). One live instance per (recurGroupId,
      // scheduledDay) is now enforced by a unique partial index; pre-existing duplicates are
      // collapsed first — keep the OLDEST row per group+day (the first-minted instance is the one
      // earlier completions chained from), tombstone the later duplicates (recoverable, never
      // destroyed). The index deliberately does NOT live in db.js's SCHEMA: the migrator loop runs
      // AFTER db.exec(SCHEMA), so an index here is what keeps an existing duplicate-carrying DB
      // from failing init. NOTE: ensureRepeatDayUniqueness is RE-RUN post-encryption-finalization
      // (db.js) — the fresh-install encryption path recreates the DB from SCHEMA and would
      // otherwise drop an index that only v9 created.
      ensureRepeatDayUniqueness(d)
      return true
    } },
    { v: 10, fn: d => {
      // W29 (2026-11-01): legacy `local://<host>` attachment urls (pre-W16 mint form) are
      // permanently 404 — Chromium punycode/lowercases the HOST component, so a Chinese or
      // uppercase filename can never decode back at the serve boundary (the user-reported
      // broken-paste-image incident, 3 reports). One-time repair: rewrite recoverable rows
      // to the W16 path form (`local:///<encoded>`), mark unrecoverable entries
      // `missing: true` (renderer shows an explicit placeholder, never a silent broken img).
      // Fail-open by contract: the migration itself never throws (all-or-log inside
      // attachment-migrate.migrateLegacyAttachmentUrlsOnBoot), so a poisoned row can never
      // wedge schemaVersion. W76-F2 (HIGH): schemaVersion is SHARED on-disk state, but the
      // repair is Electron-runtime-gated — stamping v10 from a plain-node CLI boot would
      // permanently skip the legacy local:// url repair under Electron on that file. The
      // non-Electron branch now returns false per the db.js migrator contract: the version
      // stays retryable until an Electron boot runs the repair (v10 is not the last migration
      // on this baseline, but holding the version back only defers v11+ DDL, which is
      // IF NOT EXISTS-idempotent and unaffected by order).
      try {
        if (process.versions && process.versions.electron) {
          require('../attachment-migrate').migrateLegacyAttachmentUrlsOnBoot(d)
        } else {
          return false
        }
      } catch (e) {
        log.error('[db-migrations] v10 attachment url migration failed (non-blocking under Electron, legacy values stay serve-boundary-resolvable):', e)
      }
      return true
    } },
    { v: 11, fn: d => {
      // S1 vertical slice (2026-11-03): work_episodes / source_refs / task_source_links row
      // storage. Pure IF NOT EXISTS DDL — on an upgraded library db.exec(SCHEMA) already created
      // these tables this boot, so this step is a storage-level no-op whose real effect is the
      // schemaVersion 10→11 advance (and it self-heals a library whose SCHEMA exec was skipped,
      // e.g. a fixture created outside db.js). Column-identical twin of the db-schema.js block;
      // the parity is asserted by db-migrations-episode-tables.test.mjs.
      d.exec(`CREATE TABLE IF NOT EXISTS work_episodes (
        id        TEXT PRIMARY KEY,
        taskId    TEXT NOT NULL,
        startedAt INTEGER NOT NULL DEFAULT 0,
        endedAt   INTEGER NOT NULL DEFAULT 0,
        note      TEXT,
        deleted   INTEGER NOT NULL DEFAULT 0,
        deletedAt INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL DEFAULT 0
      )`)
      d.exec('CREATE INDEX IF NOT EXISTS idx_work_episodes_task ON work_episodes (taskId, startedAt)')
      d.exec(`CREATE TABLE IF NOT EXISTS source_refs (
        id         TEXT PRIMARY KEY,
        providerId TEXT NOT NULL,
        externalId TEXT NOT NULL,
        title      TEXT,
        deleted    INTEGER NOT NULL DEFAULT 0,
        deletedAt  INTEGER NOT NULL DEFAULT 0,
        updatedAt  INTEGER NOT NULL DEFAULT 0,
        UNIQUE (providerId, externalId)
      )`)
      d.exec(`CREATE TABLE IF NOT EXISTS task_source_links (
        id          TEXT PRIMARY KEY,
        taskId      TEXT NOT NULL,
        sourceRefId TEXT NOT NULL,
        deleted     INTEGER NOT NULL DEFAULT 0,
        deletedAt   INTEGER NOT NULL DEFAULT 0,
        updatedAt   INTEGER NOT NULL DEFAULT 0,
        UNIQUE (taskId, sourceRefId)
      )`)
      d.exec('CREATE INDEX IF NOT EXISTS idx_task_source_links_task ON task_source_links (taskId)')
      d.exec('CREATE INDEX IF NOT EXISTS idx_task_source_links_ref ON task_source_links (sourceRefId)')
      return true
    } },
    { v: 12, fn: d => {
      // pd20 P0 work-continuity (2026-11-07): SourceRef verification state — provenance level
      // (L0/L1/L2) + last-verified stamp. Probe-style column adds (v2 pattern) so both the
      // upgraded shape and this boot's SCHEMA-exec'd table converge; NULL level / 0 stamp =
      // never verified (reads 'unknown'; shared/source-freshness.cjs owns the semantics).
      const cols = d.prepare('PRAGMA table_info(source_refs)').all().map(c => c.name)
      if (!cols.includes('level')) d.exec('ALTER TABLE source_refs ADD COLUMN level TEXT')
      if (!cols.includes('lastVerifiedAt')) d.exec('ALTER TABLE source_refs ADD COLUMN lastVerifiedAt INTEGER NOT NULL DEFAULT 0')
      return true
    } },
    { v: 13, fn: d => {
      // INTEG NOTE (2026-11-10): v13 is the union of two evolutions merged in lr/integ-20261110
      // — the integ core line's episode-role column (pd20 attribution, 2026-11-08: the
      // A(agent research)→B(agent continuation)→QA(human review) closed loop needs each
      // episode to carry WHO produced it) and the android G2 line's handoff targeting +
      // actorType provenance below. The v14 block that follows (findings/decisions) exists
      // only on the integ side and is preserved untouched.
      // G2 zone-2/zone-3 real-data contract (2026-11-10): handoff targeting on todos and
      // actor provenance on work_episodes. Probe-style column adds (v2/v12 pattern) so the
      // upgraded shape and this boot's SCHEMA-exec'd tables converge; existing databases pay
      // only NULLable column adds. Semantics: todos.handoffTo names the device the task was
      // addressed to (handoffFrom = sender, handoffNote = message, handoffAckedAt > 0 =
      // receiver accepted); work_episodes.actorType / role mark agent-worked episodes
      // ('agent' on either — shared/handoff.mjs normalizes by role, the S1 DTO family by
      // actorType). NULL/0 = not a handoff / human episode — never fabricated. Fully
      // backward compatible: old readers ignore unknown columns, old payloads leave them NULL.
      const todoCols = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='todos'").get()
        ? d.prepare('PRAGMA table_info(todos)').all().map(c => c.name)
        : []
      if (todoCols.length && !todoCols.includes('handoffTo')) d.exec('ALTER TABLE todos ADD COLUMN handoffTo TEXT')
      if (todoCols.length && !todoCols.includes('handoffFrom')) d.exec('ALTER TABLE todos ADD COLUMN handoffFrom TEXT')
      if (todoCols.length && !todoCols.includes('handoffNote')) d.exec('ALTER TABLE todos ADD COLUMN handoffNote TEXT')
      if (todoCols.length && !todoCols.includes('handoffAckedAt')) d.exec('ALTER TABLE todos ADD COLUMN handoffAckedAt INTEGER NOT NULL DEFAULT 0')
      const epCols = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='work_episodes'").get()
        ? d.prepare('PRAGMA table_info(work_episodes)').all().map(c => c.name)
        : []
      if (epCols.length && !epCols.includes('actorType')) d.exec('ALTER TABLE work_episodes ADD COLUMN actorType TEXT')
      if (epCols.length && !epCols.includes('role')) d.exec('ALTER TABLE work_episodes ADD COLUMN role TEXT')
      return true
    } },
    { v: 14, fn: d => {
      // pd20 S1 closure (2026-11-10): the two entities the mission §04 contract still lacked
      // after v13 — Finding (observed fact; confidence/verificationLevel/sourceRefs/createdBy/
      // ts/status) and Decision (choice/alternatives/tradeoffs/decider/ts/rationale/
      // relatedFindings + the revocable supersedes relation). Pure IF NOT EXISTS DDL (v11
      // style — additive, an upgraded library and this boot's SCHEMA-exec'd tables converge;
      // the column-identical parity is asserted by finding-decision-storage.test.mjs). Family
      // columns (confidence/verificationLevel/status) are NULLable TEXT: an out-of-family
      // value stores NULL — never fabricated (v13 role doctrine). List-shaped columns
      // (sourceRefs/alternatives/tradeoffs/relatedFindings) are JSON arrays; a non-array
      // shape stores NULL, never a fabricated shape. THE STORAGE RULE: a verificationLevel
      // of 'speculation' can never carry status 'confirmed' — db-episode-ops findingPut
      // normalizes that to 'open' (a guess must not become an acceptance conclusion).
      d.exec(`CREATE TABLE IF NOT EXISTS work_findings (
        id                TEXT PRIMARY KEY,
        taskId            TEXT NOT NULL,
        statement         TEXT NOT NULL,
        confidence        TEXT,
        verificationLevel TEXT,
        sourceRefs        TEXT,
        createdBy         TEXT,
        status            TEXT,
        ts                INTEGER NOT NULL DEFAULT 0,
        deleted           INTEGER NOT NULL DEFAULT 0,
        deletedAt         INTEGER NOT NULL DEFAULT 0,
        updatedAt         INTEGER NOT NULL DEFAULT 0
      )`)
      d.exec('CREATE INDEX IF NOT EXISTS idx_work_findings_task ON work_findings (taskId, ts)')
      d.exec(`CREATE TABLE IF NOT EXISTS work_decisions (
        id              TEXT PRIMARY KEY,
        taskId          TEXT NOT NULL,
        choice          TEXT NOT NULL,
        alternatives    TEXT,
        tradeoffs       TEXT,
        decider         TEXT,
        rationale       TEXT,
        relatedFindings TEXT,
        supersedes      TEXT,
        ts              INTEGER NOT NULL DEFAULT 0,
        deleted         INTEGER NOT NULL DEFAULT 0,
        deletedAt       INTEGER NOT NULL DEFAULT 0,
        updatedAt       INTEGER NOT NULL DEFAULT 0
      )`)
      d.exec('CREATE INDEX IF NOT EXISTS idx_work_decisions_task ON work_decisions (taskId, ts)')
      return true
    } },
    ]
  buildMigrations.ensureRepeatDayUniqueness = ensureRepeatDayUniqueness
  return migrationsOverride || BUILT_IN
}

/** Idempotent: collapse duplicate live (recurGroupId, scheduledDay) rows, then create the unique
 *  partial index. Safe to run on every boot (dedupe UPDATE is a no-op once the index exists).
 *  D14 C10 (2026-10-02): the survivor used to be `MIN(id)` — correct for legacy integer id rows
 *  (smallest = first minted) but LEXICOGRAPHIC-ARBITRARY for the current TEXT taskIds (a
 *  random/uuid id's alphabetically-smallest string has no relation to which instance the repeat
 *  chain continues from; tombstoning that one can make the visible series swap its anchor).
 *  Survivor rule is now explicit and deterministic: OLDEST createdAt wins (the first-minted
 *  instance is the one earlier completions chained from), tie-broken by smallest id so the same
 *  duplicate set always collapses to the same row on every device/boot. */
function ensureRepeatDayUniqueness (d) {
  d.exec(`UPDATE todos SET deleted = 1, deletedAt = CASE WHEN deletedAt IS NULL OR deletedAt = 0 THEN ${Date.now()} ELSE deletedAt END
          WHERE deleted = 0 AND recurGroupId IS NOT NULL AND scheduledDay > 0
            AND id NOT IN (
              SELECT id FROM (
                SELECT id, ROW_NUMBER() OVER (
                  PARTITION BY recurGroupId, scheduledDay
                  ORDER BY createdAt ASC, id ASC
                ) rn
                FROM todos
                WHERE deleted = 0 AND recurGroupId IS NOT NULL AND scheduledDay > 0
              )
              WHERE rn = 1
            )`)
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_repeat_day ON todos (recurGroupId, scheduledDay) WHERE deleted = 0 AND recurGroupId IS NOT NULL AND scheduledDay > 0')
}
