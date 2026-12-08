/**
 * Device Center (SettingsSyncTab) contracts (node:test, no Vue mount).
 * Pure logic is taken from the [component-fixes] pure block of settings/sync-tab-helpers.js and
 * exercised directly; template-level behaviour is locked in as structural source assertions over the
 * whole SyncTab family (SFC, add-device wizard, advanced drawer, LAN pairing methods, display
 * methods, helpers), so the assertions follow the live code however the family is split.
 * - Peer card: online / offline / recent-error / flush-stalled dot classes and tooltips, pending
 *   badge, relative times kept fresh by a 30s ticker.
 * - Pairing: inbound request dialog with countdown, auto-dismiss, focus trap and Esc-to-reject;
 *   outbound connect / pairing maps every failure to a specific toast; the pending dialog is recovered
 *   from syncGetStatus on mount.
 * - Feed: capped snapshot feed with kind labels (zh + en) and a session hint.
 * - Conflict backups: list shows originalKey (entity:id); Restore goes through the destructive-action
 *   confirm dialog.
 * - Flush quarantine is read-only (count + op names, no re-apply); syncEvent listener is disposed in
 *   beforeUnmount; sync i18n keys are symmetric across zh-CN and en-US.
 * Run: node --test tests/unit/components/device-center-sync-tab.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SFC = 'renderer/js/components/settings/SettingsSyncTab.vue'
// 2026-10-10 + 2026-12-03 + 2026-12-04: pure helpers, sub-drawers and the LAN pairing flows
// split out for the structure-size ratchet — read the whole SyncTab family together so
// template/helper assertions follow the live code.
const PURE = 'renderer/js/components/settings/sync-tab-helpers.js'
const WIZARD = 'renderer/js/components/settings/SyncAddDeviceWizard.vue'
const DRAWER = 'renderer/js/components/settings/SyncAdvancedDrawer.vue'
const LAN_PAIR = 'renderer/js/components/settings/syncLanPairMethods.js'
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const pureSrc = read(PURE)
// display formatters moved to syncDisplayMethods.js (2026-12-04 size split of the SFC)
const DISPLAY = 'renderer/js/components/settings/syncDisplayMethods.js'
const src = [read(SFC), read(WIZARD), read(DRAWER), read(LAN_PAIR), read(DISPLAY), pureSrc].join('\n')

function pureFns (names) {
  const m = pureSrc.match(/\/\/ \[component-fixes\] pure-start[^\n]*\n([\s\S]*?)\/\/ \[component-fixes\] pure-end/)
  assert.ok(m, `${PURE}: pure block markers missing`)
  const fn = new Function(m[1] + `\nreturn { ${names.join(', ')} }`)
  return fn()
}

/* ---------- peer card: online/offline dot ---------- */

test('peerDotClass: online peer is ok (green), offline peer is off (gray)', () => {
  const { peerDotClass } = pureFns(['peerDotClass'])
  const now = 1700000000000
  assert.equal(peerDotClass({ online: true }, now), 'sync-dot--ok')
  assert.equal(peerDotClass({ online: false }, now), 'sync-dot--off')
  assert.equal(peerDotClass({}, now), 'sync-dot--off') // defensive: missing fields render offline
})

test('peerDotClass: lastError within 5 minutes wins (red) regardless of online flag', () => {
  const { peerDotClass } = pureFns(['peerDotClass'])
  const now = 1700000000000
  assert.equal(peerDotClass({ online: true, lastError: 'boom', lastErrorAt: now - 60 * 1000 }, now), 'sync-dot--err')
  // stale error (older than 5min) falls back to online/offline coloring
  assert.equal(peerDotClass({ online: true, lastError: 'boom', lastErrorAt: now - 6 * 60 * 1000 }, now), 'sync-dot--ok')
  // error without lastErrorAt never marks red (cannot age out — conservative)
  assert.equal(peerDotClass({ online: false, lastError: 'boom' }, now), 'sync-dot--off')
})

/* ---------- peer card: pending badge ---------- */

test('peerPendingKind: pendingCount>0 → behind, 0 → synced, null/undefined → hidden', () => {
  const { peerPendingKind } = pureFns(['peerPendingKind'])
  assert.equal(peerPendingKind(3), 'behind')
  assert.equal(peerPendingKind(0), 'synced')
  assert.equal(peerPendingKind(null), null)
  assert.equal(peerPendingKind(undefined), null)
})

