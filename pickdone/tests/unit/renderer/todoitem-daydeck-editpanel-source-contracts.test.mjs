/**
 * Source contracts for TodoItem, DayDeck, TodoBoxView, EditPanel, RecycleBinView, QuickAdd,
 * RepeatDeleteModal, SearchView and main.js. Pure logic is extracted from the source via
 * [d5-ui-fixes] pure markers; template/CSS/async-flow rules are structural source assertions:
 *  - cross-day drop uses crossDayMovePatch (time-of-day survives; only touched fields revert)
 *  - DayDeck count/progress denominators include overdue items
 *  - batchDelete: one aggregated undo toast, no per-row deleteWithUndo
 *  - awaited dispatches surface failures with a toast and never toast success on failure
 *    (restoreFromBin, pickDate, repeatGroupInfo, computeViews)
 *  - a stale repeatGroupInfo response is discarded when the edited task changed mid-await
 *  - QuickAdd: picker clear maps to pickedDate = 0; the quiet prop gates the success toast
 *  - RepeatDeleteModal cleanupOrphanRule uses deleteMeta
 *  - SearchView sort applies regardless of keyword presence
 *  - theme tokens for the calendar dark override and tg-week color
 * Run: node --test tests/unit/renderer/todoitem-daydeck-editpanel-source-contracts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as crossDayMove from '../../../renderer/js/utils/crossDayMove.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

// Fake day-boundary helper: deterministic days as N * 86400000 (no real calendar needed)
const startOfDay = ts => Math.floor(ts / 86400000) * 86400000
const DAY = 86400000
const at = (n, hours) => n * DAY + hours * 3600000

/* ---------- #4 TodoItem: cross-day drag preserves time-of-day ---------- */

test('TodoItem crossDayMovePatch: time-of-day survives the move, day markers follow', () => {
  // [maint-0924 A1] the builder moved to utils/crossDayMove.js (shared with DayDeck.onDrop and
  // TodoBoxView.batchToday); the d5 contract is re-anchored on the shared module
  const { crossDayMovePatch } = crossDayMove
  const newDay = at(10, 0)
  const oldDay = at(9, 0)
  // todoTime 14:30 and reminder 08:00 anchored to the old day -> shift to the new day, same clock time
  const withTime = crossDayMovePatch({ dayStart: oldDay, todoTime: at(9, 14.5), reminderTime: at(9, 8) }, newDay, startOfDay)
  assert.deepEqual(withTime, { dayStart: newDay, todoTime: at(10, 14.5), reminderTime: at(10, 8) }, 'time-of-day preserved on the new day')
  // pure midnight day markers -> follow the new day (DayDeck parity)
  const markers = crossDayMovePatch({ dayStart: oldDay, todoTime: oldDay, reminderTime: oldDay }, newDay, startOfDay)
  assert.deepEqual(markers, { dayStart: newDay, todoTime: newDay, reminderTime: newDay })
  // todoTime on a third day -> re-anchored to the new day (keeps time-of-day; F2-P3 2026-10-18:
  // leaving it untouched let the DB's derived scheduledDay snap the move back on restart)
  const misaligned = crossDayMovePatch({ dayStart: oldDay, todoTime: at(5, 0) }, newDay, startOfDay)
  assert.deepEqual(misaligned, { dayStart: newDay, todoTime: newDay })
})

test('TodoItem: cross-day drop uses the patch builder and reverts the touched fields only', () => {
  const src = read('renderer/js/components/TodoItem.vue')
  assert.match(src, /crossDayMovePatch\(dragged, newDay, startOf\)/, 'onDrop must build the patch via crossDayMovePatch')
  assert.ok(!/patch: \{ dayStart: newDay, todoTime: newDay \}/.test(src), 'old todoTime=newDay wipe must stay deleted')
  assert.match(src, /crossDayRevertPatch\(dragged, patch\)/, 'revert restores only fields the patch touched (shared builder)')
  assert.match(src, /from '\.\.\/utils\/crossDayMove\.js'/, 'TodoItem imports the shared cross-day rules')
})

/* ---------- #14 DayDeck: header count includes the overdue bucket ---------- */

test('DayDeck: count and progress denominator include overdue items', () => {
  const src = read('renderer/js/components/DayDeck.vue')
  assert.match(src, /totalCountOf\(c\) \}\}/, 'header count must use totalCountOf')
  assert.match(src, /totalCountOf\(c\) \? doneOf\(c\) \/ totalCountOf\(c\)/, 'progress bar must use totalCountOf')
  assert.match(src, /totalCountOf \(card\) \{ return card\.all\.length \+ \(card\.overdue \? card\.overdue\.length : 0\) \}/, 'totalCountOf sums all + overdue')
})

/* ---------- #5 TodoBoxView: batch delete aggregates undo into one toast ---------- */

