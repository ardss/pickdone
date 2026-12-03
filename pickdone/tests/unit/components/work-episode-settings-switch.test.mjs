/**
 * pd20 work-episode graduation (2026-12-03) — the continue-work switch ships in the settings
 * developer section. Pins:
 *  - SettingsModal.vue renders a labelled el-switch bound to the plain boolean `workEpisode`
 *    inside the developer-mode v-show block (label sWork + tip sWorkTip, i18n'd in BOTH locales).
 *  - The key LEFT the shared manifest's blobOnly family: it is a typed boolean now (CLI
 *    `settings set workEpisode true|false`), with the manifest default mirror in lockstep.
 *  - DEFAULT_SETTINGS.workEpisode stays false (no UX-approval evidence; the schema comment
 *    explicitly kept the feature "a developer-only preview until its drawer UX is approved").
 *  - Both consumers gate on `developerMode === true && workEpisode === true` (EditPanel section,
 *    ProjectView handoff) — the two-layer experimental gate the other modules use.
 *  - Legacy {enabled:boolean} blobs collapse: load()-shaped merge + sanitizeSettingsPatch.
 * Run: node --test tests/unit/components/work-episode-settings-switch.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (p) => readFileSync(ROOT + p, 'utf8')

test('SettingsModal: the work-episode switch ships inside the developer-mode block', () => {
  const tpl = read('renderer/js/components/SettingsModal.vue')
  const devBlock = tpl.indexOf('v-show="st.developerMode === true"')
  const row = tpl.indexOf('st.workEpisode === true')
  assert.ok(devBlock > -1, 'the developer-mode v-show block exists')
  assert.ok(row > -1, 'a switch bound to the plain boolean workEpisode exists')
  // Switch lives INSIDE the dev block (same two-layer gate family as sTodayX/sDeps), after sDeps.
  assert.ok(row > devBlock, 'the work-episode switch renders inside the developer block')
  assert.match(tpl, /<el-switch :model-value="st\.workEpisode === true" @change="v=>set\(\{workEpisode:v\}\)"\/>/,
    'the switch follows the neighbouring rows markup pattern and writes through settings/update')
  assert.ok(tpl.includes('statsE.SettingsModal.sWork'), 'labelled via i18n')
  assert.ok(tpl.includes('statsE.SettingsModal.sWorkTip'), 'carries an i18n tip')
  // Projects graduated OUT of the dev block (always-visible row above it) — the new row must not
  // collide with that contract: only ONE workEpisode switch in the whole modal.
  assert.equal(tpl.split('st.workEpisode === true').length - 1, 1, 'exactly one workEpisode switch row')
})

test('i18n: sWork label + tip exist in both locales', () => {
  const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
  const en = read('renderer/js/i18n/locales/en-US-E.js')
  assert.ok(zh.includes('"sWork"') && zh.includes('"sWorkTip"'), 'zh-CN-E carries sWork/sWorkTip')
  assert.ok(en.includes('"sWork"') && en.includes('"sWorkTip"'), 'en-US-E carries sWork/sWorkTip')
})

test('schema: default stays OFF (plain boolean)', async () => {
  const { DEFAULT_SETTINGS } = await import('../../../renderer/js/store/settings-schema.js')
  assert.equal(DEFAULT_SETTINGS.workEpisode, false,
    'workEpisode must be a plain boolean defaulting to false (no UX-approval evidence)')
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

test('consumers: EditPanel section and ProjectView handoff gate on developerMode && workEpisode === true', () => {
  const ep = read('renderer/js/components/EditPanel.vue')
  assert.match(ep, /v-if="\$store\.state\.settings\.developerMode === true && \$store\.state\.settings\.workEpisode === true"/,
    'EditPanel ep-work uses the two-layer gate')
  const project = read('renderer/js/views/ProjectView.vue')
  assert.ok(project.includes('settings.developerMode === true && settings.workEpisode === true'),
    'ProjectView project-handoff uses the two-layer gate')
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
