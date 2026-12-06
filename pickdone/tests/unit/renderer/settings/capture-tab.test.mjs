/**
 * [S4 capture-endpoint RED→GREEN] SettingsCaptureTab.vue — settings-tab behaviors + the
 * SettingsModal registration anchors.
 *
 * The .vue is exercised BEHAVIORALLY: the plain-JS <script> block is extracted, the single
 * commandBus import is replaced by a recording stub, and the options object (data/mounted/
 * methods) is driven directly against a stubbed window.todoAPI — the same stub seam the
 * winbind store tests use. Template wiring is locked with source anchors (repo convention:
 * w16-deck / maint-* tests).
 *
 * Behavior under test (red-line 4):
 *   - the toggle DEFAULTS OFF (absent meta rows = off; nothing exposed until the user opts in);
 *   - enabling commits the enable meta row AND mints + persists a 48-hex access key;
 *   - refresh() NEVER mints or writes a key as a read side effect (2026-12-04 UX fix: the old
 *     mint-on-open silently wrote a key every time the tab rendered with none stored);
 *   - the key text + Copy + Regenerate controls only render while enabled (v-if anchor);
 *   - Regenerate persists a NEW key (different from the old one) through the SAME bus door;
 *   - Copy writes the key text to the clipboard;
 *   - SettingsSyncTab hosts the rows inside its "Browser & editor extensions" section, owns
 *     the service toggle (extDoorEnabled -> toggleCapture via the ref) and collapses the
 *     manual rows into a "manual setup (fallback)" details block.
 *
 * Run: node --test tests/unit/renderer/settings/capture-tab.test.mjs
 */
import '../../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const TAB_SRC = read('renderer/js/components/settings/SettingsCaptureTab.vue')
const MODAL_SRC = read('renderer/js/components/SettingsModal.vue')

/** Extract the component's options object, stubbing its single import. */
function loadComponent () {
  const m = TAB_SRC.match(/<script lang="ts">([\s\S]*?)<\/script>/)
  assert.ok(m, 'a <script lang="ts"> block exists (sfc-gate shape; plain-JS content so this loader can eval it)')
  let code = m[1]
  assert.ok(code.includes("from '../../utils/commandBus.js'"), 'the single import is the commandBus facade')
  code = code.replace(/^import [^\n]+\n/m, '')
  code = code.replace(/export default/, 'return')
  return new Function('commit', code)
}

/** Build a live instance: data + methods bound to it, against a stubbed todoAPI/clipboard. */
async function mount ({ metaRows = [], stubCommit } = {}) {
  const commits = []
  const commit = stubCommit || ((entity, verb, payload) => { commits.push([entity, verb, payload]); return Promise.resolve(true) })
  const opts = loadComponent()(commit)
  const inst = Object.assign({}, opts.data())
  for (const [name, fn] of Object.entries(opts.methods)) inst[name] = fn.bind(inst)
  globalThis.window.todoAPI = {
    getMetaMany: async () => metaRows.map(([key, value]) => ({ key, value }))
  }
  const clipWrites = []
  const clip = { writeText: async t => { clipWrites.push(t) } }
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: clip }, configurable: true })
  await opts.mounted.call(inst)
  return { inst, commits, opts, clipWrites }
}

/* ---------- 1. default OFF ---------- */

test('the toggle defaults OFF: absent meta rows leave the endpoint disabled and no writes happen', async () => {
  const { inst, commits } = await mount({})
  assert.equal(inst.loaded, true)
  assert.equal(inst.captureEnabled, false, 'default off')
  assert.equal(inst.captureKey, '')
  assert.equal(commits.length, 0, 'a closed tab writes nothing')
  // template anchor: the key/copy/regen controls are inside v-if="captureEnabled" (not exposed while off)
  assert.ok(TAB_SRC.includes('v-if="captureEnabled"'), 'key controls are gated on the enabled flag')
  // the enable switch lives in the PARENT (SettingsSyncTab primary row) since 2026-12-04
  const SYNC_SRC = read('renderer/js/components/settings/SettingsSyncTab.vue')
  assert.ok(/:model-value="extDoorEnabled"/.test(SYNC_SRC), 'the parent switch binds the live door status')
  assert.match(SYNC_SRC, /@change="toggleExtDoor"/, 'the parent toggle routes into toggleCapture via the ref')
})

/* ---------- 2. enabling persists state + mints a key ---------- */

test('enabling commits the enable row and mints + persists a 48-hex key via meta.put', async () => {
  const { inst, commits } = await mount({})
  await inst.toggleCapture(true)
  const put = commits.filter(([e, v]) => e === 'meta' && v === 'put')
  assert.equal(put.length, 2, 'enable row + secret row, both through meta.put')
  const [key0, val0] = put[0][2]
  const [key1, val1] = put[1][2]
  assert.deepEqual([key0, val0], ['_captureEndpointEnabled', '1'])
  assert.equal(key1, '_captureEndpointSecret')
  assert.match(val1, /^[0-9a-f]{48}$/)
  assert.equal(inst.captureKey, val1)
  // both meta KEYS are '_'-prefixed machine-local rows (never sync to a peer)
  assert.ok(key0.startsWith('_') && key1.startsWith('_'))
})

test('turning the toggle back OFF commits the enable row with 0', async () => {
  const { inst, commits } = await mount({})
  await inst.toggleCapture(false)
  assert.deepEqual(commits[0], ['meta', 'put', ['_captureEndpointEnabled', '0']])
  assert.equal(commits.length, 1, 'disabling writes no secret')
})

