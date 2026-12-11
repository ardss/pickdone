// Consolidated unit suite (components, 25 pure modules).
import { afterAll, beforeAll, describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readFileSync as __u0_readFileSync } from "node:fs"
import { attachmentUrlPresent as __u1_attachmentUrlPresent } from "../../../renderer/js/utils/attachmentRefs.js"
import { readFileSync as __u2_readFileSync } from "node:fs"
import { createSaveQueue as __u3_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { createRequire as __u4_createRequire } from "module"
import { readFileSync as __u5_readFileSync } from "node:fs"
import { unestimatedCount as __u6_unestimatedCount, dayPlannedLoad as __u6_dayPlannedLoad, loadLevel as __u6_loadLevel } from "../../../renderer/js/utils/loadWarn.js"
import { readFileSync as __u7_readFileSync } from "node:fs"
import { visibleNavRoutes as __u7_visibleNavRoutes } from "../../../renderer/js/utils/nav-gate.js"
import { readFileSync as __u8_readFileSync } from "node:fs"
import { parse as __u8_parse, compileTemplate as __u8_compileTemplate } from "@vue/compiler-sfc"
import { readFileSync as __u9_readFileSync } from "node:fs"
import { readFileSync as __u10_readFileSync } from "node:fs"
import { readFileSync as __u11_readFileSync } from "node:fs"
import { readFileSync as __u12_readFileSync } from "node:fs"
import { projectIdFromLegacy as __u12_projectIdFromLegacy, projectKey as __u12_projectKey, taskProjectKey as __u12_taskProjectKey, createLegacyProjectRecord as __u12_createLegacyProjectRecord, parseProjectRecord as __u12_parseProjectRecord, quarantinedLegacyProjects as __u12_quarantinedLegacyProjects } from "../../../shared/project-v2.mjs"
import { readFileSync as __u13_readFileSync } from "node:fs"
import { readFileSync as __u14_readFileSync, readdirSync as __u14_readdirSync } from "node:fs"
import { readFileSync as __u15_readFileSync } from "node:fs"
import { readFileSync as __u16_readFileSync } from "node:fs"
import { readFileSync as __u19_readFileSync } from "node:fs"
import { readFileSync as __u22_readFileSync } from "node:fs"
import { isDarkNow as __u22_isDarkNow, themeLabelKey as __u22_themeLabelKey, toggleThemeMode as __u22_toggleThemeMode } from "../../../renderer/js/components/side-nav/themeToggle.js"
import { readFileSync as __u23_readFileSync } from "node:fs"

describe("depview-connect-mode-keyboard", () => {
  const readFileSync = __u0_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const depVue = readFileSync(path.join(ROOT, 'renderer/js/components/DepView.vue'), 'utf8')

  /* ---------------- connect mode entry ---------------- */

  test('DepView: card keydown is routed through a single handler (no bare enter=openEdit binding)', () => {
    assert.match(depVue, /@keydown="onCardKeydown\(t, \$event\)"/)
    assert.ok(!depVue.includes('@keydown.enter.prevent="openEdit(t)"'),
      'plain Enter must be handled inside onCardKeydown so connect mode can claim it')
  })

  test('DepView: connect mode entered via `c` or Ctrl/Cmd+Enter; plain Enter still opens edit', () => {
    const fn = depVue.match(/onCardKeydown \(t, e\) \{[\s\S]*?\n {4}\},/)[0]
    // entry keys
    assert.match(fn, /e\.key === 'c' \|\| e\.key === 'C'/)
    assert.match(fn, /e\.ctrlKey \|\| e\.metaKey\) this\.startConnect\(t\)/)
    assert.match(fn, /this\.startConnect\(t\)/)
    // preserved behavior: non-connect plain Enter -> openEdit
    assert.match(fn, /else this\.openEdit\(t\)/)
  })

  test('DepView: in connect mode Enter confirms / Tab+arrows move target / Esc cancels', () => {
    const fn = depVue.match(/onCardKeydown \(t, e\) \{[\s\S]*?\n {4}\},/)[0]
    const connectBranch = fn.slice(0, fn.indexOf("if (this.connectSrc)") + 900)
    assert.match(fn, /k === 'Escape'\) \{ e\.preventDefault\(\); this\.cancelConnect\(\)/)
    assert.match(fn, /k === 'Tab'\) \{ e\.preventDefault\(\); this\.moveConnectTarget\(e\.shiftKey \? -1 : 1\)/)
    assert.match(fn, /k === 'ArrowRight' \|\| k === 'ArrowDown'/)
    assert.match(fn, /k === 'ArrowLeft' \|\| k === 'ArrowUp'/)
    assert.match(fn, /k === 'Enter'\) \{ e\.preventDefault\(\); this\.confirmConnect\(\)/)
    assert.ok(connectBranch.length > 0)
  })

  /* ---------------- reuse of the drag-drop write path (incl. cycle rejection) ---------------- */

  test('DepView: confirmConnect reuses addDependency - the same method onDrop calls', () => {
    const confirm = depVue.match(/confirmConnect \(\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(confirm, /this\.addDependency\(tg, src\.taskId, src, tg\)/,
      'keyboard confirm must reuse addDependency, not duplicate the write logic')
    // addDependency itself carries the cycle check and is shared with onDrop
    const add = depVue.match(/addDependency \(target, prereqId, prereqTask, dependentTask\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(add, /cycleErr/, 'cycle rejection lives inside the shared addDependency')
    assert.match(depVue, /side === 'right'\) this\.addDependency/, 'mouse drop path unchanged')
    assert.match(depVue, /else this\.addDependency/, 'mouse drop path unchanged (left half)')
  })

  test('DepView: Esc can always exit - card handler + wrap-level fallback + cancel resets state', () => {
    assert.match(depVue, /@keydown\.esc="cancelConnect"/, 'wrap-level Esc fallback')
    const cancel = depVue.match(/cancelConnect \(\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(cancel, /this\.connectSrc = ''/)
    assert.match(cancel, /this\.connectTargetIdx = 0/)
  })

  test('DepView: mouse paths not broken - click still opens edit outside connect mode', () => {
    const click = depVue.match(/onCardClick \(t\) \{[^\n]*\}/)[0]
    assert.match(click, /this\.cancelConnect\(\); return/)
    assert.match(click, /this\.openEdit\(t\)/)
  })

  /* ---------------- visual state + accessibility ---------------- */

  test('DepView: connect mode highlights source and target via dedicated classes', () => {
    assert.match(depVue, /'depv-task--connect-src': connectSrc === t\.taskId/)
    assert.match(depVue, /'depv-task--connect-target': !!connectSrc && connectSrc !== t\.taskId && connectTargetId === t\.taskId/)
    // [re-anchor] the component's global styles were extracted verbatim to dep-view/depView.css
    // (structure-size ratchet); the highlight rules live there now.
    const css = readFileSync(path.join(ROOT, 'renderer/js/components/dep-view/depView.css'), 'utf8')
    assert.match(css, /\.depv-task--connect-src \{/)
    assert.match(css, /\.depv-task--connect-target \{/)
  })

  test('DepView: connect mode hint is announced (role=status + aria-live=polite) and v-if gated', () => {
    const hint = depVue.match(/<div v-if="connectSrc" class="depv-connect"[\s\S]*?<\/div>/)[0]
    assert.match(hint, /role="status"/)
    assert.match(hint, /aria-live="polite"/)
    assert.match(hint, /\$t\('statsA\.DepView\.connectHint'/)
  })

  test('DepView: connect-mode target navigation wraps and never targets the source itself', () => {
    const move = depVue.match(/moveConnectTarget \(delta\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(move, /% n/, 'index math must wrap')
    const targets = depVue.match(/connectTargets \(\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(targets, /t\.taskId !== this\.connectSrc/, 'source card excluded from targets')
    const id = depVue.match(/connectTargetId \(\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(id, /% tg\.length/, 'target id lookup is bounds-safe')
  })

  test('DepView: keyboard context menu (Shift+F10) reaches the same taskContextMenu with remove-dep extras', () => {
    const fn = depVue.match(/onCardKeydown \(t, e\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(fn, /e\.key === 'F10' && e\.shiftKey/)
    assert.match(fn, /this\.taskContextMenu\(t, e\)/)
    assert.match(depVue, /@contextmenu="taskContextMenu\(t, \$event\)"/, 'mouse contextmenu binding intact')
    assert.match(depVue, /removeDep/, 'remove-prerequisite menu entries still wired')
  })

  test('DepView: connect mode auto-cancels when the source card leaves the scope', () => {
    assert.match(depVue, /this\.connectSrc && !this\.inScope\.some\(x => x\.taskId === this\.connectSrc\)\) this\.cancelConnect\(\)/)
  })

  /* ---------------- i18n bilingual parity ---------------- */

  test('i18n: connectHint exists in both languages with the {a} placeholder', async () => {
    const dir = path.join(ROOT, 'renderer/js/i18n/locales')
    const load = async f => (await import(pathToFileURL(path.join(dir, f)).href)).default
    const enA = await load('en-US-A.js')
    const zhA = await load('zh-CN-A.js')
    assert.ok(enA.statsA.DepView.connectHint, 'en-US connectHint')
    assert.ok(zhA.statsA.DepView.connectHint, 'zh-CN connectHint')
    assert.match(enA.statsA.DepView.connectHint, /\{a\}/)
    assert.match(zhA.statsA.DepView.connectHint, /\{a\}/)
  })

  test('i18n: zh-CN-A and en-US-A shards keep full flattened key parity', async () => {
    const dir = path.join(ROOT, 'renderer/js/i18n/locales')
    const load = async f => (await import(pathToFileURL(path.join(dir, f)).href)).default
    const flat = (o, pre = '') => Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === 'object' ? flat(v, `${pre}${k}.`) : [`${pre}${k}`]).sort()
    const e = flat(await load('en-US-A.js'))
    const z = flat(await load('zh-CN-A.js'))
    assert.deepEqual(e, z)
  })
})

describe("editpanel-delete-from-disk-filterview-window", () => {
  const attachmentUrlPresent = __u1_attachmentUrlPresent
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

  test('EditPanel: deleteFromDisk re-checks the row in todoList AND recycleList', () => {
    // [re-anchor] removeFile/deleteFromDisk moved verbatim to edit-panel/attachments.js (structure-size
    // ratchet); the row lookup now goes through the `ctx` component reference instead of `this`.
    const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/edit-panel/attachments.js'), 'utf8')
    const block = src.match(/const deleteFromDisk = \(\) => \{[\s\S]*?\n {4}\}/)
    assert.ok(block, 'deleteFromDisk block not found')
    assert.ok(/todoList\.concat\(ctx\.\$store\.state\.todo\.recycleList\)\.find/.test(block[0]),
      'the row lookup must cover recycleList too (task deleted to bin during the undo window)')
    assert.ok(/attachmentUrlPresent\(row, item\.url\)/.test(block[0]),
      'the attachmentUrlPresent guard must stay')
  })

  test('attachmentRefs: a recycle-bin row still counts as present (fail-safe stays)', () => {
    const row = { image: JSON.stringify([{ url: 'app://f/a.png' }]), files: '[]' }
    assert.equal(attachmentUrlPresent(row, 'app://f/a.png'), true)
    assert.equal(attachmentUrlPresent(null, 'app://f/a.png'), false)
    assert.equal(attachmentUrlPresent({ image: 'not json' }, 'app://f/x.png'), true, 'malformed JSON counts as present')
  })

  test('FilterView: the smart-list window clock is reactive (todayTimestamp), not a bare Date.now()', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/FilterView.vue'), 'utf8')
    const listComputed = src.match(/list \(\) \{[\s\S]*?\n {4}\},/)
    assert.ok(listComputed, 'FilterView list computed not found')
    const body = listComputed[0]
    assert.ok(/todayTimestamp/.test(body), 'the window must derive from the reactive todo.todayTimestamp')
    assert.ok(!/isoWeekEnd\(Date\.now\(\)\)/.test(body) && !/today0\(\)/.test(body),
      'no bare non-reactive clock calls left in the window')
  })
})

describe("editpanel-esc-reminders-subtasks-deps-contracts", () => {
  const readFileSync = __u2_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const PARENT = read('renderer/js/components/EditPanel.vue')
  // [re-anchor] the panel shell helpers were extracted (structure-size ratchet)
  const HYDRATE = read('renderer/js/components/editpanel/hydrate.js')
  const PANEL_SETUP = read('renderer/js/components/editpanel/panelSetup.js')
  const REMINDERS = read('renderer/js/components/edit-panel/EpReminders.vue')
  const SUBTASKS = read('renderer/js/components/edit-panel/EpSubtasks.vue')
  const DEPS = read('renderer/js/components/edit-panel/EpDependencies.vue')

  /** Extract the "[h7-fixes] pure-start ... pure-end" block from a source file and evaluate it. */
  function extractPure (src, file) {
    const s = src.indexOf('[h7-fixes] pure-start')
    assert.ok(s >= 0, `pure block not found in ${file}`)
    const codeStart = src.indexOf('*/', s) + 2
    const codeEnd = src.indexOf('[h7-fixes] pure-end')
    const exports = {}
    // eslint-disable-next-line no-new-func
    new Function('exports', src.slice(codeStart, codeEnd) + '\nObject.assign(exports, { sameTask })')(exports)
    return exports
  }

  /* ---------------- 1. [P1] EpReminders resets on cross-task switch ---------------- */

  test('EpReminders has a reset() that collapses the popover and clears rows', () => {
    assert.match(REMINDERS, /reset \(\) \{[\s\S]*?this\.remindOpen = false[\s\S]*?this\.remindRows = \[\]/)
  })

  test('EpReminders watches task.taskId to trigger the reset (panel stays open across hydrate)', () => {
    assert.match(REMINDERS, /watch: \{[\s\S]*?'task\.taskId' \(\) \{ this\.reset\(\) \}/)
  })

  test('EditPanel hydrate() replaces the task object (so the child watcher fires on switch)', () => {
    // 2026-10-02: hydrate snapshots from the LIVE store row when it exists (deep-water J2 fix),
    // so the whole-object assignment now goes through the shaped snapshot — same contract: `this.e`
    // is replaced wholesale, never mutated in place. [re-anchor] snapshot shaping moved to
    // editpanel/hydrate.js; the parent assigns the returned `shaped.snap`.
    assert.match(PARENT, /this\.e = shaped\.snap/)
    assert.match(HYDRATE, /return \{ snap, keySeq \}/)
  })

  /* ---------------- 2. [P2] undo must not cross tasks ---------------- */

  test('pure helpers — sameTask rejects empty/changed task ids', () => {
    const { sameTask } = extractPure(REMINDERS, 'EpReminders.vue')
    assert.equal(sameTask('t1', 't1'), true)
    assert.equal(sameTask('t2', 't1'), false)
    assert.equal(sameTask(null, 't1'), false)
    assert.equal(sameTask(undefined, 't1'), false)
  })

  test('EpReminders.removeRemindRow undo captures the taskId and bails on mismatch', () => {
    assert.match(REMINDERS, /removeRemindRow \(i\) \{[\s\S]*?const tid = this\.task && this\.task\.taskId/)
    const undo = REMINDERS.slice(REMINDERS.indexOf('removeRemindRow'))
    assert.match(undo, /if \(!sameTask\(this\.task && this\.task\.taskId, tid\)\) return/)
  })

  /* ---------------- 3. [A7] removal + undo place rows by REFERENCE (stale-index-proof) ---------------- */

  test('EpReminders.removeRemindRow splices via indexOf on the row object (rapid-click safe)', () => {
    // [A7 fix] the captured v-for index goes stale when an earlier row is removed first; both the
    // delete and the undo now locate the row by reference (EditPanel.delSub precedent), replacing
    // the old clampInsertIndex band-aid which still re-inserted at a stale position.
    const body = REMINDERS.match(/removeRemindRow \(i\) \{[\s\S]*?\r?\n {4}\},/)[0]
    assert.match(body, /const at = this\.remindRows\.indexOf\(row\)/)
    assert.doesNotMatch(body, /splice\(i, 1\)/)
    assert.doesNotMatch(body, /clampInsertIndex/)
    assert.doesNotMatch(body, /splice\(i, 0, row\)/)
  })

  /* ---------------- 4. [P2] EpSubtasks stable row keys ---------------- */

  test('EpSubtasks rows key off the stable _key (pure, no index fallback), not bare :key="i"', () => {
    // [W26] the text+index fallback key is gone — every row is guaranteed a minted `_key`
    assert.match(SUBTASKS, /:key="s\._key"/)
    assert.doesNotMatch(SUBTASKS, /s\.text \+ '_' \+ i/)
    assert.doesNotMatch(SUBTASKS, /:key="i"/)
  })

  test('EditPanel mints _key on hydrate and addSub; serializes subtasks with _key stripped', () => {
    // [re-anchor] hydrate-time minting moved to editpanel/hydrate.js (buildPanelSnapshot loops
    // the passed subList and returns the advanced keySeq; the parent stores it back).
    assert.match(HYDRATE, /for \(const sub of subList\) \{ if \(sub && sub\._key == null\) sub\._key = \+\+keySeq \}/)
    assert.match(PARENT, /this\._subKeySeq = shaped\.keySeq/)
    assert.match(PARENT, /this\.subList\.push\(\{ text, checked: false, _key: \+\+this\._subKeySeq \}\)/)
    // _key is render-only: it must never leak into the persisted subtasks JSON
    // (regex window widened: the drain patch now wraps the value in a `subtasks: { ... }` group)
    assert.match(PARENT, /subtasks: JSON\.stringify\(this\.subList\.map\(\(\{ _key, \.\.\.rest \}\) => rest\)\)/)
  })

  /* ---------------- 5. [P2] EpDependencies stays expanded after addPred ---------------- */

  test('addPred no longer force-collapses the popover (symmetric with rmPred)', () => {
    const addPred = DEPS.slice(DEPS.indexOf('addPred (id)'), DEPS.indexOf('rmPred (id)'))
    assert.ok(!addPred.includes('this.depOpen = false'), 'addPred must not close the popover')
  })

  test('rmPred also keeps the popover open (multi-select symmetry)', () => {
    const rmPred = DEPS.slice(DEPS.indexOf('rmPred (id)'))
    assert.ok(!rmPred.includes('this.depOpen = false'), 'rmPred must not close the popover')
  })

  /* ---------------- 6. [P2] EpDependencies ARIA: group, not listbox/option ---------------- */

  test('deps popover is a group; rows no longer masquerade as listbox options', () => {
    assert.match(DEPS, /class="ep-cat-pop" role="group"/)
    assert.doesNotMatch(DEPS, /role="listbox"/)
    assert.doesNotMatch(DEPS, /role="option"/)
    // candidate rows stay keyboard-operable as buttons
    assert.match(DEPS, /class="ep-cat-opt" role="button"/)
  })

  /* ---------------- 7. [P2] EditPanel Esc priority: inner popovers -> preview -> panel ---------------- */

  test('Esc closes the inner popovers first, then the image preview, then the panel', () => {
    // [re-anchor] the Esc routing moved verbatim to editpanel/panelSetup.js (escKeydownGuard);
    // the parent mounts it. Same ordering contract.
    const start = PANEL_SETUP.indexOf('export function escKeydownGuard')
    const handler = PANEL_SETUP.slice(start)
    const idxCat = handler.indexOf('ctx.catOpen = false')
    const idxRemind = handler.indexOf('rem.remindOpen = false')
    const idxDep = handler.indexOf('dep.depOpen = false')
    const idxPreview = handler.indexOf('ctx.previewImg = null')
    // D6-F1: panel close now routes through closeEditCleanup (empty inline-created task cleanup)
    const idxPanel = handler.indexOf("dispatch('ui/closeEditCleanup')")
    for (const [name, idx] of [['catOpen', idxCat], ['remindOpen', idxRemind], ['depOpen', idxDep]]) {
      assert.ok(idx >= 0, `Esc handler must close ${name}`)
      assert.ok(idx < idxPreview, `${name} must close before the image preview`)
    }
    assert.ok(idxCat < idxRemind && idxRemind < idxDep, 'inner popovers checked before the preview')
    assert.ok(idxPreview >= 0 && idxPreview < idxPanel, 'preview closes before the panel')
    assert.match(PARENT, /this\._onKeydown = panelSetup\.escKeydownGuard\(this\)/)
  })

  test('EditPanel holds refs for the reminder/dependency children (Esc + future ref control)', () => {
    assert.match(PARENT, /<ep-reminders ref="remindBlock"/)
    assert.match(PARENT, /<ep-dependencies ref="depBlock"/)
  })
})

describe("editpanel-save-queue", () => {
  const createSaveQueue = __u3_createSaveQueue
  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeStore () {
    const calls = []
    return {
      calls,
      failNext: false,
      async dispatch (type, payload) {
        calls.push({ type, payload })
        if (this.failNext) { this.failNext = false; throw new Error('db down') }
        return payload
      }
    }
  }

  function makeQueue (store, overrides = {}) {
    const flags = { failNext: false }
    const q = createSaveQueue(store, {
      getTaskId: () => overrides.taskId(),
      debounceMs: 0,
      dirtyPatchFor: k => ({
        subtasks: { subtasks: JSON.stringify(['a']) },
        imgs: { image: JSON.stringify(['pic.png']) },
        files: { files: JSON.stringify([]) },
        preds: { predecessors: '["t1"]' }
      }[k]),
      onSaving: v => flags.saving = v,
      onDone: () => { flags.failed = false },
      onFail: () => { flags.failed = true },
      ...overrides
    })
    q.boot()
    return { q, flags }
  }

  test('queueSave merges the immediate patch with dirty-flag fields at fire time and drains the flags', async () => {
    const store = makeStore()
    const { q } = makeQueue(store, { taskId: () => 'task-1' })
    q.markDirty('subtasks')
    q.queueSave({ todoTime: 123 })
    await sleep(10)
    assert.equal(store.calls.length, 1)
    assert.equal(store.calls[0].type, 'todo/updateTodoFields')
    assert.deepEqual(store.calls[0].payload, {
      taskId: 'task-1',
      patch: { todoTime: 123, subtasks: JSON.stringify(['a']) }
    })
    // flags drained: a follow-up flush has nothing to send
    q.flushSave()
    await sleep(5)
    assert.equal(store.calls.length, 1, 'no second dispatch after drain')
  })

  test('queueSave snapshots the taskId at enqueue time; a task switch drops the stale-owner dirty flags', async () => {
    const store = makeStore()
    let id = 'task-A'
    const { q } = makeQueue(store, { taskId: () => id })
    q.markDirty('imgs')
    q.queueSave({})
    id = 'task-B' // hydrate switches the task before the debounce fires
    await sleep(10)
    // [contract update — w46 F1 stale-owner guard] the flags were marked for task-A; draining them
    // at fire time would serialize them via dirtyPatchFor — which reads the CURRENT panel lists —
    // and misattribute A's edits onto B. The guard now DROPS the stale flags (console.warn) and the
    // empty pending entry for A is not dispatched: no cross-task write happens at all.
    assert.equal(store.calls.length, 0, 'stale-owner dirty flags are dropped, never written onto task-B')
  })

  test('queueSave dispatch failure surfaces onFail and restores the drained flags (failed batches retry like flushSave)', async () => {
    const store = makeStore()
    const { q, flags } = makeQueue(store, { taskId: () => 'task-1' })
    store.failNext = true
    q.markDirty('files')
    q.queueSave({})
    await sleep(10)
    assert.equal(flags.failed, true)
    // flags were drained before dispatch but restored on failure -> a later flush retries them
    q.flushSave()
    await sleep(5)
    assert.equal(store.calls.length, 2, 'the failed batch is retried, not dropped')
    assert.equal(store.calls[1].payload.patch.files, JSON.stringify([]))
  })

  test('flushSave dispatches dirty fields only; failure restores the drained keys for a later retry', async () => {
    const store = makeStore()
    const { q, flags } = makeQueue(store, { taskId: () => 'task-1' })
    q.markDirty('subtasks')
    q.markDirty('preds')
    store.failNext = true
    q.flushSave()
    await sleep(5)
    assert.equal(flags.failed, true)
    assert.deepEqual(store.calls[0].payload.patch, { subtasks: JSON.stringify(['a']), predecessors: '["t1"]' })
    // retry path: flags restored -> the next queueSave persists them (merged with the new patch)
    q.queueSave({ todoTime: 9 })
    await sleep(10)
    assert.deepEqual(store.calls[1].payload.patch, {
      todoTime: 9,
      subtasks: JSON.stringify(['a']),
      predecessors: '["t1"]'
    })
    assert.equal(flags.failed, false, 'onDone clears the failure banner')
  })

  test('takeDirty(keysFilter) drains ONLY the listed keys; unlisted flags survive for a later flush', () => {
    const store = makeStore()
    const { q } = makeQueue(store, { taskId: () => 'task-1' })
    q.markDirty('subtasks')
    q.markDirty('preds')
    const patch = q.takeDirty(['subtasks', 'imgs', 'files'])
    assert.deepEqual(patch, { subtasks: JSON.stringify(['a']) }, 'preds excluded from the restore patch')
    // preds flag must survive: a later flush persists it instead of silently dropping the edit
    q.flushSave()
    return sleep(5).then(() => {
      assert.equal(store.calls.length, 1, 'surviving preds flag reached the store on the next flush')
      assert.deepEqual(store.calls[0].payload.patch, { predecessors: '["t1"]' })
    })
  })

  test('flush before boot is a silent no-op (immediate watchers fire before created)', () => {
    const store = makeStore()
    const q = createSaveQueue(store, { getTaskId: () => 'task-1', debounceMs: 0, dirtyPatchFor: () => ({}) })
    q.markDirty('subtasks')
    q.flushSave()
    assert.equal(store.calls.length, 0)
    q.boot()
    q.markDirty('subtasks')
    q.flushSave()
    return sleep(5).then(() => assert.equal(store.calls.length, 1))
  })

  test('queueSave with an empty task id never dispatches (enqueue-time null guard)', async () => {
    const store = makeStore()
    const { q } = makeQueue(store, { taskId: () => null })
    q.queueSave({ todoTime: 1 })
    await sleep(10)
    assert.equal(store.calls.length, 0)
  })
})

describe("epreminders-midnight-wrap", () => {
  const createRequire = __u4_createRequire
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  const mmToHHmm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')

  // Extract the shipped addRemindRow body from the SFC (compile it, not a re-typed copy)
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/edit-panel/EpReminders.vue'), 'utf8')
  const start = src.indexOf('addRemindRow () {')
  assert.ok(start > -1, 'addRemindRow found in EpReminders.vue')
  const bodyStart = src.indexOf('{', start) + 1
  const end = src.indexOf('\n    },', bodyStart)
  assert.ok(end > bodyStart, 'addRemindRow body closed')
  const makeAddRemindRow = new Function('dayjs', 'mmToHHmm',
    'return function addRemindRow () {' + src.slice(bodyStart, end) + '\n}'
  )(dayjs, mmToHHmm)

  const DAY = 86400000
  const DAY0 = dayjs().startOf('day').valueOf()

  function ctxWith (rows, dateTs) {
    const ctx = { remindRows: rows, remindRowSeq: 100, task: { taskId: 't1', dateTs }, defaultRemindTime: () => '09:00' }
    return { ctx, run: () => makeAddRemindRow.call(ctx) }
  }

  test('23:30 + stagger wraps to 00:00 of the NEXT day (not the same day)', () => {
    const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '23:30' }], DAY0)
    run()
    const row = ctx.remindRows[1]
    assert.equal(row.time, '00:00')
    assert.equal(row.date, DAY0 + DAY, 'date moves forward one day across the wrap')
  })

  test('23:45 + stagger wraps to 00:15 of the NEXT day', () => {
    const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '23:45' }], DAY0)
    run()
    const row = ctx.remindRows[1]
    assert.equal(row.time, '00:15')
    assert.equal(row.date, DAY0 + DAY)
  })

  test('non-wrap stagger keeps the same date (unchanged behavior)', () => {
    const { ctx, run } = ctxWith([{ _id: 1, date: DAY0, time: '09:00' }], DAY0)
    run()
    const row = ctx.remindRows[1]
    assert.equal(row.time, '09:30')
    assert.equal(row.date, DAY0)
  })

  test('undated rows stay undated across a wrap (no date invented)', () => {
    const { ctx, run } = ctxWith([{ _id: 1, date: null, time: '23:30' }], null)
    run()
    const row = ctx.remindRows[1]
    assert.equal(row.time, '00:00')
    assert.equal(row.date, null)
  })
})

describe("feature-promotion", () => {
  const readFileSync = __u5_readFileSync
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
  const read = (p) => readFileSync(ROOT + p, 'utf8')

  test('defaults: both promoted flags ship ON in DEFAULT_SETTINGS', async () => {
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    assert.equal(DEFAULT_SETTINGS.showDepsModule, true, 'dependency view defaults ON (promoted)')
    assert.equal(DEFAULT_SETTINGS.workEpisode, true, 'work episodes default ON (promoted)')
  })

  test('defaults: the shared CLI manifest mirror is in lockstep', async () => {
    const { SETTINGS_MANIFEST } = await import('../../../shared/settings-manifest.mjs')
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    for (const k of ['showDepsModule', 'workEpisode']) {
      assert.ok(SETTINGS_MANIFEST.boolean.includes(k), k + ' stays a persisted boolean in the manifest')
      assert.equal(SETTINGS_MANIFEST.defaults[k], DEFAULT_SETTINGS[k],
        k + ': the CLI-facing default mirror must equal the renderer default')
    }
  })

  test('opt-out: an explicit stored false survives the load()-shaped merge', async () => {
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    for (const k of ['showDepsModule', 'workEpisode']) {
      const merged = { ...DEFAULT_SETTINGS, [k]: false }
      assert.equal(merged[k], false, 'an explicit ' + k + ':false must never be overridden by the new default')
    }
  })

  test('reachability: the today deps view rides showDepsModule alone (no developerMode)', () => {
    const src = read('renderer/js/views/TodayView.vue')
    assert.ok(src.includes('v-if="settings.showDepsModule"'), 'segment button gated on the module switch alone')
    assert.ok(src.includes("v-if=\"viewMode==='deps' && settings.showDepsModule\""), 'deps pane gated on the module switch alone')
    assert.ok(src.includes('pickViewMode(saved, !!this.$route.query.matrix, !!s.showDepsModule)'),
      'persisted-mode restore arms the deps option from the module switch alone')
    assert.ok(!src.includes("settings.developerMode && settings.showDepsModule"), 'no developerMode residue in TodayView deps gating')
    assert.ok(!src.includes('!!(s.developerMode && s.showDepsModule)'), 'no developerMode residue in the pickViewMode call')
  })

  test('reachability: the project deps tab and handoff ride the module switches alone', () => {
    const src = read('renderer/js/views/ProjectView.vue')
    assert.ok(src.includes('<button v-if="settings.showDepsModule"'), 'deps tab button gated on the switch alone')
    assert.ok(src.includes("<div v-if=\"tab === 'deps' && settings.showDepsModule\""), 'deps tab pane gated on the switch alone')
    assert.ok(src.includes('<project-handoff v-if="settings.workEpisode === true"'), 'handoff gated on workEpisode alone')
    assert.ok(!src.includes("settings.developerMode && settings.showDepsModule"), 'no developerMode residue in ProjectView deps gating')
    assert.ok(!src.includes('settings.developerMode === true && settings.workEpisode'), 'no developerMode residue in the handoff gate')
  })

  test('reachability: the EditPanel predecessor section and work block ride the module switches alone', () => {
    const src = read('renderer/js/components/EditPanel.vue')
    assert.match(src, /devMode \(\) \{ const s = this\.\$store\.state\.settings; return !!s\.showDepsModule \}/,
      'predecessor section gate = showDepsModule alone')
    assert.match(src, /<ep-work ref="workBlock" v-if="\$store\.state\.settings\.workEpisode === true"/,
      'work-episode block gated on workEpisode alone')
  })

  // 2026-12-06: the Today (Lab) view was retired; the key stays default-false only so stored blobs validate.
  test('TodayX retired: the settings key stays default false and the nav gate no longer filters it', async () => {
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    assert.equal(DEFAULT_SETTINGS.showTodayXModule, false, 'the retired key still defaults OFF (blob-validation only)')
    const { visibleNavRoutes } = await import('../../../renderer/js/utils/nav-gate.js')
    const ORDER = ['todo-list-today', 'todo-list-today-x', 'todo-list-stats']
    for (const st of [
      { developerMode: false, showTodayXModule: true },
      { developerMode: true, showTodayXModule: true },
      { developerMode: true, showTodayXModule: false },
      {}
    ]) {
      assert.deepEqual(visibleNavRoutes(st, ORDER), ORDER,
        'today-x is never filtered: an unknown route name passes through untouched')
    }
  })

  test('copy: promoted settings rows carry no experimental wording in either locale', () => {
    for (const [file, word] of [['renderer/js/i18n/locales/zh-CN-E.js', '实验'], ['renderer/js/i18n/locales/en-US-E.js', 'experimental']]) {
      const loc = read(file)
      for (const key of ['"sDeps"', '"sWork"']) {
        const line = loc.split('\n').find(l => l.includes(key))
        assert.ok(line, key + ' exists in ' + file)
        assert.ok(!line.includes(word), key + ' in ' + file + ' must not advertise experimental status')
      }
      assert.ok(loc.includes('"sDepsTip"'), 'the deps row ships a plain-language tip key (' + file + ')')
    }
  })

  // 2026-12-06: the Today (Lab) view was retired; a missing key must not linger in either locale.
  test('copy: the retired TodayX settings key is gone from both locales', () => {
    const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
    const en = read('renderer/js/i18n/locales/en-US-E.js')
    assert.ok(!zh.includes('"sTodayX"'), 'zh no longer carries the sTodayX key')
    assert.ok(!en.includes('"sTodayX"'), 'en no longer carries the sTodayX key')
  })

  // 2026-12-06: the Today (Lab) view was retired; the experiment group shrank to developerMode/habit.
  test('feedback diagnostics: promoted flags report as feature switches, the experiment group keeps developerMode/habit only', () => {
    const src = read('renderer/js/components/FeedbackModal.vue')
    assert.match(src, /const EXPERIMENT_FLAG_KEYS = \['developerMode', 'showHabitModule'\]/,
      'the experimental group keeps only developerMode/habit (today-x retired)')
    assert.match(src, /const FEATURE_FLAG_KEYS = \['showDepsModule', 'showProjectsModule', 'workEpisode'\]/,
      'the promoted flags moved to the feature-switch group')
    assert.ok(!src.includes("const FLAG_KEYS"), 'the old mixed list is gone')
    const zh = read('renderer/js/i18n/zh-CN.js')
    const en = read('renderer/js/i18n/en-US.js')
    assert.match(zh, /"diagFeatureFlags": "功能开关"/, 'zh carries the feature-switch caption')
    assert.match(en, /"diagFeatureFlags": "Feature switches"/, 'en carries the feature-switch caption')
  })
})

describe("load-warn-planned-load", () => {
  const unestimatedCount = __u6_unestimatedCount
  const dayPlannedLoad = __u6_dayPlannedLoad
  const loadLevel = __u6_loadLevel
  const est = t => t.est

  test('dayPlannedLoad sums estimates of incomplete tasks only', () => {
    const todos = [
      { id: 1, est: 3 },
      { id: 2, est: 2, complete: true }, // done: excluded
      { id: 3, est: 1, delete: true }, // deleted: excluded
      { id: 4, est: 2 }
    ]
    assert.equal(dayPlannedLoad(todos, est), 5)
  })

  /* Owner report 2026-12-05: an unestimated task is a task, not a tomato — it is reported by
     unestimatedCount and never adds to the planned load */
  test('dayPlannedLoad counts entered estimates only; unestimated tasks are counted separately', () => {
    assert.equal(dayPlannedLoad([{ est: 0 }, { est: null }, {}], est), 0)
    assert.equal(unestimatedCount([{ est: 0 }, { est: null }, { est: 2 }, { complete: true }], est), 2)
    assert.equal(dayPlannedLoad([], est), 0)
    assert.equal(dayPlannedLoad(null, est), 0)
    assert.equal(unestimatedCount(null, est), 0)
  })

  test('dayPlannedLoad falls back to task.tomatoEstimate without an accessor', () => {
    assert.equal(dayPlannedLoad([{ tomatoEstimate: 4 }, { tomatoEstimate: 0 }]), 4)
  })

  test('loadLevel: threshold <= 0 disables the warning', () => {
    assert.equal(loadLevel(99, 0), 'off')
    assert.equal(loadLevel(99, -3), 'off')
    assert.equal(loadLevel(99, undefined), 'off')
  })

  test('loadLevel: warn strictly above threshold, ok at or below', () => {
    assert.equal(loadLevel(10, 10), 'ok')
    assert.equal(loadLevel(11, 10), 'warn')
    assert.equal(loadLevel(3, 10), 'ok')
  })

  test('loadLevel: fractional thresholds round to whole tomatoes', () => {
    assert.equal(loadLevel(11, 10.4), 'warn') // threshold rounds to 10
    assert.equal(loadLevel(10, 10.4), 'ok')
  })
})

describe("nav-gate-module-switches", () => {
  const readFileSync = __u7_readFileSync
  const visibleNavRoutes = __u7_visibleNavRoutes
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
  const GATE_SRC = readFileSync(ROOT + 'renderer/js/utils/nav-gate.js', 'utf8')

  const ORDER = ['todo-list-today', 'todo-list-today-x', 'todo-list-habit', 'todo-list-projects', 'todo-list-stats']
  const nav = (st) => visibleNavRoutes(st, ORDER)

  // 2026-12-06: the Today (Lab) view was retired; the gate must neither filter nor mention it.
  test('today-x is never filtered: the gate no longer special-cases the retired route', () => {
    assert.ok(!GATE_SRC.includes('today-x'), 'nav-gate.js must not mention today-x anymore')
    for (const st of [
      { developerMode: false, showTodayXModule: true },
      { developerMode: true, showTodayXModule: true },
      { developerMode: true, showTodayXModule: false },
      {}
    ]) {
      assert.ok(nav(st).includes('todo-list-today-x'),
        'a route name the gate does not manage passes through untouched: ' + JSON.stringify(st))
    }
  })

  // 2026-12-06: the two-layer doctrine lost its last tenant — developerMode alone must hide nothing.
  test('developerMode alone hides nothing in the sidebar (two-layer doctrine retired)', () => {
    const base = ['todo-list-today', 'todo-list-today-x', 'todo-list-stats']
    assert.deepEqual(nav({ developerMode: true }), base, 'developer mode on adds no sidebar entry by itself')
    assert.deepEqual(nav({ developerMode: false }), base, 'developer mode off hides no non-module entry')
  })

  test('projects rides its own switch alone — graduated off the developer master gate', () => {
    assert.ok(nav({ developerMode: false, showProjectsModule: true }).includes('todo-list-projects'),
      'a non-developer with the module on must see the Project entry')
    assert.ok(nav({ developerMode: true, showProjectsModule: true }).includes('todo-list-projects'))
    assert.ok(!nav({ developerMode: true, showProjectsModule: false }).includes('todo-list-projects'),
      'an explicitly hidden module stays hidden regardless of developer mode')
  })

  test('habit rides its own switch alone — promoted off the developer master gate', () => {
    assert.ok(nav({ developerMode: false, showHabitModule: true }).includes('todo-list-habit'),
      'a non-developer with the module on must see the habit entry')
    assert.ok(nav({ developerMode: true, showHabitModule: true }).includes('todo-list-habit'))
    assert.ok(!nav({ developerMode: true, showHabitModule: false }).includes('todo-list-habit'),
      'an explicitly hidden module stays hidden regardless of developer mode')
  })

  // 2026-12-06: retargeted — defaults stay opt-in for the module switches; today-x is pass-through.
  test('missing/undefined switches read as off (defaults stay opt-in for habit/projects)', () => {
    assert.ok(!nav({}).includes('todo-list-habit'))
    assert.ok(!nav({}).includes('todo-list-projects'))
    assert.deepEqual(nav({}), ['todo-list-today', 'todo-list-today-x', 'todo-list-stats'],
      'only the module-gated entries are filtered from an undefined settings blob')
  })
})

describe("project-board-empty-i18n", () => {
  const readFileSync = __u8_readFileSync
  const parse = __u8_parse
  const compileTemplate = __u8_compileTemplate
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectBoard.vue'), 'utf8')

  test('ProjectBoard compiled template passes col.emptyKey through $t() when a column is empty', () => {
    const { descriptor } = parse(sfc, { filename: 'ProjectBoard.vue' })
    const compiled = compileTemplate({
      source: descriptor.template.content,
      filename: 'ProjectBoard.vue',
      id: 'project-board-test'
    })
    assert.equal(compiled.errors.length, 0, 'template compiles cleanly')

    // Execute the compiled render function with minimal Vue runtime stubs
    const renderedTexts = []
    const VueStub = {
      resolveComponent: name => name,
      openBlock: () => {},
      createElementBlock: (_tag, _props, children) => children,
      createElementVNode: (_tag, _props, children) => children,
      createBlock: (comp, _props, slots) => {
        if (comp === 'empty-state' && slots && typeof slots.text === 'function') {
          renderedTexts.push(slots.text())
        }
        return null
      },
      createCommentVNode: () => null,
      createTextVNode: s => String(s),
      renderList: (list, fn) => list.map(fn),
      toDisplayString: v => String(v),
      normalizeClass: c => c,
      withCtx: fn => fn,
      withKeys: fn => fn,
      withModifiers: fn => fn,
      Fragment: Symbol('Fragment')
    }

    // Strip ES import lines from compiled render code and bind helpers from VueStub
    const body = compiled.code
      .replace(/^import\s+\{([^}]+)\}\s+from\s+["']vue["']\s*$/gm, (_, names) => {
        const bindings = names.split(',').map(s => {
          const [orig, alias] = s.trim().split(/\s+as\s+/)
          return alias ? `${orig.trim()}: ${alias.trim()}` : orig.trim()
        })
        return `const { ${bindings.join(', ')} } = VueStub;`
      })
      .replace(/export function render/, 'return function render')

    // eslint-disable-next-line no-new-func
    const render = new Function('VueStub', body)(VueStub)
    const dict = {
      'statsB.ProjectView.viewBoard': 'Board',
      'statsB.ProjectView.boardActiveEmpty': 'No active tasks',
      'statsB.ProjectView.boardDoneEmpty': 'No completed tasks'
    }
    const ctx = {
      $t: k => dict[k] || `MISSING:${k}`,
      columns: [
        { key: 'active', title: 'Active', emptyKey: 'statsB.ProjectView.boardActiveEmpty', items: [] },
        { key: 'done', title: 'Done', emptyKey: 'statsB.ProjectView.boardDoneEmpty', items: [] }
      ]
    }
    render(ctx, {})
    const flat = renderedTexts.flat().map(String)
    assert.deepEqual(flat, ['No active tasks', 'No completed tasks'])
  })
})

describe("project-docs-bus-writes", () => {
  const readFileSync = __u9_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectDocs.vue'), 'utf8')

  const keyOf = catId => 'projectDocs:' + catId

  function extractMethod (name, injectedParams) {
    const m = sfc.match(new RegExp(`(?:async )?${name} \\([^)]*\\) \\{[\\s\\S]*?\\n {4}\\},`))
    assert.ok(m, `method ${name} found in ProjectDocs.vue`)
    let src = m[0].replace(/\},\s*$/, '}')
    src = src
      .replace(new RegExp(`^async\\s+${name}\\b(\\s*\\([^)]*\\))?`), `async function ${name}(${injectedParams || ''})`)
      .replace(new RegExp(`^${name}\\b(\\s*\\([^)]*\\))?`), `function ${name}(${injectedParams || ''})`)
    // eslint-disable-next-line no-new-func
    return new Function('return (' + src + ')')()
  }

  function makeCtx () {
    return {
      loadToken: 0,
      catId: 7,
      docs: [{ id: 'd1', title: 'T', body: 'B', updatedAt: 1 }],
      activeId: 'd1',
      savedAt: 0,
      _docsCatId: 7
    }
  }

  test('ProjectDocs autosave routes through the command bus (meta put) like the meta family', async () => {
    const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
    const calls = []
    const fakeCommit = (entity, verb, payload) => {
      calls.push({ entity, verb, payload })
      return Promise.resolve()
    }
    const ctx = makeCtx()
    await persist.call(ctx, {}, keyOf, undefined, fakeCommit)
    assert.equal(calls.length, 1, 'exactly one bus commit per autosave')
    assert.equal(calls[0].entity, 'meta')
    assert.equal(calls[0].verb, 'put')
    assert.equal(calls[0].payload[0], 'projectDocs:7')
    assert.deepEqual(JSON.parse(calls[0].payload[1]), ctx.docs)
    assert.ok(ctx.savedAt > 0, 'successful commit stamps savedAt')
  })

  test('a rejected commit flips the honest save-failed state instead of stamping saved', async () => {
    const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
    const ctx = makeCtx()
    await persist.call(ctx, {}, keyOf, undefined, () => Promise.reject(new Error('busy')))
    await ctx._saving
    assert.equal(ctx.savedAt, 0, 'failed write must NOT stamp savedAt')
    assert.equal(ctx.saveFailed, true, 'failed write must surface saveFailed')
  })

  test('a null-returning commit still resolves (degraded-host tolerance preserved)', async () => {
    const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
    const ctx = makeCtx()
    await persist.call(ctx, {}, keyOf, undefined, () => null)
    await ctx._saving
    assert.ok(ctx.savedAt > 0, 'null bridge tolerance keeps the saved stamp')
    assert.ok(!ctx.saveFailed)
  })

  test('a synchronously throwing commit is caught into the save-failed state', () => {
    const persist = extractMethod('persist', 'window, keyOf, keyOverride, commit')
    const ctx = makeCtx()
    persist.call(ctx, {}, keyOf, undefined, () => { throw new Error('no bridge') })
    assert.equal(ctx.saveFailed, true)
  })
})

describe("project-docs-v2-undo", () => {
  const readFileSync = __u10_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectDocs.vue'), 'utf8')

  function extractDelDoc () {
    const m = sfc.match(/delDoc \(\) \{[\s\S]*?\n {4}\}/)
    assert.ok(m, 'delDoc method found in ProjectDocs.vue')
    const body = m[0].replace(/^delDoc \(\) \{/, '').replace(/\}$/, '')
    // eslint-disable-next-line no-new-func
    return new Function('removeWithUndo', 'window', 'keyOf', 'commit', body)
  }

  const keyOf = catId => 'projectDocs:' + catId

  test('ProjectDocs delDoc undo restores document for a live native Project V2 project', async () => {
    const delDoc = extractDelDoc()
    let undoFn = null
    const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
    let persisted = 0
    const doc = { id: 'doc_1', title: 'PRD', body: 'content', updatedAt: 1 }
    const ctx = {
      catId: 'prj_abc123',
      _docsCatId: 'prj_abc123',
      docs: [doc],
      activeId: 'doc_1',
      get active () { return this.docs.find(d => d.id === this.activeId) || null },
      persist () { persisted++ },
      $store: {
        state: { category: { list: [] } }, // native V2 project is absent from category.list
        getters: {
          'projectV2/byId': id => (id === 'prj_abc123' ? { projectId: 'prj_abc123', name: 'V2' } : null)
        }
      }
    }

    delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
    assert.equal(ctx.docs.length, 0, 'doc removed immediately')
    assert.equal(persisted, 1)

    await undoFn()
    assert.equal(ctx.docs.length, 1, 'undo restores doc for native V2 project')
    assert.equal(ctx.docs[0].id, 'doc_1')
    assert.equal(ctx.activeId, 'doc_1')
    assert.equal(persisted, 2)
  })

  test('ProjectDocs delDoc undo skips restore if the native Project V2 project was deleted', async () => {
    const delDoc = extractDelDoc()
    let undoFn = null
    const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
    let persisted = 0
    const doc = { id: 'doc_2', title: 'Notes', body: '', updatedAt: 1 }
    const ctx = {
      catId: 'prj_deleted',
      _docsCatId: 'prj_deleted',
      docs: [doc],
      activeId: 'doc_2',
      get active () { return this.docs.find(d => d.id === this.activeId) || null },
      persist () { persisted++ },
      $store: {
        state: { category: { list: [] } },
        getters: { 'projectV2/byId': () => null }
      }
    }

    delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
    await undoFn()
    assert.equal(ctx.docs.length, 0, 'deleted V2 project must not resurrect doc')
    assert.equal(persisted, 1)
  })

  test('ProjectDocs delDoc undo preserves legacy numeric categoryId check against category.list', async () => {
    const delDoc = extractDelDoc()
    let undoFn = null
    const removeWithUndo = (_vm, apply, revert) => { apply(); undoFn = revert }
    let persisted = 0
    const doc = { id: 'doc_3', title: 'Legacy', body: '', updatedAt: 1 }
    const ctx = {
      catId: 100001,
      _docsCatId: 100001,
      docs: [doc],
      activeId: 'doc_3',
      get active () { return this.docs.find(d => d.id === this.activeId) || null },
      persist () { persisted++ },
      $store: {
        state: { category: { list: [{ categoryId: 100001, delete: false }] } },
        getters: { 'projectV2/byId': () => null }
      }
    }

    delDoc.call(ctx, removeWithUndo, {}, keyOf, () => Promise.resolve())
    await undoFn()
    assert.equal(ctx.docs.length, 1, 'legacy numeric categoryId restores when present in category.list')
    assert.equal(persisted, 2)
  })
})

describe("project-v2-cross-view", () => {
  const readFileSync = __u11_readFileSync
  const require = createRequire(import.meta.url)
  const Database = require('../../../vendor/better-sqlite3-multiple-ciphers')
  const { queryEpisodesByCategory } = require('../../../src/main/db-episode-ops.cjs')

  test('project handoff SQL uses explicit project link, not category equality', () => {
    const db = new Database(':memory:')
    try {
      db.exec("CREATE TABLE todos(id TEXT PRIMARY KEY, content TEXT, categoryId INTEGER, deleted INTEGER DEFAULT 0);"+
        "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);"+
        "CREATE TABLE work_episodes(id TEXT PRIMARY KEY,taskId TEXT,startedAt INTEGER,note TEXT,deleted INTEGER DEFAULT 0)")
      const ins = db.prepare('INSERT INTO todos(id,content,categoryId,deleted) VALUES (?,?,?,0)')
      ins.run('tid_one','Explicit membership in another category',1)
      ins.run('tid_two','Same category without project membership',1)
      ins.run('tid_three','Same project in a different category',2)
      db.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('pd.taskProject.v2:tid_one','prj_aaa')
      db.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('pd.taskProject.v2:tid_three','prj_aaa')
      db.prepare('INSERT INTO work_episodes(id,taskId,startedAt,note) VALUES (?,?,?,?)')
        .run('ep_a','tid_one',100,'goal: explicit task')
      const v2 = queryEpisodesByCategory(db,'prj_aaa')
      assert.deepEqual(new Set(v2.tasks.map(t => t.taskId)),new Set(['tid_one','tid_three']))
      assert.equal(v2.recent.length,1)
      assert.equal(v2.tasks.find(x=>x.taskId==='tid_one').episodeCount,1)
      assert.deepEqual(new Set(queryEpisodesByCategory(db,1).tasks.map(t=>t.taskId)),new Set(['tid_one','tid_two']))
      assert.deepEqual(queryEpisodesByCategory(db,'prj_nonexistent').tasks,[])
    } finally { db.close() }
  })
  test('all desktop project views use V2 membership and production writes',()=>{
    const base=new URL('../../../renderer/js/',import.meta.url)
    const read=x=>readFileSync(new URL(x,base),'utf8')
    const overview=read('views/ProjectOverviewView.vue')
    const detail=read('views/ProjectView.vue')
    const panel=read('components/EditPanel.vue')
    const deps=read('components/DepView.vue')
    const category=read('components/side-nav/SnManageCategoriesModal.vue')
    const source=read('store/projectV2.js')
    assert.match(overview,/\['projectV2\/all'\]/)
    assert.match(overview,/projectV2\/create/)
    assert.match(overview,/projectV2\/recoverLegacy/)
    assert.match(detail,/projectV2\/tasksOf/)
    assert.match(detail,/projectV2\/update/)
    assert.match(detail,/:cat-id="projectId"/)
    assert.match(deps,/fixedProjectId: \{ type: \[Number, String\]/)
    assert.match(deps,/taskProjects/)
    assert.match(panel,/projectV2\/assign/)
    assert.match(category,/projectV2\/fromCategory/)
    assert.doesNotMatch(category,/this\.\$store\.commit\('category\/setProject'/)
    assert.match(source,/verifiedPut/)
    assert.match(source,/projectV2Keys/)
    assert.match(source,/async recoverLegacy/)
  })
  test('CLI legacy project reads delegate to project-v2, never legacy category flags',()=>{
    const file=readFileSync(new URL('../../../cli/lib-taxonomy.cjs',import.meta.url),'utf8')
    const chunk=file.split('function runProjects ({ opts, lib, emit }) {')[1]?.split('function runMilestone')[0]
    assert.ok(chunk)
    assert.match(chunk,/require\('\.\/lib-project-v2\.cjs'\)/)
    assert.doesNotMatch(chunk,/lib\.getProjects\(\)/)
    assert.doesNotMatch(chunk,/lib\.setProjectFlag\(/)
  })
})

describe("project-v2-recovery", () => {
  const readFileSync = __u12_readFileSync
  const projectIdFromLegacy = __u12_projectIdFromLegacy
  const projectKey = __u12_projectKey
  const taskProjectKey = __u12_taskProjectKey
  const createLegacyProjectRecord = __u12_createLegacyProjectRecord
  const parseProjectRecord = __u12_parseProjectRecord
  const quarantinedLegacyProjects = __u12_quarantinedLegacyProjects
  const make = createRequire(import.meta.url)('../../../cli/lib-project-v2.cjs')
  const named = [
    {categoryId:10001,categoryName:'Kynoptic',createTime:3},
    {categoryId:10002,categoryName:'相鉴 PhotoAtlas',createTime:4},
    {categoryId:10003,categoryName:'SmartRing-AgentCompanion',createTime:5}
  ]
  const bad=[{categoryId:10004,categoryName:''},{categoryId:10005,categoryName:null}]
  const tasks=[
    {taskId:'tid_a',categoryId:10001,complete:false}, {taskId:'tid_b',categoryId:10001,complete:true},
    {taskId:'tid_c',categoryId:10002,complete:false},{taskId:'tid_d',categoryId:10003,complete:true},
    {taskId:'tid_ghost',categoryId:10004,complete:false}
  ]
  function fixture(){
    const meta=new Map([['projectCategoryIds','[10001,10002,10003,10004,10005]']]);const writes=[]
    const lib={
      open:()=>({call:(op,arg)=>{
        if(op==='listMetaKeys')return [...meta.keys()]
        if(op==='getMeta')return meta.get(arg)||null
        if(op==='getAllCategories')return [...named,...bad]
        throw Error('unexpected read '+op)
      }}),
      getProjects:()=>named.map(c=>({categoryId:c.categoryId,name:c.categoryName,status:'active'})),
      getProjectIds:()=>[10001,10002,10003,10004,10005],
      liveTasks:()=>tasks,
      CliError:class extends Error {constructor(m,c){super(m);this.code=c}},
      commit:(entity,verb,args)=>{assert.equal(entity,'meta');assert.equal(verb,'put');writes.push(args);meta.set(...args)},
      audit:{record:()=>{}}
    }
    return {api:make({lib}),meta,writes}
  }
  test('independent entity identity and explicit membership keys',()=>{
    assert.equal(projectIdFromLegacy(10001),'prj_legacy_10001')
    assert.equal(projectKey('prj_legacy_10001'),'pd.project.v2:prj_legacy_10001')
    assert.equal(taskProjectKey('tid_a'),'pd.taskProject.v2:tid_a')
    assert.throws(()=>projectIdFromLegacy(-1))
    assert.throws(()=>createLegacyProjectRecord(bad[0]),/UNVERIFIED/)
    assert.equal(parseProjectRecord(JSON.stringify(createLegacyProjectRecord(named[0]))).name,'Kynoptic')
    assert.equal(parseProjectRecord('{}'),null)
  })
  test('anonymous projects are visible but never given fabricated names',()=>{
    const r=quarantinedLegacyProjects([...named,...bad],[10001,10002,10003,10004,10005],tasks)
    assert.deepEqual(r.map(x=>x.legacyCategoryId),['10004','10005'])
    assert.equal(r[0].taskCount,1);assert.equal(r[0].unfinishedCount,1)
    assert.equal(r[0].name,null)
  })
  test('dry-run, verified migration and idempotent replay',()=>{
    const {api,writes}=fixture()
    const dry=api.migrate()
    assert.deepEqual([dry.projectCount,dry.totalLinks,dry.unresolvedProjects,dry.unresolvedTaskCount],[3,4,2,1])
    assert.equal(writes.length,0)
    const live=api.migrate({yes:true})
    assert.deepEqual([live.wroteEntities,live.wroteLinks,live.verified],[3,4,true])
    assert.equal(writes.length,7)
    assert.deepEqual(api.list().map(x=>x.assignedTaskCount).sort(),[1,1,2])
    assert.deepEqual([api.migrate({yes:true}).wroteEntities,api.migrate({yes:true}).wroteLinks,writes.length],[0,0,7])
  })
  test('conflict is detected before any write',()=>{
    const {api,meta,writes}=fixture()
    meta.set('pd.taskProject.v2:tid_b','prj_some_other_project')
    assert.throws(()=>api.migrate({yes:true}),/task project conflict/)
    assert.equal(writes.length,0)
  })
  test('UI keeps unresolved project links available without remapping',()=>{
    const vue=readFileSync(new URL('../../../renderer/js/views/ProjectOverviewView.vue',import.meta.url),'utf8')
    assert.match(vue,/<details v-for="p in unresolvedLegacyProjects"/)
    assert.match(vue,/openRecoveredTask \(t\) \{ this\.\$store\.commit\('ui\/openEdit', t\)/)
  })
  test('data backup includes new independent entity/link keys',()=>{
    const f=readFileSync(new URL('../../../renderer/js/store/helpers/todoBackup.js',import.meta.url),'utf8')
    assert.match(f,/pd\.project\.v2:prj_legacy_/)
    assert.match(f,/pd\.taskProject\.v2:/)
  })
})

describe("projectdocs-cross-project-race-guard", () => {
  const readFileSync = __u13_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectDocs.vue'), 'utf8')

  const keyOf = catId => 'projectDocs:' + catId

  function extractMethod (name, injectedParams) {
    const m = sfc.match(new RegExp(`(?:async )?${name} \\([^)]*\\) \\{[\\s\\S]*?\\n {4}\\},`))
    assert.ok(m, `method ${name} found in ProjectDocs.vue`)
    let src = m[0].replace(/\},\s*$/, '}')
    // turn the method definition into a standalone (async) function expression we can .call() with a fake `this`;
    // injectedParams replaces the (usually empty) SFC param list so module-scope helpers like keyOf and `window`
    // can be provided explicitly in the Node test environment.
    src = src
      .replace(new RegExp(`^async\\s+${name}\\b(\\s*\\([^)]*\\))?`), `async function ${name}(${injectedParams || ''})`)
      .replace(new RegExp(`^${name}\\b(\\s*\\([^)]*\\))?`), `function ${name}(${injectedParams || ''})`)
    // eslint-disable-next-line no-new-func
    return new Function('return (' + src + ')')()
  }

  function makeCtx () {
    return {
      loadToken: 0,
      catId: 1,
      docs: [],
      activeId: '',
      savedAt: 0,
      writes: [],
      _docsCatId: 1
    }
  }

  test('ProjectDocs: stale load response from a previous project is discarded (out-of-order mock)', async () => {
    const loadSrc = extractMethod('load', 'window, keyOf')
    const store = { 1: JSON.stringify([{ id: 'a1', title: 'A-doc', updatedAt: 1 }]), 2: JSON.stringify([{ id: 'b1', title: 'B-doc', updatedAt: 2 }]) }
    // Project A (catId 1) resolves AFTER project B (catId 2): classic rapid-switch race
    const fakeWindow = {
      todoAPI: {
        dbCall (kind, key) {
          const cat = Number(key.split(':')[1])
          const delay = cat === 1 ? 30 : 5 // A is slow, B is fast
          return new Promise(resolve => setTimeout(() => resolve(store[cat]), delay))
        }
      }
    }
    const load = loadSrc // extractMethod returns a callable bound-later function
    const ctx = makeCtx()
    ctx.catId = 1
    const p1 = load.call(ctx, fakeWindow, keyOf) // token becomes 1, captures catId 1
    ctx.catId = 2 // rapid project switch
    const p2 = load.call(ctx, fakeWindow, keyOf) // token becomes 2, captures catId 2
    await Promise.all([p1, p2])
    assert.equal(ctx.loadToken, 2)
    assert.equal(ctx.docs.length, 1, 'only one doc set remains')
    assert.equal(ctx.docs[0].id, 'b1', 'docs must belong to the LAST requested project, not the slow stale one')
    assert.equal(ctx._docsCatId, 2, 'docs ownership tracked for persist re-validation')
  })

  test('ProjectDocs: persist refuses to write docs under another project key (ownership re-check)', async () => {
    const persistSrc = extractMethod('persist', 'window, keyOf, keyOverride, commit')
    const writes = []
    // W78-F2: persist now rides the command bus (commit('meta','put',...)) like the
    // categoryProjectMeta.js family — the fake commit records (entity, verb, payload) pairs.
    const fakeCommit = (entity, verb, payload) => { writes.push([entity, verb, payload]); return Promise.resolve() }
    const fakeWindow = {}
    const persist = persistSrc
    // docs belong to project 1 (as tracked by _docsCatId) but the component has already
    // switched to project 2, so keyOf(this.catId) points at 2 (debounce leaked across a switch)
    const ctx = makeCtx()
    ctx._docsCatId = 1
    ctx.catId = 2
    await persist.call(ctx, fakeWindow, keyOf, undefined, fakeCommit)
    assert.equal(writes.length, 0, 'cross-project write must be dropped')
    // matching ownership still writes
    ctx._docsCatId = 2
    await persist.call(ctx, fakeWindow, keyOf, undefined, fakeCommit)
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].slice(0, 2), ['meta', 'put'], 'autosave must ride the meta put command')
    assert.equal(writes[0][2][0], 'projectDocs:2')
  })
})

describe("projectdocs-depview-project-overview-contracts", () => {
  const readFileSync = __u14_readFileSync
  const readdirSync = __u14_readdirSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, 'renderer/js', p), 'utf8')

  /* ---------------- i18n: bilingual parity + new fix keys ---------------- */

  test('i18n: every en-US shard has a zh-CN twin with identical key sets', async () => {
    const dir = path.join(ROOT, 'renderer/js/i18n/locales')
    // 2026-09-12: shard F merged into D and deleted — no shard is skipped anymore
    const enFiles = readdirSync(dir).filter(f => f.startsWith('en-US-'))
    for (const f of enFiles) {
      const zf = f.replace('en-US', 'zh-CN')
      const e = (await import(pathToFileURL(path.join(dir, f)).href)).default
      const z = (await import(pathToFileURL(path.join(dir, zf)).href)).default
      const flat = o => {
        const out = []
        const walk = (obj, pre) => Object.entries(obj).forEach(([k, v]) => {
          if (v && typeof v === 'object') walk(v, `${pre}${k}.`)
          else out.push(`${pre}${k}`)
        })
        walk(o, '')
        return out.sort()
      }
      assert.deepEqual(flat(e), flat(z), `${f} vs ${zf} key parity (flattened)`)
    }
  })

  test('i18n: new fix keys exist in both languages with matching placeholders', async () => {
    const dir = path.join(ROOT, 'renderer/js/i18n/locales')
    const load = async f => (await import(pathToFileURL(path.join(dir, f)).href)).default
    const enA = await load('en-US-A.js'); const zhA = await load('zh-CN-A.js')
    for (const k of ['emptyHint', 'msLoading', 'removeDep', 'depRemoved']) {
      assert.ok(enA.statsA.DepView[k] && zhA.statsA.DepView[k], `statsA.DepView.${k}`)
    }
    assert.match(enA.statsA.DepView.removeDep, /\{a\}/)
    assert.match(zhA.statsA.DepView.removeDep, /\{a\}/)
    assert.match(enA.statsA.DepView.depRemoved, /\{a\}[\s\S]*\{b\}/)
    assert.match(zhA.statsA.DepView.depRemoved, /\{a\}[\s\S]*\{b\}/)
    const enB = await load('en-US-B.js'); const zhB = await load('zh-CN-B.js')
    for (const k of ['titleAria', 'bodyAria']) {
      assert.ok(enB.statsB.ProjectDocs[k] && zhB.statsB.ProjectDocs[k], `statsB.ProjectDocs.${k}`)
    }
    assert.ok(enB.statsB.ProjectView.tabsAria && zhB.statsB.ProjectView.tabsAria, 'statsB.ProjectView.tabsAria')
    const enQ = await load('en-US-Q.js'); const zhQ = await load('zh-CN-Q.js')
    for (const k of ['statusChanged', 'cancelConfirmTitle', 'cancelConfirmText', 'filteredEmpty', 'clearFilter']) {
      assert.ok(enQ.projQ[k] && zhQ.projQ[k], `projQ.${k}`)
    }
    assert.match(enQ.projQ.statusChanged, /\{s\}/)
    assert.match(zhQ.projQ.statusChanged, /\{s\}/)
  })

  /* ---------------- #1/#3/#4 ProjectDocs ---------------- */

  test('ProjectDocs: pending debounced save is flushed (not dropped) on catId switch and unmount', () => {
    // STRUCTURAL LOCK: debounced-save-dropped-on-catid-switch — refactor will false-red, real bugs stay green; candidate for behavior conversion
    // (guards a real incident: switching category or unmounting used to only clearTimeout, silently dropping a queued
    // doc save. ProjectDocs.vue is an options-API SFC with no mount harness in this repo, so the flush wiring cannot be
    // exercised behaviorally without new infra; kept as a regex lock on the wiring until then.)
    const src = read('components/ProjectDocs.vue')
    assert.match(src, /flushPending \(/, 'flushPending method exists')
    assert.match(src, /catId \(\) \{ this\.flushPending\(\); this\.load\(\) \}/, 'catId watcher flushes before reload')
    assert.match(src, /beforeUnmount \(\) \{ this\.flushPending\(\) \}/, 'unmount flushes instead of bare clearTimeout')
    // flush must write under the key captured at queueSave time (prop already points at the new project)
    assert.match(src, /_pendingKey \|\| keyOf\(this\.catId\)/)
    assert.match(src, /this\._pendingKey = keyOf\(this\.catId\)/)
  })

  test('ProjectDocs: title/body inputs carry i18n aria-labels', () => {
    const src = read('components/ProjectDocs.vue')
    assert.match(src, /:aria-label="\$t\('statsB\.ProjectDocs\.titleAria'\)"/)
    assert.match(src, /:aria-label="\$t\('statsB\.ProjectDocs\.bodyAria'\)"/)
  })

  test('ProjectDocs: deletion goes through the removeWithUndo undo contract (no two-stage arm)', () => {
    const src = read('components/ProjectDocs.vue')
    assert.match(src, /import \{ removeWithUndo \} from '\.\.\/utils\/confirm\.js'/)
    assert.match(src, /removeWithUndo\(this,/, 'delDoc uses removeWithUndo')
    assert.ok(!/delArmed/.test(src), 'two-stage delArmed flow removed')
    assert.match(src, /this\.docs\.splice\(Math\.min\(idx, this\.docs\.length\), 0, doc\)/, 'undo restores at original position')
  })

  /* ---------------- #2/#9/#10/#11/#12/#13 DepView ---------------- */

  test('DepView: empty scope renders the empty-state hint', () => {
    const src = read('components/DepView.vue')
    assert.match(src, /v-if="!inScope\.length" class="depv-empty"/, 'dead .depv-empty CSS now wired')
    assert.match(src, /\$t\('statsA\.DepView\.emptyHint'\)/)
  })

  test('DepView: filter chips expose aria-pressed', () => {
    const src = read('components/DepView.vue')
    assert.match(src, /:aria-pressed="projectId === null"/)
    assert.match(src, /:aria-pressed="projectId === p\.categoryId"/)
  })

  test('DepView: milestone loading state is distinguished from the empty state', () => {
    const src = read('components/DepView.vue')
    assert.match(src, /msLoaded/, 'msLoaded flag exists')
    assert.match(src, /msLoaded \? \$t\('statsA\.DepView\.noMilestone'\) : \$t\('statsA\.DepView\.msLoading'\)/)
    assert.match(src, /this\.msLoaded = true/, 'flag set after load resolves')
  })

  test('DepView: blocked/ready judgment uses the full live task table, not just inScope', () => {
    const src = read('components/DepView.vue')
    assert.match(src, /allLiveById \(\)/)
    const missing = src.slice(src.indexOf('missingOf (t)'), src.indexOf('completeTask (t)'))
    assert.match(missing, /this\.allLiveById\(\)/, 'missingOf builds byId from all live tasks')
    const helper = src.slice(src.indexOf('allLiveById ()'), src.indexOf('missingOf (t)'))
    assert.match(helper, /this\.\$store\.getters\['todo\/activeList'\]/, 'recycle-bin tasks excluded (todo/activeList getter is the live source)')
  })

  test('DepView: posMap dead keys are pruned and wire bounds only count live cards', () => {
    const src = read('components/DepView.vue')
    const ensure = src.slice(src.indexOf('ensurePositions ()'), src.indexOf('tidyUp ()'))
    assert.match(ensure, /delete this\.posMap\[dead\]/, 'ensurePositions prunes dead keys')
    const draw = src.slice(src.indexOf('drawWires ()'))
    assert.match(draw, /liveIds\[b\]/, 'drawWires bounds skip dead posMap keys')
  })

  test('DepView: context menu offers per-prerequisite "remove dependency" with undo', () => {
    const src = read('components/DepView.vue')
    assert.match(src, /removeDependency \(target, prereqId, name\)/)
    assert.match(src, /taskContextMenu\(this, t, e, null, extra\)/, 'extra items appended to the shared menu')
    assert.match(src, /\$t\('statsA\.DepView\.removeDep', \{ a: name \}\)/)
    assert.match(src, /depRemoved/, 'removal toasts via moveWithUndo label')
  })

  /* ---------------- #5 WinControls ---------------- */

  test('WinControls: focus-visible has a brand outline replacement gated behind keyboard mode', () => {
    const src = read('components/WinControls.vue')
    assert.match(src, /\.ui-titlebar\[data-focus-mode="key"\] \.ui-btn:focus-visible \{ outline: 1px solid var\(--brand/)
    assert.match(src, /data-focus-mode/, 'keyboard/mouse mode switch exists')
    assert.match(src, /window\.addEventListener\('keydown', this\._onFirstKey, true\)/)
    assert.match(src, /window\.removeEventListener\('keydown', this\._onFirstKey, true\)/, 'cleanup on unmount')
  })

  /* ---------------- #6/#14 DayRail ---------------- */

  test('DayRail: entry card closes on Esc without saving', () => {
    const src = read('components/DayRail.vue')
    const card = src.slice(src.indexOf('class="dr-card"'), src.indexOf('<b>{{ entryDraft.create'))
    assert.match(card, /@keydown\.esc\.stop\.prevent="entryDraft = null"/)
    assert.match(src, /focusCard \(\)/, 'card is focused on open so Esc works immediately')
  })

  test('DayRail: dead changeLinkedTask method is removed with zero callers', () => {
    const src = read('components/DayRail.vue')
    assert.ok(!/changeLinkedTask \(s, e\)/.test(src), 'method fully removed')
  })

  /* ---------------- #7/#8/#15/#17 ProjectOverviewView ---------------- */

  test('ProjectOverviewView: card no longer nests role=button inside role=link', () => {
    const src = read('views/ProjectOverviewView.vue')
    assert.ok(!/role="link"/.test(src), 'role=link removed from proj-card')
    assert.match(src, /class="proj-card" tabindex="0"/, 'card stays keyboard-openable')
    assert.match(src, /role="button"/, 'status pill remains an independent button')
  })

  test('ProjectOverviewView: cycleStatus toasts the new status and confirms before "cancelled"', () => {
    const src = read('views/ProjectOverviewView.vue')
    const fn = src.slice(src.indexOf('cycleStatus (id, cur)'), src.indexOf('fmtDate (ts)'))
    assert.match(fn, /\$confirm\(this\.\$t\('projQ\.cancelConfirmText'\)/, 'cancelled requires confirmation')
    assert.match(fn, /\$t\('projQ\.statusChanged'/, 'toast announces the new status')
    assert.match(fn, /next === 'cancelled'/)
  })

  test('ProjectOverviewView: filtered-empty state differs from no-projects and offers clear-filter', () => {
    const src = read('views/ProjectOverviewView.vue')
    assert.match(src, /\$t\('projQ\.filteredEmpty'\)/)
    assert.match(src, /\$t\('projQ\.clearFilter'\)/)
    assert.match(src, /@click="filter = 'all'"/, 'one-click clear-filter exit')
  })

  test('ProjectOverviewView: createProject no longer relies on list[list.length-1]', () => {
    const src = read('views/ProjectOverviewView.vue')
    assert.ok(!/list\[list\.length - 1\]/.test(src), 'brittle last-element pick removed')
    assert.match(src, /projectV2\/create/, 'creates a real independent project entity')
    assert.match(src, /this\.open\(project\.projectId\)/, 'uses the created entity ID, not last category')
    assert.doesNotMatch(src, /dispatch\('category\/addCategory'/, 'creating a project must never create a category')
  })

  /* ---------------- #16 ProjectView ---------------- */

  test('ProjectView: proj-tabs downgraded to a plain button group with aria-pressed', () => {
    const src = read('views/ProjectView.vue')
    assert.ok(!/role="tablist"/.test(src) && !/role="tab"/.test(src), 'unfulfilled tab keyboard contract removed')
    assert.match(src, /:aria-pressed="tab === 'overview'"/)
    assert.match(src, /:aria-pressed="tab === 'docs'"/)
    assert.match(src, /\$t\('statsB\.ProjectView\.tabsAria'\)/, 'group keeps a localized label')
  })
})

describe("projects-module-graduation", () => {
  const readFileSync = __u15_readFileSync
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
  const read = (p) => readFileSync(ROOT + p, 'utf8')

  test('nav gate: projects visible for a non-developer when the module switch is on', async () => {
    const { visibleNavRoutes } = await import('../../../renderer/js/utils/nav-gate.js')
    const ORDER = ['todo-list-today', 'todo-list-projects', 'todo-list-stats']
    assert.deepEqual(visibleNavRoutes({ developerMode: false, showProjectsModule: true }, ORDER),
      ['todo-list-today', 'todo-list-projects', 'todo-list-stats'])
    assert.deepEqual(visibleNavRoutes({ developerMode: false, showProjectsModule: false }, ORDER),
      ['todo-list-today', 'todo-list-stats'])
    assert.deepEqual(visibleNavRoutes({}, ORDER), ['todo-list-today', 'todo-list-stats'],
      'a missing switch still hides the entry (the schema default supplies true at store level)')
  })

  test('cold-start new user: schema default ships showProjectsModule=true', async () => {
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    assert.equal(DEFAULT_SETTINGS.showProjectsModule, true,
      'the graduated module must be visible from a cold start without any user action')
    // CLI contract lockstep: settingsEffective falls back to the shared manifest mirror — a stale
    // false there would make `settings get showProjectsModule` contradict the visible nav entry.
    const { SETTINGS_MANIFEST } = await import('../../../shared/settings-manifest.mjs')
    assert.equal(SETTINGS_MANIFEST.defaults.showProjectsModule, DEFAULT_SETTINGS.showProjectsModule,
      'the CLI-facing default mirror must equal the renderer default')
  })

  test('old user stays hidden: the persisted-false merge contract holds', async () => {
    // The merge contract in store/settings.js load(): DEFAULT first, raw blob second — a stored
    // false (explicit preference) beats the new default. Assert the merge shape the store uses.
    const DEFAULT_SETTINGS = (await import('../../../renderer/js/store/settings-schema.js')).DEFAULT_SETTINGS
    const raw = { showProjectsModule: false } // legacy blob that persisted the old default
    const merged = { ...DEFAULT_SETTINGS, ...raw }
    assert.equal(merged.showProjectsModule, false, 'an explicit stored false must never be overridden')
  })

  test('SettingsModal: the Projects switch is an always-visible row above the developer block', () => {
    const tpl = read('renderer/js/components/SettingsModal.vue')
    const projRow = tpl.indexOf('sProjects')
    const devBlock = tpl.indexOf('v-show="st.developerMode === true"')
    assert.ok(projRow > -1 && devBlock > -1)
    assert.ok(projRow < devBlock, 'the projects switch must render before (outside) the developer-mode v-show block')
    // The dev-only block must no longer contain its own sProjects row (no duplicate entry —
    // 主动移除重复功能 doctrine).
    const devBlockEnd = tpl.indexOf('</div>', tpl.indexOf('sDeps'))
    assert.ok(tpl.slice(devBlock, devBlockEnd).indexOf('sProjects') === -1,
      'the developer block must not keep a second projects switch')
    assert.ok(tpl.includes('sProjectsTip'), 'the row ships a discoverability tip')
  })

  test('i18n: graduated label + tip exist in both locales (no experimental wording left on the row)', () => {
    const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
    const en = read('renderer/js/i18n/locales/en-US-E.js')
    assert.ok(zh.includes('"sProjects": "项目"') && zh.includes('"sProjectsTip"'))
    assert.ok(en.includes('"sProjects": "Projects",') && en.includes('"sProjectsTip"'))
    assert.ok(!/sProjects.*实验/.test(zh) && !/sProjects.*experimental/.test(en),
      'the graduated row must no longer advertise itself as experimental')
  })

  test('work-handoff stays wired and rides workEpisode alone', async () => {
    const ep = read('renderer/js/components/EditPanel.vue')
    // pd20 promotion (2026-12-04): the gate reads `workEpisode === true` alone — no developerMode
    // requirement anymore (same graduation shape as showProjectsModule).
    assert.match(ep, /<ep-work\b[^>]*v-if="\$store\.state\.settings\.workEpisode === true"/,
      'the task-level work-history entry rides the workEpisode switch alone')
    assert.ok(!ep.includes('developerMode === true && $store.state.settings.workEpisode'),
      'no developerMode residue on the work-episode gate')
    const project = read('renderer/js/views/ProjectView.vue')
    assert.ok(project.includes('<project-handoff v-if="settings.workEpisode === true"'),
      'project-level work handoff rides the workEpisode switch alone')
    const schema = read('renderer/js/store/settings-schema.js')
    assert.ok(schema.includes('workEpisode: true'),
      'work episodes default ON after the promotion')
    // An explicit opt-out survives the load() merge, exactly like showProjectsModule above.
    const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
    const merged = { ...DEFAULT_SETTINGS, workEpisode: false }
    assert.equal(merged.workEpisode, false, 'an explicit stored false must never be overridden')
  })

  test('project empty states stay honest (no fabricated records)', () => {
    const overview = read('renderer/js/views/ProjectOverviewView.vue')
    assert.ok(overview.includes("statsB.ProjectsView.empty"), 'true no-project empty state key present')
    assert.ok(overview.includes('projQ.filteredEmpty'), 'filter-empty ≠ no-project distinction kept')
    const schema = read('renderer/js/store/settings-schema.js')
    assert.ok(schema.includes('showProjectsModule: true'), 'default ships visible')
  })
})

describe("repeatmodal-calendar-stats-ux-contracts", () => {
  const readFileSync = __u16_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')

  const REPEAT = read('renderer/js/components/RepeatModal.vue')
  const CALENDAR = read('renderer/js/views/CalendarView.vue')
  const SHARE = read('renderer/js/views/statistics/StatsShareCard.vue')
  const HABIT = read('renderer/js/views/HabitView.vue')
  const TOMATO = read('renderer/js/components/TomatoPanel.vue')

  /* ---------------- A7: yearly repeat picker anchor ---------------- */

  test('the yearly date picker no longer anchors on a hardcoded 2026', () => {
    assert.doesNotMatch(REPEAT, /new Date\(2026,/, 'hardcoded anchor year goes stale from 2027')
    // the picker binds the dedicated anchor computed instead
    assert.match(REPEAT, /:model-value="yearAnchorTs"/)
    assert.match(REPEAT, /yearAnchorTs \(\) \{/)
  })

  test('yearAnchorTs anchors on the base task year (fallback: current year) and clamps Feb-29 out of a non-leap anchor back into February', () => {
    // extract the computed source and evaluate it against real dayjs — fails without the fix
    // because the old template inlined `new Date(2026, ...)` and there was no computed at all
    const start = REPEAT.indexOf('yearAnchorTs () {')
    assert.ok(start >= 0, 'yearAnchorTs computed missing')
    let depth = 0
    let end = start
    for (let i = REPEAT.indexOf('{', start); i < REPEAT.length; i++) {
      if (REPEAT[i] === '{') depth++
      else if (REPEAT[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
    }
    const src = REPEAT.slice(start, end)
    const fn = new Function('dayjs', `return (${src.replace('yearAnchorTs () {', 'function () {')})`)(dayjs)

    // base task in 2024 (leap): Feb-29 stays Feb-29
    const self2024 = { form: { repeatYearMonth: 2, repeatYearMonthDay: 29 }, templateTodo: { todoTime: new Date(2024, 5, 15).getTime() } }
    const d24 = dayjs(fn.call(self2024))
    assert.equal(d24.year(), 2024)
    assert.equal(d24.month(), 1, 'anchor month must be the stored month (Feb)')
    assert.equal(d24.date(), 29)

    // base task in 2025 (non-leap): Feb-29 clamps to Feb-28, NOT Mar 1
    const self2025 = { form: { repeatYearMonth: 2, repeatYearMonthDay: 29 }, templateTodo: { todoTime: new Date(2025, 5, 15).getTime() } }
    const d25 = dayjs(fn.call(self2025))
    assert.equal(d25.year(), 2025)
    assert.equal(d25.month(), 1, 'Feb-29 rule must render as Feb, not clamp to Mar 1')
    assert.equal(d25.date(), 28)

    // no base task: falls back to the current year
    const selfNoBase = { form: { repeatYearMonth: 7, repeatYearMonthDay: 4 }, templateTodo: null }
    assert.equal(dayjs(fn.call(selfNoBase)).year(), dayjs().year())
  })

  /* ---------------- A8: cancel during generation ---------------- */

  test('cancel and close controls are disabled while generating', () => {
    const cancelBtn = REPEAT.match(/<el-button size="small"[^>]*@click="close"/)
    assert.ok(cancelBtn, 'cancel button binding found')
    assert.match(cancelBtn[0], /:disabled="generating"/, 'cancel must be disabled while generating')
    const closeX = REPEAT.match(/class="modal__close close-x"[^>]*>/)
    assert.ok(closeX, 'header close-x found')
    assert.match(closeX[0], /:disabled="generating"/)
  })

  test('close() during generation sets a cancelled flag and the addTodo loop checks it per instance', () => {
    // without the fix close() unconditionally closed and the awaited loop kept creating the series
    const close = REPEAT.slice(REPEAT.indexOf('close () {'))
    assert.match(close, /if \(this\.generating\) \{ this\.genCancelled = true; return \}/, 'close during generation must cancel, not dismiss')
    // slice-end anchor: search the sentinel AFTER the loop start — generate() gained an earlier
    // askRepeatEdit(null) cleanup path that sits before the loop body
    const loopStart = REPEAT.indexOf('for (let i = 0; i < dates.length; i++)')
    const loop = REPEAT.slice(loopStart, REPEAT.indexOf("this.$store.commit('ui/askRepeatEdit', null)", loopStart))
    assert.match(loop, /if \(this\.genCancelled\) break/, 'the instance loop must stop on cancellation')
  })

  /* ---------------- A9: CalendarView tbCreate error handling ---------------- */

  test('tbCreate addTodo dispatch has a .catch reporting failure instead of an unhandled rejection', () => {
    const fn = CALENDAR.slice(CALENDAR.indexOf('tbCreate (dayTs, hour)'), CALENDAR.indexOf('nav (dir)'))
    assert.ok(fn.includes('todo/addTodo'), 'tbCreate dispatches addTodo')
    assert.match(fn, /\.catch\(e =>/, 'the time-block create must guard its dispatch (sibling createAt-style guards exist elsewhere)')
    assert.match(fn, /createFailed/, 'the catch surfaces an existing failure toast key')
  })

  /* ---------------- A10: StatsShareCard export re-entrancy ---------------- */

  test('saveShareCard has a busy guard released in finally and the save button is disabled while exporting', () => {
    const fn = SHARE.slice(SHARE.indexOf('async saveShareCard ()'))
    assert.match(fn, /if \(this\.exporting\) return/, 'second click during an export must be a no-op')
    assert.match(fn, /this\.exporting = true/)
    assert.match(fn, /finally \{ this\.exporting = false \}/, 'the flag must clear even on failure')
    const btn = SHARE.match(/share-save"[^>]*>/)
    assert.ok(btn, 'save button found')
    assert.match(btn[0], /:disabled="exporting"/)
  })

  /* ---------------- A11: HabitView empty-rename refocus ---------------- */

  test('empty-name rename warning re-focuses the inline editor after nextTick', () => {
    const fn = HABIT.slice(HABIT.indexOf('saveRename (h) {'), HABIT.indexOf('check (h) {'))
    assert.match(fn, /if \(!n\) \{/, 'empty-name branch')
    assert.match(fn, /\$nextTick/, 'refocus must wait for the blur to settle')
    assert.match(fn, /renameInput/, 'refocus targets the inline rename input')
    // the input carries the matching ref
    assert.match(HABIT, /ref="renameInput"[^>]*class="habit-rename"/)
  })

  /* ---------------- A14: TomatoPanel count vs rendered rows ---------------- */
  /* [A15 supersedes the count rule] the rendered window stays the single 6-row slice, but the
     header count is now the TRUE total and the overflow gets an explicit "+N more" row — the
     old "count must not exceed the visible rows" rule was the interim fix that hid 9 records
     behind "今日记录 6". */

  test('the rendered rows share one shownRecords window; the count is the true total with a +N row', () => {
    assert.match(TOMATO, /shownRecords \(\) \{\s*\n\s*return this\.todayRecords\.slice\(0, 6\)/, 'single shared window computed')
    // header count is the true total (A15) and the overflow row covers the hidden records
    assert.match(TOMATO, /countN', \{ n: todayRecords\.length \}/)
    assert.match(TOMATO, /hiddenRecords \(\) \{ return hiddenCount\(this\.todayRecords\.length, 6\) \}/)
    assert.match(TOMATO, /v-if="hiddenRecords"[\s\S]*moreRecords/, '"+N more" overflow row')
    // the v-for renders that same window (no independent slice)
    assert.match(TOMATO, /v-for="r in shownRecords"/)
    assert.doesNotMatch(TOMATO, /todayRecords\.slice\(0,6\)/)
  })
})

describe("searchview-unmount-cancels-pending-search", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SFC_PATH = path.join(ROOT, 'renderer/js/views/SearchView.vue')

  /** Extract the beforeUnmount method from the SFC and compile it standalone (brace-matched). */
  function loadBeforeUnmount () {
    const src = fs.readFileSync(SFC_PATH, 'utf8')
    const start = src.indexOf('beforeUnmount (')
    assert.ok(start > 0, 'beforeUnmount hook found in SearchView.vue')
    const open = src.indexOf('{', start)
    let depth = 0
    let end = -1
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break } }
    }
    assert.ok(end > 0, 'beforeUnmount body brace-matched')
    const body = src.slice(start, end + 1)
    return new Function(`return { ${body} }`).call(null).beforeUnmount
  }

  const beforeUnmount = loadBeforeUnmount()

  function makeVm ({ storeSearch, qText, pendingTimer }) {
    const commits = []
    const vm = {
      qText,
      _qTimer: pendingTimer ? 123 : null, // truthy = a debounce is pending
      _dayCheckTimer: null,
      $store: {
        state: { todo: { search: storeSearch } },
        commit (mut, payload) { commits.push({ mut, payload }) }
      }
    }
    return { vm, commits }
  }

  test('unmounting with a PENDING debounce does NOT commit the half-typed fragment', () => {
    const { vm, commits } = makeVm({ storeSearch: 'prev', qText: 'mee', pendingTimer: true })
    beforeUnmount.call(vm)
    assert.equal(commits.length, 0, 'no setSearch commit on teardown — the fragment is dropped')
    assert.equal(vm.$store.state.todo.search, 'prev', 'the store keeps the last confirmed value')
    assert.equal(vm.qText, 'prev', 'the input buffer reverts to the confirmed value')
    assert.equal(vm._qTimer, null, 'the pending debounce is cancelled')
  })

  test('unmounting with NO pending debounce (search already confirmed by the watcher) leaves the store alone', () => {
    const { vm, commits } = makeVm({ storeSearch: 'confirmed query', qText: 'confirmed query', pendingTimer: false })
    beforeUnmount.call(vm)
    assert.equal(commits.length, 0, 'no redundant commit')
    assert.equal(vm.$store.state.todo.search, 'confirmed query', 'an executed search survives unmount')
  })

  test('teardown never commits the raw input text (commit of qText)', () => {
    const src = fs.readFileSync(SFC_PATH, 'utf8')
    const start = src.indexOf('beforeUnmount (')
    const end = src.indexOf('watch:', start)
    const hook = src.slice(start, end)
    assert.ok(!hook.includes("commit('todo/setSearch'"), 'beforeUnmount must not commit setSearch (the flush race)')
    assert.match(hook, /clearTimeout\(this\._qTimer\)/, 'the pending debounce must still be cancelled')
  })
})

describe("settings-layout-white-noise-popover", () => {
  const require = createRequire(import.meta.url)

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const MODAL = path.join(ROOT, 'renderer/js/components/SettingsModal.vue')
  const MODAL_CSS = path.join(ROOT, 'renderer/js/components/settings/settingsModal.css')
  const BAR = path.join(ROOT, 'renderer/js/components/TomatoBar.vue')

  // [re-anchor] the modal's global styles were extracted verbatim to settings/settingsModal.css
  // (structure-size ratchet); assert against the parent + the extracted stylesheet together.
  const modalSrc = fs.readFileSync(MODAL, 'utf8') + '\n' + fs.readFileSync(MODAL_CSS, 'utf8')
  const barSrc = fs.readFileSync(BAR, 'utf8')
  const barTemplate = barSrc.match(/<template>([\s\S]*)<\/template>/)[1]

  /* ===================== Task A: settings UX (source-level contracts) ===================== */

  test('settings search bar, left nav column, and tab panels have clean unified top rhythm', () => {
    const nav = modalSrc.match(/\.settings-nav \{[\s\S]*?\}/)
    assert.ok(nav, '.settings-nav sidebar rule found')
    const search = modalSrc.match(/\.settings-search \{[\s\S]*?\}/)
    assert.ok(search, '.settings-search rule found')
    const header = modalSrc.match(/\.settings-header \{[\s\S]*?\}/)
    assert.ok(header, '.settings-header rule found')
    const panel = modalSrc.match(/\.tab-panel \{[^}]*\}/)
    assert.ok(panel, '.tab-panel rule found')
    assert.ok(!/--space-5/.test(panel[0]), 'tab panel top padding no longer the 20px token')
  })

  test('dead el-tabs rules removed in favor of semantic .settings-nav__item navigation', () => {
    assert.ok(!/\.setting_tabs \.el-tabs__nav \{ padding-left: 20px !important; \}/.test(modalSrc),
      'old 20px nav padding must stay gone')
    assert.ok(!/\.setting_tabs \.el-tabs__item:nth-child\(2\)/.test(modalSrc),
      'old el-tabs nth-child compensation must stay gone')
    assert.ok(!/\.setting_tabs \.el-tabs__item:last-child/.test(modalSrc),
      'old el-tabs last-child compensation must stay gone')
    assert.ok(!/left: 20px; right: 20px; bottom: 0/.test(modalSrc),
      'old full-width underline ::after must stay gone')
    assert.ok(!/height: 40px; line-height: 40px;/.test(modalSrc), 'dead 40px tab height must stay gone')
    assert.match(modalSrc, /\.settings-nav__item\.is-active/)
  })

  test('hints sit left-aligned under labels in .form-item__meta or wrap full-width inside .form-item__control', () => {
    assert.match(modalSrc, /\.form-item__meta \.tip|\.form-item__control \.tip/)
    assert.match(modalSrc, /text-align: left/)
  })

  test('empty-label rows use .form-item--bare and no empty label spans remain', () => {
    const labelRule = modalSrc.match(/\.form-item--bare \.form-item__label \{[^}]*\}/)
    const ctlRule = modalSrc.match(/\.form-item--bare \.form-item__control \{[^}]*\}/)
    assert.ok(labelRule && ctlRule, '.form-item--bare variant rules exist')
    assert.match(labelRule[0], /display: none/)
    assert.match(ctlRule[0], /justify-content: flex-start/)
    assert.ok(!/form-item__label"><\/span>/.test(modalSrc), 'no empty form-item__label spans left')
  })

  /* ===================== Task B: TomatoBar noise entry (behavior) ===================== */

  let cleanupGlobals = () => {}

  beforeAll(() => {
    const { JSDOM } = require('jsdom')
    const dom = new JSDOM('<!doctype html><html><body></body></body></html>'.replace('</body></body>', '</body></html>'), { url: 'http://localhost/' })
    const w = dom.window
    const g = globalThis
    const setGlobal = (k, v) => {
      try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
    }
    for (const [k, v] of Object.entries({
      window: w, document: w.document, navigator: w.navigator,
      HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, SVGElement: w.SVGElement,
      CustomEvent: w.CustomEvent, KeyboardEvent: w.KeyboardEvent, Event: w.Event
    })) setGlobal(k, v)
    cleanupGlobals = () => {
      for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'SVGElement', 'CustomEvent', 'KeyboardEvent', 'Event']) {
        try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
      }
      dom.window.close()
    }
  })

  afterAll(() => { cleanupGlobals() })

  function loadBarComponent () {
    const m = barSrc.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, 'TomatoBar.vue: <script> block not found')
    const code = m[1]
      .replace(/^\s*import\s+[^;]+?from\s+'[^']+'\s*(\/\/[^\n]*)?$/mg, '')
      .replace(/\bas\s+any\b/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    // stubs for the stripped imports: mediaRegistry.NOISES mirrors the real registry shape
    const NOISES = [
      { id: 'rain', file: 'rain.mp3', labelKey: 'statsH.TomatoBar.noiseRain' },
      { id: 'whitenoise', file: 'whitenoise.ogg', labelKey: 'statsH.TomatoBar.noiseWhitenoise' }
    ]
    const factory = new Function('dayjs', 'FMT', 'formatMMSS', 'NOISES', 'remainingSecOfState', 'store', 'roleButtonActivate', 'observeDispatch', code)
    return factory(
      () => ({ format: () => 0 }), 'date', n => '00:00', NOISES,
      () => 1500, null, fn => fn, () => Promise.resolve({ ok: true })
    )
  }

  function mountBar ({ routeName = 'todo-list-today', whiteNoiseAudio = '', updateOk = true } = {}) {
    const Vue = require('vue')
    const Vuex = require('vuex')
    const Comp = loadBarComponent()
    Comp.template = barTemplate // full build of vue (compile available) renders the SFC template
    const calls = { updates: [] }
    const store = Vuex.createStore({
      state: {
        tomato: { status: 'default' },
        settings: { whiteNoiseAudio, dailyTomatoTarget: 8 },
        todo: { views: { todayTodoList: [] }, todoList: [] }
      },
      actions: {
        'settings/update' (ctx, patch) {
          calls.updates.push(patch)
          return updateOk ? Promise.resolve({ ok: true }) : Promise.resolve({ ok: false, error: new Error('ipc down') })
        }
      }
    })
    const app = Vue.createApp(Comp)
    app.use(store)
    app.config.globalProperties.$route = { name: routeName }
    app.config.globalProperties.$t = key => key
    app.component('app-icon', { template: '<i/>' })
    const host = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(host)
    const vm = app.mount(host)
    return { vm, calls, host }
  }

  const q = (vm, sel) => vm.$el.querySelector(sel)

  test('the bar renders the ♪ noise toggle identically on every route (no slim variant)', () => {
    for (const routeName of ['todo-list-today', 'stats-view']) {
      const mounted = mountBar({ routeName })
      try {
        assert.ok(q(mounted.vm, '.tb-noise-toggle'), `noise toggle rendered on ${routeName}`)
        assert.match(q(mounted.vm, '.tb-noise-toggle').getAttribute('aria-expanded'), /false/)
      } finally { mounted.vm.$.appContext.app.unmount() }
    }
  })

  test('clicking the toggle opens the chip popover: none chip + the NOISES registry entries', async () => {
    const { vm } = mountBar()
    try {
      q(vm, '.tb-noise-toggle').click()
      await vm.$nextTick()
      const pop = q(vm, '.tb-noise-pop')
      assert.ok(pop, 'popover opens on click')
      const chips = [...pop.querySelectorAll('.tb-noise__item')]
      assert.equal(chips.length, 3, 'none + 2 registry noises')
      assert.match(chips[0].textContent, /noiseNone/, 'first chip is the no-playback option')
      assert.match(chips[0].className, /\bon\b/, 'with an empty whiteNoiseAudio the none chip is marked on')
    } finally { vm.$.appContext.app.unmount() }
  })

  test('picking a chip writes settings.whiteNoiseAudio and closes; a failed write keeps the popover open', async () => {
    const ok = mountBar()
    try {
      ok.vm.toggleNoise()
      await ok.vm.$nextTick()
      const chips = [...ok.vm.$el.querySelectorAll('.tb-noise__item')]
      chips[1].click() // 'rain'
      await ok.vm.$nextTick()
      await Promise.resolve()
      assert.deepEqual(ok.calls.updates, [{ whiteNoiseAudio: 'rain' }], 'settings/update carries the picked id')
      await ok.vm.$nextTick()
      assert.equal(q(ok.vm, '.tb-noise-pop'), null, 'popover collapses after a successful pick')
    } finally { ok.vm.$.appContext.app.unmount() }

    const fail = mountBar({ updateOk: false })
    try {
      fail.vm.toggleNoise()
      await fail.vm.$nextTick()
      ;[...fail.vm.$el.querySelectorAll('.tb-noise__item')][1].click()
      await Promise.resolve()
      await fail.vm.$nextTick()
      assert.ok(q(fail.vm, '.tb-noise-pop'), 'popover stays open when the write reports {ok:false}')
    } finally { fail.vm.$.appContext.app.unmount() }
  })

  test('Escape and outside clicks close the popover; reflect the current whiteNoiseAudio selection', async () => {
    const { vm } = mountBar({ whiteNoiseAudio: 'whitenoise' })
    try {
      vm.toggleNoise()
      await vm.$nextTick()
      assert.ok(q(vm, '.tb-noise__item.on'), 'current selection chip marked on')
      vm.toggleNoise() // close again so the Escape leg exercises a real open→close transition
      await vm.$nextTick()
      globalThis.document.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await vm.$nextTick()
      assert.equal(q(vm, '.tb-noise-pop'), null, 'Escape closes the popover')

      vm.toggleNoise()
      await vm.$nextTick()
      globalThis.document.body.dispatchEvent(new globalThis.Event('click', { bubbles: true }))
      await vm.$nextTick()
      assert.equal(q(vm, '.tb-noise-pop'), null, 'outside click closes the popover')

      vm.toggleNoise()
      await vm.$nextTick()
      q(vm, '.tb-noise-pop').dispatchEvent(new globalThis.Event('click', { bubbles: true }))
      await vm.$nextTick()
      assert.ok(q(vm, '.tb-noise-pop'), 'a click inside the popover does not close it')
    } finally { vm.$.appContext.app.unmount() }
  })
})

describe("settings-tabs-data-restore-contracts", () => {
  const readFileSync = __u19_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const parent = read('renderer/js/components/SettingsModal.vue')
  const shortcutsTab = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
  // stamping helpers moved to settingsDataRestore.js (2026-12-04 size split); pins span both
  const dataTab = read('renderer/js/components/settings/SettingsDataTab.vue') + '\n' +
    read('renderer/js/components/settings/settingsDataRestore.js')
  const enE = read('renderer/js/i18n/locales/en-US-E.js')
  const zhE = read('renderer/js/i18n/locales/zh-CN-E.js')

  test('shortcuts: isDirty is false until the getSettings snapshot resolves', () => {
    assert.match(shortcutsTab, /if \(this\._shortcutSnapshot === undefined\) return false/)
  })

  test('shortcuts: discard() is a no-op when the snapshot never loaded', () => {
    const discard = shortcutsTab.match(/discard \(\) \{([\s\S]*?)\n\s{4}\}/)[1]
    assert.match(discard, /if \(this\._shortcutSnapshot === undefined\) return/)
    assert.match(discard, /JSON\.parse\(this\._shortcutSnapshot\)/)
    // the guard must precede the parse
    assert.ok(discard.indexOf('undefined') < discard.indexOf('JSON.parse'))
  })

  test('shortcuts: saveShortcuts commits through settings/update (no bare IPC bypass)', () => {
    assert.match(shortcutsTab, /const snap = JSON\.parse\(JSON\.stringify\(this\.shortcutForm\)\)/)
    assert.match(shortcutsTab, /this\.\$store\.dispatch\('settings\/update', \{ shortcutKeySettings: snap \}\)/)
    assert.ok(!/window\.todoAPI\.updateSettings/.test(shortcutsTab), 'bare todoAPI.updateSettings lets dbMirror write stale shortcuts back')
    // snapshot updated after save so isDirty returns false immediately
    const save = shortcutsTab.match(/saveShortcuts \(\) \{([\s\S]*?)\n\s{4}\}/)[1]
    assert.match(save, /this\._shortcutSnapshot = JSON\.stringify\(this\.shortcutForm\)/)
  })

  test('shortcuts: conflict toast takes the colon from the i18n value', () => {
    assert.match(shortcutsTab, /\$t\('statsE\.SettingsModal\.shortcutConflictMsg', \{ combo \}\)/)
    assert.ok(!/shortcutConflictTitle[\s\S]{0,80}'：'/.test(shortcutsTab), 'hardcoded full-width colon must be gone')
    assert.match(enE, /"shortcutConflictMsg": "Shortcut conflict: \{combo\}"/)
    assert.match(zhE, /"shortcutConflictMsg": "快捷键冲突：\{combo\}"/)
  })

  test('settings modal: DOM panel order matches tab order (tomato → data → about)', () => {
    const tomato = parent.indexOf("tab==='tomato'")
    const data = parent.indexOf("<settings-data-tab")
    const about = parent.indexOf("tab==='about'")
    assert.ok(tomato > -1 && data > -1 && about > -1)
    assert.ok(tomato < data, 'data tab must come after tomato in the DOM')
    assert.ok(data < about, 'data tab must come before about in the DOM (was trailing the file)')
    // the about panel no longer carries the stale "Data management" comment
    const aboutBlock = parent.slice(about, parent.indexOf('</template>'))
    assert.ok(!aboutBlock.includes('<!-- Data management -->'))
  })

  test('data tab: writeBackupNow polls instead of a blind 1200ms timeout', () => {
    const fn = dataTab.match(/async writeBackupNow \(\) \{([\s\S]*?)\n\s{4}\},/)[1]
    assert.ok(!/setTimeout\(\(\) =>/.test(fn), 'blind setTimeout race must be gone')
    // F6 (2026-09-24): the poll moved into verifySnapshotWritten; writeBackupNow delegates to it
    assert.match(fn, /await this\.verifySnapshotWritten\(\)/)
    const helper = dataTab.match(/async verifySnapshotWritten \(\) \{([\s\S]*?)\n\s{4}\},/)[1]
    assert.match(helper, /readCriticalStateBackup/)
    assert.match(helper, /Date\.now\(\) \+ 7[0-9]00/, 'poll window covers the store-side 5s debounce')
    assert.match(fn, /this\.backingUp = true/)
    // busy flag wired to the button to block double-click re-entry
    assert.match(dataTab, /:disabled="backingUp" @click="writeBackupNow"/)
  })

  test('data tab: exportXlsx catches failures and tolerates dirty subtasks JSON', () => {
    assert.match(dataTab, /catch \(e\) \{\s*\n\s*\/\/ Dirty subtask JSON[\s\S]*?exportFailedMsg/)
    assert.match(dataTab, /subtaskLines \(raw\) \{[\s\S]*?try \{ return \(JSON\.parse\(raw \|\| '\[\]'\)\)[\s\S]*?\} catch \{ return '' \}/)
    assert.match(enE, /"exportFailedMsg": "Export failed: "/)
    assert.match(zhE, /"exportFailedMsg": "导出失败："/)
    assert.ok(!/\(JSON\.parse\(t\.subtasks/.test(dataTab), 'raw subtask parse must go through the guarded helper')
  })

  test('data tab: restore field set (settings + habits + category) — deduped into the shared applyRestoreDump', () => {
    // P3 (2026-09-12): both restore paths funnel through one shared applyRestoreDump; the segment
    // set is asserted there once instead of in two hand-copied method bodies
    for (const caller of ['restoreFromAutoBackup', 'restoreFromBackup']) {
      const m = dataTab.match(new RegExp('(async )?' + caller + ' \\(\\) \\{[\\s\\S]*?\\n {4}\\}'))
      assert.ok(m && m[0].includes('applyRestoreDump'), caller + ' must funnel through applyRestoreDump')
    }
    const dump = dataTab.match(/async applyRestoreDump \(dump\) \{([\s\S]*?)\n {4}\}/)[1]
    for (const seg of ["commit('settings/restore'", "commit('category/setListRestore'", "commit('habits/replaceAll'", 'restoreTomatoLedger(b)', 'parseTodoState(b.todoState)']) {
      assert.ok(dump.includes(seg), `shared restore pipeline missing ${seg}`)
    }
  })

  test('data tab: both restore confirm copies state the merge semantics (bilingual)', () => {
    assert.match(enE, /"criticalRestoreConfirmMsg": "[^"]*merge-restored[^"]*"/)
    assert.match(enE, /"autoRestoreConfirm": "[^"]*Merge-restore[^"]*"/)
    assert.match(zhE, /"criticalRestoreConfirmMsg": "[^"]*合并恢复[^"]*"/)
    assert.match(zhE, /"autoRestoreConfirm": "[^"]*合并恢复[^"]*"/)
  })

  test('sync-hardening: restored todo rows are stamped dirty so LAN LWW / cloud filter cannot self-revert the restore', () => {
    // Backup rows carry backup-time updateTime + status:'sync': peers holding newer rows would
    // win LWW within one round, and the cloud dirty filter skips status:'sync' — the restore
    // silently reverted itself. Every restored row must be re-stamped status:'update' + fresh
    // updateTime (restore = the user wants the backup's data to win).
    assert.match(dataTab, /function restoreStampRow \(row, now = null\) \{[\s\S]*?status: 'update', updateTime: now \|\| Date\.now\(\)/)
    const dump = dataTab.match(/async applyRestoreDump \(dump\) \{([\s\S]*?)\n {4}\}/)[1]
    assert.ok(dump.includes('rows.push(restoreStampRow(r))'),
      'both todoList and recycleList rows must go through restoreStampRow before upsertMany')
    assert.ok(!dump.includes('rows.push(r))\n'), 'no unstamped row may reach upsertMany')
    // behavioral check on the extracted helper
    const fn = new Function(dataTab.match(/function restoreStampRow[\s\S]*?\n\}/)[0] + '\nreturn restoreStampRow')()
    const now = 1700000000000
    const stamped = fn({ taskId: 't1', status: 'sync', updateTime: 123 }, now)
    assert.equal(stamped.status, 'update')
    assert.equal(stamped.updateTime, now)
    assert.equal(stamped.taskId, 't1') // rest of the row carried over
    assert.equal(fn(null, now), null) // defensive
  })

  // ---------------- 2026-09-26 wave: B13 SCHEMA_V guard + B2 filter/plan LWW restamp + metaState restore ----------------

  test('parseTodoState guards against the shared SCHEMA_V constant, not a hardcoded literal', () => {
    // The literal '> 1' duplicated SCHEMA_V as a second source of truth (parseStampedSeg already
    // uses the constant); it must read '> SCHEMA_V' so a future SCHEMA_V bump keeps both guards in lockstep.
    assert.match(dataTab, /Number\(td\.schemaV\) > SCHEMA_V/, 'parseTodoState must compare against SCHEMA_V')
    assert.ok(!/> 1 \(backup from a newer app version\)/.test(dataTab), 'the hardcoded "> 1" literal error copy must be gone')
    // the error message interpolates the constant, mirroring parseStampedSeg
    const fn = dataTab.match(/parseTodoState \(raw\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(fn, /\+ SCHEMA_V \+/)
  })

  test('restored saved-filter rows are re-stamped fresh (LAN LWW cannot self-revert the restore)', () => {
    assert.match(dataTab, /function restoreStampLww \(row, now\) \{[\s\S]*?updatedAt: now \}/)
    const fn = dataTab.match(/async restoreSavedFilters \(b\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(fn, /restoreStampLww\(f, now\)/, 'filter rows must go through restoreStampLww before filter.putMany')
    assert.match(fn, /const now = Date\.now\(\)/, 'the stamp is batched once per restore')
    assert.ok(!/putMany', list\)/.test(fn), 'the raw backup list must NOT reach filter.putMany un-stamped')
  })

  test('restored plan-chip rows are re-stamped fresh (same LWW rule as filters)', () => {
    const fn = dataTab.match(/async restorePlanChips \(b\) \{[\s\S]*?\n {4}\},/)[0]
    assert.match(fn, /restoreStampLww\(c, now\)/, 'chips must go through restoreStampLww before plan.putMany')
    assert.match(fn, /const now = Date\.now\(\)/)
    assert.ok(!/putMany', chips\)/.test(fn), 'the raw backup chips must NOT reach plan.putMany un-stamped')
  })

  test('metaState: applyRestoreDump restores the meta segment through the whitelisted meta.put door', () => {
    const dump = dataTab.match(/async applyRestoreDump \(dump\) \{([\s\S]*?)\n {4}\}/)[1]
    assert.ok(dump.includes('restoreMetaState(b)'), 'the metaState segment must be restored in the shared pipeline')
    const fn = dataTab.match(/async restoreMetaState \(b\) \{[\s\S]*?\n {4}\},/)[0]
    const wl = dataTab.match(/const META_RESTORE_PREFIXES = \[[\s\S]*?\]/)[0]
    for (const prefix of ['repeatRule:', 'tomatoEstimateState:', 'projectDeadline:', 'projectStatus:', 'projectCategoryFlag:', 'projectMilestones:', 'projectCategoryIds']) {
      assert.ok(wl.includes("'" + prefix + "'"), `restore whitelist must cover ${prefix}`)
    }
    assert.match(fn, /META_RESTORE_PREFIXES/, 'restore filters entries through META_RESTORE_PREFIXES')
    assert.match(fn, /commitCommand\('meta', 'put'/, 'meta entries go through the same command door as the habits blob')
    assert.match(fn, /parseStampedSeg\(b\.metaState\)/, 'the segment is schemaV-guarded like every other stamped segment')
    assert.match(fn, /invalidateEstimateCache/, 'the memoized tomato-estimate cache is invalidated after a restore')
  })
})

describe("sfc-vite-render-gates", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

  // Fail-closed (W79-F3, fail-closed gate doctrine): a missing or empty
  // scan dir means the guard would assert over zero files — vacuous green. Explode instead.
  function walk (dir, acc = []) {
    const abs = path.join(ROOT, dir)
    if (!fs.existsSync(abs)) throw new Error(`walk: scan dir missing — ${dir} (vacuous guard, fail closed)`)
    if (!acc.length && !fs.readdirSync(abs).length) throw new Error(`walk: scan dir empty — ${dir} (vacuous guard, fail closed)`)
    for (const f of fs.readdirSync(abs)) {
      const p = path.join(dir, f)
      if (fs.statSync(path.join(ROOT, p)).isDirectory()) walk(p, acc)
      else if (f.endsWith('.vue') || f.endsWith('.js')) acc.push(p)
    }
    return acc
  }

  test('sfc-gate: every .vue carries <template> and <script lang="ts">', () => {
    const broken = []
    for (const f of walk('renderer/js')) {
      if (!f.endsWith('.vue')) continue
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!/<template>\r?\n[\s\S]*?\r?\n<\/template>/.test(src)) broken.push(`${f}: missing <template>`)
      if (!/<script lang="ts">/.test(src)) broken.push(`${f}: script is not lang="ts"`)
    }
    assert.deepEqual(broken, [], broken.join('\n'))
  })

  test('sfc-gate: no template: string components remain in renderer js (SFC is the only template carrier)', () => {
    const offenders = []
    for (const f of walk('renderer/js')) {
      if (!f.endsWith('.js') || f.endsWith('.render.js') || f.endsWith('router.js')) continue
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (/\btemplate:\s*[`']/.test(src)) offenders.push(f)
    }
    assert.deepEqual(offenders, [], 'runtime template strings must not return; offenders: ' + offenders.join(', '))
  })

  test('sfc-gate: CSP stays free of unsafe-eval and vendor Vue stays runtime-only', () => {
    const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8')
    assert.ok(!html.includes('unsafe-eval'), 'CSP must not re-introduce unsafe-eval (SFC templates are compiled at build time)')
    const vendor = fs.readFileSync(path.join(ROOT, 'assets/vendor-lib/vue3.global.prod.js'), 'utf8')
    const runtimeDist = fs.readFileSync(path.join(ROOT, 'node_modules/vue/dist/vue.runtime.global.prod.js'), 'utf8')
    assert.equal(vendor, runtimeDist, 'vendor vue3.global.prod.js must be the runtime-only build in lockstep with @vue/compiler-dom')
  })

  test('sfc-gate: renderer entry is the Vite module source form', () => {
    const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8')
    assert.ok(html.includes('<script type="module" src="/js/main.js">'), 'entry must be the Vite-processed module source (/js/main.js)')
  })

  test('sfc-gate: walker fails closed on a missing scan dir (a vanished renderer/js must turn the guard red, not green)', () => {
    assert.throws(() => walk('renderer/js/does-not-exist-w79'), /vacuous guard, fail closed/)
  })
})

describe("shortcuts-capture-modifier-rules", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  function pureFns (file, names, marker) {
    const src = read(file)
    const re = new RegExp('\\[' + (marker || 'component-fixes') + '\\] pure-start[^\\n]*\\n([\\s\\S]*?)\\[' + (marker || 'component-fixes') + '\\] pure-end')
    const m = src.match(re)
    assert.ok(m, `${file}: pure block markers missing`)
    const fn = new Function(m[1] + `\nreturn { ${names.join(', ')} }`)
    return fn()
  }

  /** shortcuts.js requires 'electron' at the top — for the plain-node pure helpers, take
   *  everything before `function createShortcuts` and drop the require lines. */
  function shortcutMainFns (names) {
    const src = read('src/main/shortcuts.js')
    const head = src.slice(0, src.indexOf('function createShortcuts'))
      .split('\n')
      .filter(l => !l.includes("require('") && !l.includes('require("'))
      .join('\n')
    const fn = new Function(head + `\nreturn { ${names.join(', ')} }`)
    return fn()
  }

  /* ---------- #3: renderer capture rejects modifier-less typing keys ---------- */

  test('isCommittableCapture: bare letters/digits rejected, modifier combos and non-typing keys accepted', () => {
    const { isCommittableCapture } = pureFns('renderer/js/components/settings/SettingsShortcutsTab.vue', ['isCommittableCapture', 'captureCombo'])
    // bare letter/digit with no modifier must be rejected (used to be captured and registered system-wide)
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, 't'), false)
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, '1'), false)
    // any modifier present → committable
    assert.equal(isCommittableCapture({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 't'), true)
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }, '1'), true)
    // non-typing keys without a modifier stay committable
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, 'f5'), true)
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, ' '), true)
    assert.equal(isCommittableCapture({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, 'delete'), true)
  })

  test('captureCombo + guard: ctrl+t records ctrl+t, bare t records nothing', () => {
    const { isCommittableCapture, captureCombo } = pureFns('renderer/js/components/settings/SettingsShortcutsTab.vue', ['isCommittableCapture', 'captureCombo'])
    const ctrlT = { ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }
    assert.equal(captureCombo(ctrlT, 't'), 'ctrl+t')
    assert.equal(isCommittableCapture(ctrlT, 't'), true)
    const bare = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }
    assert.equal(isCommittableCapture(bare, 't'), false)
  })

  test('SettingsShortcutsTab wiring: handleCaptureKey rejects non-committable combos with a warning toast', () => {
    const src = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
    assert.match(src, /const combo = captureCombo\(e, k\)[\s\S]*?if \(!isCommittableCapture\(e, k\)\) \{[\s\S]*?\$message\.warning[\s\S]*?this\.stopCapture\(\)[\s\S]*?return[\s\S]*?\}/)
  })

  /* ---------- #3: main-process clamp on global registration ---------- */

  test('hasModifier: global accelerators need at least one modifier', () => {
    const { hasModifier } = shortcutMainFns(['hasModifier'])
    assert.equal(hasModifier('t'), false)
    assert.equal(hasModifier('1'), false)
    assert.equal(hasModifier('f5'), false)
    assert.equal(hasModifier('ctrl+t'), true)
    assert.equal(hasModifier('ctrl+shift+1'), true)
    assert.equal(hasModifier('alt+space'), true)
    assert.equal(hasModifier('cmd+x'), true)
    assert.equal(hasModifier(''), false)
  })

  test('applyShortcuts clamps modifier-less global combos: toggleMainWindow + quickAddGlobal guarded', () => {
    const src = read('src/main/shortcuts.js')
    assert.match(src, /if \(s\.toggleMainWindow\) \{\s*\n\s*if \(!hasModifier\(s\.toggleMainWindow\)\) \{[\s\S]*?warnUnregistrable[\s\S]*?\} else \{\s*\n\s*registerGlobal/)
    assert.match(src, /if \(s\.quickAddGlobal\) \{\s*\n\s*if \(!hasModifier\(s\.quickAddGlobal\)\) \{[\s\S]*?warnUnregistrable[\s\S]*?\} else \{\s*\n\s*registerGlobal/)
  })

  /* ---------- shift-digit-shortcuts-dead: normalizeInputKey maps shifted symbols to digits ---------- */

  test('normalizeInputKey: Shift+digit before-input fixture builds ctrl+shift+1, not ctrl+shift+!', () => {
    const { normalizeInputKey } = shortcutMainFns(['normalizeInputKey'])
    // real before-input-event fixture: input.key carries the shifted character, input.code the physical digit
    assert.equal(normalizeInputKey({ control: true, shift: true, key: '!', code: 'Digit1' }), '1')
    assert.equal(normalizeInputKey({ shift: true, key: '@', code: 'Digit2' }), '2')
    // no input.code available (older webContents): fall back to the US shifted-symbol table
    assert.equal(normalizeInputKey({ shift: true, key: '!', code: '' }), '1')
    assert.equal(normalizeInputKey({ shift: true, key: ')', code: '' }), '0')
    // unshifted keys pass through unchanged; aliases still resolve
    assert.equal(normalizeInputKey({ shift: false, key: '1', code: 'Digit1' }), '1')
    assert.equal(normalizeInputKey({ key: 'a' }), 'a')
    assert.equal(normalizeInputKey({ key: 'Del' }), 'delete')
  })

  test('onBeforeInput builds the combo via normalizeInputKey (not raw normalizeKey(input.key))', () => {
    const src = read('src/main/shortcuts.js')
    assert.match(src, /const key = normalizeInputKey\(input\)/)
    assert.ok(!/const key = normalizeKey\(input\.key\)/.test(src), 'shifted-character key must not leak into the combo')
  })
})

describe("sn-foot-theme-toggle", () => {
  const readFileSync = __u22_readFileSync
  const isDarkNow = __u22_isDarkNow
  const themeLabelKey = __u22_themeLabelKey
  const toggleThemeMode = __u22_toggleThemeMode
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')
  const vm = (colorMode, sysDark) => ({ $store: { state: { settings: { colorMode } } }, sysDark })

  test('isDarkNow: explicit modes win, "system" follows the live OS scheme', () => {
    assert.equal(isDarkNow(vm('dark', false)), true)
    assert.equal(isDarkNow(vm('dark', true)), true)
    assert.equal(isDarkNow(vm('light', true)), false)
    assert.equal(isDarkNow(vm('system', true)), true)
    assert.equal(isDarkNow(vm('system', false)), false)
    // degraded store (boot order, tests): never throw, fall back to light
    assert.equal(isDarkNow({ $store: null, sysDark: false }), false)
  })

  test('isDarkNow: a missing colorMode (pre-migration settings blob) resolves to light, not dark', () => {
    assert.equal(isDarkNow(vm(undefined, false)), false)
    assert.equal(isDarkNow(vm(undefined, true)), false)
  })

  test('the label names the destination: to-dark while light, to-light while dark', () => {
    assert.equal(themeLabelKey(false), 'statsG.SideNav.themeToDark')
    assert.equal(themeLabelKey(true), 'statsG.SideNav.themeToLight')
  })

  test('toggleThemeMode: dispatches the OPPOSITE explicit mode through settings/update', async () => {
    const calls = []
    const mk = (colorMode, sysDark) => ({
      sysDark,
      $store: { state: { settings: { colorMode } }, dispatch: (...args) => { calls.push(args); return Promise.resolve() } }
    })
    await toggleThemeMode(mk('light', false))
    await toggleThemeMode(mk('dark', true))
    assert.deepEqual(calls, [
      ['settings/update', { colorMode: 'dark' }],
      ['settings/update', { colorMode: 'light' }]
    ])
    // never writes 'system' — one click always lands on a concrete, visible theme
    for (const [, patch] of calls) assert.notEqual(patch.colorMode, 'system')
  })

  test('toggleThemeMode: degrades to returning the target mode when no store is mounted', () => {
    // no store at all: colorMode is unknown → resolves light → target dark (never throws)
    assert.equal(toggleThemeMode({ $store: null, sysDark: false }), 'dark')
    // store present but no dispatch (degraded host): the target still comes back for the caller
    assert.equal(toggleThemeMode({ $store: { state: { settings: { colorMode: 'dark' } } } }), 'light')
  })

  test('AppIcon ships the moon glyph next to the sun glyph', () => {
    const icons = read('renderer/js/components/AppIcon.js')
    assert.match(icons, /^\s*moon:\s*'M21 12\.79A9 9 0 1 1 11\.21 3 7 7 0 0 0 21 12\.79z',?$/m)
    assert.match(icons, /^\s*sun:/m)
  })

  test('SnFootActions renders the toggle in BOTH foot variants', () => {
    const foot = read('renderer/js/components/side-nav/SnFootActions.vue')
    // expanded (sn-account row) + collapsed (sn-collapsed-foot): one data-act="theme" each
    assert.equal((foot.match(/data-act="theme"/g) || []).length, 2)
    assert.equal((foot.match(/@click="toggleTheme"/g) || []).length, 2)
    // state is conveyed to AT, and the icon reflects the CURRENT theme (sun while dark)
    assert.equal((foot.match(/:aria-pressed="isDark \? 'true' : 'false'"/g) || []).length, 2)
    assert.equal((foot.match(/:name="isDark \? 'sun' : 'moon'"/g) || []).length, 2)
    // the settings gear keeps its own contract (updater dot)
    assert.match(foot, /v-if="updateReady" class="sn-upd-dot"/)
  })

  test('SnFootActions declares every identifier its template binds (structure guard contract)', () => {
    const foot = read('renderer/js/components/side-nav/SnFootActions.vue')
    // no mixins: the guard scans declarations on the component and would red a mixin-provided member
    assert.ok(!/mixins:/.test(foot), 'theme state must be declared on the component, not injected by a mixin')
    for (const decl of [/isDark \(\)/, /themeToggleLabelKey \(\)/, /toggleTheme \(\)/, /sysDark: false/]) {
      assert.match(foot, decl)
    }
    // and it must not reintroduce the two shape-level regressions the suite caught
    assert.ok(!/<style[^>]*\sscoped/.test(foot), '<style scoped> is forbidden (global cascade contract)')
    assert.match(foot, /<style>[\s\S]*\.sn-foot-cluster \{ display: flex; align-items: center; gap: 4px; \}/)
  })

  test('SideNav.vue stays out of it: the foot is mounted by the parent without new props', () => {
    const sideNav = read('renderer/js/components/SideNav.vue')
    assert.ok(!/sn-foot-actions[^>]*:dark=/.test(sideNav), 'parent must not own theme state')
    assert.match(sideNav, /<sn-foot-actions collapsed/)
  })

  test('both locales carry the toggle labels (a missing key renders the raw path)', () => {
    for (const file of ['renderer/js/i18n/locales/zh-CN-G.js', 'renderer/js/i18n/locales/en-US-G.js']) {
      const src = read(file)
      assert.match(src, /themeToDark:\s*'[^']+'/, file + ' themeToDark')
      assert.match(src, /themeToLight:\s*'[^']+'/, file + ' themeToLight')
    }
  })
})

describe("subtasks-reminders-viewmore-weather-contracts", () => {
  const readFileSync = __u23_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const PARENT = read('renderer/js/components/EditPanel.vue')
  const SUBTASKS = read('renderer/js/components/edit-panel/EpSubtasks.vue')
  const REMINDERS = read('renderer/js/components/edit-panel/EpReminders.vue')
  const GROUP = read('renderer/js/components/TodoGroupBlock.vue')
  const TAGPANEL = read('renderer/js/components/side-nav/SnTagPanel.vue')
  const SIDENAV = read('renderer/js/components/SideNav.vue')
  const VIEWMORE = read('renderer/js/components/ViewMoreMenu.vue')
  const WEATHER = read('renderer/js/components/WeatherWidget.vue')
  const TAGS = read('renderer/js/components/edit-panel/EpTags.vue')
  const EN_E = read('renderer/js/i18n/locales/en-US-E.js')
  const ZH_E = read('renderer/js/i18n/locales/zh-CN-E.js')

  /** Extract the "[d12-fixes] pure-start ... pure-end" block from a source file and evaluate it. */
  function extractPure (src, file, names) {
    const s = src.indexOf('[d12-fixes] pure-start')
    assert.ok(s >= 0, `pure block not found in ${file}`)
    const codeStart = src.indexOf('*/', s) + 2
    const codeEnd = src.indexOf('[d12-fixes] pure-end')
    const exports = {}
    // eslint-disable-next-line no-new-func
    new Function('exports', src.slice(codeStart, codeEnd) + `\nObject.assign(exports, { ${names.join(', ')} })`)(exports)
    return exports
  }

  /* ---------------- R2: EpSubtasks inline rename + EditPanel wiring ---------------- */

  test('EpSubtasks declares the rename emit and renders an inline rename editor', () => {
    assert.match(SUBTASKS, /emits: \['add', 'toggle', 'remove', 'move', 'rename'\]/)
    // [W26] row ops are identified by the row object / its stable `_key`, no longer an index
    assert.match(SUBTASKS, /@dblclick="startRename\(s\)"/)
    // D4 (17bddc2b) added the IME guard: Enter commits via onRenameEnter (composition-aware),
    // commitRename remains the blur/normal path
    assert.match(SUBTASKS, /@keydown\.enter\.prevent\.stop="onRenameEnter\(s, \$event\)"/)
    assert.match(SUBTASKS, /@blur="commitRename\(s\)"/)
  })

  test('commitRename emits rename with (row, trimmed text) keyed by _key and is re-entrancy safe', () => {
    const commit = SUBTASKS.slice(SUBTASKS.indexOf('commitRename (s)'))
    assert.match(commit, /if \(!s \|\| this\.renameKey !== s\._key\) return/, 'blur after Enter commit is a no-op')
    assert.match(commit, /this\.\$emit\('rename', s, text\)/)
  })

  test('EditPanel binds @rename and routes it through the unified save pipeline', () => {
    assert.match(PARENT, /@rename="renameSub"/)
    // [re-anchor] renameSubInList moved to editpanel/subtaskOps.js (structure-size ratchet); the
    // parent's renameSub delegates with the host as vm.
    const fn = read('renderer/js/components/editpanel/subtaskOps.js').slice(read('renderer/js/components/editpanel/subtaskOps.js').indexOf('renameSubInList'))
    assert.match(fn, /_key === sub\._key/, 'the row is resolved by its stable _key')
    assert.match(fn, /sub2\.text = t/)
    assert.match(fn, /markDirty\('subtasks'\); vm\.queueSave\(\{\}\)/)
    assert.match(PARENT, /renameSub \(sub, text\) \{ return subtaskOps\.renameSubInList\(this, sub, text\) \}/)
  })

  /* ---------------- R15: EpTags Enter-only commit (no @blur commit) ---------------- */

  test('the tag input no longer commits on blur — Enter is the only commit path', () => {
    assert.doesNotMatch(TAGS, /@blur="addTag"/, 'blur must not fire addTag (surprise commit on click-away/IME)')
    assert.match(TAGS, /@keydown\.enter\.prevent="onTagEnter"/)
    // the IME guard stays on the Enter path
    assert.match(TAGS, /onTagEnter \(e\) \{\s*\n\s*if \(e\.isComposing \|\| e\.keyCode === 229\) return/)
  })

  /* ---------------- R5: EpReminders null-time row retention ---------------- */

  test('an all-null commit does not close the editor while rows are still being edited', () => {
    // Without the fix the body is `if (!list.length) { this.clearRemind(); return }` — clearing the
    // time picker on the only row closed the popover and dropped the uncommitted row.
    const commit = REMINDERS.slice(REMINDERS.indexOf('commitReminders ()'))
    assert.match(commit, /if \(!list\.length\) \{\s*\n\s*if \(!this\.remindRows\.length\) this\.clearRemind\(\)/)
    assert.doesNotMatch(commit, /if \(!list\.length\) \{ this\.clearRemind\(\); return \}/)
  })

  /* ---------------- R7/R8: TodoGroupBlock gear label + focus-within ---------------- */

  test('gear button carries an accessible label, not just a hover title', () => {
    assert.match(GROUP, /:aria-label="\$t\('statsE\.TodoGroupBlock\.groupSettingsAria'\)"/)
    // [D18-DOM3] copy made honest: the gear opens the GLOBAL settings modal, so the label no longer claims a group-scoped surface
    assert.match(EN_E, /"groupSettingsAria": "Open view settings"/)
    assert.match(ZH_E, /"groupSettingsAria": "打开视图设置"/)
  })

  test('header-append buttons are revealed on focus-within, matching hover', () => {
    assert.match(GROUP, /\.todo-list-item-group__header-container:focus-within \.todo-list-item-group__header-append\{opacity:1\}/)
  })

  /* ---------------- R12: SnTagPanel '+N more' overflow ---------------- */

  test('SnTagPanel renders a +N overflow row past the 10-tag cap and emits more', () => {
    assert.match(TAGPANEL, /v-if="tags\.length > 10"/)
    assert.match(TAGPANEL, /tags\.length - 10/)
    assert.match(TAGPANEL, /emits: \['more'\]/)
    assert.match(TAGPANEL, /\$emit\('more'\)/)
    // shard contract (w5-sidenav-split): side-nav keys stay in statsG.SideNav — the row reuses
    // the existing manageTagTitle key instead of minting a new one
    assert.match(TAGPANEL, /\$t\('statsG\.SideNav\.manageTagTitle'\)/)
  })

  test('SideNav wires the overflow row to the manage-tags modal', () => {
    assert.match(SIDENAV, /<sn-tag-panel v-if="showTagPanel" @more="tagMgrVisible = true"\/>/)
  })

  /* ---------------- R13: ViewMoreMenu focus return on every close path ---------------- */

  test('a single closeMenu path returns focus to the trigger; all close paths use it', () => {
    assert.match(VIEWMORE, /closeMenu \(refocus = true\) \{/)
    const close = VIEWMORE.slice(VIEWMORE.indexOf('closeMenu (refocus = true)'))
    assert.match(close, /const btn = this\.\$el && this\.\$el\.querySelector\('\.view-more-btn'\)/)
    assert.match(close, /if \(btn\) btn\.focus\(\)/)
    // Escape, item click — keyboard-anchored closers refocus the trigger via closeMenu()
    assert.match(VIEWMORE, /e\.key === 'Escape'[\s\S]{0,80}this\.closeMenu\(\)/)
    assert.match(VIEWMORE, /this\.closeMenu\(\)\s*\n\s*\},\s*\n\s*onDocDown/)
    // the trigger-click toggle keeps its own close (focus already sits on the button)
    assert.match(VIEWMORE, /if \(this\.open\) \{ this\.open = false; return \}/)
  })

  test('the outside-mousedown closer does NOT refocus the trigger (no surprise focus yank)', () => {
    // A mouse user clicking elsewhere on the page deliberately moved focus there; the pre-R13b
    // code refocused the ⋮ button on that path too (surprise focus ring / scroll-into-view).
    assert.match(VIEWMORE, /!e\.target\.closest\('\.view-more-btn'\)\) this\.closeMenu\(false\)/)
    const close = VIEWMORE.slice(VIEWMORE.indexOf('closeMenu (refocus = true)'))
    assert.match(close, /if \(!refocus\) return/, 'closeMenu must skip the focus return when refocus=false')
  })

  /* ---------------- Fault-4: WeatherWidget shape sequence token ---------------- */

  test('loadCityShape stamps a sequence token and only the latest load assigns shape', () => {
    const fn = WEATHER.slice(WEATHER.indexOf('async loadCityShape (city)'))
    assert.match(fn, /const seq = this\._shapeSeq = \(this\._shapeSeq \|\| 0\) \+ 1/)
    assert.match(fn, /if \(seq === this\._shapeSeq\) this\.shape = s/)
    // reset() invalidates in-flight loads too
    const reset = WEATHER.slice(WEATHER.indexOf('reset () {'), WEATHER.indexOf('async loadCityShape'))
    assert.match(reset, /this\._shapeSeq = \(this\._shapeSeq \|\| 0\) \+ 1/)
  })

  /* ---------------- Fault-16: shape cache eviction ---------------- */

  test('eviction planner keeps the newest `max` entries and plans the rest for deletion', () => {
    const { planShapeCacheEviction } = extractPure(WEATHER, 'WeatherWidget.vue', ['planShapeCacheEviction'])
    const entries = Array.from({ length: 45 }, (_, i) => ({ key: 'geoShape-v2-c' + i, at: 1000 + i }))
    const doomed = planShapeCacheEviction(entries, 40)
    assert.equal(doomed.length, 5, 'exactly the overflow is evicted')
    assert.deepEqual([...doomed].sort(), ['geoShape-v2-c0', 'geoShape-v2-c1', 'geoShape-v2-c2', 'geoShape-v2-c3', 'geoShape-v2-c4'],
      'the OLDEST entries (lowest at) are evicted, newest kept')
    assert.deepEqual(planShapeCacheEviction(entries.slice(0, 40), 40), [], 'at the cap nothing is evicted')
    assert.deepEqual(planShapeCacheEviction([{ key: 'k', at: 0 }, null, {}], 40), [], 'malformed entries never crash the planner')
  })
})

describe("sync-about-copy-navigation", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')

  test('about page distinguishes available LAN sync from cross-network work in both languages', async () => {
    const zh = (await import('../../../renderer/js/i18n/locales/zh-CN-E.js')).default.statsE.SettingsModal
    const en = (await import('../../../renderer/js/i18n/locales/en-US-E.js')).default.statsE.SettingsModal
    assert.equal(zh.syncSurveyLabel, '多设备同步')
    assert.equal(en.syncSurveyLabel, 'Multi-device sync')
    assert.match(zh.syncSurveyTip, /局域网.*同步已可使用/)
    assert.match(zh.syncSurveyTip, /跨网络同步.*仍在完善/)
    assert.match(en.syncSurveyTip, /Local-network device sync is available/)
    assert.match(en.syncSurveyTip, /cross-network sync.*still being improved/)
    assert.equal(zh.syncManageBtn, '管理已配对设备')
    assert.ok(en.syncManageBtn)
    assert.match(zh.aboutPrivacy, /已配对的设备/)
    assert.match(en.aboutPrivacy, /paired devices/)
    assert.doesNotMatch(zh.aboutPrivacy, /不上传任何内容/)
  })

  test('settings modal keeps Connections as a dedicated tab and removes the historical planning survey from About', () => {
    const src = read('renderer/js/components/SettingsModal.vue')
    assert.match(src, /<settings-sync-tab v-if="tab==='sync' \|\| searching"/)
    assert.match(src, /openSyncSettings \(\) \{ this\.clearSearch\(\); this\.tab = 'sync' \}/)
    assert.doesNotMatch(src, /openSyncSurvey \(\)/)
  })
})
