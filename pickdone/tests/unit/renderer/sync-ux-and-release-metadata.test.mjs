/**
 * Renderer sync UX and release metadata contracts:
 *   - LAN-sync-applied reloads keep the local undo stack (preserveHistory)
 *   - external settings patches are sanitized (unknown / type junk dropped, numerics coerced)
 *     and routed through settings/updateExternal
 *   - conflict toasts: singleton + 30s rate limit
 *   - unpaired-by-remote peer state (pure helper, dedicated card copy in both locales)
 *   - confirm dialog focuses its cancel button (Escape reachable)
 *   - attachments-arrived events are filtered by the current todo's keys
 *   - remote tomato chip is cleared when sync is off
 *   - updater leaves the channel unset and allows prereleases
 *   - release.yml runs verify-packaged on both linux arch dirs; the .cmd shim checks are
 *     existence-guarded
 *   - CHANGELOG.md and CHANGELOG.zh.md carry a section for the pending release version, and
 *     package.json + package-lock.json match that version
 *
 * Run: node --test tests/unit/renderer/sync-ux-and-release-metadata.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')
const importSrc = p => import(pathToFileURL(path.join(ROOT, p)).href)

/* ---------------- sync-path reload preserves undo history ---------------- */

test('todo/init with preserveHistory does NOT commit historyClear (sync apply path)', async () => {
  const store = (await importSrc('renderer/js/store/todo.js')).default
  const commits = []
  const ctx = {
    state: {},
    commit: (m, p) => commits.push([m, p]),
    dispatch: () => Promise.resolve()
  }
  globalThis.window.todoAPI = {
    dbCall: async op => (op === 'getAll' ? [] : '5')
  }
  await store.actions.init.call(ctx, ctx, { preserveHistory: true })
  assert.ok(!commits.some(([m]) => m === 'historyClear'),
    'lan-sync-applied reload must keep the user undo stack (no historyClear)')
  assert.ok(commits.some(([m]) => m === 'setAllRows'), 'rows still reload')

  commits.length = 0
  await store.actions.init.call(ctx, ctx)
  assert.ok(commits.some(([m]) => m === 'historyClear'),
    'default reload (CLI/watcher external write) still clears history')
})

test('renderer main.js routes lan-sync-apply reason into the preserving reload', () => {
  const src = read('renderer/js/main.js')
  assert.match(src, /reason === 'lan-sync-apply'/, 'payload reason detected')
  assert.match(src, /preserveHistory/, 'reload entry takes a preserveHistory flag')
})

/* ---------------- external settings patch validation ---------------- */

test('sanitizeSettingsPatch drops unknown/type-mismatch junk and coerces numerics', async () => {
  const mod = await importSrc('renderer/js/store/settings.js')
  const { sanitizeSettingsPatch } = mod
  const out = sanitizeSettingsPatch({
    tomatoTimeDefault: '25',       // numeric string → coerced
    newTodoCategoryId: '3',        // numeric string id → coerced (CLI legacy shape)
    autoDownloadUpdates: 'not-a-bool', // type mismatch → dropped
    notARealSetting: { junk: true },   // unknown key → dropped
    backupDir: null                // tombstone → reset to declared default
  })
  assert.equal(out.tomatoTimeDefault, 25)
  assert.equal(out.newTodoCategoryId, 3)
  assert.ok(!('autoDownloadUpdates' in out))
  assert.ok(!('notARealSetting' in out))
  // an explicit null marker (deletion tombstone) resets a declared key to its DEFAULT value
  assert.equal(out.backupDir, '')
  assert.deepEqual(sanitizeSettingsPatch(null), {})
  assert.deepEqual(sanitizeSettingsPatch([1, 2]), {})
  // Every CLI-settable key survives sanitization when well-typed (manifest parity guard)
  const wellFormed = sanitizeSettingsPatch({ backupDir: 'D:/x', developerMode: true, dailyTomatoTarget: '8' })
  assert.equal(wellFormed.backupDir, 'D:/x')
  assert.equal(wellFormed.developerMode, true)
  assert.equal(wellFormed.dailyTomatoTarget, 8)
})

