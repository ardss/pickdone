/**
 * Workspace semantics of window binding (owner decision 2026-12-06: one task binds several
 * windows, a browser window binds the page it shows). Covers what the older per-task tests do
 * not: many entries per task, the version-1 file migration, the page URL and tab title, the
 * background page read after a bind, duplicate pages folded, and the three ways a page entry
 * comes back (already showing / tab put in front / URL opened again).
 *
 * Real store on a temp dir, real handlers, fake adapter + fake openUrl through ctx.__winBindDeps.
 *
 * Run: node --test tests/unit/main/win-bind/workspace.test.mjs
 */
import { test } from '../../../pilot/runner-shim.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const winBindHandlers = require('../../../../src/main/win-bind/index.js')
const createWinBindStore = require('../../../../src/main/win-bind/store.js')
const { createWinAdapter, PROBE_OPS } = require('../../../../src/main/win-bind/adapter.js')
const { buildPsCommand } = require('../../../../src/main/win-bind/adapter-ps.js')
const M = require('../../../../src/main/win-bind/pure/match.js')

const quietLog = { warn: () => {}, error: () => {}, info: () => {} }
const MAIN_WC = { id: 1 }
const eMain = { sender: MAIN_WC }
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

const win = (hwnd, processName, title, pid = 4400) => ({ hwnd, pid, processName, execPath: 'C:\\apps\\' + processName + '.exe', title })
const NOTEPAD = win(101, 'notepad', 'memo.txt - Notepad')
const EDGE = win(201, 'msedge', 'Vue.js - Microsoft Edge')
const EDGE2 = win(202, 'msedge', 'Docs - Microsoft Edge')

/** Adapter fake that knows what a browser window shows. pages: { [hwnd]: { urlText, tabs } } */
function fakeAdapter (pages = {}) {
  const calls = { activate: [], page: [], select: [], open: [] }
  let windows = []
  return {
    calls,
    setWindows (w) { windows = w },
    async probeUnderCursor () { return { raw: windows[0] || null, buttonDown: false } },
    async enumerate () { return windows.slice() },
    async activateHwnd (h) { calls.activate.push(h); return { wasIconic: false, setForeground: true, foregroundNow: true, flashed: false } },
    async readPage (h) { calls.page.push(h); const p = pages[h]; if (!p) throw new Error('no page'); return { urlText: p.urlText, tabs: p.tabs.map(t => ({ name: t.name, selected: !!t.selected })) } },
    async selectTab (h, i, name) { calls.select.push([h, i, name]); const p = pages[h]; const t = p && p.tabs[i]; return !!(t && (t.name === name || t.name.startsWith(name) || name.startsWith(t.name))) },
    dispose () {}
  }
}

function make (pages) {
  const adapter = fakeAdapter(pages)
  const store = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'bindings.json') })
  const broadcasts = []
  const opened = []
  const ctx = {
    log: quietLog,
    getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }),
    isLocked: () => false,
    broadcastWinBindChanged: p => broadcasts.push(p),
    __winBindDeps: { adapter, store, openUrl: ref => opened.push(ref.url) }
  }
  return { h: winBindHandlers(ctx), adapter, store, broadcasts, opened }
}

/* ---------- pure: page helpers ---------- */

test('canonicalUrl rebuilds a URL from what the address bar shows', () => {
  assert.equal(M.canonicalUrl('example.com/docs/a?x=1#top'), 'https://example.com/docs/a?x=1#top')
  assert.equal(M.canonicalUrl('https://example.com/'), 'https://example.com/')
  assert.equal(M.canonicalUrl('localhost:5173/app'), 'http://localhost:5173/app')
  assert.equal(M.canonicalUrl('127.0.0.1:5175/#/today'), 'http://127.0.0.1:5175/#/today')
  assert.equal(M.canonicalUrl('192.168.1.8:8080'), 'http://192.168.1.8:8080')
  assert.equal(M.canonicalUrl('edge://settings/privacy'), 'edge://settings/privacy')
  assert.equal(M.canonicalUrl('file:///C:/Users/x/a.html'), 'file:///C:/Users/x/a.html')
  assert.equal(M.canonicalUrl('read://https_old.reddit.com/?url=x'), 'read://https_old.reddit.com/?url=x', 'a reader scheme is kept')
  assert.equal(M.canonicalUrl('some search words'), '', 'a half-typed search is not a page')
  assert.equal(M.canonicalUrl('settings'), '', 'a bare word is not a host')
  assert.equal(M.canonicalUrl(''), '')
})