test('TodoBoxView batchDelete: one aggregated batchMoveWithUndo undo toast, closeAll, no per-row deleteWithUndo', () => {
  const src = read('renderer/js/views/TodoBoxView.vue')
  assert.ok(!src.includes("deleteWithUndo(this, this.$store, raw)"), 'per-row deleteWithUndo loop must stay deleted')
  assert.match(src, /import \{ batchMoveWithUndo, isRepeatTask \} from '\.\.\/utils\/confirm\.js'/, 'batchMoveWithUndo import kept + shared isRepeatTask (undo-delete single-source round)')
  const idxCloseAll = src.indexOf('this.$message.closeAll()', src.indexOf('async batchDelete'))
  const idxBatch = src.indexOf('batchMoveWithUndo(this', src.indexOf('async batchDelete'))
  // F-C1: rows are deleted via ONE deleteTodosMany dispatch (one snapshot push / one putMany),
  // not a per-row deleteTodo loop
  const idxDel = src.indexOf("dispatch('todo/deleteTodosMany', plain)", src.indexOf('async batchDelete'))
  assert.ok(idxCloseAll > -1 && idxBatch > -1 && idxDel > -1, 'batchDelete deletes rows, closes toasts, shows one undo')
  assert.ok(idxDel < idxCloseAll && idxCloseAll < idxBatch, 'order: delete rows -> closeAll -> single batch undo toast')
  assert.match(src, /msgDeleted/, 'aggregated toast uses the statsC.TodoBox.msgDeleted label')
})

/* ---------- #1/#13 EditPanel: restoreFromBin error path + repeatGroupInfo race ---------- */