test('refresh NEVER mints or writes a key as a read side effect (UX fix: no silent mint on open)', async () => {
  const { inst, commits } = await mount({ metaRows: [['_captureEndpointEnabled', '1']] })
  assert.equal(inst.captureEnabled, true)
  assert.equal(inst.captureKey, '', 'no key stored means NO key is shown — and none is written behind the user\'s back')
  assert.equal(commits.length, 0, 'a mere refresh writes nothing; minting happens only on enable/regen')
})

/* ---------- 3. refresh shows the stored state ---------- */

test('refresh reflects the stored enabled state and key text', async () => {
  const storedKey = 'a'.repeat(48)
  const { inst, commits } = await mount({
    metaRows: [['_captureEndpointEnabled', '1'], ['_captureEndpointSecret', storedKey]]
  })
  assert.equal(inst.captureEnabled, true)
  assert.equal(inst.captureKey, storedKey)
  assert.equal(commits.length, 0, 'no rewrite when state is complete')
  assert.ok(TAB_SRC.includes('{{ captureKey'), 'the key text is rendered in the template')
})

/* ---------- 4. regenerate + copy ---------- */

test('regenerate persists a NEW key different from the old one, through the same bus door', async () => {
  const oldKey = 'b'.repeat(48)
  const { inst, commits } = await mount({
    metaRows: [['_captureEndpointEnabled', '1'], ['_captureEndpointSecret', oldKey]]
  })
  await inst.regenKey()
  assert.notEqual(inst.captureKey, oldKey)
  assert.match(inst.captureKey, /^[0-9a-f]{48}$/)
  const put = commits.find(([e, v]) => e === 'meta' && v === 'put')
  assert.deepEqual(put[2], ['_captureEndpointSecret', inst.captureKey])
  assert.ok(TAB_SRC.includes('capture-regen-btn'), 'the regenerate button exists in the template')
})

test('copy writes the exact key text to the clipboard', async () => {
  const storedKey = 'c'.repeat(48)
  const { inst, clipWrites } = await mount({
    metaRows: [['_captureEndpointEnabled', '1'], ['_captureEndpointSecret', storedKey]]
  })
  await inst.copyKey()
  assert.deepEqual(clipWrites, [storedKey])
  assert.ok(TAB_SRC.includes('capture-copy-btn'), 'the copy button exists in the template')
})

/* ---------- 5. SettingsSyncTab registration anchors (2026-12-04: the Capture tab merged into
     the Connections tab as the "Browser & editor extensions" section, below the devices list.
     2026-12-04 UX polish: the manual rows collapse into a "manual setup (fallback)" details
     block so normal users see a clean card; the one-click flow + toggle live in the primary row. ---------- */

test('SettingsSyncTab hosts the extensions section (import + registration + heading + one-click connect stub)', () => {
  const SYNC_SRC = read('renderer/js/components/settings/SettingsSyncTab.vue')
  assert.ok(SYNC_SRC.includes("import SettingsCaptureTab from './SettingsCaptureTab.vue'"), 'import line in the sync tab')
  assert.match(SYNC_SRC, /components: \{[^}]*SettingsCaptureTab/, 'components registration in the sync tab')
  assert.ok(SYNC_SRC.includes('sync.extensionsSection'), 'the extensions section heading renders inside the sync tab')
  assert.ok(/ref="extensionsSection"/.test(SYNC_SRC), 'the section is ref-able (the wizard link scrolls to it)')
  const methodsSrc = SYNC_SRC + read('renderer/js/components/settings/syncCrossPlatformMethods.js')
  assert.match(methodsSrc, /connectBrowserExtension \(\)/, 'the connectBrowserExtension stub is wired to the section button')
  assert.ok(SYNC_SRC.includes('sync.connectExtensionBtn'), 'the primary one-click connect button exists')
  // manual fallback rows live inside the collapsed details block
  assert.match(SYNC_SRC, /<details class="capture-manual-details">/, 'the manual rows are collapsed behind a details block')
  assert.ok(SYNC_SRC.includes('sync.captureManualTitle'), 'the details summary uses the localized manual-setup title')
  assert.match(SYNC_SRC, /<settings-capture-tab ref="captureTab"\/>/, 'the embedded capture rows are ref-able for toggle/refresh')
  // a bind failure renders a localized error strip (never raw English)
  assert.match(SYNC_SRC, /v-if="extBindError"/, 'the bind-error strip renders from the live status')
  assert.ok(SYNC_SRC.includes('sync.connectErrNotListening'), 'the strip copy is localized')
})

test('SettingsModal: the standalone capture tab is gone; legacy capture/cross keys remap to Connections', () => {
  assert.ok(!/\['capture',/.test(MODAL_SRC), "the tabs computed no longer carries a 'capture' entry")
  assert.ok(!MODAL_SRC.includes('<settings-capture-tab'), 'the modal no longer renders a standalone capture panel')
  assert.match(MODAL_SRC, /LEGACY_TAB_MAP = \{[^}]*cross: 'sync'[^}]*\}/, 'legacy cross key remaps to the Connections hub')
  assert.match(MODAL_SRC, /LEGACY_TAB_MAP = \{[^}]*capture: 'sync'[^}]*\}/, 'legacy capture key remaps to the Connections hub')
  assert.equal((MODAL_SRC.match(/LEGACY_TAB_MAP = \{/g) || []).length, 1, 'legacy tab keys declared once')
  assert.ok(MODAL_SRC.includes('tab: LEGACY_TAB_MAP[initialTab] || initialTab'),
    "a persisted 'capture' tab lands on the Connections (sync) hub")
})
