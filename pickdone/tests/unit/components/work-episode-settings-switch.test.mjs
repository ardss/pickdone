/**
 * pd20 work-episode graduation (2026-12-03) + promotion (2026-12-04) — the work-continuity switch
 * is a first-class feature. Pins:
 *  - SettingsModal.vue renders a labelled el-switch bound to the plain boolean `workEpisode`
 *    (label sWork + tip sWorkTip, i18n'd in BOTH locales). The settings-modal lane pins the row
 *    position separately: OUTSIDE the developer-mode block, under the Features section heading.
 *  - The key LEFT the shared manifest's blobOnly family: it is a typed boolean (CLI
 *    `settings set workEpisode true|false`), with the manifest default mirror in lockstep.
 *  - DEFAULT_SETTINGS.workEpisode is true (promoted; an explicit stored false keeps it off).
 *  - Both consumers gate on `workEpisode === true` alone (EditPanel section, ProjectView
 *    handoff) — no developerMode requirement since the promotion.
 *  - Legacy {enabled:boolean} blobs collapse: load()-shaped merge + sanitizeSettingsPatch.
 * Run: node --test tests/unit/components/work-episode-settings-switch.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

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

test('SettingsModal: the promoted switch lives in the visible Features section, outside developer mode (2026-12-04 regroup)', () => {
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

test('schema: default is ON (plain boolean, promoted 2026-12-04)', async () => {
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
