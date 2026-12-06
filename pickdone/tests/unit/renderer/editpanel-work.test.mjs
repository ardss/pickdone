/**
 * [pd20 S3] EditPanel '继续工作' (Continue-work / work-episode) folded section — RED-first pins.
 *
 * User-visible contract:
 *  - The section is gated by the INDEPENDENT settings switch workEpisode (plain boolean since
 *    the 2026-12-03 graduation; promoted 2026-12-04: default ON, no developerMode requirement).
 *    Switch OFF → the panel renders exactly as before: no section, and zero extra
 *    dbCall('queryEpisodesByTask').
 *  - Switch ON → the section shows the four blocks (现状 / 工作历程 / 关联资源 / 继续工作) and its
 *    data arrives via globalThis.window.todoAPI.dbCall('queryEpisodesByTask', taskId).
 *  - Clicking '复制 Handoff' writes buildHandoff's output (the S2 pure function, injected here as
 *    a mock) to the clipboard — the clipboard payload IS the pure function's return value.
 *
 * NOTE on the runner: the ask names @vue/test-utils, but @vue/test-utils is NOT a declared
 * dependency of pickdone/package.json (adding it would touch package.json — outside this
 * slice's allowed paths). The repo's unit layer runs node --test; this file mounts the REAL
 * EditPanel.vue / EditPanelWork.vue SFCs (compiled with the installed @vue/compiler-sfc)
 * through the vue runtime in jsdom, which exercises the same user-visible render path.
 *
 * Run: node --test tests/unit/renderer/editpanel-work.test.mjs
 */
import '../../setup.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const PANEL_SFC = path.join(ROOT, 'renderer/js/components/EditPanel.vue')
const WORK_SFC = path.join(ROOT, 'renderer/js/components/editpanel/EditPanelWork.vue')

const I18N = {
  'statsJ.EditPanel.workEpisodeTitle': '工作续接',
  'statsJ.EditPanel.workEpisodeCountSummary': '{n} 条进度记录',
  'statsJ.EditPanel.workEpisodeAddHint': '添加进度记录',
  'statsJ.EditPanel.workEpisodeAdvanced': '高级协作记录',
  'statsJ.EditPanel.workEpisodeCurrent': '现状',
  'statsJ.EditPanel.workEpisodeHistory': '进度记录',
  'statsJ.EditPanel.workEpisodeResources': '关联资源',
  'statsJ.EditPanel.workEpisodeHandoff': '交接摘要',
  'statsJ.EditPanel.workEpisodeCopyHandoff': '复制交接摘要',
  'statsJ.EditPanel.workEpisodeCopyHandoffJson': '复制结构化数据 (JSON)',
  'statsJ.EditPanel.workEpisodeCopyOk': '已复制到剪贴板',
  'statsJ.EditPanel.workEpisodeCopyFail': '复制失败',
  'statsJ.EditPanel.workEpisodeEmpty': '暂无进度记录',
  'statsJ.EditPanel.workEpisodeRecordTitle': '记一笔',
  'statsJ.EditPanel.workEpisodeGoal': '目标',
  'statsJ.EditPanel.workEpisodeOutcome': '结果',
  'statsJ.EditPanel.workEpisodeNext': '下一步',
  'statsJ.EditPanel.workEpisodeRole': '记录角色',
  'statsJ.EditPanel.workRoleHuman': '人工',
  'statsJ.EditPanel.workRoleAgent': 'AI 助手',
  'statsJ.EditPanel.workRoleQa': '测试',
  'statsJ.EditPanel.workConfHigh': '高',
  'statsJ.EditPanel.workConfMedium': '中',
  'statsJ.EditPanel.workConfLow': '低',
  'statsJ.EditPanel.workLevelObserved': '已实测',
  'statsJ.EditPanel.workLevelInferred': '推断',
  'statsJ.EditPanel.workLevelSpeculation': '待验证',
  'statsJ.EditPanel.workProviderManual': '手动',
  'statsJ.EditPanel.workProviderFile': '文件',
  'statsJ.EditPanel.workProviderGithub': 'GitHub',
  'statsJ.EditPanel.workDecisionSuperseded': '已取代',
  'statsJ.EditPanel.workEpisodeSave': '保存',
  'statsJ.EditPanel.workEpisodeUpdate': '更新',
  'statsJ.EditPanel.workEpisodeCancel': '取消',
  'statsJ.EditPanel.workEpisodeEdit': '编辑',
  'statsJ.EditPanel.workEpisodeDelete': '删除',
  'statsJ.EditPanel.workEpisodeSaveOk': '已保存',
  'statsJ.EditPanel.workEpisodeSaveFail': '保存失败',
  'statsJ.EditPanel.workEpisodeSourceTitle': '关联来源',
  'statsJ.EditPanel.workEpisodeSourceProvider': '来源类型',
  'statsJ.EditPanel.workEpisodeSourceExternal': '外部 ID / URL',
  'statsJ.EditPanel.workEpisodeSourceTitleField': '标题（可选）',
  'statsJ.EditPanel.workEpisodeTrust': '信任级别',
  'statsJ.EditPanel.workEpisodeBind': '绑定',
  'statsJ.EditPanel.workEpisodeUnbind': '解绑'
}

