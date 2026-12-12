// Consolidated unit suite (components, 10 pure modules).
import { afterAll, beforeAll, describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { readFileSync as __u2_readFileSync } from "node:fs"
import { formatTaskHandoff as __u2_formatTaskHandoff } from "../../../renderer/js/utils/taskHandoff.mjs"
import { readFileSync as __u3_readFileSync } from "node:fs"
import { formatTaskHandoff as __u3_formatTaskHandoff } from "../../../renderer/js/utils/taskHandoff.mjs"
import { JSDOM as __u7_JSDOM } from "jsdom"
import { createRequire as __u7_createRequire } from "module"
import { lookupCity as __u8_lookupCity } from "../../../renderer/js/utils/cnCities.js"
import __u8_CN_CITIES from "../../../renderer/js/utils/cn-cities-data.js"
import { readFileSync as __u9_readFileSync } from "node:fs"

describe("sync-connect-address-ime", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SYNC_TAB = 'renderer/js/components/settings/SettingsSyncTab.vue'
  // 2026-10-10: the pure block moved verbatim to its own module (size ratchet) — markers intact.
  // 2026-12-04: the LAN pairing flows (connectPeer among them) moved to their own mixin module
  // (same size ratchet) — the wiring assertions below read both files together.
  const SYNC_TAB_PURE = 'renderer/js/components/settings/sync-tab-helpers.js'
  const SYNC_TAB_LAN_PAIR = 'renderer/js/components/settings/syncLanPairMethods.js'
  const SETTINGS_MODAL = 'renderer/js/components/SettingsModal.vue'
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const syncSrc = read(SYNC_TAB) + '\n' + read(SYNC_TAB_LAN_PAIR)
  const pureSrc = read(SYNC_TAB_PURE)

  function pureFns (names) {
    const m = pureSrc.match(/\/\/ \[component-fixes\] pure-start[^\n]*\n([\s\S]*?)\/\/ \[component-fixes\] pure-end/)
    assert.ok(m, `${SYNC_TAB_PURE}: pure block markers missing`)
    const fn = new Function(m[1] + `\nreturn { ${names.join(', ')} }`)
    return fn()
  }

  /* ---------- parseConnectAddress ---------- */

  test('parseConnectAddress: host:port splits into host + numeric port', () => {
    const { parseConnectAddress } = pureFns(['parseConnectAddress'])
    assert.deepEqual(parseConnectAddress('127.0.0.1:59801'), { host: '127.0.0.1', port: 59801 })
    assert.deepEqual(parseConnectAddress(' 192.168.1.64:58471 '), { host: '192.168.1.64', port: 58471 })
  })

  test('parseConnectAddress: bare host keeps port null (main applies DEFAULT_PORT)', () => {
    const { parseConnectAddress } = pureFns(['parseConnectAddress'])
    assert.deepEqual(parseConnectAddress('192.168.1.64'), { host: '192.168.1.64', port: null })
    assert.deepEqual(parseConnectAddress('  my-nas  '), { host: 'my-nas', port: null })
  })

  test('parseConnectAddress: empty input and out-of-range/garbage ports are rejected', () => {
    const { parseConnectAddress } = pureFns(['parseConnectAddress'])
    assert.equal(parseConnectAddress(''), null)
    assert.equal(parseConnectAddress('   '), null)
    assert.equal(parseConnectAddress(null), null)
    assert.equal(parseConnectAddress('127.0.0.1:0'), null)
    assert.equal(parseConnectAddress('127.0.0.1:99999'), null)
    assert.equal(parseConnectAddress('127.0.0.1:abc'), null)
  })

  test('parseConnectAddress: IPv6 literal (multiple colons) passes through untouched', () => {
    const { parseConnectAddress } = pureFns(['parseConnectAddress'])
    assert.deepEqual(parseConnectAddress('fe80::1'), { host: 'fe80::1', port: null })
  })

  /* ---------- connectPeer wiring + DNS-failure toast mapping ---------- */

  test('connectPeer dials the parsed host/port pair, not the raw field string', () => {
    assert.match(syncSrc, /const parsed = parseConnectAddress\(this\.connectHost\)/, 'connectPeer must parse the field')
    assert.match(syncSrc, /syncPairRequest\(parsed\.host, parsed\.port\)/, 'syncPairRequest must receive the parsed pair')
    assert.doesNotMatch(syncSrc, /syncPairRequest\(host\)/, 'the old verbatim-host call must be gone')
  })

  test('pairFailureKey maps DNS lookup failure to the dedicated bad-address message', () => {
    const { pairFailureKey } = pureFns(['pairFailureKey'])
    assert.equal(pairFailureKey({ message: 'getaddrinfo ENOTFOUND 127.0.0.1:59801' }), 'sync.pairBadAddrMsg')
    assert.equal(pairFailureKey({ reason: 'getaddrinfo EAI_AGAIN nas.local' }), 'sync.pairBadAddrMsg')
    // other reasons keep their existing mappings
    assert.equal(pairFailureKey({ reason: 'pair rejected by peer' }), 'sync.pairRejectedMsg')
    assert.equal(pairFailureKey({ reason: 'request timed out' }), 'sync.pairTimeoutMsg')
    assert.equal(pairFailureKey({ reason: 'throttled' }), 'sync.pairThrottledMsg')
    assert.equal(pairFailureKey({ reason: 'connection refused' }), '')
  })

  test('i18n: sync.pairBadAddrMsg exists in both locales', () => {
    for (const f of ['renderer/js/i18n/zh-CN.js', 'renderer/js/i18n/en-US.js']) {
      assert.match(read(f), /"pairBadAddrMsg"/, `${f} must define sync.pairBadAddrMsg`)
    }
  })

  /* ---------- D4-ime: composition guard on Enter-to-save fields ---------- */

  const IME_GUARD = /@keydown\.enter="e => \{ if \(e\.isComposing \|\| e\.keyCode === 229\) return;/

  test('SettingsSyncTab: device-name field saves on keydown Enter behind the composition guard', () => {
    assert.match(syncSrc, new RegExp(IME_GUARD.source + ' saveName\\(\\) \\}"'))
    assert.doesNotMatch(syncSrc, /@keyup\.enter="saveName"/, 'unguarded keyup must be gone')
  })

  test('SettingsSyncTab: peer-alias field saves on keydown Enter behind the composition guard', () => {
    assert.match(syncSrc, new RegExp(IME_GUARD.source + ' saveAlias\\(p\\) \\}"'))
    assert.doesNotMatch(syncSrc, /@keyup\.enter="saveAlias"/, 'unguarded keyup must be gone')
  })

  test('SettingsModal: username field saves on keydown Enter behind the composition guard', () => {
    const modalSrc = read(SETTINGS_MODAL)
    assert.match(modalSrc, new RegExp(IME_GUARD.source + ' saveName\\(\\) \\}"'))
    assert.doesNotMatch(modalSrc, /@keyup\.enter="saveName"/, 'unguarded keyup must be gone')
  })
})

