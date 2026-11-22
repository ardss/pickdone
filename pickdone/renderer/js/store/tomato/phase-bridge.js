/** Cross-window / main-process bridge helpers for the tomato FSM (moved verbatim from
 *  store/tomato.js, structure-size ratchet): cross-device announce, in-app aria-live announce,
 *  durable running-session reporting, device-salted tomato-id minting, and the phase
 *  claim/release CAS. Pure platform plumbing — no store state lives here. */
import { tt } from '../../utils/core.js'

/** Running-tomato cross-device announce (feature: live remote focus chip). Fire-and-forget;
 * announce failures never break the focus flow (peers' staleness TTL self-heals). */
export function announceCrossDevice (ctx, status) {
  try { if (ctx && ctx.dispatch) ctx.dispatch('tomatoAnnounce/announceLocal', { status }) } catch (e) { /* announce is optional */ }
}

/** [maint-0924 A9] in-app aria-live announce for phase flips. $announce lives on the Vue app
 *  (main.js globalProperty) and is unreachable from a store module, so mirror its DOM fallback
 *  directly (layout.vue's .sr-only[aria-live=polite] region). Fire-and-forget, never throws. */
export function announceUi (key, params) {
  try {
    const m = tt(key, params)
    const el = document.querySelector('.sr-only[aria-live], [aria-live]')
    if (!el) return
    el.textContent = ''
    requestAnimationFrame(() => { el.textContent = m })
  } catch (e) { /* announce is optional */ }
}

/** TQ-1 (2026-10-03): report an FSM transition to the main process's durable running-session row
 *  ('tomatoRunningSession' meta row via the 'tomato-running-session' channel). This is the
 *  renderer half of the durable-ownership contract: the tray-text lease is display-only, so the
 *  ONLY running-session signal main has is what this writes. Called on every phase boundary from
 *  BOTH windows (main + float) — a float-originated focus must write the row too. Fire-and-forget:
 *  an unreported transition degrades to the previous world (lease-only), never breaks the phase. */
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

const SALT_KEY = 'tomatoDeviceSalt'
const CLAIM_KEY = 'tomatoLastPhaseDone'

/** Idempotency token slot for completion transitions: only one set of side effects (notification/audio/snow gain) per entry into a running state; concurrent main+float windows count once */

/** Cross-window phase claiming: for the same startedAt, only the first writer produces side effects (notification/audio/accounting).
 *  P2 root fix (was a 1.5s time window): the claim is a state slot — the exact phase string is written into the
 *  shared LS key and any later claimer of the SAME phase loses, regardless of elapsed time. The old
 *  `Date.now() - ts < 1500` window let a background-throttled window's late tick (>1.5s) re-claim the same
 *  completed phase → double snow gain + double notification. startedAt = Date.now() never repeats, so a
 *  permanent per-phase mark can never block a legitimate new phase.
 *  TQ-3 (2026-10-03) root fix: the claim now lives in the SINGLE-WRITER main process
 *  ('tomato-claim-phase' IPC, src/main/phase-claims.js). The shared-LS check-then-set was
 *  non-atomic across the main+float windows and carried an OWNERLESS claim value, so two windows
 *  could both win a phase and a contender's release-on-failure path could delete the owner's live
 *  claim. The main-process CAS returns an owner token; release only deletes on a token match.
 *  A localStorage fallback (same single-window semantics as before) survives only where no
 *  main-process bridge exists (browser hosts / plain-node tests) — never in the desktop app. */
/* [D22 P2] Device-stable salt for freshly minted tomato ids. The minted id used to be
 * 'tmt_<kind>_' + startedAt alone: two devices starting a free focus in the same millisecond
 * produced the SAME id and main's ON CONFLICT fully overwrote the earlier row (no LWW, even a
 * tombstone resurrection). The salt is generated once per device and persisted in localStorage,
 * so ids stay format-safe ('<prefix><startedAt>_<salt>' — same underscore-separated suffix shape
 * as the taskMenu 'tmt_m_...' ids) and are stable across restarts for dedupe. Salted ids are
 * gated behind the real Electron bridge (window.todoAPI.updateSettings — every preload surface
 * has it, ad-hoc store-test stubs do not): plain-node test hosts keep the legacy unsalted format,
 * so existing exact-id assertions remain meaningful. No memoization: mints are
 * rare (one per focus) and reading LS fresh keeps the value honest if the salt is ever rotated. */
function deviceSalt () {
  try {
    if (typeof window === 'undefined' || !window.todoAPI || !window.todoAPI.updateSettings) return ''
    let s = localStorage.getItem(SALT_KEY)
    if (!s) {
      s = Math.random().toString(36).slice(2, 8)
      localStorage.setItem(SALT_KEY, s)
    }
    return s
  } catch (e) { return '' }
}
export function mintTomatoId (prefix, startedAt) {
  const salt = deviceSalt()
  return prefix + startedAt + (salt ? '_' + salt : '')
}

export async function claimPhase (status, startedAt) {
  const phase = status + ':' + (startedAt || 0)
  try {
    if (window.todoAPI && window.todoAPI.tomatoClaimPhase) {
      // The bridge is ipcRenderer.invoke — ASYNC. Reading its return synchronously saw a Promise
      // (always truthy, `.won` undefined) and lost every claim, so completeFocus/finishRest/giveUp
      // aborted at the claim gate forever (2026-10-04 ui-smoke catch). Await the CAS result.
      const res = await window.todoAPI.tomatoClaimPhase(phase)
      return (res && res.won) ? { phase, token: res.token } : null
    }
  } catch (e) { /* bridge failure falls through to the LS fallback; losing the claim is the safe side */ }
  try {
    if (localStorage.getItem(CLAIM_KEY) === phase) return null
    localStorage.setItem(CLAIM_KEY, phase)
  } catch (e) { /* empty */ }
  return { phase, token: null }
}
/** Owner-checked release: with a token (main-process claim) only the owner can delete; with the
 *  LS fallback the value-equality check keeps the old single-window semantics. */
export function releasePhaseClaim (claim) {
  if (!claim) return
  if (claim.token != null) {
    try {
      if (window.todoAPI && window.todoAPI.tomatoReleasePhase) window.todoAPI.tomatoReleasePhase(claim.phase, claim.token)
    } catch (e) { /* dying bridge — an orphaned claim only blocks a phase identity that never repeats */ }
    return
  }
  try { if (localStorage.getItem(CLAIM_KEY) === claim.phase) localStorage.removeItem(CLAIM_KEY) } catch (e) { /* empty */ }
}
