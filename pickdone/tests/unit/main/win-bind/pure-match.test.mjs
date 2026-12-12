/** Pure matching engine (src/main/win-bind/pure/match.js).
 *  Contract: normProcName / isDesktopWindow / isBindableWindow / decideIdentify /
 *  resolveBinding as frozen six-field WindowRef semantics; the resolveBinding ladder
 *  (HWND fastpath, pid, pid+title, process-unique, process-title, AMBIGUOUS / NOT_FOUND).
 *  Run: node --test tests/unit/main/win-bind/pure-match.test.mjs */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const M = require('../../../../src/main/win-bind/pure/match.js')

import { test } from 'vitest'
test('normProcName: lowercase + strip trailing .exe (idempotent both sides)', () => {
  assert.equal(M.normProcName('NotePad.EXE'), 'notepad')
  assert.equal(M.normProcName('notepad.exe'), 'notepad')
  assert.equal(M.normProcName('chrome'), 'chrome')
  assert.equal(M.normProcName(''), '')
  assert.equal(M.normProcName(undefined), '')
  assert.equal(M.normProcName('already.exe.exe'), 'already.exe') // only ONE trailing .exe stripped
})

test('isDesktopWindow: explorer + (Program Manager | empty title)', () => {
  assert.equal(M.isDesktopWindow({ processName: 'explorer', title: 'Program Manager' }), true)
  assert.equal(M.isDesktopWindow({ processName: 'Explorer.EXE', title: '' }), true)
  assert.equal(M.isDesktopWindow({ processName: 'explorer', title: 'Downloads' }), false)
  assert.equal(M.isDesktopWindow({ processName: 'notepad', title: 'Program Manager' }), false)
})

test('isBindableWindow: hwnd+pid present, not own pid, not desktop', () => {
  const ok = { hwnd: 723854, pid: 45504, processName: 'notepad', execPath: 'C:\\x\\notepad.exe', title: 't' }
  assert.equal(M.isBindableWindow(ok, 9999), true)
  assert.equal(M.isBindableWindow({ ...ok, hwnd: 0 }, 9999), false)
  assert.equal(M.isBindableWindow({ ...ok, pid: 0 }, 9999), false)
  assert.equal(M.isBindableWindow(ok, 45504), false) // own pid
  assert.equal(M.isBindableWindow({ ...ok, processName: 'explorer', title: 'Program Manager' }, 9999), false)
})

// 2026-12-06: window binding became a per-task workspace — makeRef grew to the eight-field ref
// (the old six plus url cap 2048 and tabTitle cap 512, both '' at identify time; boundAt stays 0).
test('makeRef: WindowInfo → eight-field WindowRef, boundAt 0, normalized processName, storage caps', () => {
  const ref = M.makeRef({ hwnd: 723854, pid: 45504, processName: 'Notepad.exe', execPath: 'C:\\Windows\\system32\\notepad.exe', title: '*无标题 - 记事本' })
  assert.deepEqual(ref, {
    processName: 'notepad', execPath: 'C:\\Windows\\system32\\notepad.exe', title: '*无标题 - 记事本',
    pidHint: 45504, hwnd: 723854,
    url: '', tabTitle: '',
    boundAt: 0
  })
  // storage caps: title 512 / execPath 1024 / processName 256 / url 2048 / tabTitle 512
  const long = M.makeRef({ hwnd: 1, pid: 2, processName: 'p'.repeat(300), execPath: 'e'.repeat(2000), title: 't'.repeat(600), url: 'u'.repeat(3000), tabTitle: 'b'.repeat(600) })
  assert.equal(long.title.length, 512)
  assert.equal(long.execPath.length, 1024)
  assert.equal(long.processName.length, 256)
  assert.equal(long.url.length, M.CAP_URL)
  assert.equal(M.CAP_URL, 2048)
  assert.equal(long.tabTitle.length, 512)
})

test('decideIdentify: BUTTON_DOWN wins over everything; null/undefined buttonDown does not block', () => {
  assert.deepEqual(M.decideIdentify({ raw: null, buttonDown: true, ownPid: 1 }), { window: null, reason: 'BUTTON_DOWN' })
  const win = { hwnd: 1, pid: 2, processName: 'notepad', execPath: '', title: 'x' }
  assert.equal(M.decideIdentify({ raw: win, buttonDown: null, ownPid: 99 }).reason, null)
  assert.equal(M.decideIdentify({ raw: win, buttonDown: undefined, ownPid: 99 }).reason, null)
})

