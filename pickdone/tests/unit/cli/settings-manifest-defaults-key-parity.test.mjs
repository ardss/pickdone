/**
 * Static parity gate between the CLI settings manifest (shared/settings-manifest.mjs,
 * SETTINGS_MANIFEST) and the renderer DEFAULT_SETTINGS (settings-schema.js + store): a key added
 * on one side only would make `settings set` report UNKNOWN, or leave a CLI-only key without a
 * default. The two shapes differ (manifest buckets by type, defaults are a flat object), so only
 * the KEY-NAME sets are compared, in both directions. Source scan via tests/lib/source-anchors.mjs.
 * Run: node --test tests/unit/cli/settings-manifest-defaults-key-parity.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT, readAnchorSet } from '../../lib/source-anchors.mjs'

const read = p => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

function manifestKeys () {
  // dw wave 3 (F-B9): SETTINGS_MANIFEST moved verbatim to shared/settings-manifest.mjs
  // (cli/lib.js re-imports it) — the anchor follows the module.
  const src = read('shared/settings-manifest.mjs')
  const m = src.match(/export const SETTINGS_MANIFEST = \{[\s\S]*?\n\}/)
  assert.ok(m, 'SETTINGS_MANIFEST 必须存在于 shared/settings-manifest.mjs')
  const keys = new Set()
  for (const arr of m[0].matchAll(/\b(?:boolean|number|string): \[([^\]]*)\]/g)) {
    for (const k of arr[1].matchAll(/'([^']+)'/g)) keys.add(k[1])
  }
  for (const line of m[0].matchAll(/^ {4}(\w+): \[/gm)) keys.add(line[1]) // enum 的 key
  return keys
}

function defaultKeys () {
  // settings-schema split (2026-10-24): DEFAULT_SETTINGS lives in settings-schema.js now —
  // scan store + schema concatenated so the parity check follows the content wherever it sits.
  const src = readAnchorSet('settingsStoreFamily')
  const m = src.match(/export const DEFAULT_SETTINGS = \{[\s\S]*?\n\}/)
  assert.ok(m, 'DEFAULT_SETTINGS 必须存在于 renderer/js/store/settings.js(-schema.js)')
  const keys = new Set()
  for (const line of m[0].split('\n')) {
    const k = line.match(/^ {2}(\w+):/)
    if (k) keys.add(k[1])
  }
  return keys
}

test('CLI settings manifest keys 全部存在于渲染端 DEFAULT_SETTINGS', () => {
  const manifest = manifestKeys()
  const defaults = defaultKeys()
  const missing = [...manifest].filter(k => !defaults.has(k))
  assert.deepEqual(missing, [], '清单里有而 DEFAULT_SETTINGS 没有(漂移)的键')
})

test('DEFAULT_SETTINGS 的可写设置键(非派生/非受保护)都进了 CLI 清单', () => {
  const manifest = manifestKeys()
  const defaults = defaultKeys()
  // 豁免:foldedTodoList=分组折叠态(存储结构);securityLockPassword=受保护键(SETTINGS_DENIED);
  // _lsAt=内部时间戳。三者刻意不可经 CLI 设置
  // 豁免追加(2026-09-20 sync-coverage-2,Y 组):以下为渲染端同步载体字段——由 renderer 经
  // settings_rows 桥字段级同步/热应用,不属于 CLI `settings set` 语义,刻意不进清单:
  // shortcutKeySettings(经 config.json+applyShortcuts)/
  // repeatDefaultSettings(repeatSettings store 载体)/onboardingToursSeen(merge-max 账本);
  // showTagPanel 为纯 UI 折叠态。
  // 豁免追加(2026-09-22 maint-d7):tomatoTimeDefault/restTimeDefault 是渲染端 load() 迁移用的
  // LEGACY 键(真实键 tomatoTime/restTime 已进 CLI 清单)——旧键名刻意不再暴露给 `settings set`。
  // (appLocale/sidebarCollapsed/catFold 原在此豁免,2026-09-22 起进入清单,移出豁免表。)
  const EXEMPT = new Set(['foldedTodoList', 'securityLockPassword', '_lsAt', 'shortcutKeySettings', 'repeatDefaultSettings', 'onboardingToursSeen', 'showTagPanel', 'tomatoTimeDefault', 'restTimeDefault'])
  // pd20 (2026-11-05 → 2026-12-03 graduation): workEpisode LEFT this exemption — the key collapsed
  // from the {enabled:boolean} object to a plain boolean and lives in the manifest's boolean family
  // (developer-section switch; CLI `settings set workEpisode true|false` must keep working).
  const missing = [...defaults].filter(k => !manifest.has(k) && !EXEMPT.has(k))
  assert.deepEqual(missing, [], 'DEFAULT_SETTINGS 里有而 CLI 清单漏登记的键(用户将无法 settings set)')
})
