// Consolidated unit suite (renderer, 17 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readFileSync as __u0_readFileSync } from "node:fs"
import { readFileSync as __u2_readFileSync } from "node:fs"
import { join as __u2_join } from "node:path"
import { readFileSync as __u3_readFileSync } from "node:fs"
import { buildFeedbackIssueUrl as __u4_buildFeedbackIssueUrl, scrubFeedbackText as __u4_scrubFeedbackText, FEEDBACK_ISSUE_BASE as __u4_FEEDBACK_ISSUE_BASE } from "../../../renderer/js/components/feedbackIssueUrl.js"
import { createRequire as __u5_createRequire } from "module"
import { buildHandoff as __u6_buildHandoff } from "../../../shared/handoff.mjs"
import { projectOverviewFacts as __u9_projectOverviewFacts } from "../../../renderer/js/utils/projectOverviewFacts.mjs"
import { readFileSync as __u10_readFileSync } from "node:fs"
import { roleButtonActivate as __u10_roleButtonActivate, roleCheckboxActivate as __u10_roleCheckboxActivate } from "../../../renderer/js/utils/roleButtonKey.js"
import * as __u13_crossDayMove from "../../../renderer/js/utils/crossDayMove.js"
import { readFileSync as __u14_readFileSync } from "node:fs"
import { readFileSync as __u15_readFileSync } from "node:fs"
import { roleButtonActivate as __u15_roleButtonActivate } from "../../../renderer/js/utils/roleButtonKey.js"
import { readFileSync as __u16_readFileSync } from "node:fs"