describe("sync-peer-status-state", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SFC = 'renderer/js/components/settings/SettingsSyncTab.vue'
  const PURE = 'renderer/js/components/settings/sync-tab-helpers.js'
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  // display formatters moved to syncDisplayMethods.js (2026-12-04 size split); wiring pins span both
  const src = read(SFC) + '\n' + read('renderer/js/components/settings/syncDisplayMethods.js')
  const pureSrc = read(PURE)

  function pureFns (names) {
    const m = pureSrc.match(/\/\/ \[component-fixes\] pure-start[^\n]*\n([\s\S]*?)\/\/ \[component-fixes\] pure-end/)
    assert.ok(m, `${PURE}: pure block markers missing`)
    const fn = new Function(m[1] + `\nreturn { ${names.join(', ')} }`)
    return fn()
  }

  const NOW = 1700000000000

  test('peerStatusInfo: structured peerState drives the card, one branch per backend state', () => {
    const { peerStatusInfo } = pureFns(['peerStatusInfo'])
    assert.deepEqual(
      { dot: peerStatusInfo({ peerState: 'unpaired', online: true }, NOW).dot, labelKey: peerStatusInfo({ peerState: 'unpaired' }, NOW).labelKey },
      { dot: 'sync-dot--err', labelKey: 'sync.unpairedByRemote' })
    assert.equal(peerStatusInfo({ peerState: 'oversized-segment' }, NOW).labelKey, 'sync.oversizedSegmentNotice')
    assert.equal(peerStatusInfo({ peerState: 'oversized-segment' }, NOW).dot, 'sync-dot--err')
    assert.equal(peerStatusInfo({ peerState: 'flush-stalled' }, NOW).labelKey, 'sync.flushStalledNotice')
    assert.equal(peerStatusInfo({ peerState: 'hibernating' }, NOW).labelKey, 'sync.hibernatingNotice')
    assert.equal(peerStatusInfo({ peerState: 'hibernating' }, NOW).dot, 'sync-dot--err')
    // healthy peer: no status line at all (nothing to say)
    assert.equal(peerStatusInfo({ peerState: 'ok', online: true }, NOW).labelKey, null)
    assert.equal(peerStatusInfo({ peerState: 'ok', online: true }, NOW).dot, 'sync-dot--ok')
    assert.equal(peerStatusInfo({ peerState: 'ok', online: false }, NOW).dot, 'sync-dot--off')
  })

  test('peerStatusInfo: hibernating retryInSec derives from nextDialAt (main-owned epoch)', () => {
    const { peerStatusInfo } = pureFns(['peerStatusInfo'])
    const r = peerStatusInfo({ peerState: 'hibernating', nextDialAt: NOW + 42 * 1000 }, NOW)
    assert.equal(r.retryInSec, 42)
    // no backoff pending (dialable now / legacy main): null, never an invented countdown
    assert.equal(peerStatusInfo({ peerState: 'hibernating' }, NOW).retryInSec, null)
    // past-due nextDialAt does not render a stale countdown
    assert.equal(peerStatusInfo({ peerState: 'hibernating', nextDialAt: NOW - 1 }, NOW).retryInSec, null)
  })

  test('peerStatusInfo: error state renders errorPrefix with the real lastError window', () => {
    const { peerStatusInfo } = pureFns(['peerStatusInfo'])
    assert.equal(peerStatusInfo({ peerState: 'error', lastError: 'ECONNREFUSED', lastErrorAt: NOW - 10 * 1000 }, NOW).labelKey, 'sync.errorPrefix')
    assert.equal(peerStatusInfo({ peerState: 'error', lastError: 'ECONNREFUSED', lastErrorAt: NOW - 10 * 1000 }, NOW).dot, 'sync-dot--err')
    // structured 'error' with a STALE lastErrorAt: main has already decayed state; do not keep it red forever
    const stale = peerStatusInfo({ peerState: 'error', lastError: 'ECONNREFUSED', lastErrorAt: NOW - 6 * 60 * 1000, online: false }, NOW)
    assert.equal(stale.labelKey, null)
    assert.equal(stale.dot, 'sync-dot--off')
  })

  test('peerStatusInfo: legacy main (no peerState) keeps the old regex + fresh-error fallbacks only', () => {
    const { peerStatusInfo } = pureFns(['peerStatusInfo'])
    // regex-detected unpaired still maps to the dedicated copy (older main build)
    assert.equal(peerStatusInfo({ lastError: 'peer-unauthorized: auth rejected' }, NOW).labelKey, 'sync.unpairedByRemote')
    // fresh generic lastError keeps the old errorPrefix line
    assert.equal(peerStatusInfo({ lastError: 'boom', lastErrorAt: NOW - 60 * 1000 }, NOW).labelKey, 'sync.errorPrefix')
    // no error at all: no label, offline dot
    assert.deepEqual(peerStatusInfo({}, NOW), { dot: 'sync-dot--off', labelKey: null, retryInSec: null })
  })

  test('peerDotClass: structured terminal/failure states are red regardless of the 5-min window', () => {
    const { peerDotClass } = pureFns(['peerDotClass'])
    for (const s of ['unpaired', 'oversized-segment', 'hibernating', 'flush-stalled']) {
      assert.equal(peerDotClass({ peerState: s, online: true }, NOW), 'sync-dot--err', `peerState=${s}`)
    }
  })

  test('SFC wiring: card dot + status line + unpair gating go through the structured mapper', () => {
    assert.match(src, /:class="peerStatusInfo\(p\)\.dot"/, 'dot class must come from the structured mapper')
    assert.match(src, /peerStatusLabel\(p\)/, 'status line must render via peerStatusLabel')
    assert.match(src, /isUnpairedByRemote \(p\) \{ return this\.peerStatusInfo\(p\)\.labelKey === 'sync\.unpairedByRemote' \}/,
      'unpair-button gating must use the structured state, not lastError regex alone')
    assert.match(src, /hibernatingNotice/, 'hibernating countdown copy must be wired')
  })

  test('flush quarantine stays READ-ONLY: no resolve/retry/apply action in the quarantine section', () => {
    const drawer = read('renderer/js/components/settings/SyncAdvancedDrawer.vue')
    const start = drawer.indexOf('v-if="quarantineOpen"')
    const end = drawer.indexOf('<div class="sync-sub-block">', start)
    const q = start > -1 && end > start ? drawer.slice(start, end) : ''
    assert.ok(q.length > 0, 'quarantine section found in template')
    assert.doesNotMatch(q, /@click/, 'quarantine rows must not offer any action button (backend exposes no op)')
    assert.match(q, /quarantineHint/, 'quarantine hint must state the read-only nature')
  })

  test('i18n: new state keys exist in both locales (check-i18n parity safety net)', () => {
    const zh = read('renderer/js/i18n/zh-CN.js')
    const en = read('renderer/js/i18n/en-US.js')
    for (const k of ['oversizedSegmentNotice', 'hibernatingNotice']) {
      assert.ok(zh.includes(`"${k}"`), `zh-CN missing sync.${k}`)
      assert.ok(en.includes(`"${k}"`), `en-US missing sync.${k}`)
    }
  })
})

