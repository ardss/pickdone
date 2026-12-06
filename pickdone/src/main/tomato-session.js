'use strict'

/**
 * TQ-1 (2026-10-03) — durable main-process ownership of the tomato running session.
 *
 * Root removed: authority-less tomato running state. The main process's ONLY running-session
 * signal used to be the per-second tray-text lease (index.js tomatoLiveText + the 10s freshness
 * TTL in handlers/shared.js isLiveTextFresh) — a DISPLAY artifact. A renderer that died
 * (background-throttled, crashed, float-originated focus that never pushed the main-window-gated
 * update-tomato-taskbar) left nothing durable behind: quitFromTray's focus-active confirm keyed
 * on the stale lease and startup reconciliation voided the expired localStorage phase silently,
 * so a live focus could die unrecorded with no confirm and no ledger row.
 *
 * The contract is now: the renderer reports every FSM transition (start | clear) over the
 * 'tomato-running-session' IPC channel (main window OR float window — a float-originated focus
 * must write the row too, which is exactly the blindness the main-window-gated taskbar push had);
 * main writes/clears the 'tomatoRunningSession' DB meta row on receipt (same meta-row contract as
 * the CLI's cliTomatoState receipt — no schema change). Every quit path consults the durable row
 * instead of the display lease, and startup reconciliation reads it to book-or-void a focus that
 * died with its renderer: the invariant is "a running focus phase is always either recorded or
 * explicitly given up, across any renderer death mode" — never silently dropped.
 *
 * Plain-node testable: every function takes an injected `call(op, params)` db accessor (dbm.call
 * in production); no Electron imports here (same extraction reason as quit-guards.js).
 */

const { FOCUS_MAX_MINUTES, REST_MAX_MINUTES } = require('../../shared/limits.mjs') // require(esm) — Node >= 22.12
const { localDayKey } = require('../../shared/date-key.mjs')
// W15 fix (2026-10-25): the running-session future window was a hand-copied 60s — a machine
// with a clock a few minutes fast had EVERY FSM start rejected, so the durable row never
// landed and the focus died unrecorded. Align on the single shared clamp constant (same
// window the command-bus stamp door and sync-apply ingress already agree on).
const { STAMP_CLAMP_MS } = require('./stamp-clamp.js')

// W55 F2 (2026-11-15): the durable row moved into the machine-local `sync.` namespace — the
// bare 'tomatoRunningSession' key was NOT matched by isMachineLocalMetaKey (no enumeration
// entry), so on a paired setup every transition write egressed via oplog → meta LWW let the
// two machines overwrite each other's quit guard / startup-compensation row, and an expired
// focus row landing on the PEER was booked there as a phantom abandon record. The `sync.`
// prefix is machine-local by construction (same W52 F2a③ migration pattern as
// tomatoFloatClosedByUser; shared/machine-local-keys.mjs stays untouched). Legacy rows are
// migrated one-shot with a fallback read for the migration window.
const SESSION_KEY = 'sync.tomatoRunningSession'
const LEGACY_SESSION_KEY = 'tomatoRunningSession'
let legacySessionMigrated = false

const RUNNING_STATUSES = new Set(['startTomatoTime', 'startRestTime'])
const START_TRANSITIONS = new Set(['start'])
const CLEAR_TRANSITIONS = new Set(['complete', 'giveUp', 'finishRest', 'clear'])

/** Pure: validate a renderer transition payload into the durable row we are willing to store.
 *  Returns null for anything we refuse (a forged/garbage payload must never write a row). */
function sessionRowFromTransition (payload) {
  if (!payload || typeof payload !== 'object') return null
  const transition = payload.transition
  if (START_TRANSITIONS.has(transition)) {
    const startedAt = Number(payload.startedAt) || 0
    const status = payload.status
    if (!startedAt || startedAt > Date.now() + STAMP_CLAMP_MS || !RUNNING_STATUSES.has(status)) return null
    return {
      status,
      startedAt,
      attachTaskId: (payload.attachTaskId != null && payload.attachTaskId !== '') ? payload.attachTaskId : null,
      tomatoTime: Math.min(FOCUS_MAX_MINUTES, Math.max(1, Number(payload.tomatoTime) || 25)),
      // W26 fix (2026-11-01, b): the rest clamp had only the lower bound (1) — a garbage/huge
      // payload persisted an unbounded restTime while tomatoTime is symmetric-clamped to
      // FOCUS_MAX_MINUTES. Align on the shared REST_MAX_MINUTES storage cap.
      restTime: Math.min(REST_MAX_MINUTES, Math.max(1, Number(payload.restTime) || 5)),
      at: Date.now()
    }
  }
  if (CLEAR_TRANSITIONS.has(transition)) return { status: 'default', startedAt: 0, at: Date.now() }
  return null
}