test('samePage ignores scheme, trailing slash and fragment, nothing else', () => {
  assert.ok(M.samePage('https://a.com/x/', 'a.com/x'))
  assert.ok(M.samePage('http://A.com/x#top', 'https://a.com/x?q=1'.split('?')[0]))
  assert.ok(!M.samePage('https://a.com/x', 'https://a.com/y'))
  assert.ok(!M.samePage('https://a.com/x?q=1', 'https://a.com/x?q=2'), 'the query is part of the page')
  assert.ok(!M.samePage('', ''))
})

test('tabMatches reads through what the browser appends to a tab name, and refuses short titles', () => {
  assert.ok(M.tabMatches('Vue.js', 'Vue.js - 内存使用量 - 120 MB'), 'Edge appends live memory use')
  assert.ok(M.tabMatches('拾事（浏览器调试） - 选项卡组 Playwright · zcode 的一部分', '拾事（浏览器调试） - 选项卡组 Playwright · zcode 的一部分 - 网络错误'))
  assert.ok(M.tabMatches('Design – Figma', 'Design – Figma'))
  assert.ok(!M.tabMatches('Vue.js', 'Docs - 内存使用量 - 1 MB'))
  assert.ok(!M.tabMatches('文档', '文档 - 内存使用量'), 'a two-character title would match too much')
  assert.ok(!M.tabMatches('', 'x'))
})

test('decidePage: showing / tab found by title / open again', () => {
  const ref = { url: 'https://example.com/a', title: 'Example - Microsoft Edge', tabTitle: 'Example' }
  assert.deepEqual(M.decidePage(ref, { urlText: 'example.com/a', tabs: [] }), { status: 'SHOWING' })
  assert.deepEqual(M.decidePage(ref, { urlText: 'example.com/b', tabs: [{ name: 'Other' }, { name: 'Example - 内存使用量 - 3 MB', selected: false }] }), { status: 'TAB_FOUND', index: 1 })
  assert.deepEqual(M.decidePage(ref, { urlText: 'example.com/b', tabs: [{ name: 'Other' }] }), { status: 'OPEN_URL' })
  assert.deepEqual(M.decidePage(ref, null), { status: 'OPEN_URL' }, 'an unreadable window is not the page')
  assert.deepEqual(M.decidePage({ url: '', title: 'memo', tabTitle: '' }, { urlText: 'example.com', tabs: [{ name: 'Something else' }] }), { status: 'OPEN_URL' })
})

test('isBrowserProc is the normalized process name', () => {
  assert.ok(M.isBrowserProc('msedge'))
  assert.ok(M.isBrowserProc('Chrome.exe'))
  assert.ok(M.isBrowserProc('firefox'))
  assert.ok(!M.isBrowserProc('notepad'))
  assert.ok(!M.isBrowserProc('Code'), 'an Electron app is not a browser')
})

test('makeRef carries url and tabTitle, both capped and empty by default', () => {
  const r = M.makeRef(Object.assign({}, EDGE, { url: 'https://' + 'a'.repeat(3000), tabTitle: 't'.repeat(600) }))
  assert.equal(r.url.length, M.CAP_URL)
  assert.equal(r.tabTitle.length, M.CAP_TITLE)
  assert.equal(r.processName, 'msedge')
  const plain = M.makeRef(NOTEPAD)
  assert.equal(plain.url, '')
  assert.equal(plain.tabTitle, '')
  assert.deepEqual(Object.keys(plain), ['processName', 'execPath', 'title', 'pidHint', 'hwnd', 'url', 'tabTitle', 'boundAt'])
})

/* ---------- store: several entries per task ---------- */