describe("task-copy-delete-polish", () => {
  const readFileSync = __u2_readFileSync
  const formatTaskHandoff = __u2_formatTaskHandoff
  const editorPath = fileURLToPath(new URL('../../../renderer/js/components/EditPanel.vue', import.meta.url))
  const cssPath = fileURLToPath(new URL('../../../renderer/js/components/edit-panel/editPanel.css', import.meta.url))
  const editor = readFileSync(editorPath, 'utf8')
  const css = readFileSync(cssPath, 'utf8')
  const found = editor.match(/ {4}async delTask \(\) \{[\s\S]*?\n {4}\},/)
  assert.ok(found, 'missing delete method')

  function withDelete (deleteFn) {
    return new Function('deleteWithUndo', 'return ({' + found[0] + '}).delTask')(deleteFn)
  }
  function context (task = { taskId: 'tid_test', taskContent: 'QA fixture' }) {
    return {
      task, inRecycle: false, isRepeat: false, closed: false, confirmCalls: 0,
      $t: k => k,
      $store: {},
      $confirm () { this.confirmCalls++; return Promise.resolve() },
      close () { this.closed = true },
      askRepeatDelete () { this.repeatConfirmed = true }
    }
  }

  test('copy time identifies snapshot moment without changing task timestamps', () => {
    const task = { taskId: 'tid_demo', taskContent: '测试', createTime: 123, updateTime: 456 }
    const before = structuredClone(task)
    const text = formatTaskHandoff(task, { copiedAt: Date.parse('2026-11-18T05:50:08.000Z') })
    assert.match(text, /复制时间: 2026-11-18 13:50:08 \(UTC\+08:00\)/)
    assert.equal(text.includes('任务ID: tid_demo'), true)
    assert.deepEqual(task, before)
  })

  test('copy and trash are equal-size native SVG buttons, trash has danger hover and keyboard focus', () => {
    const footer = editor.match(/<div class="ep-tools">([\s\S]*?)<\/div>/)?.[1] || ''
    assert.match(footer, /class="ep-tool ep-copy"/)
    assert.match(footer, /class="ep-tool ep-delete danger"/)
    assert.match(footer, /<app-icon name="trash" :size="16"\/>/)
    assert.match(footer, /<app-icon name="copy" :size="16"\/>/)
    assert.doesNotMatch(footer, /delete_black_48dp\.svg/)
    assert.match(css, /\.ep-tool\.ep-copy, \.ep-tool\.ep-delete/)
    assert.match(css, /\.ep-tool\.ep-delete:hover, \.ep-tool\.ep-delete:focus-visible/)
    assert.match(css, /color: var\(--danger\)/)
  })

  test('cancelling deletion never deletes or closes', async () => {
    let calls = 0
    const c = context()
    c.$confirm = () => { c.confirmCalls++; return Promise.reject(new Error('cancel')) }
    await withDelete(async () => { calls++; return true }).call(c)
    assert.equal(c.confirmCalls, 1)
    assert.equal(calls, 0)
    assert.equal(c.closed, false)
  })

  test('confirmed delete uses existing soft-delete with undo and closes only on success', async () => {
    const c = context()
    let calls = 0
    await withDelete(async (_vm, store, task) => { calls++; assert.equal(task.taskId, 'tid_test'); return true }).call(c)
    assert.equal(c.confirmCalls, 1)
    assert.equal(calls, 1)
    assert.equal(c.closed, true)
  })

  test('dialog switch cannot delete newly selected task', async () => {
    const c = context()
    c.$confirm = () => { c.task = { taskId: 'tid_new' }; return Promise.resolve() }
    let calls = 0
    await withDelete(async () => { calls++; return true }).call(c)
    assert.equal(calls, 0)
    assert.equal(c.closed, false)
  })

  test('repeating tasks use existing scoped confirmation, not direct deletion', async () => {
    const c = context({ taskId: 'tid_repeat' })
    c.isRepeat = true
    let calls = 0
    await withDelete(async () => { calls++; return true }).call(c)
    assert.equal(c.repeatConfirmed, true)
    assert.equal(c.confirmCalls, 0)
    assert.equal(calls, 0)
  })
})