test('pending badge template wiring: behind renders 落后 N 条 i18n key, synced renders 已同步 key', () => {
  assert.match(src, /behindN/, 'component must use the sync.behindN i18n key for pendingCount>0')
  assert.match(src, /\$t\('sync\.synced'\)/, 'component must use the sync.synced i18n key for pendingCount=0')
  assert.match(src, /pendingBadge \(p\)/, 'peer card must render via pendingBadge method')
})

/* ---------- inbound pair-request dialog → syncPairRespond ---------- */

test('pair-request dialog calls syncPairRespond with {accept:true|false} from the two buttons', () => {
  assert.match(src, /@click="respondPair\(true\)"/)
  assert.match(src, /@click="respondPair\(false\)"/)
  assert.match(src, /await syncPairRespond\(\{ accept: !!accept \}\)/)
  assert.match(src, /dbCallLoose\('syncPairRespond'/, 'syncPairRespond must go through the IPC dbCall contract op')
})

test('inbound pair-request auto-dismisses after 60s with countdown', () => {
  assert.match(src, /const expiresAt = \(evt\.at \|\| (?:Date\.now\(\)|nowMs)\) \+ 60 \* 1000/,
    'the 60s window must derive from the main-stamped arrival time (evt.at), not a fresh Date.now()')
  assert.match(src, /tickIncomingPair/, 'countdown ticker must be scheduled')
  assert.match(src, /pairCountdown/, 'dialog must render the countdown i18n key')
})

/* ---------- A7: pairing countdown tracks the real transport window ---------- */

test('recovered pendingPair dialog derives its countdown from status.pendingPair.at (regression)', () => {
  // Without the fix, checkPendingPair dropped `at` and showIncomingPair restarted at a full 60s
  // even when the main-process transport window had mostly elapsed.
  const check = src.match(/checkPendingPair \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(check, 'checkPendingPair method present')
  assert.match(check[0], /at: pp\.at/, 'recovery path must forward the main-stamped arrival time')
  assert.match(src, /Math\.max\(0, Math\.floor\(\(expiresAt - (?:Date\.now\(\)|nowMs)\) \/ 1000\)\)/,
    'remaining seconds must be computed from the derived window (r6: repo-wide floor caliber, pinned by format-mmss-contract)')
  assert.match(src, /if \((?:this\.incomingPair\.)?leftSec === 0\) this\.tickIncomingPair\(\)/,
    'an already-elapsed window routes into the expiry-hint path, not a fresh countdown')
})

/* ---------- security strip ---------- */

test('security strip renders from status.security and pair-throttled event', () => {
  const { securityVisible } = pureFns(['securityVisible'])
  assert.equal(securityVisible([], false), false)
  assert.equal(securityVisible([{ at: 1, ip: '10.0.0.9', reason: 'bad-secret' }], false), true)
  assert.equal(securityVisible([], true), true)
  // template wiring: strip + detail popover + i18n copy
  assert.match(src, /securityStripVisible/)
  assert.match(src, /sync\.securityWarn/)
  assert.match(src, /role="alert"/)
  assert.match(src, /pair-throttled/, 'pair-throttled event must raise the alert')
})

/* ---------- activity feed ---------- */

test('capFeed: caps display at 20 and tolerates missing/undefined input', () => {
  const { capFeed } = pureFns(['capFeed'])
  assert.equal(capFeed(undefined, 20).length, 0)
  assert.equal(capFeed(Array.from({ length: 30 }, (_, i) => ({ at: i })), 20).length, 20)
  assert.deepEqual(capFeed([{ at: 2 }, { at: 1 }], 20), [{ at: 2 }, { at: 1 }]) // newest-first preserved
})

test('feed icon + relative time buckets are pure and total', () => {
  const { feedIcon, relTimeParts } = pureFns(['feedIcon', 'relTimeParts'])
  assert.equal(feedIcon('push'), '↑')
  assert.equal(feedIcon('pull'), '↓')
  assert.equal(feedIcon('error'), '!')
  assert.equal(feedIcon('pair'), '∞')
  assert.equal(feedIcon('snapshot'), '⇄')
  assert.equal(feedIcon('???'), '·')
  const now = 1700000000000
  assert.deepEqual(relTimeParts(now - 30 * 1000, now), { n: 0, unit: 'now' })
  assert.deepEqual(relTimeParts(now - 5 * 60 * 1000, now), { n: 5, unit: 'min' })
  assert.deepEqual(relTimeParts(now - 3 * 3600 * 1000, now), { n: 3, unit: 'hour' })
  assert.deepEqual(relTimeParts(now - 2 * 86400 * 1000, now), { n: 2, unit: 'day' })
})

test('snapshot feed kind maps to the 快照同步 label (zh+en) in feedLine and the live-append path', async () => {
  const { feedIcon } = pureFns(['feedIcon'])
  assert.equal(feedIcon('snapshot'), '⇄')
  assert.match(src, /snapshot: 'sync\.kindSnapshot'/, 'feedLine kindKey map must cover snapshot')
  assert.match(src, /evt\.kind === 'snapshot' \? 'snapshot'/, 'live-append path must map snapshot events')
  const zh = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/zh-CN.js')))).default.sync
  const en = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/en-US.js')))).default.sync
  assert.equal(zh.kindSnapshot, '快照同步')
  assert.equal(en.kindSnapshot, 'Snapshot sync')
})

/* ---------- events + refresh + i18n symmetry ---------- */

test('component refreshes status on every syncEvent and on mount', () => {
  assert.match(src, /onSyncEvent \(evt\)[\s\S]*?this\.refresh\(\)/)
  assert.match(src, /mounted \(\) \{[\s\S]*?this\.refresh\(\)\.then\(\(\) => this\.checkPendingPair\(\)\)[\s\S]*?this\.bindSyncEvents\(\)[\s\S]*?\}/)
  assert.match(src, /onSyncEvent/, 'must subscribe to the syncEvent channel')
})

/* ---------- sync-hardening wave (2026-09-18) ---------- */

test('syncEvent listener disposer is kept and called in beforeUnmount (no stacked listeners across remounts)', () => {
  assert.match(src, /this\._syncEventDisposer = typeof off === 'function' \? off : null/,
    'bindSyncEvents must store the unsubscribe fn returned by onSyncEvent')
  const unmount = src.match(/beforeUnmount \(\) \{([\s\S]*?)\r?\n {2}\},\r?\n {2}mounted/)[1]
  assert.match(unmount, /this\._syncEventDisposer[\s\S]*?this\._syncEventDisposer\(\)/,
    'beforeUnmount must invoke the disposer (mount→unmount→mount leaves exactly one listener)')
  assert.match(unmount, /this\._relTimer/, 'beforeUnmount must clear the relative-time ticker too')
})

test('pendingPair from syncGetStatus is consumed on mount (recovers the dialog after reopening settings)', () => {
  assert.match(src, /checkPendingPair \(\) \{[\s\S]*?this\.status && this\.status\.pendingPair[\s\S]*?showIncomingPair/,
    'status.pendingPair must open the same confirm dialog on mount')
  assert.match(src, /if \(pp && !this\.incomingPair\)/, 'must not clobber a live dialog')
})

test('respondPair inspects the result: ok:false on accept toasts expiry, not success', () => {
  assert.match(src, /const r = \(await syncPairRespond\(\{ accept: !!accept \}\)\) as \{ ok\?: boolean \} \| null/)
  // D21 (null response = unconfirmed): accept requires truthy r && r.ok for the success toast;
  // ok:false AND null/undefined both fall to the expiry warning.
  assert.match(src, /\(r && r\.ok\) \? this\.\$message\.success\(this\.\$t\('sync\.pairOkMsg'\)\) : this\.\$message\.warning\(this\.\$t\('sync\.pairExpiredMsg'\)\)/, 'accept: ok -> success, false/null -> expired toast')
  assert.match(src, /pairOkMsg/, 'successful accept still toasts success')
})

test('outbound connectPeer: connecting flag (disabled + inline hint) and reason-mapped failure toasts', () => {
  const { pairFailureKey } = pureFns(['pairFailureKey'])
  assert.equal(pairFailureKey({ reason: 'rejected' }), 'sync.pairRejectedMsg')
  assert.equal(pairFailureKey({ message: 'pair timeout after 60s' }), 'sync.pairTimeoutMsg')
  assert.equal(pairFailureKey({ reason: 'pair-throttled' }), 'sync.pairThrottledMsg')
  assert.equal(pairFailureKey({}), '')
  assert.equal(pairFailureKey(null), '')
  assert.match(src, /this\.connecting = true/, 'immediate waiting state on connectPeer start')
  assert.match(src, /:disabled="busy \|\| connecting \|\| !connectHost"/, 'button disabled while waiting')
  assert.match(src, /v-if="connecting"/, 'inline 正在等待对方确认 hint while waiting')
  assert.match(src, /pairFailureKey\(e\)/, 'failure reason mapping consulted before the generic toast')
  assert.match(src, /key \|\| 'sync\.pairFailGenericMsg'/, 'confirm-flow failures use the generic key, not the code-domain one')
})

test('relative times get a 30s ticker so they do not freeze', () => {
  assert.match(src, /startRelTicker \(\) \{[\s\S]*?30 \* 1000/)
  assert.match(src, /void this\.relTick/, 'relTime must depend on the ticker for re-render')
})

test('error dot and tooltip must depend on the 30s ticker so the red state ages out (regression)', () => {
  // Without a relTick dependency in dotClass/dotTip, a stale lastError keeps the dot red
  // and the tooltip in error mode until an unrelated re-render happens.
  const dotClass = src.match(/dotClass \(p\) \{[\s\S]*?\n {4}\}/)
  assert.ok(dotClass, 'dotClass method present')
  assert.match(dotClass[0], /void this\.relTick/, 'dotClass must depend on the ticker to re-age the dot')
  const dotTip = src.match(/dotTip \(p\) \{[\s\S]*?\n {4}\}/)
  assert.ok(dotTip, 'dotTip method present')
  assert.match(dotTip[0], /void this\.relTick/, 'dotTip must depend on the ticker to stay in sync with the dot')
})

test('pair dialog a11y: focus trap, autofocus on reject, Esc rejects without bubbling, expiry hint', () => {
  assert.match(src, /@keydown="onPairKeydown"/)
  assert.match(src, /aria-modal="true"/)
  assert.match(src, /ref="pairRejectBtn"/, 'reject button must be ref-able for autofocus')
  assert.match(src, /btn\.focus\(\)/, 'focus moves into the dialog (safe default = 拒绝)')
  assert.match(src, /e\.stopPropagation\(\)[\s\S]*?(?:this\.respondPair\(false\)|onEscape\(\))/,
    'Esc = reject and must NOT bubble up to close the whole settings modal')
  assert.match(src, /handlePairDialogKeydown\(e, this\.\$refs\.pairDialog, \(\) => this\.respondPair\(false\)\)/,
    'pair dialog keydown handler forwards Esc to respondPair(false)')
  assert.match(src, /focusables\[focusables\.length - 1\]/, 'Tab focus trap cycles inside the dialog')
  assert.match(src, /pairExpired = true/, 'countdown expiry shows the inline 请求已超时 hint state')
  assert.match(src, /sync\.pairExpiredHint/)
  assert.match(src, /_pairPrevFocus[\s\S]*?prev\.focus\(\)/, 'focus restored to the previously focused element on close')
})

test('feed session hint is always rendered under the feed', () => {
  assert.match(src, /sync-feed-hint[\s\S]*?\$t\('sync\.feedSessionHint'\)/)
})

test('sync i18n keys are symmetric across zh-CN and en-US shards', async () => {
  const zh = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/zh-CN.js')))).default.sync
  const en = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/en-US.js')))).default.sync
  // [contract update] `connectSent` left the vocabulary: the 2026-10-10 sync-ux fix replaced the
  // interim "request sent" toast with success feedback tied to the peer's ack (fix-20261010-syncv2-ux
  // pins the ABSENCE of sync.connectSent in the tab body), and the W64 F1 fossil sweep removed the
  // then-orphan key from both shards. It must NOT come back.
  const newKeys = ['devicesSection', 'thisDevice', 'portLabel', 'onlineTip', 'offlineTip', 'errTip',
    'synced', 'behindN', 'relJustNow', 'relMinutes', 'relHours', 'relDays', 'addDeviceLabel',
    'connectBtn', 'pairRejectedMsg', 'pairRequestTitle', 'pairRequestFrom',
    'pairCountdown', 'acceptBtn', 'rejectBtn', 'manualPairLabel', 'activitySection', 'feedEmpty',
    'kindPush', 'kindPull', 'kindError', 'kindPair', 'securityWarn', 'securityDetail',
    'pairExpiredMsg', 'pairWaiting', 'pairTimeoutMsg', 'pairThrottledMsg', 'pairFailGenericMsg',
    'pairExpiredHint', 'kindSnapshot', 'feedSessionHint',
    'conflictRestoreTitle', 'conflictRestoreConfirm']
  assert.ok(!('connectSent' in zh) && !('connectSent' in en), 'the orphaned connectSent key stays removed from both shards')
  for (const k of newKeys) {
    assert.ok(zh[k], `zh-CN sync.${k} missing`)
    assert.ok(en[k], `en-US sync.${k} missing`)
  }
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
})

test('outbound pairing uses syncPairRequest and keeps manual code pairing as collapsed fallback', () => {
  assert.match(src, /dbCallLoose\('syncPairRequest'/)
  assert.match(src, /manualOpen = !manualOpen/, 'manual section must be collapsible')
  assert.match(src, /manualPairLabel/)
  assert.match(src, /pairWithCode/, 'existing 6-digit code pairing must remain available')
})

/* ---------- submitPairing: failure reason is mapped, not swallowed ---------- */

test('submitPairing maps the failure through pairFailureKey instead of a blanket generic toast (regression)', () => {
  // 2026-12-04: submitPairing moved verbatim into the syncLanPairMethods mixin (size ratchet),
  // where methods sit at the module-object 2-space indent — match that closing shape.
  const submit = src.match(/async submitPairing \(\) \{[\s\S]*?\n {2}\}/)
  assert.ok(submit, 'submitPairing method present')
  // Without the fix the chain ended `.catch(() => ...pairFailMsg)` — reason discarded.
  assert.doesNotMatch(submit[0], /catch\(\(\) =>/, 'must not discard the error object')
  assert.match(submit[0], /const key = pairFailureKey\(e\)/, 'failure reason must be consulted')
  assert.match(submit[0], /key \|\| 'sync\.pairFailMsg'/, 'fallback stays the accurate wrong-code message')
})

/* ---------- sync conflict backups: friendly key + confirm before restore ---------- */

test('conflict backup list renders originalKey (entity:id), not the raw metaConflictBackup key (regression)', () => {
  assert.match(src, /\{\{ b\.originalKey \|\| b\.key \}\}/,
    'display must prefer the friendly originalKey; raw meta key only as fallback')
  assert.doesNotMatch(src, /sync-conflict-key">\{\{ b\.key \}\}/, 'raw meta key must not be displayed directly')
})

test('conflict backup Restore goes through the destructive-action confirm dialog (regression)', () => {
  assert.doesNotMatch(src, /@click="restoreConflict\(b\)"/, 'single-click restore must be gone')
  assert.match(src, /@click="\$emit\('restore-conflict', b\)"/, 'drawer button emits restore-conflict')
  assert.match(src, /@restore-conflict="askRestoreConflict"/, 'parent routes restore-conflict to confirm dialog')
  const ask = src.match(/askRestoreConflict \(b\) \{[\s\S]*?\n {4}\},/)
  assert.ok(ask, 'askRestoreConflict method present')
  assert.match(ask[0], /askConfirm\('sync\.conflictRestoreTitle', 'sync\.conflictRestoreConfirm'/,
    'restore must use the shared confirm-dialog convention (unpair / re-pair)')
  assert.match(ask[0], /originalKey \|\| b\.key/, 'confirm copy names the friendly key')
  assert.match(ask[0], /\(\) => this\.restoreConflict\(b\)/, 'restoreConflict only fires on OK')
})

/* ---------- A7 (main side): bootstrap clears pendingPair on ANY respond resolution ---------- */

test('bootstrap wraps pair-request respond so auto-reject also clears state.pendingPair (regression)', () => {
  // Without the wrap only syncPairRespond cleared the record — the transport's 60s auto-reject
  // fired its own closure and left a dead request re-surfaceable with a fresh countdown.
  const boot = read('src/main/lan-sync-bootstrap.js')
  const handler = boot.match(/state\.node\.on\('pair-request', info => \{[\s\S]*?\r?\n {2}\}\)\r?\n/)
  assert.ok(handler, 'pair-request handler present in lan-sync-bootstrap')
  assert.match(handler[0], /respond: \(\.\.\.args\) => \{[\s\S]*?state\.pendingPair = null[\s\S]*?info\.respond\(\.\.\.args\)/,
    'respond must be wrapped to clear state.pendingPair before delegating')
  assert.match(handler[0], /state\.pendingPair = record/, 'the wrapped record is what gets stored')
})

/* ---------- 2026-09-27 sync wave: flush-stalled peerState + flush-quarantine surfacing ---------- */

test('peerDotClass: flush-stalled peerState is red and does NOT age out via the 5min window', () => {
  const { peerDotClass } = pureFns(['peerDotClass'])
  const now = 1700000000000
  assert.equal(peerDotClass({ online: true, peerState: 'flush-stalled' }, now), 'sync-dot--err')
  // even a STALE lastError would normally fall back to ok — flush-stalled must win regardless
  assert.equal(peerDotClass({ online: true, peerState: 'flush-stalled', lastError: 'boom', lastErrorAt: now - 60 * 60 * 1000 }, now), 'sync-dot--err')
  assert.equal(peerDotClass({ online: true, peerState: 'ok' }, now), 'sync-dot--ok')
})

test('peerFlushStalled: pure helper matches peerState flush-stalled only', () => {
  const { peerFlushStalled } = pureFns(['peerFlushStalled'])
  assert.equal(peerFlushStalled({ peerState: 'flush-stalled' }), true)
  assert.equal(peerFlushStalled({ peerState: 'ok' }), false)
  assert.equal(peerFlushStalled({}), false)
  assert.equal(peerFlushStalled(null), false)
})

test('flush-stalled notice renders distinctly on the peer card (via the structured mapper)', () => {
  // work-package C replaced the isUnpairedByRemote/isFlushStalled/lastError template chain
  // with one peerStatusLabel(p) line reading peerState — the mapper must still give
  // flush-stalled its dedicated copy and dot.
  const { peerStatusInfo } = pureFns(['peerStatusInfo'])
  assert.equal(peerStatusInfo({ peerState: 'flush-stalled' }).labelKey, 'sync.flushStalledNotice')
  assert.equal(peerStatusInfo({ peerState: 'flush-stalled' }).dot, 'sync-dot--err')
  assert.match(src, /peerStatusLabel\(p\)/, 'peer card renders the structured status line')
  assert.ok(pureSrc.includes("'sync.flushStalledNotice'"), 'flush-stalled copy remains wired in the mapper')
})

test('flush quarantine section: read-only, count + op names, no re-apply action', () => {
  assert.match(src, /v-if="enabled && flushQuarantine\.length"/, 'section renders from status.flushQuarantine when non-empty')
  assert.match(src, /\$t\('sync\.quarantineSection'\) \}\} \(\{\{ quarantineCount \}\}\)/, 'header shows the total parked-row count')
  assert.match(src, /v-for="q in flushQuarantine"/, 'one row per parked op')
  assert.match(src, /\{\{ q\.op \}\}/, 'op name displayed')
  assert.match(src, /\$t\('sync\.quarantineRows'/, 'per-op parked-row count displayed')
  assert.match(src, /quarantineOpen = !quarantineOpen/, 'collapsible like the conflict-backups section')
  assert.doesNotMatch(src, /quarantine(Reapply|Restore|Apply|Retry)/i, 'read-only: no re-apply action (registered follow-up)')
})

test('main: getStatusPayload exposes a read-only flushQuarantine summary from meta', () => {
  const view = read('src/main/flush-quarantine-view.js')
  assert.match(view, /function summarizeFlushQuarantine \(db\)/)
  assert.match(view, /META_FLUSH_QUARANTINE_PREFIX/, 'summary must scan the real quarantine meta prefix')
  const boot = read('src/main/lan-sync-bootstrap.js')
  assert.match(boot, /flushQuarantineSummary\(/, 'bootstrap must wire the extracted summarizer')
  assert.match(boot, /flushQuarantine,/, 'getStatusPayload must carry flushQuarantine in both node/no-node branches')
})
