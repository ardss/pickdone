/**
 * Executed coverage for the settings modules extracted out of the SFCs. Elsewhere they are
 * only SOURCE-PINNED (regex matches on the text), eval'd as a source slice via new Function, or
 * stripped out of the SFC harnesses' import graph, so their branch-dense logic never runs as a
 * module:
 * - components/settings/settingsSearch.js       filterSettingsPanels, the cross-tab search core
 * - components/settings/settingsDataRestore.js  restore stamping + segment labels + displayPath
 * - components/settings/syncDisplayMethods.js    this-bound display formatters of the sync hub
 * - components/settings/sync-tab-helpers.js      the pure helpers syncDisplayMethods imports
 * The pure modules run as real ESM imports (no SFC compile, no import stripping); the search core
 * gets real DOM nodes from jsdom because its contract is the DOM walk. Each node --test file is its
 * own process, so installing the globals here is self-contained.
 * Run: node --test tests/unit/components/settings-extracted-modules.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  peerStatusInfo, peerDotClass, peerPendingKind, capFeed, parseConnectAddress,
  pairFailureKey, securityVisible, peerUnpairedByRemote, peerFlushStalled,
  peerDisplayName, buildIncomingPairState, mapSyncFeedEvent
} from '../../../renderer/js/components/settings/sync-tab-helpers.js'
import { restoreStampRow, restoreStampLww, SEG_LABEL_KEYS, displayPath } from '../../../renderer/js/components/settings/settingsDataRestore.js'
import { filterSettingsPanels } from '../../../renderer/js/components/settings/settingsSearch.js'
import { syncDisplayMethods } from '../../../renderer/js/components/settings/syncDisplayMethods.js'

const require = createRequire(import.meta.url)
// jsdom for the search core: filterSettingsPanels walks classList/style/querySelectorAll, i.e.
// its contract is the DOM. Each node --test file is its own process, so installing the globals
// here is self-contained.
{
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  globalThis.document = dom.window.document
  // keep setup.mjs's window stub for dayjs; only the DOM constructor surface is needed
  globalThis.Event = dom.window.Event
}

// ---- settingsDataRestore.js ----

test('restoreStampRow: live rows are stamped dirty with a fresh updateTime so restored data wins LWW', () => {
  const now = 1700000000000
  const out = restoreStampRow({ taskId: 't1', taskContent: 'a', updateTime: 5, status: 'sync' }, now)
  assert.equal(out.status, 'update')
  assert.equal(out.updateTime, now)
  assert.equal(out.taskId, 't1')
  // the input row is not mutated
  const src = { taskId: 't2', status: 'sync' }
  restoreStampRow(src, now)
  assert.equal(src.status, 'sync')
  // null `now` falls back to Date.now() (fresh, not a falsy 0)
  const out2 = restoreStampRow({ taskId: 't3' })
  assert.ok(out2.updateTime > 1600000000000)
})

test('restoreStampRow: tombstones keep the backup deletedAt and stamp updateTime:1 (Sync-14 doctrine)', () => {
  const out = restoreStampRow({ taskId: 't4', delete: 1, deletedAt: 42 }, 1700000000000)
  assert.equal(out.delete, 1)
  assert.equal(out.deletedAt, 42, 'a restored tombstone keeps its backup deletedAt')
  assert.equal(out.updateTime, 1, 'stamping tombstones fresh would flip a peer re-created task back to deleted')
  // `deleted` flag variant + missing deletedAt falls back to epoch-oldest 1
  const out2 = restoreStampRow({ taskId: 't5', deleted: 1 })
  assert.equal(out2.delete, 1)
  assert.equal(out2.deletedAt, 1)
  assert.equal(out2.updateTime, 1)
})

test('restoreStampRow: non-object passthrough + restoreStampLww re-stamps updatedAt only', () => {
  assert.equal(restoreStampRow(null), null)
  assert.equal(restoreStampRow('x'), 'x')
  assert.equal(restoreStampLww(null, 1), null)
  const out = restoreStampLww({ id: 'f1', updatedAt: 5 }, 1700000000000)
  assert.equal(out.updatedAt, 1700000000000)
  assert.equal(out.id, 'f1')
})

test('SEG_LABEL_KEYS covers the restore-failure segments; displayPath normalizes drive paths', () => {
  for (const seg of ['settings', 'category', 'habits', 'todo', 'tomato', 'filters', 'planChips', 'metaState', 'evtRows', 'evtMeta', 'planState']) {
    assert.ok(SEG_LABEL_KEYS[seg], 'missing label mapping for ' + seg)
  }
  assert.equal(SEG_LABEL_KEYS.planState, 'segPlanChips', 'backup-collector degraded segment shares the toast vocabulary')
  assert.equal(displayPath('F:/Projects/demo'), 'F:\\Projects\\demo')
  assert.equal(displayPath('F:\\Projects\\demo'), 'F:\\Projects\\demo', 'native separators untouched')
  assert.equal(displayPath('/usr/local/demo'), '/usr/local/demo', 'non-drive paths untouched')
  assert.equal(displayPath(''), '')
  assert.equal(displayPath(null), '')
})

// ---- settingsSearch.js (jsdom — the contract is the DOM walk) ----

function el (tag, cls, text) {
  const e = globalThis.document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

/** A realistic tab panel: .form shells with .form-label section titles and .form-item rows. */
function buildPanel () {
  const panel = el('div', 'tab-panel')
  const form = el('div', 'form')
  form.appendChild(el('div', 'form-label', 'Pomodoro'))
  const row1 = el('div', 'form-item', 'Focus duration 25 minutes')
  const row2 = el('div', 'form-item', 'Auto start break')
  form.appendChild(row1)
  form.appendChild(row2)
  const hr = el('div', 'hr')
  form.appendChild(hr)
  form.appendChild(el('div', 'form-label', 'Reminders'))
  const row3 = el('div', 'form-item', 'Reminder sound bell')
  form.appendChild(row3)
  panel.appendChild(form)
  globalThis.document.body.appendChild(panel)
  return { panel, row1, row2, row3 }
}

