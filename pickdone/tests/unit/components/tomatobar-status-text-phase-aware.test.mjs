/**
 * Pins that the bottom-bar status label of TomatoBar is phase-aware.
 * - The no-attach branch of .tomato-timer__status binds the statusText computed, not a hardcoded
 *   state word, so it agrees with TomatoPanel / TomatoFloatPage / the native taskbar title.
 * - statusText returns focusingStatus while focusing, restingStatus while resting and readyStatus
 *   when idle.
 * The computed is loaded by evaluating the SFC <script> block (imports stripped, TS casts removed).
 * Run: node --test tests/unit/components/tomatobar-status-text-phase-aware.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SFC = path.join(ROOT, 'renderer/js/components/TomatoBar.vue')

const src = fs.readFileSync(SFC, 'utf8')

function loadComputed () {
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, 'TomatoBar.vue: <script> block not found')
  const code = m[1]
    .replace(/^\s*import[\s\S]*?from\s+'[^']+'\s*(\/\/[^\n]*)?$/mg, '') // imports may carry trailing comments
    .replace(/\bas\s+any\b/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const factory = new Function('roleButtonActivate', code) // roleButtonActivate runs at definition time (onRecordsKey)
  const component = factory(fn => fn)
  assert.ok(component.computed && typeof component.computed.statusText === 'function',
    'TomatoBar.vue: statusText computed missing')
  return component.computed.statusText
}

test('no-attach status branch binds the phase-aware statusText computed (not a hardcoded state word)', () => {
  const template = src.match(/<template>[\s\S]*<\/template>/)[0]
  // The status region's no-attach branch must not hardcode readyStatus anymore.
  const statusBlock = template.match(/<div class="tomato-timer__status"[\s\S]*?<\/div>\s*<\/div>/)
  assert.ok(statusBlock, 'TomatoBar.vue: status region not found in template')
  assert.ok(!/readyStatus/.test(statusBlock[0].replace(/statusText[\s\S]*?\}\}/, '')) || !/\$t\('statsE\.TomatoBar\.readyStatus'\)/.test(statusBlock[0]),
    'status region still hardcodes statsE.TomatoBar.readyStatus — free focus/rest shows 待开始 while running again')
  assert.ok(/\{\{\s*statusText\s*\}\}/.test(statusBlock[0]), 'status region must bind {{ statusText }}')
})

test('statusText returns 专注中 while focusing, 休息中 while resting, 待开始 when idle', () => {
  const statusText = loadComputed()
  const t = k => k // pass-through key probe
  assert.equal(statusText.call({ isRest: false, isWork: true, attachName: '', $t: t }), 'statsE.TomatoBar.focusingStatus')
  assert.equal(statusText.call({ isRest: true, isWork: false, attachName: '', $t: t }), 'statsE.TomatoBar.restingStatus')
  assert.equal(statusText.call({ isRest: false, isWork: false, attachName: '', $t: t }), 'statsH.TomatoBar.notStarted')
  // attached tasks keep the readyPrefix wording when idle
  assert.equal(statusText.call({ isRest: false, isWork: false, attachName: '写周报', $t: t }), 'statsE.TomatoBar.readyPrefix写周报')
})