describe("task-handoff-copy", () => {
  const readFileSync = __u3_readFileSync
  const formatTaskHandoff = __u3_formatTaskHandoff
  const sample = {
    taskId: 'tid_840001AbC_123', taskContent: '标题 #开发', taskDescribe: '第一行\n第二行',
    complete: false, categoryId: 5, priority: 3, important: 1, urgent: 1,
    todoTime: 1795000000000, deadlineTs: 1795100000000,
    reminderTime: 1795001000000, reminderOffsets: [10, 30], reminderExtra: [1795102000000],
    repeatId: 'repeat-one', predecessors: '["task-pred"]',
    difficulty: 2, image: JSON.stringify([{name: '截图.png', url: 'local://screenshot%20one.png', size: 1234}]),
    files: JSON.stringify([{name: '需求.pdf',url:'local://spec.pdf',size: 554}]),
    subtasks: JSON.stringify([{text:'第一步',checked:true},{text:'第二步',checked:false}])
  }
  test('full task copy contains ID, original description, dates, subtasks and attachment references', () => {
    const text = formatTaskHandoff(sample, { categoryName: 'PickDone', estimate: 3 })
    for (const phrase of [
      'tid_840001AbC_123', '标题 #开发', '第一行\n第二行', 'PickDone', '#开发',
      '优先级: 3', '提前提醒(分钟): 10, 30', 'repeat-one', 'task-pred',
      '- [x] 1. 第一步', '- [ ] 2. 第二步', '截图.png', 'local://screenshot%20one.png',
      '需求.pdf', 'local://spec.pdf', '预计番茄: 3'
    ]) assert.ok(text.includes(phrase), phrase)
  })
  test('copy includes fresh unsaved panel fields and never leaks absolute file paths', () => {
    const text = formatTaskHandoff(sample, {
      draft: { title: '刚输入的标题', desc: '刚输入的内容', dateTs: 0 },
      images: [{name:'本地截图',url:'file:///C:/Users/private/data.png'}],
      files: [{name:'报告',url:'https://other.example/?token=secret'}],
      subtasks: [{text:'新增子项',checked:false}]
    })
    assert.ok(text.includes('刚输入的标题'))
    assert.ok(text.includes('刚输入的内容'))
    assert.ok(text.includes('新增子项'))
    assert.ok(text.includes('计划时间: 未设置'))
    assert.ok(!text.includes('file:///C:/'))
    assert.ok(!text.includes('token=secret'))
    assert.ok(!text.includes('userId:'))
    assert.ok(!text.includes('syncAuthor'))
  })
  test('invalid missing ID cannot produce falsely traceable copied task', () => {
    assert.throws(() => formatTaskHandoff({ taskContent: 'no ID' }), /Task ID/)
  })
  test('UI adds just the copy icon to existing footer and still has delete control', () => {
    const file = fileURLToPath(new URL('../../../renderer/js/components/EditPanel.vue', import.meta.url))
    const src = readFileSync(file, 'utf8')
    const footer = src.match(/<div class="ep-tools">([\s\S]*?)<\/div>/)?.[1] || ''
    assert.ok(footer.includes('class="ep-tool ep-copy"'))
    assert.ok(footer.includes('name="copy"'))
    assert.ok(footer.includes('copyTaskFull'))
    assert.ok(footer.includes('class="ep-tool ep-delete danger"'))
    assert.ok(!footer.includes('复制给AI'))
  })

  test('copy retains task fields but never adds focus-history or work-continuity sections', () => {
    const text = formatTaskHandoff(sample, {
      categoryName: 'PickDone', categoryColor: '#5f9ea0',
      estimate: 4, actual: 2, repeatCount: 3,
      repeatRule: {type: 'weekly', interval: 1, days: [1, 3]},
      focusRecords: [{tomatoId: 'focus-abc', focusDuration: 25, succeed: true}],
      work: { episodes: [{episodeId: 'ep-1', summary: 'internal work history'}] }
    })
    for (const value of [
      '分类颜色: #5f9ea0', '已完成番茄: 2', '重复组任务数: 3',
      'weekly', '创建时间:', '最近修改:', '完成时间:'
    ]) assert.ok(text.includes(value), value)
    for (const excluded of ['## 任务专注记录', '## 已启用的工作连续性内容', 'focus-abc', 'ep-1', 'internal work history']) {
      assert.ok(!text.includes(excluded), excluded)
    }
  })

  test('handoff faithfully copies data without adding executor instructions or attachment disclaimers', () => {
    const original = '成品见 内容运营/2026-10-25/01；公众号+知乎；用户执行'
    const noAttachments = formatTaskHandoff({taskId:'tid_test', taskContent:'发布内容', taskDescribe:original})
    assert.ok(noAttachments.includes('任务ID: tid_test'))
    assert.ok(noAttachments.includes('复制时间:'))
    assert.ok(noAttachments.includes(original))
    const withAttachments = formatTaskHandoff({taskId:'tid_img', taskContent:'有附件', image:[{name:'图.png',url:'local://demo.png'}]})
    assert.ok(withAttachments.includes('图.png'))
    assert.ok(withAttachments.includes('local://demo.png'))
    for (const text of [noAttachments, withAttachments]) {
      assert.ok(!text.includes('## 给执行者'))
      assert.ok(!text.includes('pickdone get '))
      assert.ok(!text.includes('按任务描述执行'))
      assert.ok(!text.includes('图片和附件只记录受控引用'))
      assert.ok(!text.includes('附件仅含引用，文件本体需从原设备获取'))
      assert.ok(text.includes('## 文件附件'))
      assert.ok(!text.includes('## 任务专注记录'))
      assert.ok(!text.includes('## 已启用的工作连续性内容'))
      assert.ok(!text.includes('## 给执行者'))
      assert.ok(!text.includes('未启用'))
    }
  })
})