function withPanels (panels, fn) {
  try { return fn() } finally { panels.forEach(p => p.remove()) }
}

test('filterSettingsPanels: query hides non-matching rows under their section, keeps hits, counts hits', () => {
  const { panel, row1, row3 } = buildPanel()
  withPanels([panel], () => {
    const hits = filterSettingsPanels([panel], 'focus')
    assert.equal(hits, 1)
    assert.equal(row1.style.display, '', 'the matching row stays visible')
    assert.equal(row3.style.display, 'none', 'rows under other sections hide')
    assert.equal(panel.classList.contains('is-search-hidden'), false, 'a panel with hits stays visible')
    // the third pass restores the section titles of any shell that still has a visible match
    // (a shell-level collapse, not a title-level one, is how an empty section disappears here)
    const labels = [...panel.querySelectorAll('.form-label')]
    assert.equal(labels[0].style.display, '', 'the owning section title of a hit stays visible')
    assert.equal(labels[1].style.display, '', 'titles of a shell with a visible match are restored by the shell pass')
    assert.equal(panel.querySelector('.hr').style.display, 'none', 'separators hide during search')
  })
})

test('filterSettingsPanels: a form shell with zero visible matches collapses entirely', () => {
  const panel = el('div', 'tab-panel')
  const hitForm = el('div', 'form')
  hitForm.appendChild(el('div', 'form-label', 'Pomodoro'))
  hitForm.appendChild(el('div', 'form-item', 'Focus duration'))
  const emptyForm = el('div', 'form')
  emptyForm.appendChild(el('div', 'form-label', 'Weather'))
  emptyForm.appendChild(el('div', 'form-item', 'City name'))
  panel.appendChild(hitForm)
  panel.appendChild(emptyForm)
  globalThis.document.body.appendChild(panel)
  withPanels([panel], () => {
    const hits = filterSettingsPanels([panel], 'focus')
    assert.equal(hits, 1)
    assert.equal(hitForm.style.display, '', 'the shell with a hit stays visible')
    assert.equal(emptyForm.style.display, 'none', 'the fully missed shell collapses')
    assert.equal(panel.classList.contains('is-search-hidden'), false)
  })
})