function tmpDir () { return fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ws-')) }

test('store: a version-1 file loads, each row gets an id, and is written back as version 2', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'b.json')
  fs.writeFileSync(file, JSON.stringify({ version: 1, bindings: [{ taskId: 'a', ref: { processName: 'notepad', hwnd: 1, pidHint: 2 } }, { taskId: 'b', ref: { processName: 'calc', hwnd: 3, pidHint: 4 } }] }))
  const s = createWinBindStore({ log: quietLog, file })
  const all = s.list()
  assert.equal(all.length, 2)
  assert.ok(all.every(b => typeof b.id === 'string' && b.id))
  assert.equal(s.get('a').ref.processName, 'notepad', 'single-entry callers still find the task\'s entry')
  s.put({ taskId: 'a', ref: { processName: 'notepad', hwnd: 9, pidHint: 2 } })
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 2)
  assert.equal(onDisk.bindings.length, 3)
  assert.equal(onDisk.bindings.filter(b => b.taskId === 'a').length, 2)
})

test('store: same plain window replaces and keeps its id; dedupeWindow:false keeps both', () => {
  const s = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'b.json') })
  const first = s.put({ taskId: 'a', ref: { processName: 'notepad', hwnd: 101, pidHint: 1 } })
  const again = s.put({ taskId: 'a', ref: { processName: 'notepad', title: 'other tab', hwnd: 101, pidHint: 1 } })
  assert.equal(again.entry.id, first.entry.id)
  assert.equal(s.forTask('a').length, 1)
  assert.equal(s.get('a').ref.title, 'other tab')
  const pageB = s.put({ taskId: 'a', ref: { processName: 'msedge', hwnd: 201, pidHint: 7 }, dedupeWindow: false })
  const pageC = s.put({ taskId: 'a', ref: { processName: 'msedge', hwnd: 201, pidHint: 7 }, dedupeWindow: false })
  assert.notEqual(pageB.entry.id, pageC.entry.id, 'two pages of one browser window are two entries')
  assert.equal(s.forTask('a').length, 3)
})

test('store: 12 entries per task, updating one is never capped, remove one or all', () => {
  const s = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'b.json') })
  for (let i = 0; i < 12; i++) assert.equal(s.put({ taskId: 'a', ref: { processName: 'p', hwnd: 100 + i, pidHint: i } }).ok, true)
  assert.deepEqual(s.put({ taskId: 'a', ref: { processName: 'p', hwnd: 999, pidHint: 1 } }), { ok: false, reason: 'TASK_FULL' })
  const one = s.get('a')
  assert.equal(s.put({ id: one.id, taskId: 'a', ref: Object.assign({}, one.ref, { url: 'https://x.dev' }) }).ok, true, 'a page read updates an entry of a full task')
  assert.equal(s.put({ taskId: 'b', ref: { processName: 'p', hwnd: 1, pidHint: 1 } }).ok, true, 'another task is not affected')
  assert.equal(s.remove('a', one.id), true)
  assert.equal(s.forTask('a').length, 11)
  assert.equal(s.remove('a', 'no-such-id'), false, 'idempotent')
  assert.equal(s.remove('a'), true)
  assert.equal(s.forTask('a').length, 0)
  assert.equal(s.forTask('b').length, 1)
})

test('store: a failed write leaves the table and the answer untouched', () => {
  let fail = false
  const fsMod = Object.assign({}, fs, { renameSync (a, b) { if (fail) throw new Error('disk full'); return fs.renameSync(a, b) } })
  const s = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'b.json'), fsMod })
  s.put({ taskId: 'a', ref: { processName: 'p', hwnd: 1, pidHint: 1 } })
  fail = true
  assert.deepEqual(s.put({ taskId: 'a', ref: { processName: 'p', hwnd: 2, pidHint: 1 } }), { ok: false, reason: 'STORE_ERROR' })
  assert.equal(s.remove('a'), false)
  assert.equal(s.forTask('a').length, 1)
})

/* ---------- handlers: bind, page read, activate ---------- */