test('EditPanel restoreFromBin: await wrapped in try/catch, error toast, item kept in bin', () => {
  // structure-size ratchet: the impl moved verbatim to editpanel/binRestore.js; anchors follow the move
  const src = read('renderer/js/components/editpanel/binRestore.js')
  const body = src.slice(src.indexOf('export async function restoreFromBin'), src.indexOf('addSub ('))
  // todo/restoreFromRecycle entry (chip snapshot backfill + deletedAt reset + B5 guard);
  // the try/catch contract this test pins is unchanged.
  assert.match(body, /try \{[\s\S]*await ctx\.\$store\.dispatch\('todo\/restoreFromRecycle'[\s\S]*\} catch \(e\) \{/, 'dispatch is awaited inside try/catch')
  assert.match(body, /statsC\.RecycleBin\.restoreFailedMsg/, 'failure reuses the restore-failed i18n key')
  assert.match(body, /return/, 'failure returns early: success toast + hydrate skipped, item stays in bin')
})

test('EditPanel repeatGroupInfo: stale response discarded when the edited task changed mid-await', () => {
  // maint/dw-arch 2026-09-24 (D1 knife 3): the impl moved verbatim to edit-panel/repeat.js;
  // anchors follow the move (same capture -> await -> guarded apply order)
  const src = read('renderer/js/components/edit-panel/repeat.js')
  const body = src.slice(src.indexOf('export async function repeatGroupInfo'))
  const idCap = body.indexOf('const taskId = ctx.e.taskId')
  const awaitPos = body.indexOf('await window.todoAPI.dbCall')
  const guard = body.indexOf('ctx.e.taskId === taskId')
  assert.ok(idCap > -1 && awaitPos > -1 && guard > -1, 'id captured before await, guard after')
  assert.ok(idCap < awaitPos && awaitPos < guard, 'capture -> await -> guarded apply order')
  assert.match(read('renderer/js/components/EditPanel.vue'), /repeatGroupInfo \(\) \{ return repeat\.repeatGroupInfo\(this\) \}/, 'component delegates repeatGroupInfo')
})

/* ---------- #2/#3 RecycleBinView: pickDate await/catch, tabindex watcher ---------- */

test('RecycleBinView pickDate: awaited dispatch, success only on success, error toast on failure', () => {
  const src = read('renderer/js/views/RecycleBinView.vue')
  const body = src.slice(src.indexOf('async pickDate'), src.indexOf('openEdit ('))
  assert.ok(body.includes('async pickDate'), 'pickDate is async')
  // [restore single-path fix] pickDate restores through todo/restoreFromRecycle (dayPatch), not bare updateTodoFields
  assert.match(body, /try \{[\s\S]*await this\.\$store\.dispatch\('todo\/restoreFromRecycle'[\s\S]*\} catch/, 'dispatch awaited in try/catch')
  const okPos = body.indexOf('restoredToDate')
  const awaitPos = body.indexOf('await ctx.$store.dispatch')
  const catchPos = body.indexOf('} catch')
  assert.ok(awaitPos < okPos && okPos < catchPos, 'success toast only after a successful await')
  assert.match(body, /restoreFailedMsg/, 'failure shows the restore-failed error toast')
})

test('RecycleBinView: rc-pick tabindex patch runs via watcher on list, not just mounted', () => {
  const src = read('renderer/js/views/RecycleBinView.vue')
  assert.match(src, /pinPickTabindex \(\)/, 'patch extracted into pinPickTabindex method')
  assert.match(src, /watch: \{[\s\S]*list \(\) \{ this\.pinPickTabindex\(\) \}/, 'list watcher reruns the patch for later-rendered rows')
  const mounted = src.slice(src.indexOf('mounted ()'), src.indexOf('watch:'))
  assert.match(mounted, /this\.pinPickTabindex\(\)/, 'mounted calls the same method')
})

/* ---------- #9/#10 QuickAdd: picker clear contract, quiet mode ---------- */

test('QuickAdd onCalPick: picker clear maps to pickedDate = 0 (no date), not null', () => {
  const src = read('renderer/js/components/QuickAdd.vue')
  assert.match(src, /onCalPick \(ts\) \{[\s\S]*this\.pickedDate = ts \|\| 0/, 'clear -> 0 = explicitly no date (chip-clear contract)')
  assert.ok(!/this\.pickedDate = ts \|\| null/.test(src), 'null mapping removed (would re-schedule via NL parse/today)')
})

test('QuickAdd quiet prop gates the success toast; QuickAddPage opts in', () => {
  const qa = read('renderer/js/components/QuickAdd.vue')
  assert.match(qa, /props: \{ quiet: \{ type: Boolean, default: false \} \}/, 'quiet prop declared')
  assert.match(qa, /if \(!this\.quiet\) this\.\$message\.success\(msg\)/, 'toast gated by quiet')
  const page = read('renderer/js/views/QuickAddPage.vue')
  assert.match(page, /<quick-add ref="qa" quiet @created="onCreated"\/>/, 'standalone window passes quiet')
})

/* ---------- #17 main.js: periodic computeViews dispatches have .catch ---------- */

test('main.js: every remaining todo/computeViews dispatch catches rejections', () => {
  const src = read('renderer/js/main.js')
  const hits = src.match(/store\.dispatch\('todo\/computeViews'\)[^\n]*/g) || []
  // The per-write dispatches are gone (views are a getter). What is left is the day-rollover tick,
  // which still owns todayTimestamp + the daily recycle purge — and it must never throw a rejection.
  assert.ok(hits.length >= 1, 'the day-tick dispatch is present')
  for (const h of hits) assert.match(h, /\.catch\(/, `dispatch must carry .catch: ${h}`)
})

/* ---------- #18 RepeatDeleteModal: deleteMeta instead of setMeta('') ---------- */

test('RepeatDeleteModal cleanupOrphanRule: uses deleteMeta', () => {
  const src = read('renderer/js/components/RepeatDeleteModal.vue')
  // U-2: deleteMeta takes the BARE key string (the array form bound as positional params and always
  // threw); the implementation now lives in utils/repeat.js cleanupOrphanRepeatRule, the modal delegates
  assert.match(src, /cleanupOrphanRepeatRule/, 'modal delegates to the shared util')
  const util = read('renderer/js/utils/repeat.js')
  assert.match(util, /dbCall\('deleteMeta', 'repeatRule:' \+ rid\)/, 'orphan rule meta is deleted with the bare key string')
  assert.ok(!util.includes("dbCall('setMeta', ['repeatRule:' + rid, ''])"), 'setMeta empty-string tombstone removed')
})

/* ---------- #6/#11/#12/#15/#16 CSS tokens, CSV counts, search sort ---------- */

test('CalendarView: dark override for fc-day-today and lunar text uses token', () => {
  const src = read('renderer/js/views/CalendarView.vue') + read('renderer/js/views/calendarView.css') // structure-size ratchet: styles moved verbatim
  // [re-anchor 2026-12-04] the dark today-cell wash moved from the indigo rgba literal to the
  // --brand-light token (brand tint in both themes) - the override itself must still exist
  assert.match(src, /html\[data-theme="dark"\] \.cal-fc\.fc \.fc-day-today \{ background: var\(--brand-light\); \}/, 'dark today-cell override present')
  assert.match(src, /\.lunar\{margin-left:5px;color:var\(--text-3, #9b9b9b\)/, 'lunar color uses text-3 token')
})

test('TodoGroups: tg-week color uses text-2 token', () => {
  const src = read('renderer/js/components/TodoGroups.vue')
  assert.match(src, /\.tg-week \{ color: var\(--text-2, #5f6368\)/, 'week label uses text-2 token (dark-theme safe)')
})

test('SearchView: sort applies regardless of keyword presence', () => {
  const src = read('renderer/js/views/SearchView.vue')
  assert.ok(!src.includes("if (this.q.trim()) list.sort"), 'keyword-gated sort removed')
  // the unconditional sort is now NaN-safe (missing todoTime treated as 0, createTime as the
  // tiebreaker — bare subtraction made NaN and Array.sort shuffled those rows)
  assert.match(src, /\n\s*list\.sort\(\(a, b\) => \(numOr\(b\.todoTime, 0\) - numOr\(a\.todoTime, 0\)\) \|\| \(numOr\(a\.createTime, 0\) - numOr\(b\.createTime, 0\)\)\)/,
    'sort runs unconditionally (NaN-safe, createTime tiebreak)')
})