let cleanupGlobals = () => {}
const mountedApps = [] // drained in after(): leftover transition timers must not outlive the jsdom window
const pendingTimers = new Set() // pd20 fix: tracked node timers cleared in after() — the panel's persist-probe/save-queue retries used to fire after cleanupGlobals and hit "window is not defined" (file-level async leak)

/* Strip the SFC <script> block's imports + TS type annotations, keep the option object.
 * Same convention as tests/unit/components/j4-tag-title-dedup.test.mjs. */
function loadScript (sfcPath, deps) {
  const src = fs.readFileSync(sfcPath, 'utf8')
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, sfcPath + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+[^]+?$/gm, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/\bas\s+[A-Za-z_$][\w$]*(?:\.[\w$]+)*\b/g, '')
    .replace(/:\s*any(?=[\s,)\]=;])/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(deps)
  const prelude = names.map(n => `const ${n} = deps[${JSON.stringify(n)}]`).join('\n')
  return new Function('deps', prelude + '\n' + code)(deps)
}

function templateOf (sfcPath) {
  const src = fs.readFileSync(sfcPath, 'utf8')
  const start = src.indexOf('<template>')
  const end = src.lastIndexOf('</template>')
  assert.ok(start >= 0 && end > start, sfcPath + ': <template> block not found')
  // lastIndexOf: SFC templates may contain nested <template v-if> tags — slicing to the FIRST
  // closing tag truncates the render tree (EditPanel.vue does).
  return src.slice(start + '<template>'.length, end)
}

before(async () => {
  const { JSDOM } = require('jsdom')
  const g = globalThis
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const w = dom.window
  const core = await import('../../../renderer/js/utils/core.js')
  w.dayjs = core.dayjs
  const setGlobal = (k, v) => {
    try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
  }
  for (const [k, v] of Object.entries({
    window: w, document: w.document, navigator: w.navigator,
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, CustomEvent: w.CustomEvent, KeyboardEvent: w.KeyboardEvent, SVGElement: w.SVGElement,
    // pd20 write forms: Vue's v-model directive hook reads the Document/Event/MouseEvent
    // constructors via bare globals during patch — alias them like the rest of the DOM surface
    Document: w.Document, Event: w.Event, MouseEvent: w.MouseEvent,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0), cancelAnimationFrame: (id) => clearTimeout(id)
  })) setGlobal(k, v)
  // Track every timer scheduled while the jsdom window is installed so after() can cancel the
  // stragglers (persist probe backoff, save-queue retries) BEFORE window is torn down.
  const rawSetTimeout = g.setTimeout
  const rawSetInterval = g.setInterval
  const wrappedSetTimeout = (fn, ms, ...rest) => {
    const h = rawSetTimeout((...a) => { pendingTimers.delete(h); return fn(...a) }, ms, ...rest)
    pendingTimers.add(h)
    return h
  }
  const wrappedSetInterval = (fn, ms, ...rest) => {
    const h = rawSetInterval(fn, ms, ...rest)
    pendingTimers.add(h)
    return h
  }
  setGlobal('setTimeout', wrappedSetTimeout)
  setGlobal('setInterval', wrappedSetInterval)
  cleanupGlobals = () => {
    for (const h of pendingTimers) { try { clearTimeout(h) } catch { /* already fired */ } }
    pendingTimers.clear()
    setGlobal('setTimeout', rawSetTimeout)
    setGlobal('setInterval', rawSetInterval)
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'CustomEvent', 'KeyboardEvent', 'Document', 'Event', 'MouseEvent']) {
      try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
    }
    dom.window.close()
  }
})