describe("todogroups-fold-behavior", () => {
  const require = createRequire(import.meta.url)

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SFC = path.join(ROOT, 'renderer/js/components/TodoGroups.vue')

  let cleanupGlobals = () => {}
  let dayjs
  let dayShift

  /** Minimal SFC loader: pull the <script lang="ts"> block, strip imports / TS casts,
   *  turn `export default` into a return value, inject dependency doubles. */
  function loadTodoGroupsComponent () {
    const src = fs.readFileSync(SFC, 'utf8')
    const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, 'TodoGroups.vue: <script> block not found')
    const code = m[1]
      .replace(/^\s*import\s+TodoItem\s+from\s+'\.\/TodoItem\.vue'\s*$/m, '')
      .replace(/^\s*import\s*\{\s*dayjs,\s*rangeDays\s*\}\s+from\s+'[^']+'\s*$/m, '')
      .replace(/^\s*import\s*\{\s*dayShift\s*\}\s+from\s+'[^']+'\s*$/m, '')
      .replace(/^\s*import\s*\{\s*roleButtonActivate\s*\}\s+from\s+'[^']+'.*$/m, '')
      .replace(/\bas\s+any\b/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    const factory = new Function('TodoItem', 'dayjs', 'dayShift', 'rangeDays', 'roleButtonActivate', code)
    // TodoItem stub: the fold logic under test never touches row rendering.
    // dayShift is injected as the REAL calendar-day primitive (same module the SFC imports).
    // rangeDays double: verbatim single-source semantics (utils/core.js) with the caller's 30d
    // fallback; core.js itself cannot be imported here (renderer UMD global bundle dependency).
    // roleButtonActivate double: verbatim ARIA button-pattern handler (utils/roleButtonKey.js).
    return factory(
      { name: 'TodoItem', props: ['todo'], template: '<div class="todo-item-stub"></div>' },
      dayjs,
      dayShift,
      v => { const t = String(v || ''); if (t === 'today') return 1; if (t === 'yesterday') return 2; return parseInt(t.replace(/[^0-9]/g, ''), 10) || 30 },
      handler => function onKey (e) { if (e.key !== 'Enter' && e.key !== ' ') return; e.preventDefault(); handler.call(this, e) }
    )
  }

  beforeAll(async () => {
    // Fresh jsdom as the renderer-ish environment (jsdom is already a devDependency)
    const { JSDOM } = require('jsdom')
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost/' })
    const w = dom.window
    const g = globalThis
    const setGlobal = (k, v) => {
      try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
    }
    for (const [k, v] of Object.entries({
      window: w, document: w.document, navigator: w.navigator,
      HTMLElement: w.HTMLElement, SVGElement: w.SVGElement, Element: w.Element, Node: w.Node,
      localStorage: w.localStorage,
      requestAnimationFrame: cb => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: id => clearTimeout(id)
    })) setGlobal(k, v)
    cleanupGlobals = () => {
      for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
      }
      dom.window.close()
    }

    // dayjs via plain CJS require — the same library the UMD bundle wraps, without the
    // vm-context load whose timing flaked under parallel test load (2026-09-13)
    dayjs = require('dayjs')
    assert.equal(typeof dayjs, 'function', 'dayjs failed to load')
    // dayShift double built on the same real dayjs instance. todayBounds.js itself cannot be
    // imported here (its utils/core.js expects the renderer UMD global bundle), but this is the
    // verbatim single-source implementation (todayBounds.dayShift = +dayjs(ts).add(n, 'day')).
    dayShift = (ts, n) => +dayjs(ts).add(n, 'day')
  })


  afterAll(() => { cleanupGlobals() })

  function makeStore (Vue, Vuex, initialFolded = []) {
    const store = Vuex.createStore({
      state: { settings: { foldedTodoList: [...initialFolded] } },
      mutations: {
        'settings/updateSettings' (state, patch) { Object.assign(state.settings, patch) }
      }
    })
    return store
  }

  /** Mount TodoGroups with a group fixture and a real Vuex store; returns { vm, store } */
  function mountTodoGroups (groups, initialFolded = []) {
    const Vue = require('vue')
    const Vuex = require('vuex')
    const Comp = loadTodoGroupsComponent()
    const store = makeStore(Vue, Vuex, initialFolded)
    const app = Vue.createApp(Comp)
    app.use(store)
    app.config.globalProperties.$t = (key, params) => key // i18n not needed for behavior
    const host = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(host)
    const vm = app.mount(host)
    return { vm, store, app, host }
  }

  const DAY = 86400000
  const today0 = () => +dayjs().startOf('day')
  const group = (key, extra = {}) => ({ key, label: key, todos: [{ taskId: 't-' + key, text: 'x', done: false }], ...extra })

  /* ---------- Scenario 1: the incident itself — yesterday's expired group can collapse ---------- */

  test('expired group from yesterday: toggle persists the fold key, second toggle re-expands', () => {
    const yKey = `expired-${today0() - DAY}`
    const { vm, store } = mountTodoGroups([group(yKey)])

    // user clicks the collapsed-target group header
    assert.equal(vm.isOpen(yKey), true, 'group starts expanded')
    vm.toggle(yKey)

    // THE bug: the key must SURVIVE the prune that runs inside toggle
    const afterFold = store.state.settings.foldedTodoList
    assert.ok(afterFold.includes(yKey), `fold key must survive in settings.foldedTodoList, got ${JSON.stringify(afterFold)}`)
    assert.equal(vm.isOpen(yKey), false, 'group must read back as collapsed after toggle')

    // and clicking again re-expands (round trip)
    vm.toggle(yKey)
    assert.equal(store.state.settings.foldedTodoList.includes(yKey), false, 'fold key removed after second toggle')
    assert.equal(vm.isOpen(yKey), true, 'group re-expanded')
  })

  /* ---------- Scenario 2: normal (today) group round trip ---------- */

  test('today group: collapse/expand round trip via store state', () => {
    const key = 'today'
    const { vm, store } = mountTodoGroups([group(key)])

    vm.toggle(key)
    assert.ok(store.state.settings.foldedTodoList.includes(key), 'today key persisted when folded')
    assert.equal(vm.isOpen(key), false)

    vm.toggle(key)
    assert.equal(store.state.settings.foldedTodoList.includes(key), false, 'today key removed when expanded')
    assert.equal(vm.isOpen(key), true)
  })

  /* ---------- Scenario 3: anti-accumulation follows the ACTIVE expired window (D17-DOM4) ---------- */
  /* The prune cutoff derives from settings.expiredUncompletedTodoRange (default 30d), NOT a fixed
   * 7-day grace: under the default range an 8-day-old key is still renderable by the today view
   * and MUST survive (the old 7-day grace killed its collapse toggle). */

  test('prune does not eat in-window keys: an 8-day-old expired key survives under the default 30d range', () => {
    const oldKey = `expired-${today0() - 8 * DAY}`
    const key = 'today'
    const { vm, store } = mountTodoGroups([group(key)], [oldKey])

    assert.ok(store.state.settings.foldedTodoList.includes(oldKey), 'precondition: in-window key seeded')
    vm.toggle(key)

    const after = store.state.settings.foldedTodoList
    assert.ok(after.includes(key), 'new fold key written')
    assert.ok(after.includes(oldKey), '8-day-old key survives: the 30d view can still render its group (old 7-day grace broke this toggle)')
  })

  test('prune still runs: beyond the active window the key is dropped on the next toggle', () => {
    const ancientKey = `expired-${today0() - 31 * DAY}`
    const key = 'today'
    const { vm, store } = mountTodoGroups([group(key)], [ancientKey])

    assert.ok(store.state.settings.foldedTodoList.includes(ancientKey), 'precondition: stale key seeded')
    vm.toggle(key)

    const after = store.state.settings.foldedTodoList
    assert.ok(after.includes(key), 'new fold key written')
    assert.equal(after.includes(ancientKey), false, 'key older than the active expiredUncompletedTodoRange window is pruned (settings do not grow unbounded)')
  })

  test('prune cutoff follows a narrowed range: expiredUncompletedTodoRange=7d prunes an 8-day-old key', () => {
    const oldKey = `expired-${today0() - 8 * DAY}`
    const key = 'today'
    const { vm, store } = mountTodoGroups([group(key)], [oldKey])
    store.state.settings.expiredUncompletedTodoRange = '7d'

    vm.toggle(key)

    const after = store.state.settings.foldedTodoList
    assert.ok(after.includes(key), 'new fold key written')
    assert.equal(after.includes(oldKey), false, '8-day-old key pruned when the active window is only 7 days')
  })
})

