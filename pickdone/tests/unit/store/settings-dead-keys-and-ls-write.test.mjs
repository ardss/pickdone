/**
 * Settings store behaviour pins:
 *   - dead settings keys (showCompleteNoDate, isDefaultSubTaskFolded, showTodoCheckboxOrder,
 *     isCalendarBackgroundUserSelected, showHolidayMarkers) are gone from the schema/manifest and
 *     load() sheds them from stored blobs;
 *   - writeLsBlob propagates safeSet's outcome (true on a successful write, false when storage
 *     blocks it) instead of always reporting success;
 *   - SettingsModal close() latches the discard confirm (re-entry stacks no second dialog).
 *
 * Run: node --test tests/unit/store/settings-dead-keys-and-ls-write.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/* settings.js touches localStorage at module load — stub before any dynamic import */
globalThis.localStorage = globalThis.localStorage || {
  getItem: () => null, setItem: () => {}, removeItem: () => {}
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const DEAD_KEYS = ['showCompleteNoDate', 'isDefaultSubTaskFolded', 'showTodoCheckboxOrder', 'isCalendarBackgroundUserSelected', 'showHolidayMarkers']

test('dead keys are gone from DEFAULT_SETTINGS and the shared CLI manifest', async () => {
  const schema = await import('../../../renderer/js/store/settings-schema.js')
  const { SETTINGS_MANIFEST } = await import('../../../shared/settings-manifest.mjs')
  for (const k of DEAD_KEYS) {
    assert.ok(!(k in schema.DEFAULT_SETTINGS), `${k} removed from DEFAULT_SETTINGS`)
    assert.ok(!SETTINGS_MANIFEST.boolean.includes(k), `${k} removed from the manifest boolean whitelist`)
    assert.ok(!(k in SETTINGS_MANIFEST.defaults), `${k} removed from the manifest defaults mirror`)
  }
})

test('load() sheds the dead keys from a legacy localStorage blob', async () => {
  const legacy = {
    appLocale: 'zh-CN',
    showCompleteNoDate: true,
    isDefaultSubTaskFolded: true,
    showTodoCheckboxOrder: false,
    isCalendarBackgroundUserSelected: true,
    showHolidayMarkers: false,
    tomatoTime: 30
  }
  globalThis.localStorage.setItem('settingsState', JSON.stringify(legacy))
  const mod = await import('../../../renderer/js/store/settings.js')
  const state = mod.default.state // vuex module: the store module's `state: load()` snapshot
  for (const k of DEAD_KEYS) {
    assert.ok(!(k in state), `${k} stripped from the live state loaded from a legacy blob`)
  }
  assert.equal(state.tomatoTime, 30, 'live keys survive the strip untouched')
})

test('writeLsBlob returns true on a successful write and false when storage blocks it', async () => {
  const mod = await import('../../../renderer/js/store/settings.js')
  const state = { ...mod.DEFAULT_SETTINGS, _lsAt: 1 }
  const LS = globalThis.localStorage; const realSetItem = LS.setItem.bind(LS)
  assert.equal(mod.writeLsBlob(state), true, 'successful write reports success')

  let failNext = false
  const warnings = []
  const origWarn = console.warn
  console.warn = (...a) => { warnings.push(a.join(' ')) }
  globalThis.localStorage.setItem = (k, v) => {
    if (failNext && k === 'settingsState') { throw new Error('quota exceeded') }
    return realSetItem(k, v)
  }
  try {
    failNext = true
    assert.equal(mod.writeLsBlob(state), false, 'storage-blocked write reports failure to the caller')
    assert.ok(warnings.some(w => w.includes('settingsState')), 'safeSet still console.warns the failure')
  } finally {
    LS.setItem = realSetItem
    console.warn = origWarn
  }
})

test('SettingsModal close() latches the discard confirm — re-entry stacks no second dialog', async () => {
  const sfc = read('renderer/js/components/SettingsModal.vue')
  // extract the real close() method body from the SFC and evaluate it as a function we can
  // invoke against a mock `this` (no Vue mount needed; the assertions are on $confirm calls)
  const start = sfc.indexOf('close () {')
  assert.ok(start > 0, 'close() found in SettingsModal.vue')
  let depth = 0, end = -1
  for (let i = sfc.indexOf('{', start); i < sfc.length; i++) {
    if (sfc[i] === '{') depth++
    else if (sfc[i] === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  const closeSrc = sfc.slice(start, end) // "close () { ... }"
  const methods = new Function('return { ' + closeSrc + ' }')()
  const close = methods.close

  const dialogs = []
  const makeThis = () => ({
    $refs: {
      shortcutsTab: {
        isDirty: () => true,
        discard () { this.discarded = true }
      }
    },
    $t: k => k,
    $confirm () { dialogs.push(this); return new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject }) },
    $store: { commit (k, v) { this.commits.push([k, v]) }, commits: [] }
  })

  // two entry paths while the dialog is open (Esc + mask click): only ONE $confirm may exist
  const vm = makeThis()
  close.call(vm)
  close.call(vm)
  close.call(vm)
  assert.equal(dialogs.length, 1, 're-entrant close() while the confirm is open must not stack dialogs')

  // user accepts: latch clears, discard runs, settings close commits
  dialogs[0]._resolve()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(vm.$refs.shortcutsTab.discarded, true, 'accepted confirm discards the shortcuts tab')
  assert.deepEqual(vm.$store.commits, [['ui/toggleSettings', false]], 'accepted confirm closes settings')

  // after the settle the door reopens: a new close() raises a fresh dialog, then rejection clears it
  const vm2 = makeThis()
  close.call(vm2)
  assert.equal(dialogs.length, 2, 'a fresh close() after the dialog settled raises a new confirm')
  vm2._reject()
  await new Promise(r => setTimeout(r, 0))
  const vm3 = makeThis()
  close.call(vm3)
  assert.equal(dialogs.length, 3, 'reject clears the latch: the next close() can confirm again')
  // clean exit path: no dirty tab closes straight through without any dialog
  const vm4 = makeThis()
  vm4.$refs.shortcutsTab.isDirty = () => false
  close.call(vm4)
  assert.equal(dialogs.length, 3, 'clean close raises no confirm')
  assert.deepEqual(vm4.$store.commits, [['ui/toggleSettings', false]], 'clean close commits the toggle directly')
})
