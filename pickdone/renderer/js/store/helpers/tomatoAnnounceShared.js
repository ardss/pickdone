/**
 * Pure helpers for running-tomato announcements (renderer side of the contract).
 * These MIRROR src/main/tomato-announce.js (buildAnnounceValue / isStaleAnnounce /
 * remainSecOfAnnounce) — renderer code cannot require the CommonJS main module, so the
 * two implementations are kept in lockstep by tests/unit/store/tomato-remote-announce.test.mjs,
 * which runs the SAME fixtures through both and asserts identical results
 * (contract-mirror pattern, see tests/unit/store/tomato-remote-announce.test.mjs).
 */

// r6: sanitize through the SHARED single source (shared/sanitize-text.mjs — the same
// implementation src/main/sanitize.js ships, pinned equal by the mirror test's hostile
// fixtures). The mirror previously did bare String(): long deviceName/attachTodo fields
// and RTL/bidi injection chars passed unclamped on the renderer announce path while the
// main process clamped to 128/40/120/120 — the "identical" contract was only true for
// short clean fixtures.
import { sanitizeText } from '../../../../shared/sanitize-text.mjs'

/** Announce payload builder — identical semantics to the main-process copy. */
export function buildAnnounceValue ({ deviceId, deviceName, status, startedAt, plannedSec, attachTodoId, attachTodoTitle, at } = {}) {
  const now = Number(at) || Date.now()
  const base = {
    deviceId: sanitizeText(String(deviceId || ''), 128),
    deviceName: sanitizeText(String(deviceName || ''), 40),
    status: status === 'running' ? 'running' : 'idle',
    startedAt: Number(startedAt) || 0,
    plannedSec: Math.max(0, Number(plannedSec) || 0),
    at: now,
  }
  if (base.status === 'running' && attachTodoId) {
    base.attachTodoId = sanitizeText(String(attachTodoId || ''), 120)
    base.attachTodoTitle = sanitizeText(String(attachTodoTitle || ''), 120)
  }
  return base
}

const STALE_AGE_FACTOR = 2

/** Staleness rule — identical semantics to the main-process copy (TTL self-healing). */
export function isStaleAnnounce (v, now = Date.now()) {
  if (!v || v.status !== 'running' || !v.startedAt || !v.plannedSec) return true
  const plannedMs = v.plannedSec * 1000
  if (v.startedAt + plannedMs < now) return true
  return now - (v.at || v.startedAt) > plannedMs * STALE_AGE_FACTOR
}

/** Remaining seconds of a running announce (floor) — identical to the main-process copy. */
export function remainSecOfAnnounce (v, now = Date.now()) {
  if (!v || v.status !== 'running' || !v.startedAt || !v.plannedSec) return 0
  return Math.max(0, Math.floor((v.startedAt + v.plannedSec * 1000 - now) / 1000))
}

// [W48 F1] store-side announce/report helpers moved verbatim out of store/tomato.js (size
// ratchet: the store module is over its cap and must not grow). Same bodies, same semantics.
// NOTE: deliberately NO i18n/core.js import here — utils/core pulls the i18n chain which reads
// window at module top; plain-node hosts (lan-sync tests) load this module without a window.

/** Running-tomato cross-device announce (feature: live remote focus chip). Fire-and-forget;
 * announce failures never break the focus flow (peers' staleness TTL self-heals). */
export function announceCrossDevice (ctx, status) {
  try { if (ctx && ctx.dispatch) ctx.dispatch('tomatoAnnounce/announceLocal', { status }) } catch (e) { /* announce is optional */ }
}

/** [maint-0924 A9] in-app aria-live announce core (layout.vue's .sr-only[aria-live=polite]
 * region). The caller resolves the i18n message — this module stays window/i18n-free so
 * plain-node hosts can import it. Fire-and-forget, never throws. */
export function announceLive (text) {
  try {
    const el = document.querySelector('.sr-only[aria-live], [aria-live]')
    if (!el) return
    el.textContent = ''
    requestAnimationFrame(() => { el.textContent = text })
  } catch (e) { /* announce is optional */ }
}

/** TQ-1 (2026-10-03): report an FSM transition to the main process's durable running-session row
 * ('tomatoRunningSession' meta row via the 'tomato-running-session' channel). This is the
 * renderer half of the durable-ownership contract: the tray-text lease is display-only, so the
 * ONLY running-session signal main has is what this writes. Called on every phase boundary from
 * BOTH windows (main + float) — a float-originated focus must write the row too. Fire-and-forget:
 * an unreported transition degrades to the previous world (lease-only), never breaks the phase. */
export function reportRunningTransition (transition, s) {
  try {
    if (!window.todoAPI || !window.todoAPI.tomatoRunningSession) return
    window.todoAPI.tomatoRunningSession({
      transition,
      status: s.status,
      startedAt: s.startedAt || 0,
      attachTaskId: (s.attachTodo && s.attachTodo.taskId != null) ? s.attachTodo.taskId : null,
      tomatoTime: s.tomatoTime,
      restTime: s.restTime
    })
  } catch (e) { /* the durable row is main-owned; a missed report must not break the phase */ }
}