describe("tomatobar-pips-tour-first-completion", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/TomatoBar.vue'), 'utf8')

  // Load the component options (dynamic import of onboardingTours swapped for an injectable stub)
  function loadComponent (tours) {
    const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, 'TomatoBar.vue: <script> block not found')
    const code = m[1]
      .replace(/^\s*import[\s\S]*?from\s+'[^']+'\s*(\/\/[^\n]*)?$/mg, '')
      .replace(/import\('\.\.\/utils\/onboardingTours\.js'\)/, 'Promise.resolve(tours)')
      .replace(/\bas\s+any\b/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    return new Function('tours', 'roleButtonActivate', code)(tours, fn => fn)
  }

  // The injected tours stub runs synchronously; one event-loop turn settles the dynamic-import promise.
  const tick = () => new Promise(r => setImmediate(r))

  function makeInstance (tours, seededDone) {
    const comp = loadComponent(tours)
    const inst = {
      todayDone: seededDone,
      _pipsTourDone: false,
      ...comp.methods
    }
    // Mirror mounted()'s seed line — the fix under test
    assert.ok(comp.mounted.toString().includes('this._prevTodayDone = this.todayDone'),
      'mounted must seed _prevTodayDone with the current count')
    inst._prevTodayDone = inst.todayDone
    return inst
  }

  test('a genuine 0→1 first-completion jump pops the pips tour', async () => {
    const run = []
    const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
    const inst = makeInstance(tours, 0)
    inst.todayDone = 1 // the watch fires on the real transition
    inst.maybePipsTour()
    await tick(); await tick(); await tick()
    assert.deepEqual(run, ['pips'], 'first-ever completion in-session must trigger the tour')
    assert.equal(inst._pipsTourDone, true)
  })

  test('users starting the session with existing completions get no popup (guard kept)', async () => {
    const run = []
    const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
    const inst = makeInstance(tours, 3)
    inst.todayDone = 4
    inst.maybePipsTour()
    await tick(); await tick(); await tick()
    assert.deepEqual(run, [], 'a 3→4 jump (no 0→1 transition) must not pop the tour')
  })

  test('an already-seen pips tour never pops again', async () => {
    const run = []
    const tours = { tourSeenState: () => ({ pips: true }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
    const inst = makeInstance(tours, 0)
    inst.todayDone = 1
    inst.maybePipsTour()
    await tick(); await tick(); await tick()
    assert.deepEqual(run, [])
    assert.equal(inst._pipsTourDone, true)
  })

  test('triage: a bulk ledger replace (recordsReplace) within 2.5s is fill — no tour, prev re-baselined', async () => {
    const run = []
    const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
    const inst = makeInstance(tours, 0)
    inst.s = { lastLedgerReplaceAt: Date.now() - 100 } // a recordsReplace just landed (seeded rows echo)
    inst.todayDone = 7 // 0→7 over the bulk replace — not a teaching moment
    inst.maybePipsTour()
    await tick(); await tick(); await tick()
    assert.deepEqual(run, [], 'a bulk-fill jump right after a ledger replace must not pop the tour')
    assert.equal(inst._prevTodayDone, 7, 'prev must carry the post-fill count')
    // later, well past the 2.5s replace window: an undo→complete loop (0→1 in-session) still teaches —
    // the watcher would fire on the 0 step (prev re-captured as 0), then the 1 step teaches
    inst.s.lastLedgerReplaceAt = Date.now() - 3000
    inst.todayDone = 0
    inst.maybePipsTour() // the 0 step: maybePipsTour re-baselines prev (early return, no tour)
    inst.todayDone = 1
    inst.maybePipsTour()
    await tick()
    assert.deepEqual(run, ['pips'], 'a genuine in-session 0→1 after the fill window still teaches')
  })
})

describe("tomatobar-status-text-phase-aware", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SFC = path.join(ROOT, 'renderer/js/components/TomatoBar.vue')

  const src = fs.readFileSync(SFC, 'utf8')

  function loadComputed () {
    const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, 'TomatoBar.vue: <script> block not found')
    const code = m[1]
      .replace(/^\s*import[\s\S]*?from\s+'[^']+'\s*(\/\/[^\n]*)?$/mg, '') // imports may carry trailing comments
      .replace(/\bas\s+any\b/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    const factory = new Function('roleButtonActivate', code) // roleButtonActivate runs at definition time (onRecordsKey)
    const component = factory(fn => fn)
    assert.ok(component.computed && typeof component.computed.statusText === 'function',
      'TomatoBar.vue: statusText computed missing')
    return component.computed.statusText
  }

  test('no-attach status branch binds the phase-aware statusText computed (not a hardcoded state word)', () => {
    const template = src.match(/<template>[\s\S]*<\/template>/)[0]
    // The status region's no-attach branch must not hardcode readyStatus anymore.
    const statusBlock = template.match(/<div class="tomato-timer__status"[\s\S]*?<\/div>\s*<\/div>/)
    assert.ok(statusBlock, 'TomatoBar.vue: status region not found in template')
    assert.ok(!/readyStatus/.test(statusBlock[0].replace(/statusText[\s\S]*?\}\}/, '')) || !/\$t\('statsE\.TomatoBar\.readyStatus'\)/.test(statusBlock[0]),
      'status region still hardcodes statsE.TomatoBar.readyStatus — free focus/rest shows 待开始 while running again')
    assert.ok(/\{\{\s*statusText\s*\}\}/.test(statusBlock[0]), 'status region must bind {{ statusText }}')
  })

  test('statusText returns 专注中 while focusing, 休息中 while resting, 待开始 when idle', () => {
    const statusText = loadComputed()
    const t = k => k // pass-through key probe
    assert.equal(statusText.call({ isRest: false, isWork: true, attachName: '', $t: t }), 'statsE.TomatoBar.focusingStatus')
    assert.equal(statusText.call({ isRest: true, isWork: false, attachName: '', $t: t }), 'statsE.TomatoBar.restingStatus')
    assert.equal(statusText.call({ isRest: false, isWork: false, attachName: '', $t: t }), 'statsH.TomatoBar.notStarted')
    // attached tasks keep the readyPrefix wording when idle
    assert.equal(statusText.call({ isRest: false, isWork: false, attachName: '写周报', $t: t }), 'statsE.TomatoBar.readyPrefix写周报')
  })
})