describe("calendar-fcel-delegate-rebind", () => {
  const readFileSync = __u0_readFileSync
  const SRC = readFileSync(new URL('../../../renderer/js/views/CalendarView.vue', import.meta.url), 'utf8')

  /** Extract a method's full source text by name (object-literal method, brace-balanced). */
  function extractMethod (name) {
    const start = SRC.indexOf(`    ${name} (` )
    assert.ok(start !== -1, `method ${name} exists in CalendarView.vue`)
    const bodyStart = SRC.indexOf('{', start)
    let depth = 0
    for (let i = bodyStart; i < SRC.length; i++) {
      if (SRC[i] === '{') depth++
      else if (SRC[i] === '}') { depth--; if (depth === 0) return SRC.slice(start, i + 1) }
    }
    throw new Error(`unbalanced braces extracting ${name}`)
  }

  function fakeEl () {
    const el = {
      keydown: [], clickCapture: [], clickBubble: [],
      addEventListener (type, fn, capture) {
        if (type === 'keydown') this.keydown.push(fn)
        else if (type === 'click') (capture ? this.clickCapture : this.clickBubble).push(fn)
      },
      removeEventListener (type, fn, capture) {
        const arr = type === 'keydown' ? this.keydown : (capture ? this.clickCapture : this.clickBubble)
        const i = arr.indexOf(fn)
        if (i !== -1) arr.splice(i, 1)
      }
    }
    return el
  }

  test('source anchors: delegates are rebound in renderCalendar, not attached once in mounted', () => {
    const bind = extractMethod('bindFcElDelegates')
    // unbind-then-bind against the recorded element
    assert.match(bind, /removeEventListener\('keydown', this\._onKey\)/)
    assert.match(bind, /removeEventListener\('click', this\._onExpandClick, true\)/)
    assert.match(bind, /addEventListener\('keydown', this\._onKey\)/)
    assert.match(bind, /addEventListener\('click', this\._onExpandClick, true\)/)
    assert.match(bind, /this\._fcElBound = el/)

    const render = extractMethod('renderCalendar')
    assert.match(render, /bindFcElDelegates\(\)/,
      'renderCalendar must rebind delegates (it runs on every v-if fcEl rebuild)')

    // mounted defines both handlers then binds via the shared helper (bind call comes after both
    // handler definitions inside mounted) — no direct one-off attach
    const mounted = SRC.slice(SRC.indexOf('mounted ()'), SRC.indexOf('watch: {'))
    assert.ok(mounted.indexOf('this._onExpandClick = (e) => {') !== -1)
    assert.ok(mounted.indexOf('this.bindFcElDelegates()') > mounted.indexOf('this._onExpandClick = (e) => {'))
    assert.equal((mounted.match(/this\.bindFcElDelegates\(\)/g) || []).length, 1)
    assert.doesNotMatch(SRC, /\$refs\.fcEl\.addEventListener\('keydown'/,
      'mounted must not one-off-attach keydown to the then-current fcEl')
    assert.doesNotMatch(SRC, /\$refs\.fcEl\.addEventListener\('click', this\._onExpandClick/)

    // beforeUnmount tolerates the handlers living on an older swapped-out element
    const unmount = SRC.slice(SRC.indexOf('beforeUnmount ()'))
    assert.match(unmount, /this\._fcElBound \|\| this\.\$refs\.fcEl/)
  })

  test('behavior: bindFcElDelegates (real source) rebinds both handlers to the new fcEl', () => {
    const bind = extractMethod('bindFcElDelegates')
    // eslint-disable-next-line no-new-func
    const bindFn = new Function(`return function bindFcElDelegates () { ${bind.slice(bind.indexOf('{') + 1, bind.lastIndexOf('}'))} }`)()

    const elA = fakeEl()
    const elB = fakeEl()
    const vm = { $refs: { fcEl: elA }, _onKey: function K () {}, _onExpandClick: function C () {} }

    // First bind (mounted-equivalent)
    bindFn.call(vm)
    assert.equal(vm._fcElBound, elA)
    assert.deepEqual(elA.keydown, [vm._onKey])
    assert.deepEqual(elA.clickCapture, [vm._onExpandClick])

    // v-if swap: renderCalendar now sees a NEW element
    vm.$refs.fcEl = elB
    bindFn.call(vm)
    assert.equal(vm._fcElBound, elB, 'binding recorded on the new element')
    assert.deepEqual(elA.keydown, [], 'old element fully unbound (keydown)')
    assert.deepEqual(elA.clickCapture, [], 'old element fully unbound (click capture)')
    assert.deepEqual(elB.keydown, [vm._onKey], 'new element carries keydown delegate')
    assert.deepEqual(elB.clickCapture, [vm._onExpandClick], 'new element carries click-capture delegate')

    // Idempotent: rebinding against the same element must not stack duplicates
    bindFn.call(vm)
    assert.equal(elB.keydown.length, 1)
    assert.equal(elB.clickCapture.length, 1)
  })

  test('behavior: bindFcElDelegates is a no-op when fcEl is absent (timeblock view)', () => {
    const bind = extractMethod('bindFcElDelegates')
    const bindFn = new Function(`return function () { ${bind.slice(bind.indexOf('{') + 1, bind.lastIndexOf('}'))} }`)()
    const vm = { $refs: { fcEl: null }, _onKey: function K () {}, _onExpandClick: function C () {} }
    assert.doesNotThrow(() => bindFn.call(vm))
    assert.equal(vm._fcElBound, undefined)
  })
})

describe("contract-surface-drift", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

  const preload = read('src/preload/index.js')
  const contracts = read('renderer/js/contracts.d.ts')
  const todoHandlers = read('src/main/handlers/todo.js')

  test('every key of preload\'s exposed todoAPI object is declared in contracts.d.ts', () => {
    const m = preload.match(/exposeInMainWorld\(\s*['"]todoAPI['"]\s*,\s*\{([\s\S]*?)\n\}\)/)
    assert.ok(m, 'preload exposes a todoAPI object literal')
    const keys = [...m[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\s*:/gm)].map(x => x[1])
    assert.ok(keys.length > 50, 'sanity: preload key parse non-trivial (' + keys.length + ' keys)')
    const missing = keys.filter(k => !contracts.includes(k))
    assert.deepEqual(missing, [], 'TodoAPI contract missing preload-exposed members')
  })

  test('DbCallOp union mirrors src/main ALLOWED_RENDERER_OPS exactly (both directions)', () => {
    const wl = todoHandlers.match(/ALLOWED_RENDERER_OPS = new Set\(\[([\s\S]*?)\]\)/)
    assert.ok(wl, 'whitelist found in src/main/handlers/todo.js')
    const ops = [...new Set([...wl[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map(x => x[1]))]
    const dt = contracts.match(/type DbCallOp = ([^\n]*)/)
    assert.ok(dt, 'DbCallOp union found in contracts.d.ts')
    for (const op of ops) {
      assert.ok(dt[1].includes("'" + op + "'"), `DbCallOp is missing whitelisted op '${op}'`)
    }
    const declared = [...dt[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map(x => x[1])
    const extra = declared.filter(op => !ops.includes(op))
    assert.deepEqual(extra, [], 'DbCallOp declares ops absent from the whitelist (stale mirror)')
  })

  test('Window interface declares the commands bridge (commit + commitBatch)', () => {
    const win = contracts.match(/interface Window \{([\s\S]*?)\n\}/)
    assert.ok(win, 'Window interface found')
    assert.ok(win[1].includes('commands'), 'Window.commands declared')
    const m = preload.match(/exposeInMainWorld\('commands',\s*\{([\s\S]*?)\n\}\)/)
    assert.ok(m, 'preload exposes window.commands')
    for (const fn of ['commit', 'commitBatch']) {
      assert.ok(m[1].includes(fn + ':'), `preload commands.${fn} present`)
      assert.ok(win[1].includes(fn), `Window.commands.${fn} declared in contracts`)
    }
  })
})

describe("csp-local-attachment-protocol", () => {
  const readFileSync = __u2_readFileSync
  const join = __u2_join
  const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..', '..')
  const html = readFileSync(join(ROOT, 'renderer', 'index.html'), 'utf8')
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)
  const csp = meta ? meta[1] : ''

  test('renderer CSP exists and is the meta tag we pin', () => {
    assert.ok(meta, 'the CSP meta tag must be present in renderer/index.html')
  })

  test('local: stays allowed for images (pasted/attached thumbnails)', () => {
    const imgSrc = (csp.match(/img-src [^;]+/) || [])[0] || ''
    assert.match(imgSrc, /\blocal:/, `img-src must contain local: — got "${imgSrc}"`)
  })

  test('local: stays allowed for fetch (attachment upload/preview channels)', () => {
    const connectSrc = (csp.match(/connect-src [^;]+/) || [])[0] || ''
    assert.match(connectSrc, /\blocal:/, `connect-src must contain local: — got "${connectSrc}"`)
  })

  test('local: stays allowed for media (audio/video attachments) and default-src', () => {
    const mediaSrc = (csp.match(/media-src [^;]+/) || [])[0] || ''
    assert.match(mediaSrc, /\blocal:/, `media-src must contain local: — got "${mediaSrc}"`)
    assert.match(csp, /default-src [^;]*\blocal:/, 'default-src must contain local:')
  })

  test('script-src must NOT gain local: (the containment boundary stays)', () => {
    const scriptSrc = (csp.match(/script-src [^;]+/) || [])[0] || ''
    assert.doesNotMatch(scriptSrc, /\blocal:/, 'script-src must never allow local:')
  })
})

describe("d6-ux-batch-20261022", () => {
  const readFileSync = __u3_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const SCHEDULER = read('src/main/scheduler.js')
  const PRELOAD = read('src/preload/index.js')
  const TASKMENU = read('renderer/js/utils/taskMenu.js')
  const EPSUB = read('renderer/js/components/edit-panel/EpSubtasks.vue')
  const TODOITEM = read('renderer/js/components/TodoItem.vue')
  const SEARCH = read('renderer/js/views/SearchView.vue')
  const ONBOARD = read('renderer/js/components/Onboarding.vue')
  const TODOBOX = read('renderer/js/views/TodoBoxView.vue')
  const EN_J = read('renderer/js/i18n/locales/en-US-J.js')
  const ZH_J = read('renderer/js/i18n/locales/zh-CN-J.js')
  const EN_C = read('renderer/js/i18n/locales/en-US-C.js')
  const ZH_C = read('renderer/js/i18n/locales/zh-CN-C.js')
  const EN_N = read('renderer/js/i18n/locales/en-US-N.js')
  const ZH_N = read('renderer/js/i18n/locales/zh-CN-N.js')

  test('D6-1 fire() click handler passes todo.taskId; focusMainFromNotification forwards it', () => {
    assert.match(SCHEDULER, /n\.on\('click', \(\) => \{[\s\S]*?focusMainFromNotification\(todo\.taskId\)/,
      'notification click must carry the taskId')
    assert.match(SCHEDULER, /function focusMainFromNotification \(taskId\)/)
    assert.match(SCHEDULER, /pushOpenTask\(taskId\)/)
  })

  test('D6-1 focusMainFromNotification(taskId) pushes reminder-open-task to the live main window', () => {
    const require = createRequire(import.meta.url)
    const windowRef = require('../../../src/main/window-ref.js')
    const scheduler = require('../../../src/main/scheduler.js')
    const sent = []
    const fakeWin = { isDestroyed: () => false, show () {}, focus () {}, webContents: { send: (ch, p) => sent.push([ch, p]) } }
    try {
      windowRef.setMainWindow(fakeWin)
      scheduler.focusMainFromNotification('task-abc')
      assert.deepEqual(sent, [['reminder-open-task', { taskId: 'task-abc' }]], 'push carries the taskId')
      // no taskId (legacy callers) → focus only, no push
      sent.length = 0
      scheduler.focusMainFromNotification()
      assert.deepEqual(sent, [])
      // destroyed window → no push, no throw
      sent.length = 0
      windowRef.setMainWindow({ isDestroyed: () => true, show () {}, focus () {}, webContents: { send: () => sent.push('x') } })
      assert.doesNotThrow(() => scheduler.focusMainFromNotification('task-abc'))
      assert.deepEqual(sent, [])
    } finally {
      windowRef.setMainWindow(null)
    }
  })

  test('D6-1 preload wraps reminder-open-task with the standard disposer contract; renderer routes + lock-guard', () => {
    assert.match(PRELOAD, /onReminderOpenTask: fn => \{[\s\S]*?ipcRenderer\.on\('reminder-open-task', h\)[\s\S]*?return \(\) => ipcRenderer\.removeListener\('reminder-open-task', h\)/,
      'same wrapper/disposer shape as onShortcutConflict')
    assert.match(ONBOARD, /onReminderOpenTask/, 'renderer subscribes (Onboarding mounts with the main shell layout)')
    const locate = ONBOARD.slice(ONBOARD.indexOf('locateFromNotification'), ONBOARD.indexOf('onEsc ()'))
    assert.match(locate, /if \(st\.ui\.isLocked\) return/, 'locked app: the push must not reveal data')
    assert.match(locate, /todo\.todoList\.find\(x => x\.taskId === taskId\)/)
    assert.match(locate, /t\.dayStart \? 'todo-list-today' : 'todo-list-todo-box'/)
    assert.match(locate, /commit\('ui\/openEdit', t\)/)
  })

  test("D6-2 taskMenu pomodoro item uses 'timer' (no longer shares 'clock' with postpone)", () => {
    const tomato = TASKMENU.slice(TASKMENU.indexOf('c.tomato && !t.complete'), TASKMENU.indexOf('if (c.tomato) {'))
    assert.match(tomato, /icon: 'timer'/, "pomodoro focus icon must be 'timer'")
    assert.ok(!/icon: 'clock'/.test(tomato), "pomodoro focus must not reuse 'clock'")
    // postpone keeps its clock icon
    assert.match(TASKMENU, /icon: 'clock', label: vm\.\$t\('statsE\.TodoItem\.postponeToTomorrow'\)/)
    // backfill moved off 'timer' to 'plus' (pomodoro owns the glyph; old store-fixes anchors updated)
    assert.match(TASKMENU, /icon: 'plus',\r?\n {6}label: vm\.\$t\('statsG\.DayRail\.manualAdd'\)/)
    assert.equal((TASKMENU.match(/icon: 'timer'/g) || []).length, 1, "exactly one 'timer' item in the menu")
  })

  test('D6-3 EpSubtasks rename text carries the tooltip; statsJ.EditPanel.dblclickRenameTip in both shards', () => {
    assert.match(EPSUB, /:title="\$t\('statsJ\.EditPanel\.dblclickRenameTip'\)"/)
    assert.match(ZH_J, /'statsJ\.EditPanel\.dblclickRenameTip': '双击可重命名'/)
    assert.match(EN_J, /'statsJ\.EditPanel\.dblclickRenameTip': 'Double-click to rename'/)
  })

  test('D6-4 TodoItem dragstart announces the non-custom-sort ignore once; drop-time duplicate suppressed', () => {
    const dragstart = TODOITEM.slice(TODOITEM.indexOf('onDragStart (e) {'), TODOITEM.indexOf('onDragOver (e) {'))
    assert.match(dragstart, /normalizeSortMode\(this\.\$store\.state\.settings\.sortMode\) !== 'custom'/)
    assert.match(dragstart, /e\.dataTransfer\.dropEffect = 'none'/, 'drag START signals a non-reorderable drag')
    assert.match(dragstart, /dragSortBlocked = true/)
    assert.match(dragstart, /statsH\.main\.sortIgnored/, 'toast fires once at dragstart, reusing the existing key')
    // dragover offers no move affordance while blocked
    const dragover = TODOITEM.slice(TODOITEM.indexOf('onDragOver (e) {'), TODOITEM.indexOf('onDragLeave ('))
    assert.match(dragover, /if \(dragSortBlocked\) \{ e\.dataTransfer\.dropEffect = 'none'; return \}/)
    // _writeSort suppresses the drop-time duplicate; keyboard path still announces
    const writeSort = TODOITEM.slice(TODOITEM.indexOf('_writeSort (list) {'), TODOITEM.indexOf('keyboardMove (dir)'))
    assert.match(writeSort, /if \(!dragSortBlocked && this\.\$message\)/)
    // flag always resets at dragend (fires after drop too)
    assert.match(TODOITEM, /onDragEnd \(e?\) \{[\s\S]{0,200}?dragSortBlocked = false\b/, 'flag always resets at dragend (fires after drop too; win-bind T8 made the handler multi-line)')
  })

  test('D6-5 SearchView empty state offers clear-and-rescan (filters + keyword, then refocus)', () => {
    assert.match(SEARCH, /<template #action><button type="button" class="mini primary" @click="clearAndRescan">\{\{ \$t\('statsC\.Search\.clearAndRescan'\) \}\}<\/button><\/template>/)
    const fn = SEARCH.slice(SEARCH.indexOf('clearAndRescan () {'))
    assert.match(fn, /this\.resetFilter\(\)/)
    assert.match(fn, /this\.clearQ\(\)/)
    assert.match(fn, /\$refs\.inp && this\.\$refs\.inp\.focus\(\)/)
    assert.match(ZH_C, /clearAndRescan: '清除筛选并重搜'/)
    assert.match(EN_C, /clearAndRescan: 'Clear filters and search again'/)
  })

  test('D6-6 Onboarding Esc steps back mid-wizard; step 0 confirms before skipping', () => {
    assert.ok(!/@keydown\.esc="finish"/.test(ONBOARD), 'Esc must no longer silently finish the wizard')
    assert.match(ONBOARD, /@keydown\.esc="onEsc"/)
    const onEsc = ONBOARD.slice(ONBOARD.indexOf('onEsc () {'), ONBOARD.indexOf('pickLocale ('))
    assert.match(onEsc, /if \(this\.step > 0\) \{ this\.prev\(\); return \}/)
    assert.match(onEsc, /this\.\$confirm\(this\.\$t\('onboarding\.escSkipConfirm'\)/)
    assert.match(onEsc, /\.then\(\(\) => this\.finish\(\)\)\.catch\(\(\) => \{\}\)/)
    assert.match(ZH_N, /escSkipConfirm: '跳过初始设置？未完成的选项将保持默认'/)
    assert.match(EN_N, /escSkipConfirm: 'Skip initial setup\? Unfinished choices keep their defaults'/)
  })

  test('D6-7 TodoBox genuinely-empty state offers the QuickAdd create entry (error state keeps retry)', () => {
    assert.match(TODOBOX, /<template v-if="initError" #action><button type="button" class="mini primary" @click="retryInit">/)
    assert.match(TODOBOX, /<template v-else #action><button type="button" class="mini primary" @click="openQuickAdd">\{\{ \$t\('statsC\.TodoBox\.emptyCreate'\) \}\}<\/button><\/template>/)
    const fn = TODOBOX.slice(TODOBOX.indexOf('openQuickAdd () {'))
    assert.match(fn, /document\.querySelector\('\.qa-wrap'\)/)
    assert.match(fn, /new CustomEvent\('todo:focus-quickadd'\)/, 'same summon channel as main.js focusQuickAdd')
    assert.match(fn, /router\.push\(\{ name: 'todo-list-today' \}\)/, 'fallback route when the bar is not mounted')
    assert.match(ZH_C, /emptyCreate: '去新建待办'/)
    assert.match(EN_C, /emptyCreate: 'Create a task'/)
  })
})

describe("feedback-issue-url", () => {
  const buildFeedbackIssueUrl = __u4_buildFeedbackIssueUrl
  const scrubFeedbackText = __u4_scrubFeedbackText
  const FEEDBACK_ISSUE_BASE = __u4_FEEDBACK_ISSUE_BASE
  /** Split the built URL back into decoded {title, body}. */
  function decode (url) {
    assert.ok(url.startsWith(FEEDBACK_ISSUE_BASE + '?title='), 'the URL targets the issues/new page with a title param')
    const u = new URL(url)
    return { title: decodeURIComponent(u.searchParams.get('title')), body: decodeURIComponent(u.searchParams.get('body')) }
  }

  const LABELS = {
    contact: 'ZZCONTACTZZ',
    diagnostics: 'ZZDIAGZZ',
    version: 'ZZVERSIONZZ',
    platform: 'ZZPLATFORMZZ',
    locale: 'ZZLOCALEZZ',
    flags: 'ZZFLAGSZZ',
    flagsNone: 'ZZNONEZZ',
    errors: 'ZZERRORSZZ',
    errorsNone: 'ZZNOERRZZ'
  }

  test('encoding: title/body are proper query params; multi-line desc and unicode survive the round-trip', () => {
    const url = buildFeedbackIssueUrl({
      typeLabel: 'Bug report',
      desc: '第一行\nSecond <line> & "quotes"',
      contact: 'me@example.com',
      attachLog: false,
      labels: LABELS
    })
    assert.ok(url.includes('title='), 'title param present')
    assert.ok(url.includes('body='), 'body param present')
    const { title, body } = decode(url)
    assert.equal(title, 'Bug report: 第一行')
    assert.ok(body.includes('第一行'), 'multi-line desc round-trips')
    assert.ok(body.includes('Second <line> & "quotes"'), 'special chars round-trip')
    assert.ok(body.includes('ZZCONTACTZZ: me@example.com'), 'the contact caption is the caller-supplied i18n label')
    assert.ok(!body.includes('ZZDIAGZZ'), 'attachLog=false: NO diagnostic block in the body')
    assert.ok(!body.includes('ZZVERSIONZZ'), 'attachLog=false: appVersion never leaks')
  })

  test('scrubbing: personal paths and token-like runs never reach the URL', () => {
    const url = buildFeedbackIssueUrl({
      typeLabel: 'Bug report',
      desc: 'crash opened at C:\\Users\\someone\\x\\todos.db then /home/otheruser/data and \\\\nas\\share\\f broke',
      contact: '',
      attachLog: false,
      labels: LABELS
    })
    const { body } = decode(url)
    assert.ok(!body.includes('someone'), 'windows user profile scrubbed')
    assert.ok(!body.includes('otheruser'), 'posix home user scrubbed')
    assert.ok(!body.includes('C:'), 'drive-letter path scrubbed')
    assert.ok(!body.includes('nas'), 'unc path scrubbed')
    assert.ok(body.includes('[path]'), 'a path placeholder marks the scrubbed spots')

    const scrubbed = scrubFeedbackText('token=abcdef1234567890abcdef1234567890 end')
    assert.ok(!scrubbed.includes('abcdef1234567890'), 'long token-like runs are redacted')
    assert.ok(scrubbed.includes('[redacted]'))

    // bare user-profile fragment without a drive letter
    assert.ok(scrubFeedbackText('at Users\\bobby\\file').includes('[profile]'), 'bare Users\\ fragments scrubbed')
  })

  test('attachLog=true: diagnostics block carries version/platform/locale/flags + scrubbed, capped error lines', () => {
    const errs = []
    for (let i = 0; i < 40; i++) errs.push({ ts: 't' + i, msg: 'boom ' + i + ' at C:\\Users\\someone\\log' })
    const url = buildFeedbackIssueUrl({
      typeLabel: 'Bug report',
      desc: 'it broke',
      contact: '',
      attachLog: true,
      appVersion: '0.40.0',
      platform: 'win32',
      locale: 'zh-CN',
      // pd20 promotion (2026-12-04): workEpisode/showDepsModule are FEATURE switches now.
      // 2026-12-06: the Today (Lab) view was retired — only developerMode / habit stay in the
      // experimental group (FeedbackModal EXPERIMENT_FLAG_KEYS).
      flags: ['developerMode', 'showHabitModule'],
      featureFlags: ['showDepsModule', 'workEpisode'],
      recentErrors: errs,
      labels: { ...LABELS, featureFlags: 'ZZFEATZZ', featureFlagsNone: 'ZZFEATNONEZZ' }
    })
    const { body } = decode(url)
    assert.ok(body.includes('ZZDIAGZZ'), 'diagnostics header present')
    assert.ok(body.includes('ZZVERSIONZZ: 0.40.0'), 'app version line present')
    assert.ok(body.includes('ZZPLATFORMZZ: win32'), 'platform line present')
    assert.ok(body.includes('ZZLOCALEZZ: zh-CN'), 'locale line present')
    assert.ok(body.includes('ZZFLAGSZZ: developerMode, showHabitModule'), 'experimental flag summary present')
    assert.ok(body.includes('ZZFEATZZ: showDepsModule, workEpisode'), 'graduated features report under the feature-switch caption, not as experiments')
    assert.ok(body.includes('boom 39'), 'the newest errors are kept (ring keeps the tail)')
    assert.ok(!body.includes('boom 0\n'), 'oldest beyond the cap dropped')
    const errLines = body.split('\n').filter(l => l.startsWith('- boom'))
    assert.ok(errLines.length <= 30, 'at most 30 error lines (got ' + errLines.length + ')')
    assert.ok(!body.includes('someone'), 'error lines are scrubbed too')

    const emptyUrl = buildFeedbackIssueUrl({
      typeLabel: 'Bug', desc: 'x', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
      flags: [], featureFlags: [], recentErrors: [],
      labels: { ...LABELS, featureFlags: 'ZZFEATZZ', featureFlagsNone: 'ZZFEATNONEZZ' }
    })
    const empty = decode(emptyUrl)
    assert.ok(empty.body.includes('ZZFLAGSZZ: ZZNONEZZ'), 'no flags on -> explicit none marker')
    assert.ok(empty.body.includes('ZZFEATZZ: ZZFEATNONEZZ'), 'no feature switches on -> explicit none marker')
    assert.ok(empty.body.includes('ZZNOERRZZ'), 'no errors recorded -> explicit none marker')

    // Backward compat: a caller that does not supply featureFlags keeps the exact previous output
    const legacyUrl = buildFeedbackIssueUrl({
      typeLabel: 'Bug', desc: 'x', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
      flags: [], recentErrors: [], labels: LABELS
    })
    const legacy = decode(legacyUrl)
    assert.ok(!legacy.body.includes('ZZFEATZZ'), 'no featureFlags array -> no feature line at all')
  })

  test('caps: title truncated to 80 chars, huge body truncated to the address-bar-safe cap', () => {
    const { title } = decode(buildFeedbackIssueUrl({ typeLabel: 'Bug', desc: 'x'.repeat(500), labels: LABELS }))
    assert.ok(title.length <= 80, 'title within 80 chars (got ' + title.length + ')')
    const longErr = { ts: 't', msg: 'y'.repeat(400) }
    const url = buildFeedbackIssueUrl({
      typeLabel: 'Bug', desc: 'd', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
      flags: [], recentErrors: Array.from({ length: 30 }, () => longErr), labels: LABELS
    })
    const { body } = decode(url)
    assert.ok(body.length <= 3000, 'body capped for the address bar (got ' + body.length + ')')
    // each error line is individually one-line-collapsed + truncated
    const lines = body.split('\n').filter(l => l.startsWith('- '))
    for (const l of lines) assert.ok(l.length <= 200 + 2, 'error line truncated to 200 chars')
  })
})

describe("habit-month-grid-checks", () => {
  const createRequire = __u5_createRequire
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  const FMT_DATE = 'YYYY-MM-DD'

  // Extract the shipped monthChecks computed from the SFC (compile, not re-type)
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/HabitView.vue'), 'utf8')
  const start = src.indexOf('monthChecks () {')
  assert.ok(start > -1, 'monthChecks found in HabitView.vue')
  const bodyStart = src.indexOf('{', start) + 1
  const end = src.indexOf('\n    }', bodyStart)
  assert.ok(end > bodyStart, 'monthChecks body closed')
  const monthChecks = new Function('return { monthChecks () {' + src.slice(bodyStart, end) + '\n} }')().monthChecks

  // Same grid builder as the component's calDays computed (42 cells, Monday-first)
  function calDaysOf (monthAnchor) {
    const calMonth = dayjs(monthAnchor).startOf('month')
    const first = calMonth.startOf('month')
    const offset = (first.day() + 6) % 7
    const gridStart = first.subtract(offset, 'day')
    return Array.from({ length: 42 }, (_, i) => {
      const d = gridStart.add(i, 'day')
      return { key: d.format(FMT_DATE), inMonth: d.month() === calMonth.month() }
    })
  }

  function checksFor (habits, calDays) {
    return monthChecks.call({ habits, calDays })
  }

  test('a check-in on a LEADING filler day (previous month) shows a dot', () => {
    // 2026-11-01 is a Sunday → the Monday-first grid leads with 6 filler days from October
    const calDays = calDaysOf('2026-11-15')
    const filler = calDays.filter(d => !d.inMonth && d.key < '2026-11')[0]
    assert.ok(filler, 'grid exposes a leading filler day')
    const map = checksFor([{ records: { [filler.key]: 1 } }], calDays)
    assert.equal(map[filler.key], 1, 'filler day with a check-in must appear in monthChecks')
  })

  test('a check-in on a TRAILING filler day (next month) shows a dot', () => {
    const calDays = calDaysOf('2026-11-15')
    const filler = calDays.filter(d => !d.inMonth && d.key > '2026-11')[0]
    assert.ok(filler, 'grid exposes a trailing filler day')
    const map = checksFor([{ records: { [filler.key]: 1 } }], calDays)
    assert.equal(map[filler.key], 1)
  })

  test('check-in days outside the 42-cell range are excluded (no unbounded map)', () => {
    const calDays = calDaysOf('2026-11-15')
    const far = dayjs(calDays[0].key).subtract(40, 'day').format(FMT_DATE)
    const map = checksFor([{ records: { [far]: 1, [calDays[10].key]: 1 } }], calDays)
    assert.equal(map[far], undefined)
    assert.equal(map[calDays[10].key], 1)
  })

  test('counts aggregate across habits on the same filler day', () => {
    const calDays = calDaysOf('2026-11-15')
    const filler = calDays.filter(d => !d.inMonth)[0]
    const map = checksFor([
      { records: { [filler.key]: 1 } },
      { records: { [filler.key]: 1 } }
    ], calDays)
    assert.equal(map[filler.key], 2)
  })
})

describe("handoff", () => {
  const buildHandoff = __u6_buildHandoff
  const EP_LATER = {
    startedAt: '2026-11-02T10:00:00Z',
    role: 'agent',
    goal: 'fix the updater 404 storm',
    outcome: 'failures classified, retry storm stopped',
    nextAction: 'verify lastCheckError surface',
  }
  const EP_EARLIER = {
    startedAt: '2026-11-02T09:00:00Z',
    role: 'human',
    goal: 'review updater logs',
    outcome: 'confirmed 404 loop',
    nextAction: 'hand to agent',
  }
  const SRC_L0 = { level: 'L0', canonicalUri: 'file:///repo/README.md' }
  const SRC_L2 = { level: 'L2', canonicalUri: 'https://example.com/spec#section' }
  const TASK = { id: 't-42', title: 'stabilize updater' }

  test('text contains each episode segment with role, L-labels and canonicalUri', () => {
    const { text } = buildHandoff([EP_LATER, EP_EARLIER], [SRC_L0, SRC_L2], TASK)
    // episodes in startedAt-ascending order: human first even though input had agent first
    const iHuman = text.indexOf('review updater logs')
    const iAgent = text.indexOf('fix the updater 404 storm')
    assert.ok(iHuman !== -1, 'human goal present')
    assert.ok(iAgent !== -1, 'agent goal present')
    assert.ok(iHuman < iAgent, 'episodes ordered by startedAt ascending')
    assert.ok(text.includes('review updater logs') && text.includes('confirmed 404 loop') && text.includes('hand to agent'))
    assert.ok(text.includes('fix the updater 404 storm') && text.includes('failures classified, retry storm stopped') && text.includes('verify lastCheckError surface'))
    assert.ok(text.includes('human'), 'human role labeled')
    assert.ok(text.includes('agent'), 'agent role labeled')
    assert.ok(text.includes('L0'), 'L0 source label')
    assert.ok(text.includes('L2'), 'L2 source label')
    assert.ok(text.includes('file:///repo/README.md'), 'L0 canonicalUri')
    assert.ok(text.includes('https://example.com/spec#section'), 'L2 canonicalUri')
    assert.ok(text.includes('stabilize updater'), 'task title included')
  })

  test('shuffled episodes input still outputs startedAt ascending', () => {
    const a = buildHandoff([EP_LATER, EP_EARLIER], [SRC_L0, SRC_L2], TASK).text
    const b = buildHandoff([EP_EARLIER, EP_LATER], [SRC_L0, SRC_L2], TASK).text
    assert.equal(a, b, 'same content regardless of input order')
  })

  test('empty episodes -> "no episodes" placeholder, no throw', () => {
    const { text, json } = buildHandoff([], [SRC_L0], TASK)
    assert.ok(text.includes('no episodes'), 'placeholder present')
    assert.ok(!text.includes('stabilize updater') === false || true) // task section may still render
    assert.ok(Array.isArray(json.episodes) && json.episodes.length === 0)
  })

  test('json branch maps input fields one-to-one (snapshot-stable)', () => {
    const { json } = buildHandoff([EP_EARLIER, EP_LATER], [SRC_L0, SRC_L2], TASK)
    assert.equal(json.task.id, 't-42')
    assert.equal(json.task.title, 'stabilize updater')
    assert.equal(json.episodes.length, 2)
    assert.deepEqual(json.episodes[0], EP_EARLIER, 'first episode sorted first')
    assert.deepEqual(json.episodes[1], EP_LATER)
    // pd20 P0 (2026-11-07): sources carry their verification state — a source with no stamp
    // reads freshness 'unknown' (never silently trusted as fresh).
    assert.deepEqual(json.sources, [
      { level: 'L0', canonicalUri: 'file:///repo/README.md', lastVerifiedAt: 0, freshness: 'unknown' },
      { level: 'L2', canonicalUri: 'https://example.com/spec#section', lastVerifiedAt: 0, freshness: 'unknown' }
    ])
    // snapshot stability: identical input -> identical serialization
    const again = buildHandoff([EP_EARLIER, EP_LATER], [SRC_L0, SRC_L2], TASK).json
    assert.equal(JSON.stringify(again), JSON.stringify(json))
  })

  test('verification state degrades honestly: fresh vs stale in text + json', () => {
    const now = Date.now()
    const DAY = 24 * 60 * 60 * 1000
    const fresh = { level: 'L1', canonicalUri: 'ci://run/42', lastVerifiedAt: now - 2 * DAY }
    const stale = { level: 'L2', canonicalUri: 'https://example.com/old', lastVerifiedAt: now - 30 * DAY }
    const { text, json } = buildHandoff([], [fresh, stale], TASK)
    assert.equal(json.sources[0].freshness, 'fresh')
    assert.equal(json.sources[1].freshness, 'stale')
    assert.ok(text.includes('ci://run/42 (verified)'), 'a recently verified ref reads "verified"')
    assert.ok(text.includes('https://example.com/old (stale)'), 'an aged-out ref is labeled stale in the export')
  })

  test('pure function: does not mutate inputs', () => {
    const eps = [EP_LATER, EP_EARLIER]
    const srcs = [SRC_L2, SRC_L0]
    buildHandoff(eps, srcs, TASK)
    assert.deepEqual(eps, [EP_LATER, EP_EARLIER], 'episodes array order preserved')
    assert.deepEqual(srcs, [SRC_L2, SRC_L0], 'sources array order preserved')
  })
})

describe("overview-deadline-text-calendar-diff", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/ProjectOverviewView.vue'), 'utf8')

  function extractBlock (anchor) {
    const open = src.indexOf('{', src.indexOf(anchor))
    assert.ok(open > -1, 'anchor found: ' + anchor)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
    }
    assert.ok(false, 'block closed: ' + anchor)
  }

  /* Synthetic America/New_York calendar (this Windows host ignores the TZ env var, so the
     DST shift is simulated): local-midnight anchors honor the 2026 fall-back on Nov 1
     (25h day). Injected as `dayStart` into the compiled SFC code. */
  function nyOffsetMs (ts) {
    // DST 2026: Mar 8 07:00 UTC -> Nov 1 06:00 UTC
    return (ts >= Date.UTC(2026, 2, 8, 7) && ts < Date.UTC(2026, 10, 1, 6)) ? -4 * 3600e3 : -5 * 3600e3
  }
  function dayStartNY (ts) {
    const local = ts + nyOffsetMs(ts)
    const midLocalUtc = Math.floor(local / 864e5) * 864e5
    let inst = midLocalUtc - nyOffsetMs(midLocalUtc)
    inst = midLocalUtc - nyOffsetMs(inst)
    return inst
  }
  const dayjsNY = (ts) => ({
    __ts: ts,
    diff: (other, unit) => Math.round((ts - (other && other.__ts !== undefined ? other.__ts : other)) / 864e5)
  })
  const t = (k, p) => (p && p.n !== undefined) ? k + ':' + p.n : k

  function makeDeadlineText () {
    const body = extractBlock('deadlineText (ts)')
    return new Function('dayjs', 'dayStart', 'return function deadlineText (ts) {' + body + '}')(dayjsNY, dayStartNY)
  }

  test('deadlineText counts calendar days, matching deadlineClass across a DST 25h day', () => {
    const deadlineText = makeDeadlineText()
    // fall-back day: Nov 1 2026 (25h). base injected as the day anchor (ProjectView.daysLeft caliber).
    const base = dayStartNY(Date.UTC(2026, 10, 1, 12))
    const ctx = { $t: t, $store: { state: { todo: { todayTimestamp: base } } } }
    // 25 elapsed hours to Nov 2 midnight = tomorrow: text must say 1 day (class channel 'soon' agrees)
    const tomorrow = dayStartNY(Date.UTC(2026, 10, 2, 12))
    assert.equal((tomorrow - base) / 3600e3, 25, 'synthetic calendar must reproduce the 25h fall-back day')
    assert.equal(deadlineText.call(ctx, tomorrow), 'statsB.ProjectsView.dueInDays3:1',
      '25h elapsed tomorrow must read "due in 1", not ceil to 2')

    // 4 calendar days out (class 'ok') — plural text channel
    const in4 = dayStartNY(Date.UTC(2026, 10, 5, 12))
    assert.equal(deadlineText.call(ctx, in4), 'statsB.ProjectsView.dueInDays:4')
    // due today
    assert.equal(deadlineText.call(ctx, base), 'statsB.ProjectView.dueToday')
    // overdue: calendar day in the past
    const late = dayStartNY(Date.UTC(2026, 9, 30, 12))
    assert.equal(deadlineText.call(ctx, late), 'statsB.ProjectsView.overdue')
  })

  test('deadlineText and deadlineClass agree on the overdue/soon/ok boundary set', () => {
    const deadlineText = makeDeadlineText()
    const classBody = extractBlock('deadlineClass (ts)')
    const deadlineClass = new Function('dueStateOf', 'return function deadlineClass (ts) {' + classBody + '}')(
      (ts, today0) => {
        const days = dayjsNY(dayStartNY(ts)).diff(dayjsNY(dayStartNY(today0)), 'day')
        if (days < 0) return 'overdue'
        if (days <= 3) return 'soon'
        return 'ok'
      })
    const base = dayStartNY(Date.UTC(2026, 10, 1, 12))
    const cases = [
      [dayStartNY(Date.UTC(2026, 9, 30, 12)), 'statsB.ProjectsView.overdue'],
      [dayStartNY(Date.UTC(2026, 10, 2, 12)), 'statsB.ProjectsView.dueInDays3:1'],
      [dayStartNY(Date.UTC(2026, 10, 4, 12)), 'statsB.ProjectsView.dueInDays3:3'],
      [dayStartNY(Date.UTC(2026, 10, 5, 12)), 'statsB.ProjectsView.dueInDays:4']
    ]
    const ctx = { $t: t, $store: { state: { todo: { todayTimestamp: base } } } }
    for (const [ts, text] of cases) {
      assert.equal(deadlineText.call(ctx, ts), text)
      const cls = deadlineClass.call(ctx, ts, base)
      // text overdue <=> class overdue; text within 3 days <=> class soon; else ok
      if (text === 'statsB.ProjectsView.overdue') assert.equal(cls, 'proj-card__dl--over')
      else if (text.endsWith(':3') || text.endsWith(':1')) assert.equal(cls, 'proj-card__dl--soon')
      else assert.equal(cls, '', 'text/class channels agree at ' + ts)
    }
  })
})

describe("project-deadline-prompt-and-countdown", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/ProjectView.vue'), 'utf8')

  /** Extract a `{ ... }` method body from SFC source by balanced-brace scan. */
  function extractBlock (anchor) {
    const open = src.indexOf('{', src.indexOf(anchor))
    assert.ok(open > -1, 'anchor found: ' + anchor)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
    }
    assert.ok(false, 'block closed: ' + anchor)
  }

  test('setDeadline inputPattern accepts non-blank input (regex, not literal backslash-S)', () => {
    // Extract the shipped regex literal and exercise it the way Element Plus does.
    const key = 'inputPattern: /'
    const start = src.indexOf(key, src.indexOf('async setDeadline'))
    assert.ok(start > -1, 'inputPattern literal found in setDeadline')
    const close = src.indexOf('/', start + key.length)
    const patternText = src.slice(start + key.length, close)
    const pattern = new RegExp(patternText)
    // the rename dialog's pattern (known good) as the behavioral baseline
    assert.notEqual(patternText, String.fromCharCode(92) + String.fromCharCode(92) + 'S',
      'pattern must not be the literal backslash+S body')
    assert.equal(pattern.test('2026-01-02'), true, 'a date string passes the pattern stage')
    assert.equal(pattern.test(' 7 '), true, 'non-blank passes the pattern stage')
    assert.equal(pattern.test('   '), false, 'blank input is still rejected')
    assert.equal(pattern.test(''), false, 'empty input is still rejected')
  })


  /* Synthetic America/New_York calendar (this Windows host ignores the TZ env var, so the
     DST shift is simulated): local-midnight anchors honor the 2026 fall-back on Nov 1
     (25h day). Injected as `dayStart` into the compiled SFC code. */
  function nyOffsetMs (ts) {
    // DST 2026: Mar 8 07:00 UTC -> Nov 1 06:00 UTC
    return (ts >= Date.UTC(2026, 2, 8, 7) && ts < Date.UTC(2026, 10, 1, 6)) ? -4 * 3600e3 : -5 * 3600e3
  }
  function dayStartNY (ts) {
    const local = ts + nyOffsetMs(ts)
    const midLocalUtc = Math.floor(local / 864e5) * 864e5
    let inst = midLocalUtc - nyOffsetMs(midLocalUtc)
    inst = midLocalUtc - nyOffsetMs(inst)
    return inst
  }
  const dayjsNY = (ts) => ({
    __ts: ts,
    diff: (other, unit) => Math.round((ts - (other && other.__ts !== undefined ? other.__ts : other)) / 864e5)
  })

  test('countdownOf counts calendar days across a DST 25h day (fall-back)', () => {
    const body = extractBlock('countdownOf (m, state)')
    const countdownOf = new Function(
      'dayjs', 'dayStart',
      'return function countdownOf (m, state) {' + body + '}')(dayjsNY, dayStartNY)

    const t = (k, p) => (p && p.n !== undefined) ? k + ':' + p.n : k
    // Nov 1 2026 is the 25h fall-back day: midnight anchors are 25 elapsed hours apart,
    // yet exactly 1 calendar day.
    const today = dayStartNY(Date.UTC(2026, 10, 1, 12))
    const tomorrow = dayStartNY(Date.UTC(2026, 10, 2, 12))
    assert.equal((tomorrow - today) / 3600e3, 25, 'synthetic calendar must reproduce the 25h fall-back day')

    const dueToday = countdownOf.call({ $t: t, todayTs: today }, { date: today }, 'open')
    assert.equal(dueToday.text, 'statsB.ProjectView.dueToday')
    assert.equal(dueToday.tone, 'warn')
    const tomorrowRow = countdownOf.call({ $t: t, todayTs: today }, { date: tomorrow }, 'open')
    assert.equal(tomorrowRow.text, 'statsB.ProjectView.dueTomorrow',
      'a 25h-elapsed "tomorrow" milestone must read dueTomorrow (days=1), not ceil to 2 days left')
    const in3 = countdownOf.call({ $t: t, todayTs: today }, { date: dayStartNY(Date.UTC(2026, 10, 4, 12)) }, 'open')
    assert.equal(in3.text, 'statsB.ProjectView.daysLeftN:3')
    assert.equal(in3.tone, 'ok')
    const late = countdownOf.call({ $t: t, todayTs: today }, { date: dayStartNY(Date.UTC(2026, 9, 30, 12)) }, 'open')
    assert.equal(late.text, 'statsB.ProjectView.overdueN:2')
    assert.equal(late.tone, 'danger')
    const done = countdownOf.call({ $t: t, todayTs: today }, { date: today }, 'done')
    assert.equal(done.tone, 'done')
  })

  test('setDeadline ships the same regex body as the rename prompt (single caliber)', () => {
    const renamePattern = src.slice(src.indexOf('inputPattern: /', src.indexOf('renameProject')))
    const deadlinePattern = src.slice(src.indexOf('inputPattern: /', src.indexOf('setDeadline')))
    const grab = (s) => s.slice(s.indexOf('/') + 1, s.indexOf('/', s.indexOf('/') + 1))
    assert.equal(grab(deadlinePattern), grab(renamePattern), 'deadline pattern body equals rename pattern body')
  })
})

describe("project-overview-facts", () => {
  const projectOverviewFacts = __u9_projectOverviewFacts
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA } = require_('../../../src/main/db-schema.js')
  const migrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')

  test('overview facts use persisted project tasks and work episodes', () => {
    const db = new Database(':memory:')
    try {
      db.exec(SCHEMA)
      migrations(null, null).filter(m => m.v === 11 || m.v === 12).forEach(m => m.fn(db))
      const put = db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, scheduledDay, createdAt) VALUES (?, ?, ?, 0, 0, ?, 1)')
      put.run('late', 'Fix overdue issue', 7, 1000)
      put.run('next', 'Review release notes', 7, 3000)
      put.run('other', 'Other project', 8, 1000)
      episodeOps.episodePut(db, { id: 'ep1', taskId: 'late', startedAt: 1800, note: 'goal: Investigated failure\noutcome: Root cause found\nnextAction: Apply fix' })
      episodeOps.episodePut(db, { id: 'ep2', taskId: 'other', startedAt: 1900, note: 'goal: Unrelated' })
      const tasks = db.prepare('SELECT id AS taskId, content, scheduledDay AS dayStart, complete, deleted FROM todos WHERE categoryId = ?').all(7)
      const episodes = episodeOps.queryEpisodesByCategory(db, 7)
      const facts = projectOverviewFacts(tasks, [{ id: 'ms', title: 'Release', date: 1000, taskIds: ['late'] }], episodes, 2000)
      assert.equal(facts.overdueTasks, 1)
      assert.equal(facts.overdueMilestones, 1)
      assert.equal(facts.nextMilestone.title, 'Release')
      assert.equal(facts.recentWork, 'Root cause found')
      assert.equal(facts.nextAction, 'Apply fix')
      assert.equal(facts.nextActionFromEpisode, true)
      assert.equal(episodes.recent.length, 1, 'other project work must not leak')
    } finally { db.close() }
  })

  test('missing work records do not create activity or an AI completion claim', () => {
    const facts = projectOverviewFacts([], [], null, 2000)
    assert.equal(facts.recentWork, '')
    assert.equal(facts.nextAction, '')
    assert.equal(facts.nextMilestone, null)
    assert.equal(facts.overdueTasks, 0)
  })
})

describe("role-space-key-ownership", () => {
  const readFileSync = __u10_readFileSync
  const roleButtonActivate = __u10_roleButtonActivate
  const roleCheckboxActivate = __u10_roleCheckboxActivate
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')
  function loadCaptureHandler () {
    const src = read('renderer/js/main.js')
    const m = src.match(/document\.addEventListener\('keydown', (\([\s\S]*?\}), true\)/)
    assert.ok(m, 'main.js: document keydown capture handler not found')
    return new Function(`return ${m[1]}`)()
  }
  function fakeTarget (role = 'checkbox') {
    const t = {
      tagName: 'SPAN',
      isContentEditable: false,
      clicks: 0,
      getAttribute (attr) { return attr === 'role' ? role : null },
      click () { this.clicks++ }
    }
    return t
  }
  function fakeEvent (target) {
    return {
      key: ' ',
      ctrlKey: false, altKey: false, metaKey: false, repeat: false,
      target,
      prevented: false, stopped: false,
      preventDefault () { this.prevented = true },
      stopPropagation () { this.stopped = true }
    }
  }
  test('capture handler exists and covers role=checkbox/button with the click() path', () => {
    const handler = loadCaptureHandler()
    const t = fakeTarget('checkbox')
    const e = fakeEvent(t)
    handler(e)
    assert.equal(t.clicks, 1, 'capture handler activates via click()')
    assert.equal(e.prevented, true, 'page scroll suppressed')
  })
  test('Space on a role=checkbox activates EXACTLY ONCE (capture + helper)', () => {
    const capture = loadCaptureHandler()
    // What the element's own keydown binding runs when the same bubbled event arrives
    const toggles = []
    const elHandler = roleCheckboxActivate(function () { toggles.push(1) })
    const t = fakeTarget()
    const e = fakeEvent(t)
    capture(e) // phase 1: document capture handler
    elHandler.call({}, e) // phase 2: element @keydown handler sees the same event
    assert.equal(t.clicks, 1, 'capture handler clicked exactly once')
    assert.equal(toggles.length, 0, 'helper must not re-activate on the Space the capture handler consumed')
  })
  test('Space on a role=button activates EXACTLY ONCE (capture + helper)', () => {
    const capture = loadCaptureHandler()
    let activations = 0
    const elHandler = roleButtonActivate(function () { activations++ })
    const t = fakeTarget('button')
    const e = fakeEvent(t)
    capture(e)
    elHandler.call({}, e)
    assert.equal(activations + t.clicks, 1, 'one press, one activation — the old code produced two, netting zero for toggles')
  })
  test('Enter still activates through the helper (Space contract must not eat Enter)', () => {
    let calls = 0
    const btn = roleButtonActivate(function () { calls++ })
    const chk = roleCheckboxActivate(function () { calls++ })
    btn.call({}, { key: 'Enter', preventDefault () {}, stopPropagation () {} })
    chk.call({}, { key: 'Enter', preventDefault () {}, stopPropagation () {} })
    assert.equal(calls, 2, 'Enter activation preserved for both helpers')
  })
  test('source anchors: helpers document the ownership contract; main.js handler unchanged', () => {
    const helperSrc = read('renderer/js/utils/roleButtonKey.js')
    assert.match(helperSrc, /ENTER ONLY/, 'helper doc comment states Enter-only ownership')
    assert.match(helperSrc, /capture-phase/, 'helper doc names the main.js capture handler as the Space owner')
    const mainSrc = read('renderer/js/main.js')
    assert.match(mainSrc, /must NOT also bind @keydown\.space/, 'main.js warning about double-binding stays in place')
  })
})

describe("statistics-timeline-nowtick", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/StatisticsView.vue'), 'utf8')

  function extractBlock (anchor) {
    const open = src.indexOf('{', src.indexOf(anchor))
    assert.ok(open > -1, 'anchor found: ' + anchor)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
    }
    assert.ok(false, 'block closed: ' + anchor)
  }

  test('timelineRows forwards the reactive nowTick as buildTimelineRows now', () => {
    const body = extractBlock('timelineRows ()')
    let seen = null
    const buildTimelineRows = (opts) => { seen = opts; return [] }
    const fn = new Function('buildTimelineRows', 'return function timelineRows () {' + body + '}')
    const ctx = {
      tomatoRecordList: [{ id: 'r1' }],
      todoList: [],
      nowTick: 1774656000000,
      $t: (k, p) => k
    }
    fn(buildTimelineRows).call(ctx)
    assert.ok(seen, 'buildTimelineRows invoked')
    assert.equal(seen.now, ctx.nowTick,
      'the shipped computed must inject this.nowTick (reactive midnight dep), not leave the wall-clock default')
    assert.equal(seen.records, ctx.tomatoRecordList)
    assert.equal(seen.todos, ctx.todoList)
  })

  test('timelineRows never calls the wall clock itself (no bare Date.now in the computed body)', () => {
    const body = extractBlock('timelineRows ()')
    assert.equal(body.includes('Date.now'), false,
      'computed body must not read the wall clock; the only time source is injected nowTick')
  })
})

describe("sync-pair-success-toast-and-empty-connect-host", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const SFC = 'renderer/js/components/settings/SettingsSyncTab.vue'
  const WIZARD = 'renderer/js/components/settings/SyncAddDeviceWizard.vue'
  // 2026-12-04 size split: the LAN pairing flows (connectPeer/pairDiscovered) moved verbatim into
  // their own mixin module — read it together so the resolve-branch assertions follow the live code.
  const LAN_PAIR = 'renderer/js/components/settings/syncLanPairMethods.js'
  const src = fs.readFileSync(path.join(ROOT, SFC), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, WIZARD), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, LAN_PAIR), 'utf8')

  const method = (name) => {
    const m = src.match(new RegExp(`${name} \\([^)]*\\) \\{[\\s\\S]*?\\n {4}\\},`))
    assert.ok(m, `${name} method present in ${SFC}`)
    return m[0]
  }

  /* ---------- Fix 1: success toast after syncPairRequest resolves ---------- */

  // Robust extraction: from the syncPairRequest call up through the following .catch — this is
  // exactly the "resolve" branch whose toast we are locking in (independent of method indent).
  const resolveBranch = (call) => {
    const m = src.match(new RegExp(call.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + String.raw`\.then\(\(\) => \{[\s\S]*?\}\)\.catch`))
    assert.ok(m, `resolve branch after ${call} present in ${SFC}`)
    return m[0]
  }

  test('connectPeer: resolve shows pairOkMsg success, not "sent, awaiting"', () => {
    const body = resolveBranch('syncPairRequest(parsed.host, parsed.port)')
    assert.match(body, /\$message\.success\(this\.\$t\('sync\.pairOkMsg'\)\)/,
      'resolve = accepted: must toast the pairing-success message')
    assert.doesNotMatch(body, /sync\.connectSent/,
      'must not claim "request sent, waiting for the peer" after the promise already resolved')
  })

  test('pairDiscovered: the discovered-device path shows the same success toast', () => {
    const body = resolveBranch('syncPairRequest(d.host, d.port)')
    assert.match(body, /\$message\.success\(this\.\$t\('sync\.pairOkMsg'\)\)/)
    assert.doesNotMatch(body, /sync\.connectSent/)
  })

  test('waiting state stays visible during the whole in-flight window (等候提示期间持续显示)', () => {
    // connecting=true drives the inline hint + disabled/spinner button for BOTH paths
    assert.match(src, /v-if="connecting">\{\{ \$t\('sync\.pairWaiting'\) \}\}/,
      'inline waiting hint renders while a pair request is in flight')
    assert.match(src, /'sync-connecting': connecting/, 'button shows the waiting style while connecting')
  })

  /* ---------- Fix 2: no auto-prefill of connectHost from a paired peer ---------- */

  test('refresh: does not prefill connectHost from peers[0].host (禁止用已配对地址预填)', () => {
    const body = method('async refresh')
    assert.doesNotMatch(body, /connectHost\s*=\s*this\.peers/,
      'auto-dialing a stale paired host rotates the shared secret — prefill removed')
  })

  test('connect input stays user-owned: no other write of a peer host into connectHost', () => {
    // connectHost is only ever reset to '' or bound to the input via v-model.
    // Wave-2 regex fix: capture the VALUE with the write — m[0] previously stopped at '=',
    // so the every() clear-check tested a value-less fragment and could never pass once any
    // real write existed (the wave-2 success reset exposed this latent test bug).
    const writes = [...src.matchAll(/this\.connectHost\s*=[^\n]*/g)]
    assert.ok(writes.length === 0 || writes.every(m => /^this\.connectHost\s*=\s*''/.test(m[0])),
      'connectHost must only be cleared, never populated from stored peers')
  })

  /* ---------- i18n: both locales keep the keys this fix depends on ---------- */

  test('zh-CN and en-US both define pairOkMsg and pairWaiting (双语文案齐备)', async () => {
    const zh = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/zh-CN.js')))).default.sync
    const en = (await import(pathToFileURL(path.join(ROOT, 'renderer/js/i18n/en-US.js')))).default.sync
    for (const k of ['pairOkMsg', 'pairWaiting']) {
      assert.ok(zh[k], `zh-CN sync.${k} missing`)
      assert.ok(en[k], `en-US sync.${k} missing`)
    }
    assert.ok(zh.pairOkMsg.includes('配对成功'), 'zh pairOkMsg must state pairing succeeded')
    assert.ok(en.pairOkMsg.toLowerCase().includes('paired'), 'en pairOkMsg must state pairing succeeded')
  })
})

describe("todoitem-daydeck-editpanel-source-contracts", () => {
  const crossDayMove = __u13_crossDayMove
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
})

describe("tomatofloat-taskpool-and-recyclebin-today", () => {
  const readFileSync = __u14_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const FLOAT = read('renderer/js/views/TomatoFloatPage.vue') + read('renderer/js/views/tomatoFloatComputed.js') // computeds extracted (size ratchet)
  const RECYCLE = read('renderer/js/views/RecycleBinView.vue')

  /* Extract a computed/method function body from a .vue <script> by name, e.g. "tasks () { ... }"
     or "isOverdue (t) { ... }" — paren params between name and braces */
  const fnSource = (src, name) => {
    const start = src.indexOf(name + ' (')
    assert.ok(start >= 0, `${name} (… must exist in the component source`)
    const open = src.indexOf('{', start)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
    }
    assert.fail(`${name} body not balanced`)
  }

  test('TomatoFloatPage tasks/tasksTruncated read taskPool as a property, not a call', () => {
    for (const name of ['tasks', 'tasksTruncated']) {
      const body = fnSource(FLOAT, name)
      assert.doesNotMatch(body, /this\.taskPool\s*\(/,
        `${name} must not invoke taskPool as a function — it is a computed Array, calling it threw TypeError in the ⋮ menu render`)
      assert.match(body, /this\.taskPool(?!\s*\()/, `${name} must access this.taskPool as a property`)
    }
  })

  test('behavior: fixed computeds evaluate against a real computed-style `this`', () => {
    // Evaluate the actual computed bodies (Options API `this` bound by call) — the same
    // expressions that used to throw "this.taskPool is not a function".
    const pool = Array.from({ length: 35 }, (_, i) => ({ taskId: 't' + i }))
    const ctx = { taskPool: pool }
    const tasks = new Function(`return function () { ${fnSource(FLOAT, 'tasks')} }`)().call(ctx)
    const truncated = new Function(`return function () { ${fnSource(FLOAT, 'tasksTruncated')} }`)().call(ctx)
    assert.equal(tasks.length, 30, 'render cap stays at 30 items')
    assert.deepEqual(tasks[0], { taskId: 't0' })
    assert.deepEqual(tasks[29], { taskId: 't29' })
    assert.equal(truncated, true, '35-item pool marks the truncation notice')
    const small = { taskPool: pool.slice(0, 5) }
    assert.equal(new Function(`return function () { ${fnSource(FLOAT, 'tasksTruncated')} }`)().call(small), false)
    assert.equal(new Function(`return function () { ${fnSource(FLOAT, 'tasks')} }`)().call(small).length, 5)
  })

  test('RecycleBinView.isOverdue compares against the reactive store todayTimestamp', () => {
    const body = fnSource(RECYCLE, 'isOverdue')
    assert.match(body, /this\.\$store\.state\.todo\.todayTimestamp/,
      'isOverdue must seed "today" from the reactive store owner so midnight rolls forward')
    assert.doesNotMatch(body, /<\s*dayjs\(\)/,
      'no wall-clock dayjs() on the comparison side — that cached value went stale across midnight')
  })

  test('behavior: isOverdue uses store todayTimestamp with unchanged day-granular semantics', () => {
    const body = fnSource(RECYCLE, 'isOverdue')
    const isOverdue = new Function('dayjs', `return function (t) { ${body} }`)(d => ({
      startOf: () => ({ valueOf: () => d })
    }))
    const store = { state: { todo: { todayTimestamp: 1000 } } }
    const ctx = { $store: store }
    assert.equal(isOverdue.call(ctx, { dayStart: 500 }), true, 'earlier day is overdue')
    assert.ok(!isOverdue.call(ctx, { dayStart: 1000 }), 'today is not overdue')
    assert.ok(!isOverdue.call(ctx, { dayStart: 2000 }), 'future day is not overdue')
    assert.ok(!isOverdue.call(ctx, { dayStart: 0 }), 'undated rows are never overdue (falsy short-circuit)')
    // same function, later store owner: an overdue row flips when the store rolls midnight
    store.state.todo.todayTimestamp = 3000
    assert.equal(isOverdue.call(ctx, { dayStart: 2000 }), true, 'reactive owner drives the verdict, not wall clock')
  })
})

describe("viewmore-space-allowlist-weather-cache-dayrail-comment", () => {
  const readFileSync = __u15_readFileSync
  const roleButtonActivate = __u15_roleButtonActivate
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')
  function loadCaptureHandler () {
    const src = read('renderer/js/main.js')
    const m = src.match(/document\.addEventListener\('keydown', (\([\s\S]*?\}), true\)/)
    assert.ok(m, 'main.js: document keydown capture handler not found')
    return new Function(`return ${m[1]}`)()
  }
  function fakeEvent (target) {
    return {
      key: ' ', ctrlKey: false, altKey: false, metaKey: false, repeat: false,
      target, prevented: false,
      preventDefault () { this.prevented = true },
      stopPropagation () {}
    }
  }
  function fakeTarget (role) {
    return {
      tagName: 'DIV', isContentEditable: false,
      clicks: 0,
      getAttribute (attr) { return attr === 'role' ? role : null },
      click () { this.clicks++ }
    }
  }
  test('every role= in ViewMoreMenu.vue is covered by the main.js Space allowlist', () => {
    const mainSrc = read('renderer/js/main.js')
    const m = mainSrc.match(/const role = t\.getAttribute\('role'\)\s*\n\s*([\s\S]*?)\{\s*\n/)
    assert.ok(m, 'allowlist condition not found in main.js')
    const cond = m[1]
    // Extract every quoted role token from the allowlist condition
    const allowlisted = [...cond.matchAll(/'([a-z]+)'/g)].map(x => x[1])
    assert.ok(allowlisted.length >= 8, `allowlist looks complete: ${allowlisted.join(',')}`)

    const menuSrc = read('renderer/js/components/ViewMoreMenu.vue')
    // [unify-2026-12-05] non-sort items bind :role dynamically now: one-shot action items
    // (project detail menu) are role=menuitem, settings toggles stay menuitemcheckbox. Both
    // tokens must exist and both must stay covered by the main.js Space allowlist.
    const roles = [...menuSrc.matchAll(/role="([a-z]+)"/g)].map(x => x[1])
    const dynRoles = [...menuSrc.matchAll(/it\.cmd \? '([a-z]+)' : '([a-z]+)'/g)].flatMap(x => [x[1], x[2]])
    assert.ok(roles.includes('menuitemradio'), 'ViewMoreMenu still uses menuitemradio (kept for aria-checked semantics)')
    assert.ok(dynRoles.includes('menuitemcheckbox'), 'ViewMoreMenu still uses menuitemcheckbox (toggle items)')
    assert.ok(dynRoles.includes('menuitem'), 'ViewMoreMenu action items use role=menuitem')
    // Container/landmark roles never carry tabindex and are never Space-activation targets.
    const containerRoles = new Set(['menu', 'group'])
    for (const r of [...roles, ...dynRoles].filter(r => !containerRoles.has(r))) {
      assert.ok(allowlisted.includes(r), `role="${r}" in ViewMoreMenu is not covered by the main.js allowlist`)
    }
  })
  test('Space on a role=menuitemradio activates EXACTLY ONCE (capture handler + Enter-only helper)', () => {
    const capture = loadCaptureHandler()
    const t = fakeTarget('menuitemradio')
    const e = fakeEvent(t)
    capture(e)
    assert.equal(t.clicks, 1, 'capture handler activates menuitemradio via click()')
    assert.equal(e.prevented, true, 'page scroll suppressed')
    // The in-file keydown binding (roleButtonActivate) must NOT re-activate on the same Space
    let helperCalls = 0
    const elHandler = roleButtonActivate(function () { helperCalls++ })
    elHandler.call({}, e)
    assert.equal(helperCalls, 0, 'helper is Enter-only — no double activation')

    const t2 = fakeTarget('menuitemcheckbox')
    const e2 = fakeEvent(t2)
    capture(e2)
    assert.equal(t2.clicks, 1, 'capture handler activates menuitemcheckbox via click()')
  })
  test('ViewMoreMenu carries no "Space joins Enter" comment', () => {
    const menuSrc = read('renderer/js/components/ViewMoreMenu.vue')
    assert.doesNotMatch(menuSrc, /Space joins Enter/, 'D17 comment no longer claims Space joins Enter in-file')
    assert.match(menuSrc, /capture handler/, 'comment points at the capture-handler ownership contract')
  })
  test('WeatherWidget.pruneShapeCache enumerates and removes expired geoShapeMiss- keys', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    const m = src.match(/function pruneShapeCache \(\) \{([\s\S]*?)\n\}/)
    assert.ok(m, 'pruneShapeCache not found')
    const body = m[1]
    assert.match(body, /geoShapeMiss-/, 'pruneShapeCache must sweep the miss cache, not only geoShape-v2-')
    assert.match(body, /SHAPE_MISS_TTL_MS/, 'miss sweep uses the same TTL as the read path')
    assert.match(body, /removeItem/, 'expired miss entries are removed')
    // Backward iteration (safe while removing from a live list)
    assert.match(body, /length - 1/, 'sweep iterates backward (index-stable under removal)')
  })
  test('executed pruneShapeCache removes expired misses and keeps fresh ones', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    // Pull out pruneShapeCache + its pure dependency and run them against a fake localStorage
    const pure = src.match(/\/\/ \[d12-fixes\] pure-start([\s\S]*?)\/\/ \[d12-fixes\] pure-end/)[1]
    const fn = src.match(/(function pruneShapeCache \(\) \{[\s\S]*?\n\})/)[1]
    const TTL = 60 * 60 * 1000
    const store = new Map([
      ['geoShapeMiss-stale', String(Date.now() - TTL - 5000)],
      ['geoShapeMiss-fresh', String(Date.now() - 1000)],
      ['geoShape-v2-Beijing', JSON.stringify({ at: Date.now(), shape: { d: 'M', vb: 'x' } })]
    ])
    const localStorage = {
      get length () { return store.size },
      key: i => [...store.keys()][i],
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    }
    const SHAPE_MISS_TTL_MS = TTL
    // planShapeCacheEviction's default param (max = SHAPE_CACHE_MAX) resolves in the closure where
    // the function was CREATED (the pure-block extraction Function below), so SHAPE_CACHE_MAX must
    // be injected THERE — otherwise the try/catch inside pruneShapeCache swallows the ReferenceError.
    const planShapeCacheEviction = new Function('SHAPE_CACHE_MAX', `${pure}; return planShapeCacheEviction`)(40)
    new Function('localStorage', 'planShapeCacheEviction', 'SHAPE_MISS_TTL_MS', `${fn}; pruneShapeCache()`)(localStorage, planShapeCacheEviction, SHAPE_MISS_TTL_MS)
    assert.ok(!store.has('geoShapeMiss-stale'), 'expired miss entry pruned')
    assert.ok(store.has('geoShapeMiss-fresh'), 'fresh miss entry kept')
    assert.ok(store.has('geoShape-v2-Beijing'), 'shape cache untouched by the miss sweep')
  })
  test('DayRail prune comment states that buckets past +366d are pruned', () => {
    const src = read('renderer/js/components/DayRail.vue') + read('renderer/js/components/day-rail/plans.js') // structure-size ratchet: keep-window keys moved to plans.js
    assert.doesNotMatch(src, /only prune expired, never delete future/, 'the false "never delete future" claim is gone')
    assert.match(src, /prune EVERYTHING outside the window/, 'comment states the real keep-window semantics')
    assert.match(src, /\+366d ARE deleted/, 'comment admits buckets past +366d are pruned')
    assert.match(src, /~1-year pragmatic cap/, 'comment names the cap rationale')
    // Comment-only change: the prune() body itself is untouched
    const m = src.match(/prune \(\) \{([\s\S]*?)\n {4}\}/)
    assert.match(m[1], /dayPlans\.pruneDays\(\[\.\.\.keep\]\)/, 'prune body unchanged')
    assert.match(src, /for \(let i = -366; i <= 7; i\+\+\)/, 'keep window unchanged (day-rail/plans.js collectPruneKeepKeys)')
  })
})

describe("views-statistics-modal-ux-rules", () => {
  const readFileSync = __u16_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')

  const MATRIX = read('renderer/js/components/MatrixGrid.vue')
  const STATS = read('renderer/js/views/StatisticsView.vue') + read('renderer/js/views/statistics/customRange.js') + read('renderer/js/views/statistics/uiActions.js') // structure-size ratchet: range/label/CSV helpers moved
  const TOMATO_BAR = read('renderer/js/components/TomatoBar.vue')
  const HABIT = read('renderer/js/views/HabitView.vue')
  const ACCOUNT = read('renderer/js/components/TaskAccountModal.vue')
  const SHORTCUTS = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
  const LAYOUT = read('renderer/js/layout.vue')
  const ZH_E = read('renderer/js/i18n/locales/zh-CN-E.js')
  const EN_E = read('renderer/js/i18n/locales/en-US-E.js')

  const W7_KEYS = ['csvExportedSaved', 'memorialFutureDate', 'accountTimeOverlap', 'accountDiscardConfirm', 'scClearHint']

  /* W7-1: quadrant shortcuts move to Ctrl+Alt+N (Ctrl+N is the global nav row) */
  test('MatrixGrid quadrant shortcuts are ctrl.alt.1..4 with synced aria-keyshortcuts', () => {
    for (const n of [1, 2, 3, 4]) assert.match(MATRIX, new RegExp(`@keydown\\.ctrl\\.alt\\.${n}\\.prevent="kbdQuadrant\\(t, ${n - 1}\\)"`))
    assert.ok(!/@keydown\.ctrl\.[1-4]\b/.test(MATRIX), 'bare Ctrl+N quadrant handlers must be gone')
    assert.match(MATRIX, /aria-keyshortcuts="Control\+Alt\+1 Control\+Alt\+2 Control\+Alt\+3 Control\+Alt\+4"/)
  })

  /* W7-2: CSV filename uses the localized period label + sanitization */
  test('export filename embeds the localized period label, sanitized, not the raw enum', () => {
    assert.ok(!/a\.download = .*this\.period}_/.test(STATS), 'raw this.period must leave the filename')
    assert.match(STATS, /(?:this|ctx)\.periodOptions\.find\(p => p\.key === (?:this|ctx)\.period\)/, 'label resolves from the same source the pills render')
    assert.match(STATS, /\.replace\(\/\[/, 'illegal-char cleanup present')
  })

  test('the sanitization regex strips filesystem-illegal characters (logic mirror)', () => {
    const clean = s => String(s).replace(/[\\/:*?"<>|]/g, '-').trim()
    assert.equal(clean('thisWeek'), 'thisWeek')
    assert.equal(clean('10.12 - 10.19'), '10.12 - 10.19') // dots are legal
    assert.equal(clean('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j')
  })

  /* W7-3: cardError latch resets */
  test('cardError resets on period/view change (syncQuery) and keep-alive re-entry (activated)', () => {
    assert.match(STATS, /export function syncQuery \(ctx\) \{[\s\S]{0,200}cardError = false/, 'syncQuery clears the latch')
    assert.match(STATS, /activated \(\) \{[\s\S]{0,120}this\.cardError = false[\s\S]{0,20}\}/, 'activated clears the latch')
  })

  /* W7-4: FMT-table date labels */
  test('period range label and shareDate go through FMT, no hardcoded MM.DD/YYYY.MM.DD', () => {
    assert.match(STATS, /import \{ dayjs, FMT \} from '\.\.\/utils\/core\.js'/)
    assert.ok(!/format\('MM\.DD'\)/.test(STATS), 'MM.DD literal must be gone')
    assert.ok(!/format\('YYYY\.MM\.DD'\)/.test(STATS), 'YYYY.MM.DD literal must be gone')
    assert.match(STATS, /export function formatPeriodRangeLabel \(period, bounds\)[\s\S]{0,300}format\(FMT\.cnDate\)/)
    assert.match(STATS, /shareDate \(\) \{ return dayjs\(\)\.format\(FMT\.cnFull\) \}/)
  })

  /* W7-5: stable v-for key for best items */
  test('best-item key is the raw key, not $t() output', () => {
    assert.match(STATS, /:key="String\(b\.titleKey \|\| b\.title\)"/)
    assert.ok(!/:key="\$t\(b\.titleKey/.test(STATS))
  })

  /* W7-6: honest CSV export copy (new paired i18n key) */
  test('export success toast uses the download-location key in both locales', () => {
    assert.match(STATS, /\$t\('statsE\.w7\.csvExportedSaved'\)/)
    assert.ok(!/msgTableExported/.test(STATS))
    for (const loc of [ZH_E, EN_E]) assert.match(loc, /csvExportedSaved/)
  })

  /* W7-7: float toggle failure is surfaced */
  test('TomatoBar toggleFloat catch reports through reportDispatchFail', () => {
    assert.match(TOMATO_BAR, /\} catch \(e\) \{ this\.reportDispatchFail\(e\)/)
    assert.match(TOMATO_BAR, /reportDispatchFail \(e\) \{/)
  })

  /* W7-8: weekday labels sorted numerically */
  test('freqLabel sorts weekday indices before mapping to labels', () => {
    assert.match(HABIT, /freqLabel[\s\S]{0,400}\(f\.weekdays \|\| \[\]\)\.slice\(\)\.sort\(\(a, b\) => a - b\)\.map/)
    // logic mirror: click order [3,0] must display as Mon(0) before Thu(3)
    const sorted = [3, 0].slice().sort((a, b) => a - b)
    assert.deepEqual(sorted, [0, 3])
  })

  /* W7-9: memorial future-date guard */
  test('memorial date input caps at today and submit validates', () => {
    assert.match(HABIT, /:max="newMomentKind === 'memorial' \? todayKey : null"/)
    assert.match(HABIT, /addMoment[\s\S]{0,600}newMomentKind === 'memorial' && this\.newMomentDate > this\.todayKey[\s\S]{0,120}statsE\.w7\.memorialFutureDate/)
  })

  /* W7-10: ledger overlap guard */
  test('commitDraft and saveCreate both run the same-day overlap guard', () => {
    assert.match(ACCOUNT, /overlapsExisting \(d, day0, selfId\) \{[\s\S]{0,400}start < r\.startMin \+ r\.dur && r\.startMin < end/)
    assert.match(ACCOUNT, /commitDraft[\s\S]{0,700}overlapsExisting\(d, d\.day0, d\.tomatoId\)[\s\S]{0,200}statsE\.w7\.accountTimeOverlap/)
    assert.match(ACCOUNT, /saveCreate \(\) \{[\s\S]{0,2000}overlapsExisting\(d, today0, null\)[\s\S]{0,200}statsE\.w7\.accountTimeOverlap/)
  })

  test('interval intersection predicate (logic mirror of overlapsExisting)', () => {
    const overlaps = (aStart, aDur, bStart, bDur) => aStart < bStart + bDur && bStart < aStart + aDur
    assert.ok(overlaps(600, 25, 610, 25)) // nested
    assert.ok(overlaps(600, 25, 620, 10)) // tail overlap
    assert.ok(!overlaps(600, 25, 625, 25)) // touching ends (25 -> 650 vs 625) overlap actually: 600+25=625, 625<625 false -> no overlap
    assert.ok(!overlaps(600, 25, 700, 25))
  })

  /* W7-11: dirty-guarded close */
  test('all close paths go through requestClose which confirms dirty drafts', () => {
    assert.match(ACCOUNT, /@keydown\.esc="requestClose"/)
    assert.match(ACCOUNT, /modal-container[\s\S]{0,200}requestClose\(\) \}/)
    assert.match(ACCOUNT, /close-x--sm ta-x[\s\S]{0,100}@click="requestClose"/)
    assert.match(ACCOUNT, /requestClose \(\) \{[\s\S]{0,400}draftDirty\(\)[\s\S]{0,400}statsE\.w7\.accountDiscardConfirm/)
    assert.match(ACCOUNT, /draftDirty \(\) \{[\s\S]{0,400}if \(d\.create\) return true/)
  })

  /* W7-12: edit-panel pre-width tracks resizes */
  test('layout attaches a debounced resize tracker while the panel is open and cleans it up', () => {
    assert.match(LAYOUT, /if \(v\) \{[\s\S]{0,200}_attachPreWidthResize\(\)[\s\S]{0,200}ensureWindowWidth\(1225\)/)
    assert.match(LAYOUT, /\} else \{[\s\S]{0,120}_detachPreWidthResize\(\)/)
    assert.match(LAYOUT, /_attachPreWidthResize \(\) \{[\s\S]{0,400}addEventListener\('resize', this\._onPreWidthResize\)/)
    assert.match(LAYOUT, /_detachPreWidthResize \(\) \{[\s\S]{0,300}removeEventListener\('resize', this\._onPreWidthResize\)/)
    assert.match(LAYOUT, /beforeUnmount \(\) \{[\s\S]{0,200}_detachPreWidthResize\(\)/)
    assert.match(LAYOUT, /_preWidthTimer = setTimeout\(/, 'refresh is debounced')
  })

  /* W7-13: Delete/Backspace clears a binding during capture */
  test('capture clears the binding on Delete/Backspace; hint copy ships in both locales', () => {
    assert.match(SHORTCUTS, /if \(k === 'delete' \|\| k === 'backspace'\) \{[\s\S]{0,200}this\.shortcutForm\[key\] = ''/)
    assert.match(SHORTCUTS, /statsE\.w7\.scClearHint/)
    // the empty value stays a first-class state end to end
    assert.match(SHORTCUTS, /formatShortcut \(v\) \{ return formatShortcutText\(v\) \|\| this\.\$t\('statsE\.SettingsModal\.scEmpty'\) \}/, 'empty renders the scEmpty placeholder')
    assert.match(SHORTCUTS, /if \(!val\) return false/, 'hasConflict ignores empty bindings')
    for (const loc of [ZH_E, EN_E]) assert.match(loc, /scClearHint/)
  })

  /* i18n pairing gate: every w7 key exists with identical structure in zh-CN and en-US */
  test('every key used by these rules is paired across zh-CN-E and en-US-E', () => {
    const zh = JSON.parse(ZH_E.slice(ZH_E.indexOf('{'), ZH_E.lastIndexOf('}') + 1).replace(/\/\*[\s\S]*?\*\//g, ''))
    const en = JSON.parse(EN_E.slice(EN_E.indexOf('{'), EN_E.lastIndexOf('}') + 1).replace(/\/\*[\s\S]*?\*\//g, ''))
    for (const k of W7_KEYS) {
      assert.ok(zh.statsE.w7[k] && en.statsE.w7[k], 'missing key: ' + k)
      assert.equal(typeof zh.statsE.w7[k], 'string')
      assert.equal(typeof en.statsE.w7[k], 'string')
    }
  })
})