test('filterSettingsPanels: alias text (own + inherited group wrapper) matches like visible text', () => {
  const panel = el('div', 'tab-panel')
  const targets = el('div', 'ai-targets')
  targets.setAttribute('data-search-alias', 'research sources')
  const row = el('div', 'ai-target-row', 'My row')
  targets.appendChild(row)
  panel.appendChild(targets)
  globalThis.document.body.appendChild(panel)
  withPanels([panel], () => {
    // no visible text match, but the group wrapper alias carries "sources"
    const hits = filterSettingsPanels([panel], 'sources')
    assert.equal(hits, 1, 'the wrapper alias must surface descendant row units')
    assert.equal(row.style.display, '')
    assert.ok(filterSettingsPanels([panel], 'no-such-thing') === 0)
  })
})

test('filterSettingsPanels: empty query restores search-owned state only', () => {
  const { panel, row1 } = buildPanel()
  withPanels([panel], () => {
    filterSettingsPanels([panel], 'zzz-no-hit')
    assert.equal(row1.style.display, 'none')
    panel.classList.add('is-search-hidden')
    const hits = filterSettingsPanels([panel], '   ')
    assert.equal(hits, 0)
    assert.equal(row1.style.display, '', 'restore clears the inline display the search set')
    assert.equal(panel.classList.contains('is-search-hidden'), false, 'restore clears the hidden class (never the Vue-owned inline display)')
  })
})

test('filterSettingsPanels: a fully missed panel collapses via is-search-hidden', () => {
  const { panel } = buildPanel()
  withPanels([panel], () => {
    const hits = filterSettingsPanels([panel], 'quantum')
    assert.equal(hits, 0)
    assert.equal(panel.classList.contains('is-search-hidden'), true)
  })
})

test('filterSettingsPanels: a self-matched sync-searchable shell keeps all device cards visible', () => {
  const panel = el('div', 'tab-panel')
  const shell = el('div', 'form sync-searchable')
  shell.appendChild(el('div', 'form-label', 'Connected devices'))
  const card1 = el('div', 'sync-device-card', 'Desk laptop')
  const card2 = el('div', 'sync-device-card', 'Kitchen tablet')
  shell.appendChild(card1)
  shell.appendChild(card2)
  panel.appendChild(shell)
  globalThis.document.body.appendChild(panel)
  withPanels([panel], () => {
    // shell section title matches; no individual card does — keep BOTH cards (no empty devices card)
    const hits = filterSettingsPanels([panel], 'devices')
    assert.ok(hits >= 1)
    assert.equal(card1.style.display, '')
    assert.equal(card2.style.display, '')
    // a specific card match filters the sibling card out
    filterSettingsPanels([panel], 'kitchen')
    assert.equal(card1.style.display, 'none')
    assert.equal(card2.style.display, '')
    // restore path
    filterSettingsPanels([panel], '')
    assert.equal(card1.style.display, '')
    assert.equal(card2.style.display, '')
  })
})

// ---- syncDisplayMethods.js (`this`-bound display formatters) ----

const T = (key, params) => {
  const map = {
    'sync.errorPrefix': 'Error: {msg}',
    'sync.hibernatingNotice': 'Hibernating, retry in {n}s',
    'sync.relJustNow': 'just now',
    'sync.relMinutes': '{n} min ago',
    'sync.relHours': '{n} h ago',
    'sync.relDays': '{n} d ago',
    'sync.errTip': 'recent error',
    'sync.onlineTip': 'online',
    'sync.offlineTip': 'offline',
    'sync.kindPush': 'Push',
    'sync.kindPull': 'Pull',
    'sync.kindError': 'Error',
    'sync.kindPair': 'Pair',
    'sync.kindSnapshot': 'Snapshot'
  }
  let s = map[key] != null ? map[key] : key
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', String(v))
  return s
}
const makeThis = extra => ({ relTick: 1, $t: T, peerStatusInfo: p => (extra.peerStatusInfo || (() => null))(p), ...extra })

test('syncDisplayMethods dotClass/feedIcon delegate to the pure helpers and read relTick', () => {
  const ctx = makeThis({})
  assert.equal(syncDisplayMethods.dotClass.call(ctx, { online: true }), 'sync-dot--ok')
  assert.equal(syncDisplayMethods.dotClass.call(ctx, { online: false }), 'sync-dot--off')
  assert.equal(syncDisplayMethods.dotClass.call(ctx, { peerState: 'hibernating' }), 'sync-dot--err')
  assert.equal(syncDisplayMethods.feedIcon.call(ctx, 'push'), '↑')
  assert.equal(syncDisplayMethods.feedIcon.call(ctx, 'snapshot'), '⇄')
  assert.equal(syncDisplayMethods.feedIcon.call(ctx, 'mystery'), '·')
})