after(async () => {
  for (const app of mountedApps) { try { app.unmount() } catch { /* already gone */ } }
  await new Promise(r => setTimeout(r, 30)) // let scheduled transition rAF/timers settle while window is alive
  cleanupGlobals()
})

const EPISODES = [
  { episodeId: 1, startedAt: 1717000001000, summary: '白天写了渲染层', resources: ['spec.md'] },
  { episodeId: 2, startedAt: 1717000002000, summary: '晚上补了回归', resources: [] }
]

function mountPanel ({ settings = {}, episodes = EPISODES, sources = [], commitImpl = null } = {}) {
  // pd20 write tests: the component's ONLY mutation door is the command-bus facade. The stub
  // records (entity, verb, payload) triples — the unit contract is the COMMIT PAYLOAD, and the
  // live journey (j-pd20-episode) proves the real bus persists it end to end.
  const commitCalls = []
  const commitStub = (entity, verb, payload) => {
    commitCalls.push({ entity, verb, payload })
    if (commitImpl) return commitImpl(entity, verb, payload)
    return Promise.resolve('minted-' + commitCalls.length)
  }
  // The S2 pure function arrives via EditPanel's provide (deps-injected here as a mock; production
  // wires the real one from shared/handoff.mjs, moved from renderer/js/utils/handoff.js). Real signature: buildHandoff(episodes, sources, task)
  // → { text, json } — the clipboard gets `.text`.
  const handoffCalls = []
  const buildHandoff = (eps, srcs, task) => {
    handoffCalls.push({ episodes: eps, sources: srcs, task })
    return { text: 'HANDOFF:' + task.title + ':' + eps.length, json: { task: { id: task.id, title: task.title }, episodes: [], sources: [] } }
  }
  const dbCalls = []
  let liveEpisodes = episodes
  globalThis.window.todoAPI = {
    dbCall: (op, params) => {
      dbCalls.push({ op, params })
      if (op === 'queryEpisodesByTask') return Promise.resolve(JSON.parse(JSON.stringify(liveEpisodes)))
      if (op === 'querySourcesByTask') return Promise.resolve(JSON.parse(JSON.stringify(sources)))
      return Promise.resolve([])
    }
  }
  const clipboardWrites = []
  Object.defineProperty(globalThis.window.navigator, 'clipboard', {
    value: { writeText: (t) => { clipboardWrites.push(t); return Promise.resolve() } },
    configurable: true
  })

  return (async () => {
    const Vue = await import('vue')
    const search = await import('../../../renderer/js/utils/search.js')
    const roleKey = await import('../../../renderer/js/utils/roleButtonKey.js')
    const ddMenu = await import('../../../renderer/js/utils/dd-menu.js')
    const core = await import('../../../renderer/js/utils/core.js')
    const remote = await import('../../../renderer/js/utils/editPanelRemoteSync.js')
    const sanitize = await import('../../../shared/sanitize-text.mjs')
    const editSave = await import('../../../renderer/js/utils/editSave.js')

    // The work-episode child component (RED phase: file missing → this load throws and the whole file runs red).
    // The command-bus facade import is stripped by loadScript; the stub is injected as a dep.
    const workOption = loadScript(WORK_SFC, { commit: commitStub })
    workOption.template = templateOf(WORK_SFC)

    // Host helpers: the interactive/mechanical ones are stubbed (drag/tour/DB retry plumbing);
    // the pure ones are the REAL modules.
    const stubs = {
      EpReminders: { name: 'EpReminders', template: '<div class="stub-reminders"/>' },
      EpSubtasks: { name: 'EpSubtasks', template: '<div class="stub-subtasks"/>' },
      EpAttachments: { name: 'EpAttachments', template: '<div class="stub-attachments"/>' },
      EpDependencies: { name: 'EpDependencies', template: '<div class="stub-deps"/>' },
      EpTomato: { name: 'EpTomato', template: '<div class="stub-tomato"/>' },
      EpTags: { name: 'EpTags', template: '<div class="stub-tags"/>' },
      attachments: { pickFiles () {}, onDescPaste () {}, onDescDrop () {}, uploadOne () {} },
      repeat: { repeatGroupInfo () { return Promise.resolve() }, askRepeatEdit () {}, askRepeatDelete () {} },
      subtaskOps: { initSubSortable () {}, toggleSub () {}, subIndexByKey () { return -1 }, delSubWithUndo () {}, moveSubInList () {}, renameSubInList () {} },
      reminderOps: { onRemindersCommit () {}, onRemindersClear () {}, onRemindersOffsets () {} },
      deleteWithUndo: () => Promise.resolve(true),
      removeWithUndo: () => true,
      toggleCompleteWithUndo: () => Promise.resolve(),
      pendingUpserts: { someQ: [] },
      buildEditSnapshot (live) {
        // Faithful shallow shape of store/ui.js buildEditSnapshot for the fields hydrate consumes
        return Object.assign({}, live, {
          sublist: JSON.parse(live.subtasks || '[]'),
          todoImageList: [], fileList: []
        })
      }
    }

    // structure-size ratchet: EditPanel.vue now delegates to these domain modules — inject the REAL
    // ones (same convention as the other deps; pure ctx-taking functions, no store of their own)
    const panelSetup = await import('../../../renderer/js/components/editpanel/panelSetup.js')
    const remoteGuard = await import('../../../renderer/js/components/editpanel/remoteGuard.js')
    const binRestore = await import('../../../renderer/js/components/editpanel/binRestore.js')
    const hydrate = await import('../../../renderer/js/components/editpanel/hydrate.js')
    const dateShift = await import('../../../renderer/js/components/edit-panel/dateShift.js')
    const tags = await import('../../../renderer/js/components/edit-panel/tags.js')
    const panelOption = loadScript(PANEL_SFC, {
      panelSetup, remoteGuard, binRestore,
      buildPanelSnapshot: hydrate.buildPanelSnapshot,
      computeDateChange: dateShift.computeDateChange,
      titleWithTag: tags.titleWithTag,
      removeTagWithUndo: tags.removeTagWithUndo,
      dayjs: core.dayjs, FMT: core.FMT, reportError: () => {},
      getLocale: () => 'zh-CN',
      extractTags: search.extractTags,
      isRenderableAttachmentUrl: core.isRenderableAttachmentUrl,
      createSaveQueue: editSave.createSaveQueue,
      createPersistProbe: editSave.createPersistProbe,
      contentFingerprint: remote.contentFingerprint,
      shouldRefreshRemote: remote.shouldRefreshRemote,
      taskAbsentIn: remote.taskAbsentIn,
      getEstimate: () => 0, setEstimate: () => {}, ensureEstimate: () => {},
      findTaskRowEl: () => null, $elOf: () => null,
      roleButtonActivate: roleKey.roleButtonActivate,
      roleCheckboxActivate: roleKey.roleCheckboxActivate,
      ddMenuKey: ddMenu.ddMenuKey,
      catOutsideClose: () => {}, FIELD_MAP: { title: 'title', desc: 'describe', priority: 'priority', categoryId: 'categoryId', deadlineTs: 'deadlineTs' },
      DESC_MAX: sanitize.TEXT_MAX_LEN,
      EpDateChips: { name: 'EpDateChips', props: ['dateTs', 'today0'], emits: ['set', 'pick'], template: '<div class="stub-datechips"/>' },
      EpBinBanner: { name: 'EpBinBanner', emits: ['restore'], template: '<div class="stub-binbanner"/>' },
      EpSaveHint: { name: 'EpSaveHint', props: ['show'], emits: ['retry'], template: '<div class="stub-savehint"/>' },
      EpWork: workOption,
      buildHandoff, // pd20 fix: EditPanel provides the injected formatter to EpWork
      isRepeatTask: (await import('../../../renderer/js/utils/confirm.js')).isRepeatTask, // W83-F1: isRepeat reads the shared predicate
      ...stubs
    })
    panelOption.template = templateOf(PANEL_SFC)

    const { reactive, nextTick } = Vue
    const state = reactive({
      settings: { developerMode: true, ...settings },
      todo: { todoList: [{ taskId: 42, title: 'Weekly report', subtasks: '[]', image: '[]', files: '[]', updateTime: 1, deleted: 0 }], recycleList: [], todayTimestamp: 1700000000000 },
      ui: { rightSidebarTodoEdit: { visible: false, taskId: 42, collapsed: false } }
    })
    const store = {
      state,
      getters: { 'tomato/actualCountByTask': new Map(), 'category/sortedAll': [] },
      commit () {}, dispatch () {}
    }

    const app = Vue.createApp(panelOption)
    app.config.globalProperties.$store = store
    app.config.globalProperties.$t = (k, params) => {
      let s = I18N[k] || k
      if (params && typeof params === 'object') {
        for (const [pk, pv] of Object.entries(params)) s = s.replaceAll('{' + pk + '}', String(pv))
      }
      return s
    }
    app.config.globalProperties.$message = { success () {}, error () {} }
    app.config.globalProperties.$announce = () => {}
    app.component('el-input', { props: ['modelValue', 'type', 'placeholder', 'autosize', 'maxlength'], emits: ['input', 'update:modelValue'], template: '<textarea class="stub-el-input"/>' })
    app.component('el-date-picker', { template: '<div class="stub-el-date-picker"/>' })
    app.component('app-icon', { props: ['name', 'size'], template: '<i class="stub-app-icon"/>' })
    app.directive('click-outside', {}) // no-op in the harness (panel cat-pop uses it; harness never exercises it)
    mountedApps.push(app)
    const root = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(root)
    app.mount(root)
    // Open the panel on task 42 (the immediate visible-watcher runs hydrate)
    state.ui.rightSidebarTodoEdit.visible = true
    await nextTick()
    await nextTick()
    await Promise.resolve()
    await nextTick()

    return {
      root, state, dbCalls, clipboardWrites, handoffCalls, commitCalls,
      setLiveEpisodes: rows => { liveEpisodes = rows },
      // typeInto: the real user chain — native value setter + input event (v-model listens on input)
      async typeInto (sel, text) {
        const el = root.querySelector(sel)
        assert.ok(el, 'input not found: ' + sel)
        const proto = el.tagName === 'SELECT' ? globalThis.window.HTMLSelectElement.prototype : globalThis.window.HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text)
        el.dispatchEvent(new globalThis.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      },
      async click (sel) {
        const el = root.querySelector(sel)
        assert.ok(el, 'click target not found: ' + sel)
        el.dispatchEvent(new globalThis.window.MouseEvent('click', { bubbles: true, cancelable: true }))
        await this.flushAsync()
      },
      // flushAsync: a dispatched click kicks off an async component handler (commit → state line
      // → reload). Drain the microtask queue and one macrotask so Vue re-renders before asserts.
      async flushAsync () {
        for (let i = 0; i < 5; i++) await Promise.resolve()
        await new Promise(r => setTimeout(r, 0))
        await nextTick()
      },
      async expand () {
        const head = root.querySelector('.ep-work-head')
        assert.ok(head, 'work section header not found')
        if (head.getAttribute('aria-expanded') !== 'true') await this.click('.ep-work-head')
      },
      copyBtn: () => root.querySelector('.ep-work-copy'),
      section: () => root.querySelector('.ep-work-section')
    }
  })()
}

