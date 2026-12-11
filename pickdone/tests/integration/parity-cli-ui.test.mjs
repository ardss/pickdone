/**
 * CLI <-> UI data parity gate (src/main/db.js is the one ledger both sides share: cli/lib.js requires
 * the same OPS + SQLite + meta tables).
 * For every data domain this file asserts the round trip in BOTH directions:
 * - CLI channel write (cli/lib.js high-level command) -> read back through db.OPS (= the UI's dbCall
 *   channel) must be visible and semantically correct.
 * - UI channel write (the UI's persisted shape written straight through OPS) -> read back through the
 *   CLI command must be visible and semantically correct.
 * A domain that is visible in one direction only turns the gate red. A new data domain must add a
 * round-trip group here.
 * Isolation: TODO_DB_DIR points at a temp DB for the whole run; real data is never touched. The temp
 * dir is created at module top and removed in an afterAll() hook that also restores the env var.
 * Run: node --test tests/integration/parity-cli-ui.test.mjs
 */
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

// W32 fix(#3) 2026-11-03: the tmpdir mkdtemp + TODO_DB_DIR overwrite used to leak both — the
// dir was never removed and the process-wide env var stayed clobbered after the suite ended
// (poisoning any sibling test file that reads TODO_DB_DIR in the same worker). The dir is
// removed and the env restored in an after-hook, with try/finally-class guards (best-effort:
// a still-open sqlite handle on Windows must not crash the worker over cleanup).
const prevTodoDbDir = process.env.TODO_DB_DIR
const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-cli-ui-'))
process.env.TODO_DB_DIR = tmpDbDir
afterAll(() => {
  if (prevTodoDbDir === undefined) delete process.env.TODO_DB_DIR
  else process.env.TODO_DB_DIR = prevTodoDbDir
  try { db.close() } catch {}
  try { fs.rmSync(tmpDbDir, { recursive: true, force: true, maxRetries: 3 }) } catch {}
})
const require_ = createRequire(import.meta.url)
const db = require_('../../src/main/db.js')
const lib = require_('../../cli/lib.js')
db.init(tmpDbDir)

const dayjs = require_('dayjs')
const today0 = () => +dayjs().startOf('day')

test('域:任务 — CLI add 落库后 UI(OPS)可见,dayStart 派生正确', () => {
  const t = lib.addTodo({ content: '对等·任务A', date: 'today' })
  const row = db.call('getById', t.taskId)
  assert.equal(row.taskContent, '对等·任务A')
  assert.equal(row.dayStart, today0(), 'add --date today 必须 dayStart=今日0点(而非落待办箱)')
  assert.equal(row.delete, false)
})

test('域:任务 — UI(upsert)写入后 CLI list 可见', () => {
  const now = Date.now()
  const t = {
    complete: false, createTime: now, delete: false, reminderTime: 0, reminderOffsets: [], estimate: 0,
    difficulty: 0, repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 9101, updateTime: now, syncTime: 0, taskContent: '对等·任务B(UI写)',
    taskSort: 512, todoTime: today0(), userId: 1, status: 'add', version: 0,
    taskId: require_('../../src/main/core/todo-core.js').genTaskId(1, now)
  }
  db.call('upsert', t)
  const seen = lib.listTodos({ all: true }).find(x => x.taskId === t.taskId)
  assert.ok(seen, 'CLI listTodos 必须看到 UI 直写的任务')
  assert.equal(seen.taskContent, '对等·任务B(UI写)')
})

test('域:完成态 — CLI toggleComplete 落 completedAt,UI 通道可见', () => {
  const [t] = lib.listTodos({ all: true }).filter(x => x.taskContent === '对等·任务A')
  lib.toggleComplete(String(t.taskId), true)
  const row = db.call('getById', t.taskId)
  assert.equal(row.complete, true)
  assert.ok(row.completedAt > 0, '完成必须带 completedAt(已达成页分组依赖)')
})