describe("unit-a11y-dialog", () => {
  const JSDOM = __u7_JSDOM
  const createRequire = __u7_createRequire
  function makeEnv () {

    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost/' })

    const w = dom.window

    // Node 22's navigator is read-only; rewrite via defineProperty (so things run even without the mixin when Vue reads navigator.userAgent internally)

    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'KeyboardEvent', 'MouseEvent', 'Event', 'CustomEvent']) {

      try { Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true }) } catch {}

    }

    return w

  }
  function bindMixin (root, extra = {}) {

    const mixin = require_('../../../renderer/js/utils/dialogA11y.js').default

    // Injected into the mock this: mixin.methods provides getFocusables/onKeydown, called by the lifecycle hooks

    const ctx = Object.assign({

      $el: root,

      $nextTick (fn) { Promise.resolve().then(fn) }

    }, mixin.methods, extra)

    mixin.mounted.call(ctx)

    return { ctx, mixin }

  }
  const require_ = createRequire(import.meta.url)
  function buildDialogRoot () {

    const root = document.createElement('div')

    root.className = 'modal'

    root.setAttribute('tabindex', '-1')

    const i1 = document.createElement('input'); i1.className = 'i1'

    const b1 = document.createElement('button'); b1.className = 'b1'; b1.textContent = '确认'

    const b2 = document.createElement('button'); b2.className = 'b2'; b2.textContent = '禁用'; b2.disabled = true

    const i2 = document.createElement('input'); i2.className = 'i2'

    root.append(i1, b1, b2, i2)

    document.getElementById('host').append(root)

    return { root, i1, b1, b2, i2 }

  }
  test('mounted focuses the first focusable element in the dialog (skipping disabled)', async () => {

    makeEnv()

    const { root, i1, b2 } = buildDialogRoot()

  // eslint-disable-next-line no-unused-vars

    // eslint-disable-next-line no-unused-vars
    const { ctx } = bindMixin(root)

    await new Promise(r => setTimeout(r, 5))

    assert.equal(document.activeElement, i1, 'should focus i1 (skipping the disabled b2)')

    assert.notEqual(document.activeElement, b2)

  })
  test('Tab wraps from the end to the first item', async () => {

    makeEnv()

  // eslint-disable-next-line no-unused-vars

    // eslint-disable-next-line no-unused-vars
    const { root, i1, b1, i2 } = buildDialogRoot()

  // eslint-disable-next-line no-unused-vars

    // eslint-disable-next-line no-unused-vars
    const { ctx } = bindMixin(root)

    await new Promise(r => setTimeout(r, 5))

    // Put the focus on the last item i2

    i2.focus()

    assert.equal(document.activeElement, i2)

    // Simulate Tab (does not preventDefault by default; the default action must not steal it)

    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })

    root.dispatchEvent(ev)

    // The mixin should intercept in the capture phase and return focus to the first item

    assert.equal(document.activeElement, i1, 'Tab at the end should wrap to i1')

  })
  test('Shift+Tab wraps from the first item to the last', async () => {

    makeEnv()

    const { root, i1, i2 } = buildDialogRoot()

  // eslint-disable-next-line no-unused-vars

    // eslint-disable-next-line no-unused-vars
    const { ctx } = bindMixin(root)

    await new Promise(r => setTimeout(r, 5))

    i1.focus()

    const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })

    root.dispatchEvent(ev)

    assert.equal(document.activeElement, i2, 'Shift+Tab at the first item should wrap to the last')

  })
  test('Tab received by an element outside the dialog is forced back to the first dialog item', async () => {

    makeEnv()

    const { root, i1 } = buildDialogRoot()

    const { ctx } = bindMixin(root)

    await new Promise(r => setTimeout(r, 5))

    // Outside button

    const outside = document.createElement('button')

    outside.className = 'outside'

    document.body.appendChild(outside)

    outside.focus()

    assert.equal(document.activeElement, outside, 'the outside button is focused first')

    // Simulate Tab at the document top level via dispatchEvent; the mixin listener is attached to root's capture phase,

    // the real test must bypass this: call ctx.onKeydown directly with the outside element

    const fakeEv = { key: 'Tab', shiftKey: false, target: outside, preventDefault: () => {}, stopPropagation: () => {} }

    ctx.onKeydown(fakeEv)

    assert.equal(document.activeElement, i1, 'outside focus should be forced back to the dialog first item')

    outside.remove()

  })
  test('Escape triggers close (and the dialog component close method is called)', async () => {

    makeEnv()

    const { root, i1 } = buildDialogRoot()

    let closed = false

    const mixin = require_('../../../renderer/js/utils/dialogA11y.js').default

    const ctx = Object.assign({ $el: root, $nextTick (fn) { Promise.resolve().then(fn) }, close () { closed = true } }, mixin.methods)

    mixin.mounted.call(ctx)

    await new Promise(r => setTimeout(r, 5))

    i1.focus()

    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })

    root.dispatchEvent(ev)

    assert.equal(closed, true, 'Escape should trigger close()')

  })
  test('Escape inside input/textarea does not close (lets the native clear-selection behavior run)', async () => {

    makeEnv()

    const { root, i1 } = buildDialogRoot()

    let closed = false

    const mixin = require_('../../../renderer/js/utils/dialogA11y.js').default

    const ctx = Object.assign({ $el: root, $nextTick (fn) { Promise.resolve().then(fn) }, close () { closed = true } }, mixin.methods)

    mixin.mounted.call(ctx)

    await new Promise(r => setTimeout(r, 5))

    i1.focus()

    // Simulate target=input (the mixin decides via e.target.tagName)

    const ev = { key: 'Escape', target: i1, preventDefault: () => {}, stopPropagation: () => {} }

    ctx.onKeydown ? ctx.onKeydown(ev) : root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))

    // Note: dispatching on root directly hits the root listener with target still root; to test inside input, call ctx.onKeydown directly

    const ev2 = { key: 'Escape', target: i1, preventDefault: () => {}, stopPropagation: () => {} }

    // Rebuild ctx (onKeydown was not captured above) - run mounted once more

    closed = false

    const ctx2 = Object.assign({ $el: root, $nextTick (fn) { Promise.resolve().then(fn) }, close () { closed = true } }, mixin.methods)

    mixin.mounted.call(ctx2)

    ctx2.onKeydown(ev2)

    assert.equal(closed, false, 'Escape inside input should not trigger close')

  })
  test('beforeUnmount restores the focus recorded at mounted', async () => {

    makeEnv()

    // Pre-place a button outside the dialog and focus it

    const original = document.createElement('button')

    original.className = 'original'

    document.body.appendChild(original)

    original.focus()

    assert.equal(document.activeElement, original)

  // eslint-disable-next-line no-unused-vars

    // eslint-disable-next-line no-unused-vars
    const { root, i1 } = buildDialogRoot()

    const mixin = require_('../../../renderer/js/utils/dialogA11y.js').default

    const ctx = Object.assign({ $el: root, $nextTick (fn) { Promise.resolve().then(fn) } }, mixin.methods)

    mixin.mounted.call(ctx)

    await new Promise(r => setTimeout(r, 5))

    // Unmount

    mixin.beforeUnmount.call(ctx)

    assert.equal(document.activeElement, original, 'should restore the original focus')

    original.remove()

  })
  test('global Space handler: role=button triggers click, role=checkbox triggers click, native inputs are not hijacked', async () => {

    makeEnv()

    // Directly copy the global Space handler from main.js (no Vue mounted; only the policy correctness is verified)

    const handler = (e) => {

      if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey) return

      if (e.repeat) return

      const t = e.target

      if (!t || !t.getAttribute) return

      const tag = t.tagName

      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || t.isContentEditable) return

      const role = t.getAttribute('role')

      if (role === 'button' || role === 'checkbox' || role === 'switch' || role === 'menuitem' || role === 'option' || role === 'tab') {

        if (t.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return }

        e.preventDefault()

        t.click()

      }

    }

    document.addEventListener('keydown', handler, true)



    // role=button triggers click

    const rbtn = document.createElement('div')

    rbtn.setAttribute('role', 'button')

    rbtn.setAttribute('tabindex', '0')

    let clicked = 0

    rbtn.addEventListener('click', () => clicked++)

    document.body.appendChild(rbtn)

    rbtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))

    assert.equal(clicked, 1, 'role=button should trigger click on Space')



    // role=checkbox triggers click

    const rcb = document.createElement('div')

    rcb.setAttribute('role', 'checkbox')

    rcb.setAttribute('tabindex', '0')

    let cClicked = 0

    rcb.addEventListener('click', () => cClicked++)

    document.body.appendChild(rcb)

    rcb.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))

    assert.equal(cClicked, 1, 'role=checkbox should trigger click on Space')



    // native input not hijacked (must not be intercepted)

    const ni = document.createElement('input')

    document.body.appendChild(ni)

    let nativeClicked = 0

    ni.addEventListener('click', () => nativeClicked++)

    ni.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))

    assert.equal(nativeClicked, 0, 'the native input must not be hijacked')



    // aria-disabled counts as disabled

    const rdis = document.createElement('div')

    rdis.setAttribute('role', 'button')

    rdis.setAttribute('aria-disabled', 'true')

    let disClicked = 0

    rdis.addEventListener('click', () => disClicked++)

    document.body.appendChild(rdis)

    rdis.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))

    assert.equal(disClicked, 0, 'aria-disabled should not trigger click')



    // Not hijacked when Ctrl/Alt/Meta modifiers are held

    rbtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true, cancelable: true }))

    assert.equal(clicked, 1, 'Ctrl+Space must not be hijacked')



    // repeat events not hijacked (long-press triggers only once)

    rbtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true }))

    assert.equal(clicked, 1, 'repeat events must not re-trigger click')



    rbtn.remove(); rcb.remove(); ni.remove(); rdis.remove()

    document.removeEventListener('keydown', handler, true)

  })
})