test('decideIdentify: NO_WINDOW / OWN_WINDOW / DESKTOP / happy path', () => {
  assert.deepEqual(M.decideIdentify({ raw: null, buttonDown: false, ownPid: 1 }), { window: null, reason: 'NO_WINDOW' })
  const own = { hwnd: 1, pid: 77, processName: 'pickdone', execPath: '', title: 'x' }
  assert.deepEqual(M.decideIdentify({ raw: own, buttonDown: false, ownPid: 77 }), { window: null, reason: 'OWN_WINDOW' })
  const desk = { hwnd: 2, pid: 88, processName: 'explorer', execPath: '', title: 'Program Manager' }
  assert.deepEqual(M.decideIdentify({ raw: desk, buttonDown: false, ownPid: 77 }), { window: null, reason: 'DESKTOP' })
  const r = M.decideIdentify({ raw: { hwnd: 3, pid: 90, processName: 'Notepad.exe', execPath: '', title: 'y' }, buttonDown: false, ownPid: 77 })
  assert.equal(r.reason, null)
  assert.equal(r.window.processName, 'notepad')
  assert.equal(r.window.boundAt, 0)
})

const REF = { processName: 'notepad', execPath: '', title: '*无标题 - 记事本', pidHint: 45504, hwnd: 723854, boundAt: 1 }

test('resolveBinding: own-pid snapshot rows are filtered out (step 0), even on an HWND/pid fastpath collision', () => {
  const res = M.resolveBinding({ taskId: 't', ref: { ...REF, pidHint: 77 } }, [
    { hwnd: 723854, pid: 77, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' }
  ], 77)
  assert.deepEqual(res, { status: 'NOT_FOUND' })
})

test('resolveBinding: HWND same-session fastpath — title changed still FOUND', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 723854, pid: 45504, processName: 'notepad', execPath: '', title: 'TOTALLY DIFFERENT TAB' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 723854, via: 'HWND_FASTPATH' })
})

test('resolveBinding: handle-reuse trap — same hwnd but different pid is NOT fastpath, falls to ladder', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 723854, pid: 99999, processName: 'notepad', execPath: '', title: 'unrelated' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 723854, via: 'PROCESS_UNIQUE' })
})

test('resolveBinding: same instance, exactly one pid match → PID (title drift tolerated)', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 1, pid: 45504, processName: 'notepad', execPath: '', title: 'another title' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 1, via: 'PID' })
})

test('resolveBinding: same instance, >1 pid matches narrowed by exact title → PID_TITLE', () => {
  // both candidate hwnds differ from ref.hwnd so the HWND fastpath does not fire first
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 11, pid: 45504, processName: 'notepad', execPath: '', title: 'other' },
    { hwnd: 12, pid: 45504, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 12, via: 'PID_TITLE' })
})

test('resolveBinding: same-instance >1 with 0 or >1 title hits → AMBIGUOUS, never falls to the restart ladder', () => {
  // 0 title hits + a pid-mismatched same-process window exists: still AMBIGUOUS on the pid set
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 1, pid: 45504, processName: 'notepad', execPath: '', title: 'a' },
    { hwnd: 2, pid: 45504, processName: 'notepad', execPath: '', title: 'b' },
    { hwnd: 3, pid: 777, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' }
  ], 999)
  assert.equal(res.status, 'AMBIGUOUS')
  assert.equal(res.candidates.length, 2) // the pid-matched pair, not the restarted one
})

test('resolveBinding: app restarted (pid gone), unique process → PROCESS_UNIQUE even with title drift', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 5, pid: 12000, processName: 'notepad', execPath: '', title: 'new title after restart' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 5, via: 'PROCESS_UNIQUE' })
})

test('resolveBinding: restart with >1 same-process candidates, exact title narrows → PROCESS_TITLE', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 5, pid: 12000, processName: 'notepad', execPath: '', title: 'zzz' },
    { hwnd: 6, pid: 13000, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 6, via: 'PROCESS_TITLE' })
})

test('resolveBinding: same title, same process, multiple windows → AMBIGUOUS with candidates (never guess)', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 5, pid: 12000, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' },
    { hwnd: 6, pid: 13000, processName: 'notepad', execPath: '', title: '*无标题 - 记事本' }
  ], 999)
  assert.equal(res.status, 'AMBIGUOUS')
  assert.deepEqual(res.candidates.map(c => c.hwnd).sort(), [5, 6])
})