test('external-settings-changed is routed through settings/updateExternal', () => {
  const src = read('renderer/js/main.js')
  assert.match(src, /settings\/updateExternal/, 'hot-apply dispatches the sanitized variant')
  assert.ok(!/onExternalSettingsChanged[\s\S]{0,400}settings\/update'/.test(src),
    'raw settings/update must no longer be dispatched directly from the external channel')
})

/* ---------------- conflict toast singleton + rate limit ---------------- */

test('conflict toast path reuses one instance and rate-limits to 30s', () => {
  const src = read('renderer/js/utils/syncDegradedToast.js')
  assert.match(src, /conflictToast/, 'singleton toast handle exists')
  assert.match(src, /conflictToast\.close\(\)/, 'previous instance is closed, not stacked')
  assert.match(src, /30 \* 1000/, '30s minimum interval between shows')
})

/* ---------------- unpaired-by-remote peer card ---------------- */

test('peerUnpairedByRemote maps lastError markers to the dedicated state', () => {
  const src = read('renderer/js/components/settings/sync-tab-helpers.js')
  const m = src.match(/function peerUnpairedByRemote[\s\S]*?\n\}/)
  assert.ok(m, 'pure helper present')
  // eslint-disable-next-line no-new-func
  const fn = new Function(m[0] + '\nreturn peerUnpairedByRemote')()
  assert.equal(fn('unpaired by peer'), true)
  assert.equal(fn('peer-unauthorized'), true)
  assert.equal(fn('auth rejected: bad secret'), true)
  assert.equal(fn('round timed out waiting for peer ack'), false)
  assert.equal(fn(''), false)
  assert.equal(fn(null), false)
})

test('unpaired card renders dedicated copy and hides the Unpair button (both locales)', () => {
  const vue = read('renderer/js/components/settings/SettingsSyncTab.vue')
  // The card goes through the structured peerStatusInfo mapper; isUnpairedByRemote(p) is the
  // gating method and reads peerState instead of a lastError regex.
  assert.match(vue, /v-if="peerStatusInfo\(p\)\.labelKey === 'sync\.unpairedByRemote'"/, 'dedicated unpaired status line')
  assert.match(vue, /isUnpairedByRemote \(p\) \{ return this\.peerStatusInfo\(p\)\.labelKey === 'sync\.unpairedByRemote' \}/)
  assert.match(vue, /v-if="!isUnpairedByRemote\(p\)".*askUnpair/, 'unpair button hidden for zombie peer')
  for (const loc of ['renderer/js/i18n/zh-CN.js', 'renderer/js/i18n/en-US.js']) {
    const s = read(loc)
    assert.match(s, /unpairedByRemote/, `${loc} has the key`)
  }
  assert.match(read('renderer/js/i18n/zh-CN.js'), /已被对方解除配对/)
  assert.match(read('renderer/js/i18n/en-US.js'), /Unpaired by the other device/)
})

/* ---------------- confirm dialog Escape reachable ---------------- */

test('askConfirm focuses the cancel button so the overlay keydown can fire', () => {
  const vue = read('renderer/js/components/settings/SettingsSyncTab.vue')
  const m = vue.match(/askConfirm \(titleKey[\s\S]*?\n {4}\},/)
  assert.ok(m, 'askConfirm body')
  assert.match(m[0], /confirmCancelBtn/, 'focus lands on the safe default (cancel)')
  assert.match(vue, /restoreConfirmFocus/, 'focus is restored on close')
})

/* ---------------- attachments-arrived key filter ---------------- */