test('S3 OFF: switch off renders the panel exactly as before — no 继续工作 section, zero queryEpisodesByTask dbCall', async () => {
  const h = await mountPanel({ settings: {} })
  assert.equal(h.section(), null, 'the work-episode section must not render when workEpisode is unset/false (explicit opt-out honored)')
  assert.equal(h.dbCalls.filter(c => c.op === 'queryEpisodesByTask').length, 0, 'switch off must not issue any queryEpisodesByTask dbCall')
  // and the rest of the panel is still there (renders as today)
  assert.ok(h.root.querySelector('.ep-title'), 'the edit panel itself still renders')
})

test('S3 ON: defaults collapsed with summary, expands into focused blocks plus collapsed advanced details', async () => {
  const h = await mountPanel({ settings: { workEpisode: true } })
  assert.ok(h.section(), 'the work-episode section renders when workEpisode is on')
  const call = h.dbCalls.find(c => c.op === 'queryEpisodesByTask')
  assert.ok(call, 'section data is read via dbCall("queryEpisodesByTask")')
  assert.equal(call.params, 42, 'the query carries the open task id')
  assert.equal(h.root.querySelector('.ep-work-head').getAttribute('aria-expanded'), 'false', 'section defaults collapsed')
  assert.equal(h.root.querySelector('.ep-work-body'), null, 'body stays hidden until expanded')
  assert.ok(h.root.querySelector('.ep-work-summary').textContent.includes('2 条进度记录'), 'collapsed header shows episode count summary')
  await h.expand()
  const labels = Array.from(h.root.querySelectorAll('.ep-work-label')).map(el => el.textContent.trim())
  for (const want of ['现状', '进度记录', '记一笔', '关联资源']) {
    assert.ok(labels.includes(want), `block label 「${want}」 present (got: ${labels.join('/')})`)
  }
  assert.ok(!labels.includes('继续工作'), 'duplicate 继续工作 heading is gone')
  const adv = h.root.querySelector('details.ep-work-advanced')
  assert.ok(adv && !adv.open, 'heavy collaboration schemas live inside a collapsed details block')
  assert.equal(h.root.querySelector('[data-episode-id="1"] .ep-work-row-role').textContent.trim(), '人工', 'role badge is localized')
  assert.ok(h.section().textContent.includes('晚上补了回归'), 'the work-history block shows episode data from dbCall')
})

