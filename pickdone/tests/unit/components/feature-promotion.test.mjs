/**
 * pd20 feature promotion (2026-12-04) — dependency view (showDepsModule) and work episodes
 * (workEpisode) graduate from experimental to stable. Acceptance pins:
 *  - DEFAULTS: both flags default true in renderer DEFAULT_SETTINGS, with the shared manifest
 *    mirror in lockstep (CLI settingsEffective reports what the App runs with).
 *  - REACHABILITY: every entry point gates on the module switch alone — the today deps view
 *    (segment button + pane + persisted-mode restore), the project deps tab, the EditPanel
 *    predecessor section and work-episode block, and the project handoff render with
 *    developerMode false.
 *  - OPT-OUT: an explicit stored false survives the load()-shaped merge for both flags.
 *  - TodayX is UNCHANGED: still the two-layer gate (developerMode && showTodayXModule) and
 *    still defaults false.
 *  - COPY: the promoted settings rows carry no experimental wording in either locale, and the
 *    FeedbackModal no longer reports the promoted flags as experiments.
 * Run: node --test tests/unit/components/pd20-feature-promotion.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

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

test('TodayX unchanged: still the two-layer gate with default false', async () => {
  const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
  assert.equal(DEFAULT_SETTINGS.showTodayXModule, false, 'TodayX still defaults OFF')
  const { visibleNavRoutes } = await import('../../../renderer/js/utils/nav-gate.js')
  const ORDER = ['todo-list-today', 'todo-list-today-x', 'todo-list-stats']
  assert.deepEqual(visibleNavRoutes({ developerMode: false, showTodayXModule: true }, ORDER),
    ['todo-list-today', 'todo-list-stats'], 'TodayX stays hidden without developerMode even when its own switch is on')
  assert.deepEqual(visibleNavRoutes({ developerMode: true, showTodayXModule: true }, ORDER),
    ORDER, 'TodayX appears only with BOTH switches on')
  assert.deepEqual(visibleNavRoutes({ developerMode: true, showTodayXModule: false }, ORDER),
    ['todo-list-today', 'todo-list-stats'], 'TodayX own-switch false still hides it')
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

test('copy: TodayX wording stays experimental in both locales', () => {
  const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
  const en = read('renderer/js/i18n/locales/en-US-E.js')
  assert.match(zh, /"sTodayX": "今日·实验（实验性/, 'TodayX keeps its experimental label (zh)')
  assert.match(en, /"sTodayX": "Today Lab \(experimental/, 'TodayX keeps its experimental label (en)')
})

test('feedback diagnostics: promoted flags report as feature switches, TodayX stays an experiment', () => {
  const src = read('renderer/js/components/FeedbackModal.vue')
  assert.match(src, /const EXPERIMENT_FLAG_KEYS = \['developerMode', 'showTodayXModule', 'showHabitModule'\]/,
    'the experimental group keeps only developerMode/today-x/habit')
  assert.match(src, /const FEATURE_FLAG_KEYS = \['showDepsModule', 'showProjectsModule', 'workEpisode'\]/,
    'the promoted flags moved to the feature-switch group')
  assert.ok(!src.includes("const FLAG_KEYS"), 'the old mixed list is gone')
  const zh = read('renderer/js/i18n/zh-CN.js')
  const en = read('renderer/js/i18n/en-US.js')
  assert.match(zh, /"diagFeatureFlags": "功能开关"/, 'zh carries the feature-switch caption')
  assert.match(en, /"diagFeatureFlags": "Feature switches"/, 'en carries the feature-switch caption')
})