/** Pure: the startup book-or-void decision for a durable row found at boot.
 *  - no row / idle row          → nothing to do ('none' | already cleared)
 *  - focus, not yet expired     → 'pending' (the renderer's own hydration resumes the phase;
 *                                 voiding early would kill a live phase across a quick restart)
 *  - focus, expired             → 'book' a give-up-shaped record (measured minutes, deterministic
 *                                 id 'tmt_a_<startedAt>' = idempotent upsert) — the phase is
 *                                 recorded, never silently dropped
 *  - rest, expired or not       → 'void' (rest is never a ledger asset; the renderer's own
 *                                 voidExpired contract already treats it as disposable) */
function reconcileDecision (row, now) {
  if (!row || !RUNNING_STATUSES.has(row.status) || !(Number(row.startedAt) > 0)) return { action: 'none' }
  if (row.status === 'startRestTime') return { action: 'void', startedAt: row.startedAt }
  // W26 fix (2026-11-01, a): clock rollback past STAMP_CLAMP_MS left now BEHIND row.startedAt, so
  // (now - startedAt) went negative and the expiry compare below kept the row 'pending' FOREVER —
  // the durable row was never cleared, hasRunningSession stayed true and every quit re-prompted
  // the focus-active confirm. A row stamped in our future past the session window is unrecoverable
  // display skew, not a live phase: void it (rest is disposable by contract; a focus stranded
  // behind a rolled-back clock cannot be honestly accounted anyway).
  // W90 F3 (P3): the void arm used to fire on ANY future stamp (`now < row.startedAt`), but the
  // ingress door (sessionRowFromTransition) deliberately accepts stamps up to +STAMP_CLAMP_MS
  // (same shared constant — stamp-clamp.js doctrine: both doors share one semantics). An
  // in-window future stamp is a legitimate live phase from a clock-skewed peer, so narrowing the
  // void arm to beyond the clamp lets it fall through to the age checks: it reads as 'pending'
  // (negative elapsed < limitMs), i.e. the renderer's own hydration resumes it — never voided
  // without a ledger row (module invariant: always recorded or explicitly given up), and never
  // booked with a bogus duration. The far-past 'book' doctrine below is untouched.
  if (now < row.startedAt - STAMP_CLAMP_MS) return { action: 'void', startedAt: row.startedAt }
  const limitMs = (Number(row.tomatoTime) > 0 ? Number(row.tomatoTime) : 25) * 60_000
  if (now - row.startedAt < limitMs) return { action: 'pending', startedAt: row.startedAt }
  // W33 fix (2026-11-03): the cap took focusedMin from the WALL-CLOCK gap (now - startedAt) —
  // after a crash/hibernate of 48h with the row still armed, boot reconciliation booked up to
  // FOCUS_MAX_MINUTES (600) minutes of phantom focus the user never did. The bookable quantity
  // is bounded by the phase's own budget: this stage's tomatoTime (limitMs) IS the semantic
  // maximum, so the duration clamps to it instead of the elapsed wall clock.
  const focusedMin = Math.max(1, Math.round(limitMs / 60_000))
  return { action: 'book', startedAt: row.startedAt, focusDuration: focusedMin }
}