describe("unit-cncities", () => {
  const lookupCity = __u8_lookupCity
  const CN_CITIES = __u8_CN_CITIES
  test('data table integrity: at least 500 cities with entries as [lat, lon] in a sane range', () => {
    const keys = Object.keys(CN_CITIES)
    assert.ok(keys.length >= 500, `city count ${keys.length} < 500`)
    for (const k of keys) {
      const [lat, lon] = CN_CITIES[k]
      assert.ok(lat > 15 && lat < 55 && lon > 70 && lon < 140, `${k} coordinates out of range: ${lat},${lon}`)
    }
  })

  test('"运城市" must resolve locally (regression anchor for Open-Meteo geocoding lacking this Chinese entry)', () => {
    const r = lookupCity('运城市')
    assert.ok(r)
    assert.equal(r.name, '运城')
    assert.ok(Math.abs(r.lat - 35.02) < 0.5 && Math.abs(r.lon - 111) < 0.5)
  })

  test('all common spellings hit: municipalities/province prefixes/short names/suffix variants', () => {
    for (const q of ['北京', '北京市', '上海市', '山西省运城市', '吐鲁番', '满洲里', '台北', '香港', '呼和浩特']) {
      assert.ok(lookupCity(q), `${q} should resolve`)
    }
  })

  test('unlisted place names return null (left to the online fallback); garbage input does not throw', () => {
    assert.equal(lookupCity('不存在的城xyz'), null)
    assert.equal(lookupCity(''), null)
    assert.equal(lookupCity(null), null)
  })
})

describe("work-episode-settings-switch", () => {
  const readFileSync = __u9_readFileSync
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
  const read = (p) => readFileSync(ROOT + p, 'utf8')

  test('SettingsModal: a single labelled work-episode switch writes through settings/update', () => {
    const tpl = read('renderer/js/components/SettingsModal.vue')
    const row = tpl.indexOf('st.workEpisode === true')
    assert.ok(row > -1, 'a switch bound to the plain boolean workEpisode exists')
    assert.match(tpl, /<el-switch :model-value="st\.workEpisode === true" @change="v=>set\(\{workEpisode:v\}\)"\/>/,
      'the switch follows the neighbouring rows markup pattern and writes through settings/update')
    assert.ok(tpl.includes('statsE.SettingsModal.sWork'), 'labelled via i18n')
    assert.ok(tpl.includes('statsE.SettingsModal.sWorkTip'), 'carries an i18n tip')
    // Projects graduated OUT of the dev block (always-visible row above it) — the row must not
    // collide with that contract: only ONE workEpisode switch in the whole modal.
    assert.equal(tpl.split('st.workEpisode === true').length - 1, 1, 'exactly one workEpisode switch row')
  })

  test('SettingsModal: the promoted switch lives in the visible Features section, outside developer mode', () => {
    const tpl = read('renderer/js/components/SettingsModal.vue')
    const devBlock = tpl.indexOf('v-show="st.developerMode === true"')
    const row = tpl.indexOf('st.workEpisode === true')
    assert.ok(devBlock > -1, 'the developer-mode v-show block still exists (Today Lab / Habit stay there)')
    // Settings-lane contract: the switch is an ordinary visible row now — OUTSIDE the dev block,
    // under the Features section heading (the dependency-view switch sits beside it).
    assert.ok(row < devBlock, 'the work-episode switch renders outside (before) the developer block')
    assert.ok(tpl.includes('statsE.SettingsModal.featuresSection'), 'the Features section heading exists')
  })

  test('i18n: sWork label + tip exist in both locales (no experimental wording on the promoted row)', () => {
    const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
    const en = read('renderer/js/i18n/locales/en-US-E.js')
    assert.ok(zh.includes('"sWork"') && zh.includes('"sWorkTip"'), 'zh-CN-E carries sWork/sWorkTip')
    assert.ok(en.includes('"sWork"') && en.includes('"sWorkTip"'), 'en-US-E carries sWork/sWorkTip')
    assert.ok(!/sWork.*实验/.test(zh) && !/sWork.*experimental/i.test(en),
      'the promoted row must no longer advertise itself as experimental')
  })

  test('schema: default is ON (plain boolean)', async () => {
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    assert.equal(DEFAULT_SETTINGS.workEpisode, true,
      'workEpisode must be a plain boolean defaulting to true after the promotion')
  })

  test('manifest: workEpisode is no longer blobOnly — typed boolean with a mirrored default', async () => {
    const { SETTINGS_MANIFEST } = await import('../../../shared/settings-manifest.mjs')
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    assert.ok(!SETTINGS_MANIFEST.blobOnly.includes('workEpisode'),
      'workEpisode must have LEFT the blobOnly family')
    assert.ok(SETTINGS_MANIFEST.boolean.includes('workEpisode'),
      'workEpisode is a first-class boolean in the shared manifest (CLI-settable)')
    assert.equal(SETTINGS_MANIFEST.defaults.workEpisode, DEFAULT_SETTINGS.workEpisode,
      'the CLI-facing default mirror must equal the renderer default')
  })

  test('consumers: EditPanel section and ProjectView handoff gate on workEpisode === true alone', () => {
    const ep = read('renderer/js/components/EditPanel.vue')
    assert.match(ep, /v-if="\$store\.state\.settings\.workEpisode === true"/,
      'EditPanel ep-work uses the single-switch gate')
    assert.ok(!ep.includes('$store.state.settings.developerMode === true && $store.state.settings.workEpisode'),
      'no developerMode residue on the EditPanel gate')
    const project = read('renderer/js/views/ProjectView.vue')
    assert.ok(project.includes('<project-handoff v-if="settings.workEpisode === true"'),
      'ProjectView project-handoff uses the single-switch gate')
    assert.ok(!project.includes('settings.developerMode === true && settings.workEpisode'),
      'no developerMode residue on the ProjectView gate')
  })

  test('legacy shape: {enabled:boolean} blobs collapse to the plain boolean on every inbound boundary', async () => {
    const { sanitizeSettingsPatch } = await import('../../../renderer/js/store/settings-schema.js')
    assert.deepEqual(sanitizeSettingsPatch({ workEpisode: { enabled: true } }), { workEpisode: true },
      'the old object shape collapses to true')
    assert.deepEqual(sanitizeSettingsPatch({ workEpisode: { enabled: false } }), { workEpisode: false },
      'the old object shape collapses to false')
    assert.deepEqual(sanitizeSettingsPatch({ workEpisode: true }), { workEpisode: true },
      'the new plain-boolean shape passes through')
    assert.deepEqual(sanitizeSettingsPatch({ workEpisode: { junk: 1 } }), {},
      'an object without a boolean enabled is dropped (type junk), never adopted verbatim')
    assert.deepEqual(sanitizeSettingsPatch({ workEpisode: 'yes' }), {},
      'a string value is dropped (type junk)')
    // load()-shaped merge (store/settings.js load): DEFAULT first, raw blob second, then collapse.
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    const raw = { workEpisode: { enabled: true } }
    const merged = { ...DEFAULT_SETTINGS, ...raw }
    if (typeof merged.workEpisode !== 'boolean') {
      merged.workEpisode = !!(merged.workEpisode && typeof merged.workEpisode === 'object' && typeof merged.workEpisode.enabled === 'boolean' && merged.workEpisode.enabled)
    }
    assert.equal(merged.workEpisode, true, 'the load-shaped merge migrates the legacy object')
  })
})