test('syncDisplayMethods peerStatusLabel renders the structured states (error/hibernating/plain)', () => {
  assert.equal(
    syncDisplayMethods.peerStatusLabel.call(makeThis({ peerStatusInfo: () => ({ labelKey: 'sync.errorPrefix' }) }), { lastError: 'ECONNREFUSED' }),
    'Error: ECONNREFUSED')
  assert.equal(
    syncDisplayMethods.peerStatusLabel.call(makeThis({ peerStatusInfo: () => ({ labelKey: 'sync.hibernatingNotice', retryInSec: 42 }) }), {}),
    'Hibernating, retry in 42s')
  assert.equal(
    syncDisplayMethods.peerStatusLabel.call(makeThis({ peerStatusInfo: () => ({ labelKey: 'sync.okLabel' }) }), {}),
    'sync.okLabel')
  assert.equal(
    syncDisplayMethods.peerStatusLabel.call(makeThis({ peerStatusInfo: () => null }), {}),
    '', 'no status info renders no label')
  assert.equal(
    syncDisplayMethods.peerStatusLabel.call(makeThis({ peerStatusInfo: () => ({}) }), {}),
    '', 'a label-less info renders no label')
})

test('syncDisplayMethods dotTip prefers a fresh error window, then online/offline copy', () => {
  const ctx = makeThis({})
  assert.equal(syncDisplayMethods.dotTip.call(ctx, { lastError: 'x', lastErrorAt: Date.now() - 1000 }), 'recent error')
  assert.equal(syncDisplayMethods.dotTip.call(ctx, { online: true }), 'online')
  assert.equal(syncDisplayMethods.dotTip.call(ctx, { online: false }), 'offline')
  assert.equal(syncDisplayMethods.dotTip.call(ctx, null), 'offline', 'a null peer reads as offline, never throws')
})

test('syncDisplayMethods feedLine composes kind + peer + detail', () => {
  const ctx = makeThis({})
  // the detail segment is appended with a leading space after the `peer · ` join, so a peer +
  // detail line carries the shipped double space between them, and a bare line keeps its
  // trailing separator after the trim — both pinned verbatim
  assert.equal(syncDisplayMethods.feedLine.call(ctx, { kind: 'pull', peer: 'Desk', detail: '3 rows' }), 'Pull · Desk ·  3 rows')
  assert.equal(syncDisplayMethods.feedLine.call(ctx, { kind: 'error' }), 'Error ·')
  assert.equal(syncDisplayMethods.feedLine.call(ctx, { kind: 'mystery' }), 'Push ·', 'unknown kinds fall back to the push copy')
})

test('syncDisplayMethods relTime buckets through the shared relTimeParts', () => {
  const ctx = makeThis({})
  const now = Date.now()
  assert.equal(syncDisplayMethods.relTime.call(ctx, now - 10 * 1000), 'just now')
  assert.equal(syncDisplayMethods.relTime.call(ctx, now - 5 * 60 * 1000), '5 min ago')
  assert.equal(syncDisplayMethods.relTime.call(ctx, now - 3 * 3600 * 1000), '3 h ago')
  assert.equal(syncDisplayMethods.relTime.call(ctx, now - 2 * 86400 * 1000), '2 d ago')
})

test('syncDisplayMethods fmt/fmtFull format through dayjs, degrade without it, survive throwing clocks', () => {
  const ctx = makeThis({})
  assert.ok(/\d{2}:\d{2}/.test(syncDisplayMethods.fmt.call(ctx, 1700000000000)))
  assert.ok(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(syncDisplayMethods.fmtFull.call(ctx, 1700000000000)))
  // degrade path: no dayjs on window → native Date formatting; then a throwing clock → ''
  const realDayjs = globalThis.window.dayjs
  try {
    globalThis.globalThis.window.dayjs = undefined
    assert.ok(syncDisplayMethods.fmt.call(ctx, 1700000000000).length > 0)
    assert.ok(syncDisplayMethods.fmtFull.call(ctx, 1700000000000).length > 0)
    globalThis.globalThis.window.dayjs = () => { throw new Error('clock down') }
    assert.equal(syncDisplayMethods.fmt.call(ctx, 1700000000000), '')
    assert.equal(syncDisplayMethods.fmtFull.call(ctx, 1700000000000), '')
  } finally {
    globalThis.globalThis.window.dayjs = realDayjs
  }
})