test('S3 ON: clicking Copy Summary writes buildHandoff(payload) to the clipboard', async () => {
  const h = await mountPanel({ settings: { workEpisode: true } })
  await h.expand()
  const btn = h.copyBtn()
  assert.ok(btn, 'the copy summary button renders in the handoff block')
  btn.click()
  await h.flushAsync()
  assert.equal(h.clipboardWrites.length, 1, 'one clipboard write')
  assert.equal(h.clipboardWrites[0], 'HANDOFF:Weekly report:2', 'clipboard content === buildHandoff output (S2 pure function, mocked)')
  assert.equal(h.handoffCalls.length, 1, 'buildHandoff called once with the assembled payload')
})

// ---- pd20 write path: the section's ONLY mutation door is the command-bus facade ----

test('pd20 write: filling the episode form and saving commits episode.put with the taskId and the round-trip note, then shows the persisted state line', async () => {
  const h = await mountPanel({ settings: { workEpisode: true }, episodes: [] })
  assert.ok(h.root.querySelector('.ep-work-summary').textContent.includes('添加进度记录'), 'empty collapsed summary invites adding a note')
  await h.expand()
  await h.typeInto('[data-input="new-goal"]', 'Finish the draft')
  await h.typeInto('[data-input="outcome"]', 'Outline done')
  await h.typeInto('[data-input="next-action"]', 'Send to review')
  await h.click('.ep-work-save-episode')
  const ep = h.commitCalls.find(c => c.entity === 'episode' && c.verb === 'put')
  assert.ok(ep, 'episode.put committed through the bus facade')
  assert.equal(ep.payload.taskId, '42', 'payload carries the open task id')
  assert.ok(ep.payload.startedAt > 0, 'startedAt is epoch ms')
  assert.ok(ep.payload.note.includes('goal: Finish the draft'), 'note serializes the goal field')
  assert.ok(ep.payload.note.includes('outcome: Outline done'), 'note serializes the outcome field')
  assert.ok(ep.payload.note.includes('nextAction: Send to review'), 'note serializes the nextAction field')
  await h.flushAsync()
  const state = h.root.querySelector('[data-state="episode"]')
  assert.ok(state, 'a user-visible state line renders')
  assert.ok(state.textContent.includes('已保存'), 'the state line shows success only AFTER the commit resolved')
  // round-trip: the refresh re-reads the task's episodes (load() re-issued after the commit)
  assert.ok(h.dbCalls.filter(c => c.op === 'queryEpisodesByTask').length >= 2, 'the list reloads after a successful commit')
})