test('bind: a plain window is an entry at once; the same window again replaces it', async () => {
  const { h, adapter, store, broadcasts } = make({})
  adapter.setWindows([NOTEPAD])
  const ref = M.makeRef(NOTEPAD)
  const r1 = await h['win-bind:bind'](eMain, 't1', ref)
  assert.equal(r1.ok, true)
  assert.match(r1.binding.id, /^wb_/)
  assert.ok(r1.binding.ref.boundAt > 0)
  assert.equal(r1.binding.ref.url, '')
  await h['win-bind:bind'](eMain, 't1', M.makeRef(NOTEPAD))
  assert.equal(store.forTask('t1').length, 1)
  assert.equal(store.get('t1').id, r1.binding.id)
  assert.deepEqual(broadcasts.map(b => b.reason), ['bind', 'bind'])
  assert.equal(adapter.calls.page.length, 0, 'a plain window is not read as a page')
})

test('bind: a browser window gets its page address and tab title right after, through an update', async () => {
  const { h, adapter, store, broadcasts } = make({ 201: { urlText: 'cn.vuejs.org/guide/introduction.html', tabs: [{ name: 'Vue.js - 内存使用量 - 90 MB', selected: true }, { name: 'Other' }] } })
  adapter.setWindows([EDGE])
  const r = await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE))
  assert.equal(r.binding.ref.url, '', 'the bind answer does not wait for the page read')
  for (let i = 0; i < 20 && !store.get('t1').ref.url; i++) await tick()
  const entry = store.get('t1')
  assert.equal(entry.id, r.binding.id)
  assert.equal(entry.ref.url, 'https://cn.vuejs.org/guide/introduction.html')
  assert.equal(entry.ref.tabTitle, 'Vue.js - 内存使用量 - 90 MB')
  assert.deepEqual(broadcasts.map(b => b.reason), ['bind', 'update'])
  assert.equal(broadcasts[1].entryId, entry.id)
})

test('bind: the same page dropped twice is one entry; two pages of one window are two', async () => {
  const pages = {
    201: { urlText: 'a.example.com/x', tabs: [{ name: 'A', selected: true }] }
  }
  const { h, adapter, store, broadcasts } = make(pages)
  adapter.setWindows([EDGE])
  await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE))
  await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE)) // same window, same page, dropped again
  for (let i = 0; i < 20 && broadcasts.filter(b => b.reason === 'update').length < 1; i++) await tick()
  await tick(40)
  assert.equal(store.forTask('t1').length, 1, 'folded')
  assert.equal(store.get('t1').ref.url, 'https://a.example.com/x')
  // the user moves the same window to another page and drops the task on it again
  pages[201] = { urlText: 'b.example.com/y', tabs: [{ name: 'B', selected: true }] }
  await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE))
  for (let i = 0; i < 20 && store.forTask('t1').length < 2; i++) await tick()
  await tick(40)
  const urls = store.forTask('t1').map(e => e.ref.url).sort()
  assert.deepEqual(urls, ['https://a.example.com/x', 'https://b.example.com/y'])
})

test('bind: two pages of one window dropped in quick succession are judged on both addresses; the same page twice is folded', async () => {
  let showing = { urlText: 'a.example.com/x', tabs: [{ name: 'A', selected: true }] }
  const run = async () => {
    const adapter = {
      async probeUnderCursor () { return { raw: EDGE, buttonDown: false } },
      async enumerate () { return [EDGE] },
      async activateHwnd () { return { foregroundNow: true, flashed: false } },
      // each read sees what the window showed when ITS drop happened, and answers a little later
      readPage () { const p = showing; return new Promise(r => setTimeout(() => r({ urlText: p.urlText, tabs: p.tabs.map(t => ({ name: t.name, selected: true })) }), 30)) },
      async selectTab () { return true },
      dispose () {}
    }
    const store = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'b.json') })
    const ctx = { log: quietLog, getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }), isLocked: () => false, broadcastWinBindChanged: () => {}, __winBindDeps: { adapter, store, openUrl: () => {} } }
    const h = winBindHandlers(ctx)
    await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE)) // page A
    showing = { urlText: 'b.example.com/y', tabs: [{ name: 'B', selected: true }] }
    await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE)) // page B, before A's read answered
    await tick(200)
    return store.forTask('t1').map(e => e.ref.url)
  }
  assert.deepEqual(await run(), ['https://a.example.com/x', 'https://b.example.com/y'], 'two different pages stay two entries')
  // the same page dropped twice in a row is one entry
  const showing2 = { urlText: 'a.example.com/x', tabs: [{ name: 'A', selected: true }] }
  const store = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'b.json') })
  const adapter = {
    async probeUnderCursor () { return { raw: EDGE, buttonDown: false } },
    async enumerate () { return [EDGE] },
    readPage () { return new Promise(r => setTimeout(() => r({ urlText: showing2.urlText, tabs: showing2.tabs.map(t => ({ name: t.name, selected: true })) }), 30)) }
  }
  const h = winBindHandlers({ log: quietLog, getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }), isLocked: () => false, broadcastWinBindChanged: () => {}, __winBindDeps: { adapter, store, openUrl: () => {} } })
  await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE))
  await h['win-bind:bind'](eMain, 't1', M.makeRef(EDGE))
  await tick(200)
  assert.deepEqual(store.forTask('t1').map(e => e.ref.url), ['https://a.example.com/x'])
})