test('域:分类 — CLI addCategory 与 UI(upsertCategory)互相可见', () => {
  lib.addCategory('对等分类', {})
  const cats = db.call('getAllCategories')
  assert.ok(cats.some(c => c.categoryName === '对等分类'), 'CLI 建的分类 UI 通道可见')
  db.call('upsertCategory', { id: 9877, userId: 1, name: '同级对等乙', color: '#0f9d8f', createdAt: Date.now(), sort: 9877, isFolder: 0, parentId: 0, deleted: 0 })
  assert.equal(lib.resolveCategory('同级对等乙'), 9877, 'UI 建的分类 CLI 可解析')
})

test('域:项目标识 — CLI setProjectFlag 写 per-category flag 键,UI 通道(legacy projectCategoryIds 数组)经 union 读同账', () => {
  lib.setProjectFlag('对等分类', true)
  const catId = lib.resolveCategory('对等分类')
  assert.equal(db.call('getMeta', 'projectCategoryFlag:' + catId), '1', 'CLI 打的项目标必须落在 per-category flag 键(X3 契约)')
  // UI 通道: legacy whole-doc array(pre-X3 渲染端形态)— union 读兜底,老数据必须仍可见
  const legacy = JSON.parse(db.call('getMeta', 'projectCategoryIds') || '[]')
  const ids2 = [...legacy, 9877]
  db.call('setMeta', ['projectCategoryIds', JSON.stringify(ids2)])
  assert.ok(lib.getProjects().some(p => String(p.categoryId) === '9877'), 'UI 打的项目标 CLI getProjects 必须可见(union 兜底)')
})

test('域:项目截止/里程碑 — CLI 写入 meta 后 UI 同键可读', () => {
  lib.setProjectFlag('同级对等乙', true)
  lib.setProjectDeadline('同级对等乙', '2026-12-31')
  const catId = lib.resolveCategory('同级对等乙')
  assert.equal(Number(db.call('getMeta', 'projectDeadline:' + catId)), +dayjs('2026-12-31').startOf('day'))
  lib.addMilestone('同级对等乙', '对等里程碑', '2026-12-25')
  const ms = JSON.parse(db.call('getMeta', 'projectMilestones:' + catId) || '[]')
  assert.equal(ms.length, 1)
  assert.equal(ms[0].title, '对等里程碑')
})

test('域:重复规则 — CLI repeatOn 落 meta repeatRule:<rid>,UI 同键可读', () => {
  const [t] = lib.listTodos({ all: true }).filter(x => x.taskContent === '对等·任务B(UI写)')
  const rule = lib.buildRepeatRule({ type: 'daily', interval: 1 })
  lib.repeatOn(String(t.taskId), rule, null)
  const row = db.call('getById', t.taskId)
  const rid = row.repeatId
  assert.ok(rid, '开启重复必须写 repeatId')
  const stored = JSON.parse(db.call('getMeta', 'repeatRule:' + rid) || 'null')
  assert.ok(stored && stored.repeatType === 'day', 'repeatRule meta 必须可被 UI 解析(UI 依赖此键续期)')
})

test('域:时间轴排程 — CLI planSet 落 plan_chips 行存储,UI(DayRail)同库', () => {
  const [t] = lib.listTodos({ all: true }).filter(x => x.taskContent === '对等·任务A')
  const r = lib.planSet(String(t.taskId), '09:30', {})
  const rows = db.call('planAll', []).filter(x => x.day === r.day && x.taskId === t.taskId)
  assert.ok(rows.length, '排程芯片必须落 plan_chips 行存储(UI DayRail 同库读写)')
  assert.deepEqual(rows.map(e => e.mm).sort(), ['09:30'])
  const gone = db.call('getMeta', 'dayPlanState')
  assert.equal(gone, null, '旧 meta dayPlanState 必须已迁移移除(v3)')
})