test('pd20 write: plain goal-only save keeps the note plain (CLI-written notes stay legible)', async () => {
  const h = await mountPanel({ settings: { workEpisode: true }, episodes: [] })
  await h.expand()
  await h.typeInto('[data-input="new-goal"]', 'Just a goal')
  await h.click('.ep-work-save-episode')
  const ep = h.commitCalls.find(c => c.entity === 'episode' && c.verb === 'put')
  assert.equal(ep.payload.note, 'Just a goal', 'no field lines → the note IS the goal (plain round-trip)')
})

test('pd20 edit: clicking a history row fills the form, and saving commits episode.put with the SAME id and preserved startedAt', async () => {
  const h = await mountPanel({ settings: { workEpisode: true } })
  await h.expand()
  const row = h.root.querySelector('[data-episode-id="1"]')
  assert.ok(row, 'the history row renders with its episode id')
  await h.click('[data-episode-id="1"] .ep-work-edit')
  const goalInput = h.root.querySelector('[data-input="edit-goal"]')
  assert.ok(goalInput, 'the goal input switches to the edit marker')
  assert.equal(goalInput.value, EPISODES[0].summary, 'the form is prefilled from the row note (plain note → goal)')
  await h.click('.ep-work-save-episode')
  const ep = h.commitCalls.find(c => c.entity === 'episode' && c.verb === 'put')
  assert.ok(ep, 'update commits episode.put')
  assert.equal(ep.payload.id, 1, 'the update carries the SAME episode id')
  assert.equal(ep.payload.startedAt, EPISODES[0].startedAt, 'the original startedAt is preserved')
})