test('activate one page entry: already showing → only the window is raised, no tab is touched', async () => {
  const { h, adapter, store, opened } = make({ 201: { urlText: 'example.com/a', tabs: [{ name: 'Example - 内存使用量 - 1 MB', selected: true }] } })
  adapter.setWindows([EDGE])
  const r0 = await h['win-bind:activate'](eMain, 't1', 'no-such-entry')
  assert.deepEqual(r0, { ok: false, reason: 'NO_BINDING' })
  store.put({ taskId: 't1', ref: Object.assign(M.makeRef(EDGE), { url: 'https://example.com/a', tabTitle: 'Example' }) })
  const r = await h['win-bind:activate'](eMain, 't1', store.get('t1').id)
  assert.deepEqual(r, { ok: true, via: 'PAGE_SHOWING' })
  assert.deepEqual(adapter.calls.activate, [201])
  assert.deepEqual(adapter.calls.select, [])
  assert.equal(opened.length, 0)
})

test('activate one page entry: the tab is put back in front', async () => {
  const { h, adapter, store, opened } = make({ 201: { urlText: 'example.com/other', tabs: [{ name: 'Other', selected: true }, { name: 'Example - 内存使用量 - 1 MB', selected: false }] } })
  adapter.setWindows([EDGE])
  store.put({ taskId: 't1', ref: Object.assign(M.makeRef(EDGE), { url: 'https://example.com/a', tabTitle: 'Example' }) })
  const r = await h['win-bind:activate'](eMain, 't1', store.get('t1').id)
  assert.deepEqual(r, { ok: true, via: 'TAB_SELECTED' })
  assert.deepEqual(adapter.calls.activate, [201], 'the window is raised before its tab strip is touched')
  assert.deepEqual(adapter.calls.page, [201])
  assert.deepEqual(adapter.calls.select, [[201, 1, 'Example']])
  assert.equal(opened.length, 0)
})

test('activate one page entry: page gone → the URL is opened again; window gone → the URL is opened', async () => {
  const { h, adapter, store, opened } = make({ 201: { urlText: 'example.com/other', tabs: [{ name: 'Other', selected: true }] } })
  adapter.setWindows([EDGE])
  store.put({ taskId: 't1', ref: Object.assign(M.makeRef(EDGE), { url: 'https://example.com/a', tabTitle: 'Example' }) })
  let r = await h['win-bind:activate'](eMain, 't1', store.get('t1').id)
  assert.deepEqual(r, { ok: true, via: 'URL_OPENED' })
  adapter.setWindows([]) // the browser was closed
  r = await h['win-bind:activate'](eMain, 't1', store.get('t1').id)
  assert.deepEqual(r, { ok: true, via: 'URL_OPENED' })
  assert.deepEqual(opened, ['https://example.com/a', 'https://example.com/a'])
  // a plain window that is gone stays "not found": there is nothing to open
  store.put({ taskId: 't2', ref: M.makeRef(NOTEPAD) })
  assert.deepEqual(await h['win-bind:activate'](eMain, 't2', store.get('t2').id), { ok: false, reason: 'NOT_FOUND' })
})