test('arrivals only bump arriveTick for keys of the current todo', () => {
  const src = read('renderer/js/components/edit-panel/EpAttachments.vue')
  const m = src.match(/function arrivalTouchesCurrent[\s\S]*?\n\}/)
  assert.ok(m, 'pure helper present')
  // eslint-disable-next-line no-new-func
  const fn = new Function(m[0] + '\nreturn arrivalTouchesCurrent')()
  const lists = [[{ key: 'a.png', url: 'file:///d/files/a.png' }], [{ key: 'doc.pdf', url: 'file:///d/files/doc.pdf' }]]
  assert.equal(fn(lists, 'a.png'), true, 'own key refreshes')
  assert.equal(fn(lists, 'other.png'), false, 'foreign key ignored (no flicker)')
  assert.equal(fn([[], []], 'a.png'), false, 'empty local list never refreshes')
  assert.equal(fn(lists, ''), true, 'key-less event keeps legacy behavior')
  assert.equal(fn([[{ url: 'file:///d/files/enc%2Fa.png' }]], 'enc%2Fa.png'), true, 'url basename matches encoded key')
})

/* ---------------- stale remote chip cleared on sync off ---------------- */

test('tomatoAnnounce clears remote announces when sync is disabled', () => {
  const store = read('renderer/js/store/tomatoAnnounce.js')
  assert.match(store, /clearRemote/, 'clearRemote mutation exists')
  assert.match(store, /syncEnabledNow/, 'reload checks live sync-enabled state')
  const tab = read('renderer/js/components/settings/SettingsSyncTab.vue')
  assert.match(tab, /tomatoAnnounce\/clearRemote/, 'toggle-off drops the chip immediately')
})

/* ---------------- updater channel shape ---------------- */

test('updater leaves channel unset (beta.yml fallback + prerelease matcher), allowPrerelease on', () => {
  const src = read('src/main/updater.js')
  // electron-updater's GitHubProvider matches a prerelease tag only when the channel is null or
  // alpha/beta; pinning 'latest' made every beta tag unmatchable ("No published versions on
  // GitHub"). With the channel unset a beta current version matches normally, and allowPrerelease
  // falls back from latest.yml to beta.yml. Both are required.
  assert.doesNotMatch(src, /autoUpdater\.channel\s*=/, 'channel must stay unset — pinning latest breaks the beta matcher')
  assert.match(src, /autoUpdater\.allowPrerelease = true/, 'prerelease match + latest.yml 404 fallback both require it')
})

/* ---------------- linux verify-packaged parity ---------------- */

test('release.yml linux job runs verify-packaged.cjs on both arch dirs', () => {
  const yml = read('../.github/workflows/release.yml')
  const linux = yml.slice(yml.indexOf('release-linux:'))
  assert.match(linux, /verify-packaged\.cjs --dir dist\/linux-unpacked/)
  assert.match(linux, /verify-packaged\.cjs --dir dist\/linux-arm64-unpacked/)
})

test('verify-packaged.cjs guards the .cmd shim checks on file existence (linux-safe)', () => {
  const src = read('scripts/verify-packaged.cjs')
  const m = src.match(/const cmdPath[\s\S]*?\n\}/)
  assert.ok(m && /fs\.existsSync\(cmdPath\)/.test(m[0]), 'cmd checks are existence-guarded')
})

/* ---------------- CHANGELOG latest version present in both locales + package match ---------------- */

// The pending-release version is whatever the newest "## [x.y.z]" section in CHANGELOG.md
// declares. Deriving it keeps this a real cross-file consistency check through version bumps.
const latestReleaseVersion = () => {
  const s = read('../CHANGELOG.md')
  const m = s.match(/## \[([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\]/) // first after "Unreleased"
  assert.ok(m, 'CHANGELOG.md must declare at least one versioned section')
  return m[1]
}

test('CHANGELOG.md and CHANGELOG.zh.md both have a non-empty section for the pending release version', () => {
  const version = latestReleaseVersion()
  for (const f of ['../CHANGELOG.md', '../CHANGELOG.zh.md']) {
    const s = read(f)
    const re = new RegExp(`## \\[${version.replace(/\./g, '\\.')}\\][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[)`)
    const m = s.match(re)
    assert.ok(m && m[1].trim().length >= 30, `${f} missing/thin ${version} section (release body step would exit 1)`)
  }
})

test('package.json + package-lock.json match the pending release version in CHANGELOG', () => {
  const version = latestReleaseVersion()
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.version, version)
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, version)
})