test('pd20 delete: the row delete button commits episode.removeIds with the tombstone id', async () => {
  const h = await mountPanel({ settings: { workEpisode: true } })
  await h.expand()
  await h.click('[data-episode-id="2"] .ep-work-del')
  const rm = h.commitCalls.find(c => c.entity === 'episode' && c.verb === 'removeIds')
  assert.ok(rm, 'episode.removeIds committed through the bus facade')
  assert.deepEqual(rm.payload, [2], 'the tombstone carries exactly the deleted episode id')
})

test('pd20 source: binding commits source.put FIRST then tasksource.put with the minted refId (no optimistic state line)', async () => {
  const h = await mountPanel({ settings: { workEpisode: true }, episodes: [] })
  await h.expand()
  await h.typeInto('[data-input="provider"]', 'github')
  await h.typeInto('[data-input="external-id"]', 'org/repo#123')
  await h.typeInto('[data-input="source-title"]', 'The PR')
  await h.click('.ep-work-save-source')
  const put = h.commitCalls.find(c => c.entity === 'source' && c.verb === 'put')
  assert.ok(put, 'source.put committed (dedup is the storage pair-unique pre-check)')
  assert.deepEqual({ providerId: put.payload.providerId, externalId: put.payload.externalId, trustLevel: put.payload.trustLevel },
    { providerId: 'github', externalId: 'org/repo#123', trustLevel: 'L0' }, 'the ref payload carries provider/external id/trust')
  const link = h.commitCalls.find(c => c.entity === 'tasksource' && c.verb === 'put')
  assert.ok(link, 'tasksource.put committed after source.put')
  assert.equal(link.payload.sourceRefId, 'minted-1', 'the link uses the refId RETURNED by source.put (persisted receipt, not a guess)')
  assert.equal(link.payload.taskId, '42', 'the link targets the open task')
  const state = h.root.querySelector('[data-state="source"]')
  assert.ok(state && state.textContent.includes('已保存'), 'the source state line shows success only after BOTH commits resolved')
})