// ---- sync-tab-helpers.js (loaded for real via the syncDisplayMethods import above) ----

const NOW2 = 1700000000000

test('peerStatusInfo maps the structured peer states from the real module (same verdicts as the eval-based pins)', () => {
  assert.equal(peerStatusInfo({ peerState: 'unpaired', online: true, nextDialAt: NOW2 + 42000 }, NOW2).labelKey, 'sync.unpairedByRemote')
  assert.equal(peerStatusInfo({ peerState: 'unpaired', nextDialAt: NOW2 + 42000 }, NOW2).retryInSec, 42)
  assert.equal(peerStatusInfo({ peerState: 'hibernating', nextDialAt: NOW2 + 42000 }, NOW2).retryInSec, 42)
  assert.equal(peerStatusInfo({ peerState: 'hibernating' }, NOW2).retryInSec, null)
  assert.equal(peerStatusInfo({ peerState: 'ok', online: true }, NOW2).labelKey, null)
  assert.equal(peerStatusInfo({ peerState: 'oversized-segment' }, NOW2).labelKey, 'sync.oversizedSegmentNotice')
  assert.equal(peerStatusInfo({ peerState: 'flush-stalled' }, NOW2).labelKey, 'sync.flushStalledNotice')
  // legacy main (no peerState): the regex fallback downgrades to the unpaired copy, never invents success
  assert.equal(peerStatusInfo({ lastError: 'peer-unauthorized: auth rejected' }, NOW2).labelKey, 'sync.unpairedByRemote')
  assert.equal(peerStatusInfo({ lastError: 'boom', lastErrorAt: NOW2 - 60 * 1000 }, NOW2).labelKey, 'sync.errorPrefix')
  assert.equal(peerStatusInfo({}, NOW2).dot, 'sync-dot--off')
})

test('peerDotClass: structured fault states stay red regardless of the fresh-error window', () => {
  for (const s of ['unpaired', 'oversized-segment', 'hibernating', 'flush-stalled']) {
    assert.equal(peerDotClass({ peerState: s, online: true }, NOW2), 'sync-dot--err')
  }
  assert.equal(peerDotClass({ lastError: 'x', lastErrorAt: NOW2 - 60 * 1000, online: false }, NOW2), 'sync-dot--err')
  assert.equal(peerDotClass({ lastError: 'x', lastErrorAt: NOW2 - 60 * 60000, online: true }, NOW2), 'sync-dot--ok', 'an aged error decays to the online color')
  assert.equal(peerDotClass({}, NOW2), 'sync-dot--off')
})

test('peerPendingKind/capFeed/securityVisible/peerFlushStalled/peerDisplayName read plainly', () => {
  assert.equal(peerPendingKind(3), 'behind')
  assert.equal(peerPendingKind(0), 'synced')
  assert.equal(peerPendingKind(null), null)
  assert.deepEqual(capFeed([1, 2, 3], 2), [1, 2])
  assert.deepEqual(capFeed('x', 2), [])
  assert.equal(securityVisible([], true), true)
  assert.equal(securityVisible([{}], false), true)
  assert.equal(securityVisible([], false), false)
  assert.equal(peerFlushStalled({ peerState: 'flush-stalled' }), true)
  assert.equal(peerFlushStalled({}), false)
  assert.equal(peerDisplayName({ alias: 'A', deviceName: 'B', name: 'C', deviceId: 'D' }), 'A')
  assert.equal(peerDisplayName({ deviceName: 'B' }), 'B')
  assert.equal(peerDisplayName({ deviceId: 'D' }), 'D')
  assert.equal(peerDisplayName(null), '')
})

