/**
 * Pins component and view contracts (node:test, source-level assertions, no Vue mount; same
 * paradigm as component-view-a11y-contracts.test.mjs).
 * - i18n: every en-US shard has a zh-CN twin with an identical flattened key set; the shared keys
 *   exist in both languages with matching placeholders.
 * - ProjectDocs: a pending debounced save is flushed (not dropped) on catId switch and unmount;
 *   title / body inputs carry aria-labels; deletion goes through the removeWithUndo contract.
 * - DepView: empty scope, milestone loading and filtered states are distinct; filter chips expose
 *   aria-pressed; blocked / ready uses the full live task table; dead posMap keys are pruned and wire
 *   bounds count live cards only; the context menu offers per-prerequisite remove with undo.
 * - WinControls focus-visible outline; DayRail entry card closes on Esc without saving.
 * - ProjectOverviewView: no role=button nested in role=link; cycleStatus toasts the new status and
 *   confirms before "cancelled"; filtered-empty state differs from no-projects and offers clear-filter.
 * - ProjectView tabs are a plain button group with aria-pressed.
 * Run: node --test tests/unit/components/projectdocs-depview-project-overview-contracts.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, 'renderer/js', p), 'utf8')

/* ---------------- i18n: bilingual parity + new fix keys ---------------- */

test('i18n: every en-US shard has a zh-CN twin with identical key sets', async () => {
  const dir = path.join(ROOT, 'renderer/js/i18n/locales')
  // 2026-09-12: shard F merged into D and deleted — no shard is skipped anymore
  const enFiles = readdirSync(dir).filter(f => f.startsWith('en-US-'))
  for (const f of enFiles) {
    const zf = f.replace('en-US', 'zh-CN')
    const e = (await import(pathToFileURL(path.join(dir, f)).href)).default
    const z = (await import(pathToFileURL(path.join(dir, zf)).href)).default
    const flat = o => {
      const out = []
      const walk = (obj, pre) => Object.entries(obj).forEach(([k, v]) => {
        if (v && typeof v === 'object') walk(v, `${pre}${k}.`)
        else out.push(`${pre}${k}`)
      })
      walk(o, '')
      return out.sort()
    }
    assert.deepEqual(flat(e), flat(z), `${f} vs ${zf} key parity (flattened)`)
  }
})

test('i18n: new fix keys exist in both languages with matching placeholders', async () => {
  const dir = path.join(ROOT, 'renderer/js/i18n/locales')
  const load = async f => (await import(pathToFileURL(path.join(dir, f)).href)).default
  const enA = await load('en-US-A.js'); const zhA = await load('zh-CN-A.js')
  for (const k of ['emptyHint', 'msLoading', 'removeDep', 'depRemoved']) {
    assert.ok(enA.statsA.DepView[k] && zhA.statsA.DepView[k], `statsA.DepView.${k}`)
  }
  assert.match(enA.statsA.DepView.removeDep, /\{a\}/)
  assert.match(zhA.statsA.DepView.removeDep, /\{a\}/)
  assert.match(enA.statsA.DepView.depRemoved, /\{a\}[\s\S]*\{b\}/)
  assert.match(zhA.statsA.DepView.depRemoved, /\{a\}[\s\S]*\{b\}/)
  const enB = await load('en-US-B.js'); const zhB = await load('zh-CN-B.js')
  for (const k of ['titleAria', 'bodyAria']) {
    assert.ok(enB.statsB.ProjectDocs[k] && zhB.statsB.ProjectDocs[k], `statsB.ProjectDocs.${k}`)
  }
  assert.ok(enB.statsB.ProjectView.tabsAria && zhB.statsB.ProjectView.tabsAria, 'statsB.ProjectView.tabsAria')
  const enQ = await load('en-US-Q.js'); const zhQ = await load('zh-CN-Q.js')
  for (const k of ['statusChanged', 'cancelConfirmTitle', 'cancelConfirmText', 'filteredEmpty', 'clearFilter']) {
    assert.ok(enQ.projQ[k] && zhQ.projQ[k], `projQ.${k}`)
  }
  assert.match(enQ.projQ.statusChanged, /\{s\}/)
  assert.match(zhQ.projQ.statusChanged, /\{s\}/)
})

/* ---------------- #1/#3/#4 ProjectDocs ---------------- */