test('activate the workspace: every entry in order, with a per-entry result', async () => {
  const { h, adapter, store } = make({ 201: { urlText: 'example.com/a', tabs: [{ name: 'Example', selected: true }] } })
  adapter.setWindows([EDGE])
  store.put({ taskId: 't1', ref: Object.assign(M.makeRef(EDGE), { url: 'https://example.com/a' }) })
  store.put({ taskId: 't1', ref: M.makeRef(NOTEPAD) }) // not running any more
  const r = await h['win-bind:activate'](eMain, 't1')
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'SOME_FAILED')
  assert.equal(r.entries, 2)
  assert.equal(r.failed, 1)
  assert.deepEqual(r.results.map(x => [x.ok, x.via || x.reason]), [[true, 'PAGE_SHOWING'], [false, 'NOT_FOUND']])
  assert.deepEqual(adapter.calls.activate, [201])
  assert.deepEqual(await h['win-bind:activate'](eMain, 'nope'), { ok: false, reason: 'NO_BINDING' })
})

test('unbind: one entry leaves the rest; no entryId clears the workspace', async () => {
  const { h, store, broadcasts } = make({})
  store.put({ taskId: 't1', ref: M.makeRef(NOTEPAD) })
  store.put({ taskId: 't1', ref: M.makeRef(EDGE) })
  store.put({ taskId: 't2', ref: M.makeRef(EDGE2) })
  const first = store.get('t1')
  assert.deepEqual(await h['win-bind:unbind'](eMain, 't1', first.id), { ok: true, removed: true })
  assert.equal(store.forTask('t1').length, 1)
  assert.equal(broadcasts.at(-1).entryId, first.id)
  assert.deepEqual(await h['win-bind:unbind'](eMain, 't1'), { ok: true, removed: true })
  assert.equal(store.forTask('t1').length, 0)
  assert.equal(store.forTask('t2').length, 1)
  const all = await h['win-bind:list'](eMain)
  assert.equal(all.bindings.length, 1)
  assert.equal(all.bindings[0].taskId, 't2')
})

test('preview: the picture is captured for the entry window on request and never written to the store', async () => {
  const asked = []
  const store = createWinBindStore({ log: quietLog, file: path.join(tmpDir(), 'p.json') })
  const h = winBindHandlers({
    log: quietLog, getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }), isLocked: () => false, broadcastWinBindChanged: () => {},
    __winBindDeps: { store, capture: async (hwnd, proc) => { asked.push([hwnd, proc]); return 'data:image/png;base64,AAA' } }
  })
  const entry = store.put({ taskId: 't1', ref: M.makeRef(NOTEPAD) }).entry
  assert.deepEqual(await h['win-bind:preview'](eMain, 't1', entry.id), { ok: true, image: 'data:image/png;base64,AAA' })
  assert.deepEqual(asked, [[NOTEPAD.hwnd, NOTEPAD.processName]])
  // an unknown entry answers without asking for a capture; a failed capture is NO_IMAGE, not a throw
  assert.deepEqual(await h['win-bind:preview'](eMain, 't1', 'nope'), { ok: false, reason: 'NO_BINDING' })
  assert.equal(asked.length, 1)
  h.__noop = true
  const h2 = winBindHandlers({
    log: quietLog, getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }), isLocked: () => false, broadcastWinBindChanged: () => {},
    __winBindDeps: { store, capture: async () => { throw new Error('capture down') } }
  })
  assert.deepEqual(await h2['win-bind:preview'](eMain, 't1', entry.id), { ok: false, reason: 'NO_IMAGE' })
  assert.equal(JSON.stringify(store.list()).includes('base64'), false, 'the picture is never persisted')
})

/* ---------- adapter: page ops and the script file ---------- */

