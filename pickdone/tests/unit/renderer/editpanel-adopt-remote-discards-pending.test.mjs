/**
 * EditPanel adopt-remote (refreshFromStore) must discard pending/dirty local edits instead of
 * flushing them onto the peer's newer row before hydrate(true), and must cancel any active
 * persist probe so no stale auto-retry fires afterward.
 *
 * Run: node --test tests/unit/renderer/editpanel-adopt-remote-discards-pending.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const PANEL_SFC = path.join(ROOT, 'renderer/js/components/EditPanel.vue')

function loadSfcScript (sfcPath, deps) {
  const src = readFileSync(sfcPath, 'utf8')
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, sfcPath + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$/gm, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/\bas\s+HTMLElement\b/g, '')
    .replace(/querySelector<HTMLElement>/g, 'querySelector')
    .replace(/:\s*any(?=[\s,)\]=;])/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(deps)
  const prelude = names.map(n => `const ${n} = deps[${JSON.stringify(n)}]`).join('\n')
  return new Function('deps', prelude + '\n' + code)(deps)
}

const core = await import('../../../renderer/js/utils/core.js')
const editSave = await import('../../../renderer/js/utils/editSave.js')
const remote = await import('../../../renderer/js/utils/editPanelRemoteSync.js')
const hydrateMod = await import('../../../renderer/js/components/editpanel/hydrate.js')
const { buildEditSnapshot } = await import('../../../renderer/js/store/ui.js')

const panelDef = loadSfcScript(PANEL_SFC, {
  dayjs: core.dayjs,
  FMT: core.FMT,
  dayShift: (ts, d) => ts + d * 86400000,
  getLocale: () => 'en-US',
  extractTags: () => [],
  copyTaskFull: () => {},
  isRenderableAttachmentUrl: core.isRenderableAttachmentUrl,
  deleteWithUndo: () => Promise.resolve(true),
  removeWithUndo: () => true,
  isRepeatTask: () => false,
  toggleCompleteWithUndo: () => Promise.resolve(),
  getEstimate: () => 0,
  setEstimate: () => {},
  ensureEstimate: () => {},
  createSaveQueue: editSave.createSaveQueue,
  createPersistProbe: editSave.createPersistProbe,
  pendingUpserts: () => [],
  contentFingerprint: remote.contentFingerprint,
  taskAbsentIn: remote.taskAbsentIn,
  buildEditSnapshot,
  findTaskRowEl: () => null,
  $elOf: () => null,
  roleButtonActivate: fn => fn,
  roleCheckboxActivate: fn => fn,
  ddMenuKey: () => {},
  DESC_MAX: 20000,
  EpReminders: {},
  EpSubtasks: {},
  EpAttachments: {},
  EpDependencies: {},
  EpTomato: {},
  EpTags: {},
  attachments: {},
  repeat: { repeatGroupInfo: () => Promise.resolve() },
  catOutsideClose: () => {},
  FIELD_MAP: { title: 'taskContent', desc: 'taskDescribe', priority: 'priority', categoryId: 'categoryId', deadlineTs: 'deadlineTs' },
  EpDateChips: {},
  EpBinBanner: {},
  EpSaveHint: {},
  EpWork: {},
  subtaskOps: { initSubSortable: () => {} },
  remoteGuard: {},
  panelSetup: {},
  binRestore: {},
  buildPanelSnapshot: hydrateMod.buildPanelSnapshot,
  reminderOps: {},
  buildHandoff: () => ({ text: '', json: {} }),
  computeDateChange: () => ({ remind: 0, next: [], offsetsCleared: false }),
  titleWithTag: s => s,
  removeTagWithUndo: () => {}
})

function makePanelCtx (liveRow) {
  const dispatches = []
  const store = {
    state: {
      todo: { todoList: [liveRow], recycleList: [], todayTimestamp: 1700000000000 },
      ui: { rightSidebarTodoEdit: { visible: true, taskId: liveRow.taskId, collapsed: false } },
      settings: {}
    },
    dispatch (type, payload) {
      dispatches.push({ type, payload })
      return Promise.resolve()
    }
  }
  const ctx = {
    ...panelDef.data(),
    $store: store,
    _subKeySeq: 0,
    _hydKey: null,
    get task () { return store.state.todo.todoList.find(t => t.taskId === (this.e && this.e.taskId)) || null }
  }
  for (const [k, fn] of Object.entries(panelDef.methods)) {
    if (typeof fn === 'function') ctx[k] = fn.bind(ctx)
  }
  ctx._save = editSave.createSaveQueue(store, {
    getTaskId: () => ctx.e && ctx.e.taskId,
    debounceMs: 25,
    dirtyPatchFor: (k) => ({
      subtasks: { subtasks: JSON.stringify(ctx.subList.map(({ _key, ...rest }) => rest)) },
      imgs: { image: JSON.stringify(ctx.imgList) },
      files: { files: JSON.stringify(ctx.fileList) },
      preds: { predecessors: ctx.e && ctx.e.predecessors }
    }[k]),
    onSaving: v => { ctx.saving = v },
    onDone: () => { ctx.saveFailed = false },
    onFail: () => { ctx.saveFailed = true }
  })
  ctx._save.boot()
  let probeCancelled = 0
  ctx._probe = {
    schedule () {},
    cancel () { probeCancelled += 1 }
  }
  return { ctx, store, dispatches, getProbeCancelled: () => probeCancelled }
}

test('refreshFromStore discards pending debounced and dirty edits instead of clobbering the peer row', async () => {
  const liveRow = {
    taskId: 'tid_remote_1',
    taskContent: 'Original title',
    taskDescribe: 'Original desc',
    subtasks: '[{"text":"orig-sub","checked":false}]',
    image: '[]',
    files: '[]',
    updateTime: 100,
    delete: false
  }
  const { ctx, store, dispatches, getProbeCancelled } = makePanelCtx(liveRow)
  ctx.hydrate()
  assert.equal(ctx.e.title, 'Original title')

  // User starts editing locally inside the debounce window + marks subtasks dirty
  ctx.fieldPatch('title', 'Stale local draft')
  ctx.subList.push({ text: 'local-only-sub', checked: false, _key: 99 })
  ctx.markDirty('subtasks')
  ctx.saveFailed = true
  ctx.remoteStale = true

  // Peer update arrives in the store before debounce fires
  store.state.todo.todoList[0] = {
    ...liveRow,
    taskContent: 'Peer authoritative title',
    subtasks: '[{"text":"peer-sub","checked":true}]',
    updateTime: 200
  }

  // User clicks Refresh to adopt the peer copy
  ctx.refreshFromStore()

  // Wait past the debounce window to verify no delayed flush fires either
  await new Promise(r => setTimeout(r, 60))

  assert.equal(dispatches.length, 0, 'adopt-remote must dispatch ZERO todo/updateTodoFields writes')
  assert.equal(ctx.e.title, 'Peer authoritative title', 'panel hydrated to peer title')
  assert.deepEqual(ctx.subList.map(s => s.text), ['peer-sub'], 'panel hydrated to peer subtasks')
  assert.equal(ctx.remoteStale, false, 'remoteStale banner cleared')
  assert.equal(ctx.saveFailed, false, 'saveFailed banner cleared after adopting peer copy')
  assert.equal(getProbeCancelled(), 1, 'active persist probe cancelled on adopt-remote')
})