test('resolveBinding: zero processName hits → NOT_FOUND', () => {
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 5, pid: 12000, processName: 'chrome', execPath: '', title: 'x' }
  ], 999)
  assert.deepEqual(res, { status: 'NOT_FOUND' })
})

/* [QA r1 P3·observation + live chain] UWP host-process degeneration: every UWP app's windows
 *  report processName 'applicationframehost' AND share the host's pid (measured live: bound
 *  Calculator pid 12696, closed it, opened Settings on the SAME pid — the old bare-pid rung
 *  ACTIVATED Settings). Both pid-trust rungs are suppressed for host names; exact title
 *  decides, AMBIGUOUS is the fail-closed exit. The HWND fastpath stays trusted. */
const AFH_REF = { processName: 'applicationframehost', execPath: '', title: '计算器', pidHint: 12696, hwnd: 900, boundAt: 1 }

test('resolveBinding: LIVE CHAIN — bound Calculator, closed it, only Settings on the SAME host pid remains → NOT activated', () => {
  const res = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 15600866, pid: 12696, processName: 'applicationframehost', execPath: '', title: '设置' }
  ], 999)
  assert.equal(res.status, 'AMBIGUOUS', 'same host pid is NOT a same-instance proof — bare PID rung suppressed')
  assert.equal(res.candidates.length, 1, 'the single window is kept as evidence, never activated')
})

test('resolveBinding: UWP host name, same host pid, bound app still open → PID_TITLE (title decides)', () => {
  const res = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 501, pid: 12696, processName: 'applicationframehost', execPath: '', title: '设置' },
    { hwnd: 502, pid: 12696, processName: 'applicationframehost', execPath: '', title: '计算器' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 502, via: 'PID_TITLE' })
})

test('resolveBinding: UWP host name + restarted (host pid gone), only unrelated UWP open → NOT PROCESS_UNIQUE (fail-closed)', () => {
  // restart-ladder variant: the host process itself restarted, the only window is an unrelated UWP
  const res = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 501, pid: 12001, processName: 'ApplicationFrameHost.exe', execPath: '', title: '设置' }
  ], 999)
  assert.equal(res.status, 'AMBIGUOUS', 'uniqueness is not trusted for host names')
  assert.equal(res.candidates.length, 1, 'the single window is kept as evidence, never activated')
})

test('resolveBinding: UWP host name + restarted, same app reopened (title matches) → PROCESS_TITLE', () => {
  const res = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 502, pid: 12002, processName: 'applicationframehost', execPath: '', title: '计算器' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 502, via: 'PROCESS_TITLE' })
})

test('resolveBinding: UWP host name, two UWP windows with the same title → AMBIGUOUS (existing guard)', () => {
  const res = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 503, pid: 12696, processName: 'applicationframehost', execPath: '', title: '计算器' },
    { hwnd: 504, pid: 12696, processName: 'applicationframehost', execPath: '', title: '计算器' }
  ], 999)
  assert.equal(res.status, 'AMBIGUOUS')
  assert.deepEqual(res.candidates.map(c => c.hwnd).sort(), [503, 504])
})

test('resolveBinding: UWP host name, HWND fastpath still trusted (handle pins the window, not a process identity)', () => {
  const fast = M.resolveBinding({ taskId: 't', ref: AFH_REF }, [
    { hwnd: 900, pid: 12696, processName: 'applicationframehost', execPath: '', title: '标题漂移无所谓' }
  ], 999)
  assert.deepEqual(fast, { status: 'FOUND', hwnd: 900, via: 'HWND_FASTPATH' })
})

test('resolveBinding: normal apps keep PID / PROCESS_UNIQUE on title drift (regression guard)', () => {
  const byPid = M.resolveBinding({ taskId: 't', ref: { ...REF, hwnd: 42 } }, [
    { hwnd: 43, pid: 45504, processName: 'notepad', execPath: '', title: 'drifted' }
  ], 999)
  assert.deepEqual(byPid, { status: 'FOUND', hwnd: 43, via: 'PID' })
  const res = M.resolveBinding({ taskId: 't', ref: REF }, [
    { hwnd: 5, pid: 12000, processName: 'notepad', execPath: '', title: 'drifted title' }
  ], 999)
  assert.deepEqual(res, { status: 'FOUND', hwnd: 5, via: 'PROCESS_UNIQUE' })
})