function fakeChild () {
  const { EventEmitter } = require('node:events')
  const c = new EventEmitter()
  c.stdin = { writes: [], write (s) { this.writes.push(s) } }
  c.stdout = new EventEmitter()
  c.stderr = new EventEmitter()
  c.killed = false; c.exitCode = null
  c.kill = () => { c.killed = true; c.exitCode = 1; process.nextTick(() => c.emit('exit', 1)) }
  return c
}
function harness (reply) {
  const spawned = []
  const argv = []
  const spawnFn = (cmd, args) => {
    const c = fakeChild()
    spawned.push(c); argv.push([cmd, args])
    const ow = c.stdin.write.bind(c.stdin)
    c.stdin.write = s => {
      ow(s)
      const req = JSON.parse(String(s).trim())
      if (req.op === 'ping') c.stdout.emit('data', Buffer.from(JSON.stringify({ id: req.id, ok: true, result: 'pong' }) + '\n'))
      else { const r = reply(req); if (r) c.stdout.emit('data', Buffer.from(r + '\n')) }
      return true
    }
    return c
  }
  return { spawned, argv, spawnFn }
}

test('adapter: readPage and selectTab ride the line protocol and shape their answers', async () => {
  const h = harness(req => req.op === 'page'
    ? JSON.stringify({ id: req.id, ok: true, result: { urlText: 'example.com/a', tabs: [{ name: 'A', selected: true }, { name: 'B', selected: false }] } })
    : JSON.stringify({ id: req.id, ok: true, result: { index: 2 } }))
  const a = createWinAdapter({ spawn: h.spawnFn, timeoutMs: 1000, scriptDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wb-script-')), log: quietLog })
  assert.deepEqual(await a.readPage(201), { urlText: 'example.com/a', tabs: [{ name: 'A', selected: true }, { name: 'B', selected: false }] })
  assert.deepEqual(await a.selectTab(201, 2, 'A'), true)
  const sent = h.spawned[0].stdin.writes.map(w => JSON.parse(String(w).trim()))
  assert.deepEqual(sent.map(s => s.op), ['ping', 'page', 'selecttab'])
  assert.deepEqual([sent[1].hwnd, sent[2].hwnd, sent[2].index, sent[2].name], [201, 201, 2, 'A'])
  assert.deepEqual([...PROBE_OPS].sort(), ['activate', 'enum', 'page', 'ping', 'probe', 'selecttab'])
  a.dispose()
})

test('adapter: the probe script runs from a file (the command line is too short for it) and is written once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-script-'))
  const h = harness(() => null)
  const a = createWinAdapter({ spawn: h.spawnFn, timeoutMs: 1000, scriptDir: dir, log: quietLog })
  await a.prewarm()
  a.dispose()
  // a second instance (another userData, same script) finds the file already there
  const h2 = harness(() => null)
  const b = createWinAdapter({ spawn: h2.spawnFn, timeoutMs: 1000, scriptDir: dir, log: quietLog })
  await b.prewarm()
  b.dispose()
  const [cmd, args] = h.argv[0]
  assert.equal(cmd, 'powershell.exe')
  assert.ok(args.includes('-File') && !args.some(x => x === '-EncodedCommand'), args.join(' '))
  const scriptFile = args[args.indexOf('-File') + 1]
  assert.equal(path.dirname(scriptFile), path.resolve(dir))
  assert.match(path.basename(scriptFile), /^pickdone-win-bind-[0-9a-f]{16}\.ps1$/)
  assert.ok(fs.readFileSync(scriptFile, 'utf8').length > 12000, 'the script that runs is the whole probe')
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.ps1')).length, 1)
  assert.equal(h2.argv[0][1][h2.argv[0][1].indexOf('-File') + 1], scriptFile)
})

test('adapter-ps: without a script file the command keeps the encoded form and reports the script length', () => {
  const enc = buildPsCommand('powershell.exe')
  assert.ok(enc.args.includes('-EncodedCommand'))
  const { buildPsScript } = require('../../../../src/main/win-bind/adapter-ps.js')
  assert.equal(enc.script, buildPsScript())
  // the command line caps at 32767 characters; base64 of UTF-16 is 2.67x the script length
  assert.ok(enc.args.at(-1).length > 32767, 'the script no longer fits the command line — the file form is the one that works')
})