test('pd20 source: unlink commits tasksource.remove with the linkId; delete commits source.removeByIds with the refId', async () => {
  const sources = [{ linkId: 7, sourceRefId: 3, providerId: 'manual', externalId: 'x', level: 'L0', canonicalUri: 'manual://x', title: 'X' }]
  const h = await mountPanel({ settings: { workEpisode: true }, episodes: [], sources })
  await h.expand()
  await h.click('.ep-work-unbind')
  assert.ok(h.commitCalls.some(c => c.entity === 'tasksource' && c.verb === 'remove' && String(c.payload) === String([7])),
    'unlink tombstones the link row by linkId')
  await h.click('.ep-work-src-del')
  assert.ok(h.commitCalls.some(c => c.entity === 'source' && c.verb === 'removeByIds' && String(c.payload) === String([3])),
    'delete tombstones the source ref by refId')
})

test('pd20 failure: a rejected commit surfaces a clean localized failure line without raw error text and does NOT reset the form', async () => {
  const h = await mountPanel({ settings: { workEpisode: true }, episodes: [],
    commitImpl: () => Promise.reject(new Error('db locked')) })
  await h.expand()
  await h.typeInto('[data-input="new-goal"]', 'Will fail')
  await h.click('.ep-work-save-episode')
  await new Promise(r => setTimeout(r, 0))
  const state = h.root.querySelector('[data-state="episode"]')
  assert.ok(state, 'the state line renders on failure too')
  assert.equal(state.textContent.trim(), '保存失败', 'clean localized failure message shown')
  assert.ok(!state.textContent.includes('db locked'), 'raw exception message is never leaked into UI text')
  assert.equal(h.root.querySelector('[data-input="edit-goal"]') ? 1 : h.root.querySelector('[data-input="new-goal"]').value, 'Will fail',
    'the form is NOT reset on failure (the user keeps their input)')
})

test('pd20: Copy-Handoff JSON remains available inside advanced details (workEpisode now defaults ON after the promotion)', async () => {
  // pd20 promotion (2026-12-04): the declared setting defaults ON (previously OFF-by-default)
  const { DEFAULT_SETTINGS } = require('../../../renderer/js/store/settings-schema.js')
  assert.equal(DEFAULT_SETTINGS.workEpisode, true,
    'DEFAULT_SETTINGS.workEpisode must be true (promoted 2026-12-04)')
  // JSON export lives inside the collapsed advanced details section
  const h = await mountPanel({ settings: { workEpisode: true } })
  await h.expand()
  assert.ok(h.root.querySelector('details.ep-work-advanced .ep-work-copy-json'), 'the JSON copy button lives in the advanced details block')
  await h.click('.ep-work-copy-json')
  await h.flushAsync()
  assert.equal(h.clipboardWrites.length, 1, 'one clipboard write')
  const parsed = JSON.parse(h.clipboardWrites[0])
  assert.ok(parsed.task && parsed.episodes && Array.isArray(parsed.sources), 'the clipboard payload is the structured handoff JSON (task/episodes/sources)')
  assert.equal(h.root.querySelector('.ep-work-copy-state').textContent.includes('已复制'), true, 'success feedback shown')
})