test('ProjectDocs: pending debounced save is flushed (not dropped) on catId switch and unmount', () => {
  // STRUCTURAL LOCK: debounced-save-dropped-on-catid-switch — refactor will false-red, real bugs stay green; candidate for behavior conversion
  // (guards a real incident: switching category or unmounting used to only clearTimeout, silently dropping a queued
  // doc save. ProjectDocs.vue is an options-API SFC with no mount harness in this repo, so the flush wiring cannot be
  // exercised behaviorally without new infra; kept as a regex lock on the wiring until then.)
  const src = read('components/ProjectDocs.vue')
  assert.match(src, /flushPending \(/, 'flushPending method exists')
  assert.match(src, /catId \(\) \{ this\.flushPending\(\); this\.load\(\) \}/, 'catId watcher flushes before reload')
  assert.match(src, /beforeUnmount \(\) \{ this\.flushPending\(\) \}/, 'unmount flushes instead of bare clearTimeout')
  // flush must write under the key captured at queueSave time (prop already points at the new project)
  assert.match(src, /_pendingKey \|\| keyOf\(this\.catId\)/)
  assert.match(src, /this\._pendingKey = keyOf\(this\.catId\)/)
})

test('ProjectDocs: title/body inputs carry i18n aria-labels', () => {
  const src = read('components/ProjectDocs.vue')
  assert.match(src, /:aria-label="\$t\('statsB\.ProjectDocs\.titleAria'\)"/)
  assert.match(src, /:aria-label="\$t\('statsB\.ProjectDocs\.bodyAria'\)"/)
})

test('ProjectDocs: deletion goes through the removeWithUndo undo contract (no two-stage arm)', () => {
  const src = read('components/ProjectDocs.vue')
  assert.match(src, /import \{ removeWithUndo \} from '\.\.\/utils\/confirm\.js'/)
  assert.match(src, /removeWithUndo\(this,/, 'delDoc uses removeWithUndo')
  assert.ok(!/delArmed/.test(src), 'two-stage delArmed flow removed')
  assert.match(src, /this\.docs\.splice\(Math\.min\(idx, this\.docs\.length\), 0, doc\)/, 'undo restores at original position')
})

/* ---------------- #2/#9/#10/#11/#12/#13 DepView ---------------- */

test('DepView: empty scope renders the empty-state hint', () => {
  const src = read('components/DepView.vue')
  assert.match(src, /v-if="!inScope\.length" class="depv-empty"/, 'dead .depv-empty CSS now wired')
  assert.match(src, /\$t\('statsA\.DepView\.emptyHint'\)/)
})

test('DepView: filter chips expose aria-pressed', () => {
  const src = read('components/DepView.vue')
  assert.match(src, /:aria-pressed="projectId === null"/)
  assert.match(src, /:aria-pressed="projectId === p\.categoryId"/)
})

test('DepView: milestone loading state is distinguished from the empty state', () => {
  const src = read('components/DepView.vue')
  assert.match(src, /msLoaded/, 'msLoaded flag exists')
  assert.match(src, /msLoaded \? \$t\('statsA\.DepView\.noMilestone'\) : \$t\('statsA\.DepView\.msLoading'\)/)
  assert.match(src, /this\.msLoaded = true/, 'flag set after load resolves')
})

test('DepView: blocked/ready judgment uses the full live task table, not just inScope', () => {
  const src = read('components/DepView.vue')
  assert.match(src, /allLiveById \(\)/)
  const missing = src.slice(src.indexOf('missingOf (t)'), src.indexOf('completeTask (t)'))
  assert.match(missing, /this\.allLiveById\(\)/, 'missingOf builds byId from all live tasks')
  const helper = src.slice(src.indexOf('allLiveById ()'), src.indexOf('missingOf (t)'))
  assert.match(helper, /this\.\$store\.getters\['todo\/activeList'\]/, 'recycle-bin tasks excluded (todo/activeList getter is the live source)')
})

test('DepView: posMap dead keys are pruned and wire bounds only count live cards', () => {
  const src = read('components/DepView.vue')
  const ensure = src.slice(src.indexOf('ensurePositions ()'), src.indexOf('tidyUp ()'))
  assert.match(ensure, /delete this\.posMap\[dead\]/, 'ensurePositions prunes dead keys')
  const draw = src.slice(src.indexOf('drawWires ()'))
  assert.match(draw, /liveIds\[b\]/, 'drawWires bounds skip dead posMap keys')
})

test('DepView: context menu offers per-prerequisite "remove dependency" with undo', () => {
  const src = read('components/DepView.vue')
  assert.match(src, /removeDependency \(target, prereqId, name\)/)
  assert.match(src, /taskContextMenu\(this, t, e, null, extra\)/, 'extra items appended to the shared menu')
  assert.match(src, /\$t\('statsA\.DepView\.removeDep', \{ a: name \}\)/)
  assert.match(src, /depRemoved/, 'removal toasts via moveWithUndo label')
})

/* ---------------- #5 WinControls ---------------- */

test('WinControls: focus-visible has a brand outline replacement gated behind keyboard mode', () => {
  const src = read('components/WinControls.vue')
  assert.match(src, /\.ui-titlebar\[data-focus-mode="key"\] \.ui-btn:focus-visible \{ outline: 1px solid var\(--brand/)
  assert.match(src, /data-focus-mode/, 'keyboard/mouse mode switch exists')
  assert.match(src, /window\.addEventListener\('keydown', this\._onFirstKey, true\)/)
  assert.match(src, /window\.removeEventListener\('keydown', this\._onFirstKey, true\)/, 'cleanup on unmount')
})

/* ---------------- #6/#14 DayRail ---------------- */

test('DayRail: entry card closes on Esc without saving', () => {
  const src = read('components/DayRail.vue')
  const card = src.slice(src.indexOf('class="dr-card"'), src.indexOf('<b>{{ entryDraft.create'))
  assert.match(card, /@keydown\.esc\.stop\.prevent="entryDraft = null"/)
  assert.match(src, /focusCard \(\)/, 'card is focused on open so Esc works immediately')
})

test('DayRail: dead changeLinkedTask method is removed with zero callers', () => {
  const src = read('components/DayRail.vue')
  assert.ok(!/changeLinkedTask \(s, e\)/.test(src), 'method fully removed')
})

/* ---------------- #7/#8/#15/#17 ProjectOverviewView ---------------- */

test('ProjectOverviewView: card no longer nests role=button inside role=link', () => {
  const src = read('views/ProjectOverviewView.vue')
  assert.ok(!/role="link"/.test(src), 'role=link removed from proj-card')
  assert.match(src, /class="proj-card" tabindex="0"/, 'card stays keyboard-openable')
  assert.match(src, /role="button"/, 'status pill remains an independent button')
})

test('ProjectOverviewView: cycleStatus toasts the new status and confirms before "cancelled"', () => {
  const src = read('views/ProjectOverviewView.vue')
  const fn = src.slice(src.indexOf('cycleStatus (id, cur)'), src.indexOf('fmtDate (ts)'))
  assert.match(fn, /\$confirm\(this\.\$t\('projQ\.cancelConfirmText'\)/, 'cancelled requires confirmation')
  assert.match(fn, /\$t\('projQ\.statusChanged'/, 'toast announces the new status')
  assert.match(fn, /next === 'cancelled'/)
})

test('ProjectOverviewView: filtered-empty state differs from no-projects and offers clear-filter', () => {
  const src = read('views/ProjectOverviewView.vue')
  assert.match(src, /\$t\('projQ\.filteredEmpty'\)/)
  assert.match(src, /\$t\('projQ\.clearFilter'\)/)
  assert.match(src, /@click="filter = 'all'"/, 'one-click clear-filter exit')
})

test('ProjectOverviewView: createProject no longer relies on list[list.length-1]', () => {
  const src = read('views/ProjectOverviewView.vue')
  assert.ok(!/list\[list\.length - 1\]/.test(src), 'brittle last-element pick removed')
  assert.match(src, /projectV2\/create/, 'creates a real independent project entity')
  assert.match(src, /this\.open\(project\.projectId\)/, 'uses the created entity ID, not last category')
  assert.doesNotMatch(src, /dispatch\('category\/addCategory'/, 'creating a project must never create a category')
})

/* ---------------- #16 ProjectView ---------------- */

test('ProjectView: proj-tabs downgraded to a plain button group with aria-pressed', () => {
  const src = read('views/ProjectView.vue')
  assert.ok(!/role="tablist"/.test(src) && !/role="tab"/.test(src), 'unfulfilled tab keyboard contract removed')
  assert.match(src, /:aria-pressed="tab === 'overview'"/)
  assert.match(src, /:aria-pressed="tab === 'docs'"/)
  assert.match(src, /\$t\('statsB\.ProjectView\.tabsAria'\)/, 'group keeps a localized label')
})