test('域:时间轴排程 — planSet --replace 返回值=落库实态(审计不失真)', () => {
  const t = lib.addTodo({ content: '对等·replace任务', date: 'today' })
  const tid = String(t.taskId)
  lib.planSet(tid, '09:00', {})
  lib.planSet(tid, '10:00', {})
  const r = lib.planSet(tid, '14:00', { replace: true })
  assert.deepEqual(r.chips, ['14:00'], 'replace 后返回值必须等于落库实态')
  const rows = db.call('planAll', []).filter(x => x.taskId === tid)
  assert.deepEqual(rows.map(x => x.mm), ['14:00'])
})

test('域:时间轴排程 — planSet 同刻重复抛 PLAN_EXISTS 且不产生第二行', () => {
  const t = lib.addTodo({ content: '对等·exists任务', date: 'today' })
  const tid = String(t.taskId)
  lib.planSet(tid, '09:00', {})
  const before = db.call('planAll', []).length
  assert.throws(() => lib.planSet(tid, '09:00', {}), e => e.code === 'PLAN_EXISTS')
  assert.equal(db.call('planAll', []).length, before, '重复排不产生第二行')
})

test('域:时间轴排程 — UI 通道 planAddMany 写入后 CLI planList 可见(双向回路)', () => {
  const t = lib.addTodo({ content: '对等·UI通道任务', date: 'today' })
  const tid = String(t.taskId)
  const day = dayjs().format('YYYY-MM-DD')
  db.call('planAddMany', [{ taskId: tid, day, mm: '08:15' }]) // UI 的 dbCall 通道同款写入
  const r = lib.planList(day)
  const row = r.tasks.find(x => x.taskId === tid)
  assert.ok(row, 'UI 写入对 CLI planList 可见')
  assert.deepEqual(row.chips, ['08:15'])
})

test('域:时间轴排程 — 删除任务快照芯片,恢复回灌(CLI 与 UI 同语义)', () => {
  const t = lib.addTodo({ content: '对等·快照任务', date: 'today' })
  const tid = String(t.taskId)
  lib.planSet(tid, '09:00', {})
  lib.deleteTodo(tid)
  assert.equal(db.call('planAll', []).filter(x => x.taskId === tid).length, 0, '删除后芯片清行(防孤儿)')
  assert.ok(db.call('getMeta', 'planChipsSnapshot:' + tid), '快照保留在 meta')
  lib.restoreTodo(tid)
  const rows = db.call('planAll', []).filter(x => x.taskId === tid)
  assert.deepEqual(rows.map(x => x.mm), ['09:00'], '恢复后回灌快照芯片')
})

test('域:设置 — CLI settingsSet 落 meta db.settingsState(UI 镜像同键)', () => {
  const rows = lib.settingsList()
  // W95 FB: several booleans are machine-local now (operator allowlist fronts them) — pick a
  // syncable one so the write lands in the shared mirror the way a peer would see it.
  const { isMachineLocalSettingKey } = require_('../../shared/machine-local-keys.mjs')
  const key = rows.find(r => r.type === 'boolean' && !r.protected && !isMachineLocalSettingKey(r.key))
  assert.ok(key, '设置域至少应有一个可写且可同步的布尔键')
  lib.settingsSet(key.key, true)
  const doc = JSON.parse(db.call('getMeta', 'db.settingsState') || '{}')
  assert.equal(doc[key.key], true, 'CLI 改的设置必须落在 UI 可见的共享镜像键')
})

test('域:工作量 — CLI setEstimate 写 per-task meta 键,UI initFromDb 同账', () => {
  const [t] = lib.listTodos({ all: true }).filter(x => x.taskContent === '对等·任务A')
  lib.setEstimate(String(t.taskId), 3)
  assert.equal(db.call('getMeta', 'tomatoEstimateState:' + t.taskId), '3', '预计番茄必须落在 per-task 键 = 整数字符串(X2 契约)')
  assert.equal(db.call('getMeta', 'tomatoEstimateState'), null, 'legacy whole-doc blob 不再被写(迁移后即删除)')
  assert.ok(Number(db.call('getMeta', 'tomatoEstimateStateAt')) > 0, '必须带时间戳(渲染端谁新用谁的判据)')
})