/** Factory: the process-lifetime session tracker. `call(op, params)` = dbm.call in production. */
function createTomatoSession ({ call, log = { warn: () => {}, info: () => {} }, now = () => Date.now() } = {}) {
  if (typeof call !== 'function') throw new Error('createTomatoSession requires a db call accessor')

  /** W55 F2 one-time legacy-key migration: read the old 'tomatoRunningSession' row, write it
   *  verbatim to the sync.* key, delete the legacy row — all through the injected `call`
   *  accessor (the module's only write door). Runs on the first read after the update; a
   *  failure retries on the next read. Naturally idempotent (legacy null → no-op). */
  const migrateLegacySession = () => {
    if (legacySessionMigrated) return
    try {
      const legacy = call('getMeta', LEGACY_SESSION_KEY)
      if (legacy == null) { legacySessionMigrated = true; return }
      call('setMeta', [SESSION_KEY, legacy])
      call('deleteMeta', LEGACY_SESSION_KEY)
      legacySessionMigrated = true
      log.info('[TomatoSession] legacy running-session key migrated to ' + SESSION_KEY)
    } catch (e) { log.warn('[TomatoSession] legacy running-session migration failed (will retry on next read)', e && e.message) }
  }

  const readRow = () => {
    migrateLegacySession()
    let raw = null
    try { raw = call('getMeta', SESSION_KEY) } catch (e) { return null }
    if (!raw) return null
    try {
      const v = JSON.parse(raw)
      return (v && typeof v === 'object') ? v : null
    } catch (e) {
      // Corrupt row = no durable running state; clear it so it cannot wedge the quit guard.
      try { call('deleteMeta', SESSION_KEY) } catch { /* best-effort */ }
      return null
    }
  }

  const writeRow = row => { call('setMeta', [SESSION_KEY, JSON.stringify(row)]) }
  const clearRow = () => { try { call('deleteMeta', SESSION_KEY) } catch { /* best-effort */ } }

  return {
    /** IPC entry ('tomato-running-session'): renderer FSM transition → durable row write/clear. */
    applyTransition (payload) {
      const row = sessionRowFromTransition(payload)
      if (!row) return false
      try {
        if (RUNNING_STATUSES.has(row.status)) writeRow(row)
        else clearRow()
        return true
      } catch (e) {
        log.warn('[TomatoSession] failed to persist running-session transition:', (payload && payload.transition), e && e.message)
        return false
      }
    },
    /** Durable "is a phase running" — the quit-guard signal (replaces the tray-text lease gate).
     *  The lease stays display-only (tray tooltip text). */
    hasRunningSession () {
      const row = readRow()
      return !!(row && RUNNING_STATUSES.has(row.status) && Number(row.startedAt) > 0)
    },
    /** Startup reconciliation: read the row, book-or-void, clear. Called once per boot after dbm.init. */
    reconcile () {
      const t = now()
      const row = readRow()
      const d = reconcileDecision(row, t)
      if (d.action === 'none' || d.action === 'pending') return d
      if (d.action === 'void') { clearRow(); log.info('[TomatoSession] startup: leftover rest phase voided'); return d }
      // 'book': resolve the attached task at accounting time (it may have been deleted while the
      // renderer was dead) — dead/missing target books as free focus, mirroring the renderer's
      // resolveFocusedTask contract.
      let focusTaskId = null
      let focus = ''
      if (row.attachTaskId != null) {
        try {
          const live = call('getById', row.attachTaskId)
          if (live && live.delete !== true) {
            focusTaskId = live.taskId != null ? live.taskId : row.attachTaskId
            focus = live.taskContent != null ? live.taskContent : ''
          }
        } catch (e) { log.warn('[TomatoSession] attach resolution failed; booking as free focus:', e && e.message) }
      }
      const endTime = t
      // P2 2026-10-09: the renderer salts its abandon ids (mintTomatoId → `tmt_a_<startedAt>_<salt>`,
      // salt lives only in renderer localStorage), while the main-side compensation used the bare
      // `tmt_a_<startedAt>`. If the renderer managed to book before dying (or a prior boot booked
      // with a different id), the two ids never collide and the SAME focus landed as TWO abandon
      // rows. The salt source is unreachable from main, so dedup by PREFIX: any live abandon row
      // minted from this startedAt (`tmt_a_<startedAt>%`) means the phase is already recorded —
      // clear the durable row and skip the append. A failed dedup query falls through to the append
      // (availability: a rare double row beats a silently dropped focus).
      try {
        const existing = call('tomatoAll') || []
        // W47 F2: a bare startsWith(prefix) has no boundary — digit-string ids form PREFIX
        // relations ('tmt_a_…700' vs 'tmt_a_…70001'), so one startedAt's prefix swallowed
        // another record minted from a LONGER startedAt and the compensation silently dropped
        // the focus. Extract the id's startedAt digits and compare them exactly (the trailing
        // `_<salt>` is allowed — the renderer-salted form from the comment above).
        const isSameStart = r => {
          if (!r || typeof r.tomatoId !== 'string') return false
          const m = /^tmt_a_(\d+)(?:_|$)/.exec(r.tomatoId)
          return !!(m && m[1] === String(d.startedAt))
        }
        if (existing.some(isSameStart)) {
          clearRow()
          log.info('[TomatoSession] startup: abandon record for startedAt=' + d.startedAt + ' already booked, skipping duplicate append')
          return d
        }
      } catch (e) { log.warn('[TomatoSession] startup dedup query failed; proceeding with append:', e && e.message) }
      const record = {
        tomatoId: 'tmt_a_' + d.startedAt,
        endTime,
        dateKey: localDayKey(endTime),
        focus,
        focusTaskId,
        focusDuration: d.focusDuration,
        rest: row.restTime || 5,
        restDuration: 0,
        succeed: false,
        status: 'local',
        abandonReason: 'startup-reconcile (renderer died mid-focus)'
      }
      try {
        call('tomatoAppendMany', record)
        clearRow()
        log.info('[TomatoSession] startup: dead renderer\'s focus booked as abandoned record, tomatoId=' + record.tomatoId + ' minutes=' + d.focusDuration)
      } catch (e) {
        // Do NOT clear the row on a failed booking: the next boot retries (idempotent upsert on
        // the deterministic tomatoId). Clearing here would be the silent drop this module exists
        // to remove.
        log.warn('[TomatoSession] startup booking failed; durable row kept for the next boot:', e && e.message)
      }
      return d
    },
    /** Quit teardown: the phase is being explicitly ended with the user's knowledge (the confirm
     *  already resolved), so the durable row must not survive into the next boot. */
    clear () { clearRow() }
  }
}

/** Test-only seam: reset the one-shot legacy migration flag (per-instance process-lifetime in
 *  production; no production caller). */
function __resetLegacySessionMigration () { legacySessionMigrated = false }

module.exports = { createTomatoSession, sessionRowFromTransition, reconcileDecision, SESSION_KEY, LEGACY_SESSION_KEY, __resetLegacySessionMigration }