test('parseConnectAddress splits host:port once, handles bracketed IPv6, refuses garbage', () => {
  assert.deepEqual(parseConnectAddress('demo-host:58471'), { host: 'demo-host', port: 58471 })
  assert.deepEqual(parseConnectAddress('demo-host'), { host: 'demo-host', port: null })
  assert.deepEqual(parseConnectAddress('[::1]:58471'), { host: '::1', port: 58471 })
  assert.equal(parseConnectAddress('[::1]:0'), null, 'port 0 is not dialable')
  assert.equal(parseConnectAddress('1.2.3.4:abc'), null, 'an invalid separator must not be dialed verbatim')
  assert.deepEqual(parseConnectAddress('::1'), { host: '::1', port: null }, 'a bare IPv6 literal passes through')
  assert.equal(parseConnectAddress('  '), null)
})

test('pairFailureKey maps reject/timeout/throttle/DNS reasons, else empty', () => {
  assert.equal(pairFailureKey({ reason: 'peer rejected pairing' }), 'sync.pairRejectedMsg')
  assert.equal(pairFailureKey({ message: 'operation timed out' }), 'sync.pairTimeoutMsg')
  assert.equal(pairFailureKey({ reason: 'throttled' }), 'sync.pairThrottledMsg')
  assert.equal(pairFailureKey({ reason: 'getaddrinfo ENOTFOUND x' }), 'sync.pairBadAddrMsg')
  assert.equal(pairFailureKey({ message: 'EAI_AGAIN' }), 'sync.pairBadAddrMsg')
  assert.equal(pairFailureKey({ reason: 'something else' }), '')
  assert.equal(pairFailureKey(null), '')
})

test('peerUnpairedByRemote recognizes the zombie-card markers only', () => {
  assert.equal(peerUnpairedByRemote('peer-unauthorized: auth rejected'), true)
  assert.equal(peerUnpairedByRemote('device unpaired us'), true)
  assert.equal(peerUnpairedByRemote('ECONNREFUSED'), false)
  assert.equal(peerUnpairedByRemote(undefined), false)
})

test('buildIncomingPairState derives the 60s pair-dialog window', () => {
  const s = buildIncomingPairState({ deviceName: 'Desk', deviceId: 'd1', host: '10.0.0.2', at: NOW2 }, NOW2 + 10000)
  assert.equal(s.expiresAt, NOW2 + 60000, 'the window rides the event stamp, not the read time')
  assert.equal(s.leftSec, 50)
  assert.equal(s.deviceName, 'Desk')
  const fallback = buildIncomingPairState({}, NOW2)
  assert.equal(fallback.leftSec, 60)
  assert.equal(fallback.deviceName, '')
})

test('mapSyncFeedEvent maps the sync feed kinds and toasts server errors', () => {
  const t = (k, params) => k + (params && params.n != null ? ':' + params.n : '') + (params && params.name ? ':' + params.name : '')
  // One call: `at` is stamped from the clock inside the call, so a second call could land a millisecond later.
  const pair = { ...mapSyncFeedEvent({ type: 'peer-online', deviceName: 'Desk' }, t).entry }
  assert.ok(Number.isFinite(pair.at) && Math.abs(pair.at - Date.now()) < 5000, 'entry carries a current timestamp')
  delete pair.at
  assert.deepEqual(pair, { kind: 'pair', peer: 'Desk', detail: 'sync.peerOnlineNotice:Desk' })
  const snapshot = mapSyncFeedEvent({ type: 'snapshot-sync', direction: 'push', rows: 7, peer: 'P' }, t)
  assert.equal(snapshot.entry.kind, 'snapshot')
  assert.match(snapshot.entry.detail, /push/)
  const serverErr = mapSyncFeedEvent({ type: 'server-error', code: 'E5', detail: 'boom' }, t)
  assert.equal(serverErr.toast.level, 'error')
  const quarantined = mapSyncFeedEvent({ type: 'flush-quarantined', ops: [1, 2] }, t)
  assert.equal(quarantined.toast.level, 'warning')
  assert.match(quarantined.entry.detail, /:2/)
  assert.equal(mapSyncFeedEvent({ type: 'sync-conflict', entity: 'todo' }, t).entry.kind, 'error')
  assert.equal(mapSyncFeedEvent({ type: 'peer-unpaired', deviceName: 'D' }, t).entry.kind, 'pair')
  assert.equal(mapSyncFeedEvent({ type: 'mystery' }, t), null)
})
