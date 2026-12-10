// Consolidated unit suite (components, 6 pure modules).
import "../../support/shims.mjs"
import { afterAll, beforeAll, describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readFileSync as __u0_readFileSync } from "node:fs"
import { readFileSync as __u1_readFileSync } from "node:fs"
import { projectHeaderInfo as __u1_projectHeaderInfo } from "../../../renderer/js/components/dep-view/deps.js"
import { normalizeHabitRecords as __u2_normalizeHabitRecords, isStaleExternalRound as __u2_isStaleExternalRound, unionMaxRecords as __u2_unionMaxRecords, unionUncheckedAt as __u2_unionUncheckedAt, filterUncheckedDays as __u2_filterUncheckedDays, mergeHabitRecords as __u2_mergeHabitRecords, unionMoments as __u2_unionMoments, mergeHabitTombstones as __u2_mergeHabitTombstones, applyHabitTombstones as __u2_applyHabitTombstones, pruneSupersededTombstones as __u2_pruneSupersededTombstones, habitRecordMapsEqual as __u2_habitRecordMapsEqual, mergeHabitRow as __u2_mergeHabitRow, toggleHabitCheckIn as __u2_toggleHabitCheckIn, mergeMomentTombstones as __u2_mergeMomentTombstones, applyMomentTombstones as __u2_applyMomentTombstones } from "../../../shared/habits/records-merge.mjs"
import { planUid as __u2_planUid, uniquePlanUid as __u2_uniquePlanUid, validPlanMm as __u2_validPlanMm, migratePlansShape as __u2_migratePlansShape, collectUsedPlanIds as __u2_collectUsedPlanIds, bucketPlansByHour as __u2_bucketPlansByHour, applyDropToPlans as __u2_applyDropToPlans, collectPruneKeepKeys as __u2_collectPruneKeepKeys, prunePlansInPlace as __u2_prunePlansInPlace } from "../../../renderer/js/components/day-rail/plans.js"
import { missingDeps as __u2_missingDeps, missingCount as __u2_missingCount, createsCycle as __u2_createsCycle, projectHeaderInfo as __u2_projectHeaderInfo } from "../../../renderer/js/components/dep-view/deps.js"
import { restoreSettingsTab as __u2_restoreSettingsTab, customAudioLabel as __u2_customAudioLabel } from "../../../renderer/js/components/settings/settingsMisc.js"
import { resolveBuildFingerprint as __u2_resolveBuildFingerprint } from "../../../renderer/js/components/settings/buildInfo.js"
import { copyTaskFull as __u2_copyTaskFull } from "../../../renderer/js/components/editpanel/taskCopy.js"
import { isRepeatTask as __u3_isRepeatTask } from "../../../renderer/js/utils/confirm.js"
import { buildViews as __u5_buildViews } from "../../../renderer/js/store/helpers/todoComputeViews.js"

describe("boot-locale-hot-apply", () => {
  const readFileSync = __u0_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => readFileSync(path.join(ROOT, p), 'utf8')
  const importSrc = p => import(pathToFileURL(path.join(ROOT, p)).href)

  const settingsStoreSrc = read('renderer/js/store/settings.js')

  test('settings/updateSettings mutation hot-applies a changed appLocale', async () => {
    const mod = await importSrc('renderer/js/store/settings.js')
    const mut = mod.default.mutations.updateSettings
    const { DEFAULT_SETTINGS } = mod
    const mkState = () => ({ ...DEFAULT_SETTINGS, appLocale: 'zh-CN', shortcutKeySettings: { ...DEFAULT_SETTINGS.shortcutKeySettings } })

    // changed locale: LS boot cache is written synchronously (a config-carried locale reaches the UI at boot)
    globalThis.localStorage.setItem('appLocale', 'zh-CN')
    const st = mkState()
    mut(st, { appLocale: 'en-US' })
    assert.equal(st.appLocale, 'en-US', 'config patch lands in live state')
    assert.equal(globalThis.localStorage.getItem('appLocale'), 'en-US', 'LS boot cache write-through')

    // i18n hot-apply fires (fire-and-forget import — give the task queue a beat)
    await new Promise(r => setTimeout(r, 80))
    const i18n = await importSrc('renderer/js/i18n/index.js')
    assert.equal(i18n.default.global.locale, 'en-US', 'i18n global locale follows the boot-channel patch')

    // unchanged locale: no LS churn (sentinel survives)
    globalThis.localStorage.setItem('appLocale', 'zh-CN-sentinel')
    const st2 = mkState()
    mut(st2, { weatherCity: 'Shanghai' })
    assert.equal(globalThis.localStorage.getItem('appLocale'), 'zh-CN-sentinel', 'no locale churn when the patch does not change the locale')

    // junk locale: neither LS nor i18n move (same enum gate as restore's [restore-locale-enum fix])
    globalThis.localStorage.setItem('appLocale', 'zh-CN-sentinel')
    const st3 = mkState()
    st3.appLocale = 'zh-CN'
    mut(st3, { appLocale: 'xx-YY' })
    assert.equal(globalThis.localStorage.getItem('appLocale'), 'zh-CN-sentinel', 'a junk locale never reaches the LS boot cache')

    // source pin: the mutation itself carries the F9-family locale path (not only restore/update)
    const m = settingsStoreSrc.match(/ {4}updateSettings \(state, patch\) \{[\s\S]*?\n {4}\},/)
    assert.ok(m, 'updateSettings mutation found')
    assert.match(m[0], /localStorage\.setItem\('appLocale', loc\)/)
    assert.match(m[0], /import\('\.\.\/i18n\/index\.js'\)/)
  })

  test('i18n/index.js applies the html lang attribute at MODULE LOAD (not only inside setLocale)', () => {
    // live evidence: an en-US boot (LS seeded) dumped { i18n: 'en-US', htmlLang: 'zh-CN' } — the
    // static index.html lang survived the whole session because setLocale() is the only writer and
    // nothing calls it at boot. Screen readers + CJK/Latin font selection read this attribute.
    // setLocale is defined before the i18n const in this file, so pin by COUNT: one application
    // inside setLocale + at least one at module scope (the D2-HTMLLANG block reads i18n.global.locale).
    const src = read('renderer/js/i18n/index.js')
    const hits = (src.match(/documentElement\.setAttribute\('lang'/g) || []).length
    assert.ok(hits >= 2, `module-scope lang application missing (found ${hits} of >=2; setLocale's alone cannot cover boot)`)
    const modScope = src.slice(Math.max(0, src.indexOf('// D2-HTMLLANG')))
    assert.ok(modScope.includes("documentElement.setAttribute('lang'") && modScope.includes('i18n.global.locale'), 'the module-scope D2-HTMLLANG application must read the resolved i18n locale')
  })
})

describe("depview-v2-milestones-deadline", () => {
  const readFileSync = __u1_readFileSync
  const projectHeaderInfo = __u1_projectHeaderInfo
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/DepView.vue'), 'utf8')

  function extractMethod (name, params) {
    const m = sfc.match(new RegExp(`${name} \\(\\) \\{[\\s\\S]*?\\n {4}\\},`))
    assert.ok(m, `method ${name} found in DepView.vue`)
    const body = m[0].replace(new RegExp(`^${name} \\(\\) \\{`), '').replace(/\},$/, '')
    // eslint-disable-next-line no-new-func
    return new Function(...params, body)
  }

  test('DepView loadMs finishes loading for prj_legacy_* projectId resolved to numeric legacyCategoryId', async () => {
    const loadMs = extractMethod('loadMs', ['loadMilestones'])
    const loadedPids = []
    const fakeLoadMilestones = async pid => {
      loadedPids.push(pid)
      return [{ id: 'm1', title: 'Beta', date: Date.now() + 86400000 }]
    }
    const ctx = {
      projectId: 'prj_legacy_100001',
      msList: [],
      msLoaded: true,
      msError: false,
      $store: {
        getters: {
          'projectV2/byId': id => (id === 'prj_legacy_100001' ? { projectId: id, legacyCategoryId: 100001 } : null)
        }
      }
    }

    loadMs.call(ctx, fakeLoadMilestones)
    assert.equal(ctx.msLoaded, false, 'loading state set while promise is pending')
    await new Promise(r => setImmediate(r))
    assert.deepEqual(loadedPids, [100001])
    assert.equal(ctx.msLoaded, true, 'msLoaded flips to true after resolve (not stuck loading)')
    assert.equal(ctx.msList.length, 1)
    assert.equal(ctx.msList[0].title, 'Beta')
  })

  test('DepView loadMs discards stale response after rapid project switch', async () => {
    const loadMs = extractMethod('loadMs', ['loadMilestones'])
    const resolvers = []
    const fakeLoadMilestones = () => new Promise(resolve => { resolvers.push(resolve) })
    const ctx = {
      projectId: 'prj_a',
      msList: [],
      msLoaded: true,
      msError: false,
      $store: { getters: { 'projectV2/byId': () => null } }
    }

    loadMs.call(ctx, fakeLoadMilestones)
    ctx.projectId = 'prj_b'
    loadMs.call(ctx, fakeLoadMilestones)

    // Resolve the newer request first, then the stale one
    resolvers[1]([{ id: 'mB', title: 'B', date: 200 }])
    await new Promise(r => setImmediate(r))
    assert.equal(ctx.msList[0].id, 'mB')

    resolvers[0]([{ id: 'mA', title: 'A', date: 100 }])
    await new Promise(r => setImmediate(r))
    assert.equal(ctx.msList[0].id, 'mB', 'stale response must not overwrite current project milestones')
  })

  test('DepView projectInfo surfaces projectV2.deadline and falls back to legacyCategoryId projectMeta', () => {
    const projectInfo = extractMethod('projectInfo', ['projectHeaderInfo', 'dayjs'])
    const dlV2 = Date.UTC(2026, 11, 20)
    const dlLegacy = Date.UTC(2026, 11, 25)

    const ctxV2 = {
      projectId: 'prj_native_1',
      projects: [{ categoryId: 'prj_native_1', categoryName: 'Native', categoryColor: '#123' }],
      inScope: [],
      msList: [],
      $t: k => k,
      $store: {
        state: { todo: { todayTimestamp: Date.UTC(2026, 11, 4) } },
        getters: {
          'projectV2/byId': id => (id === 'prj_native_1' ? { projectId: id, deadline: dlV2 } : null),
          'category/projectMeta': {}
        }
      }
    }
    const infoV2 = projectInfo.call(ctxV2, projectHeaderInfo, globalThis.window.dayjs)
    assert.equal(infoV2.deadline, dlV2, 'native V2 project deadline is surfaced')

    const ctxLegacy = {
      projectId: 'prj_legacy_100001',
      projects: [{ categoryId: 'prj_legacy_100001', categoryName: 'Legacy', categoryColor: '#456' }],
      inScope: [],
      msList: [],
      $t: k => k,
      $store: {
        state: { todo: { todayTimestamp: Date.UTC(2026, 11, 4) } },
        getters: {
          'projectV2/byId': id => (id === 'prj_legacy_100001' ? { projectId: id, legacyCategoryId: 100001 } : null),
          'category/projectMeta': { 100001: { deadline: dlLegacy } }
        }
      }
    }
    const infoLegacy = projectInfo.call(ctxLegacy, projectHeaderInfo, globalThis.window.dayjs)
    assert.equal(infoLegacy.deadline, dlLegacy, 'legacy-mapped V2 project falls back to category/projectMeta[legacyCategoryId]')
  })
})

describe("pure-modules-habits-plans-deps-copy", () => {
  const normalizeHabitRecords = __u2_normalizeHabitRecords
  const isStaleExternalRound = __u2_isStaleExternalRound
  const unionMaxRecords = __u2_unionMaxRecords
  const unionUncheckedAt = __u2_unionUncheckedAt
  const filterUncheckedDays = __u2_filterUncheckedDays
  const mergeHabitRecords = __u2_mergeHabitRecords
  const unionMoments = __u2_unionMoments
  const mergeHabitTombstones = __u2_mergeHabitTombstones
  const applyHabitTombstones = __u2_applyHabitTombstones
  const pruneSupersededTombstones = __u2_pruneSupersededTombstones
  const habitRecordMapsEqual = __u2_habitRecordMapsEqual
  const mergeHabitRow = __u2_mergeHabitRow
  const toggleHabitCheckIn = __u2_toggleHabitCheckIn
  const mergeMomentTombstones = __u2_mergeMomentTombstones
  const applyMomentTombstones = __u2_applyMomentTombstones
  const planUid = __u2_planUid
  const uniquePlanUid = __u2_uniquePlanUid
  const validPlanMm = __u2_validPlanMm
  const migratePlansShape = __u2_migratePlansShape
  const collectUsedPlanIds = __u2_collectUsedPlanIds
  const bucketPlansByHour = __u2_bucketPlansByHour
  const applyDropToPlans = __u2_applyDropToPlans
  const collectPruneKeepKeys = __u2_collectPruneKeepKeys
  const prunePlansInPlace = __u2_prunePlansInPlace
  const missingDeps = __u2_missingDeps
  const missingCount = __u2_missingCount
  const createsCycle = __u2_createsCycle
  const projectHeaderInfo = __u2_projectHeaderInfo
  const restoreSettingsTab = __u2_restoreSettingsTab
  const customAudioLabel = __u2_customAudioLabel
  const resolveBuildFingerprint = __u2_resolveBuildFingerprint
  const copyTaskFull = __u2_copyTaskFull
  // ==================== shared/habits/records-merge.mjs ====================

  test('normalizeHabitRecords coerces legacy habits to safe record maps without touching good rows', () => {
    const habits = [
      { id: 'a' }, // no records at all
      { id: 'b', records: 'garbage' }, // non-object
      { id: 'c', records: ['nope'] }, // array
      { id: 'd', records: { '2026-01-02': true }, uncheckedAt: null, recordsAt: 5 }, // bad LEDGER maps only
      { id: 'e', records: { '2026-01-03': true }, uncheckedAt: { '2026-01-01': 9 }, recordsAt: { '2026-01-01': 9 } }
    ]
    normalizeHabitRecords(habits)
    assert.deepEqual(habits[0].records, {})
    assert.deepEqual(habits[1].records, {})
    assert.deepEqual(habits[2].records, {})
    assert.deepEqual(habits[3].records, { '2026-01-02': true }, 'a valid records map is kept; only the ledger maps coerce')
    assert.deepEqual(habits[3].uncheckedAt, {})
    assert.deepEqual(habits[3].recordsAt, {})
    assert.equal(habits[4].uncheckedAt['2026-01-01'], 9, 'a good row keeps its ledger maps')
    assert.deepEqual(normalizeHabitRecords('not-a-list'), 'not-a-list', 'non-array passthrough')
  })

  test('isStaleExternalRound ties REJECT (prior writer wins) and NaN stamps read as 0', () => {
    assert.equal(isStaleExternalRound(100, 100), true)
    assert.equal(isStaleExternalRound(99, 100), true)
    assert.equal(isStaleExternalRound(101, 100), false)
    assert.equal(isStaleExternalRound(undefined, 0), true)
  })

  test('unionMaxRecords keeps the larger per-day value (boolean true counts as 1)', () => {
    const out = unionMaxRecords({ '2026-01-01': true, '2026-01-02': 3 }, { '2026-01-02': 5, '2026-01-03': true })
    assert.equal(out['2026-01-01'], true)
    assert.equal(out['2026-01-02'], 5)
    assert.equal(out['2026-01-03'], true)
    assert.deepEqual(unionMaxRecords(null, { d: 1 }), { d: 1 })
    assert.deepEqual(unionMaxRecords({ d: 1 }, 'garbage'), { d: 1 })
  })

  test('unionUncheckedAt merges tombstone maps union-max', () => {
    const out = unionUncheckedAt({ a: 5 }, { a: 7, b: 1 })
    assert.equal(out.a, 7)
    assert.equal(out.b, 1)
    assert.deepEqual(unionUncheckedAt(undefined, 'x'), {})
  })

  test('filterUncheckedDays drops check-ins whose tombstone is newer-or-equal, keeps strictly-later ones', () => {
    const h = {
      records: { '2026-01-01': true, '2026-01-02': true, '2026-01-03': true },
      uncheckedAt: { '2026-01-01': 10, '2026-01-02': 10 },
      recordsAt: { '2026-01-01': 5, '2026-01-02': 20 }
    }
    filterUncheckedDays(h)
    assert.equal(h.records['2026-01-01'], undefined, 'tombstone(10) >= check stamp(5): check-in dropped')
    assert.equal(h.records['2026-01-02'], true, 'check-in(20) strictly after tombstone(10) survives')
    assert.equal(h.records['2026-01-03'], true, 'days without tombstones survive')
    // no tombstone map: passthrough, never throws
    const bare = { records: { d: 1 } }
    assert.equal(filterUncheckedDays(bare), bare)
    assert.equal(filterUncheckedDays(null), null)
  })

  test('mergeHabitRecords folds local-only check-ins into the incoming rows by id and arbitrates tombstones', () => {
    const incoming = [{ id: 'h1', records: { '2026-01-01': true } }]
    const local = [{ id: 'h1', records: { '2026-01-02': true }, uncheckedAt: {}, recordsAt: {} }]
    const out = mergeHabitRecords(incoming, local)
    assert.deepEqual(Object.keys(out[0].records).sort(), ['2026-01-01', '2026-01-02'])
    // a local row the incoming blob never saw contributes nothing to unknown ids
    const out2 = mergeHabitRecords([{ id: 'x', records: {} }], [{ id: 'h1', records: { d: 1 } }])
    assert.deepEqual(out2[0].records, {})
  })

  test('unionMoments unions by id and fills only missing keys on collisions', () => {
    const out = unionMoments(
      [{ id: 1, name: 'a', day: '2026-01-01' }],
      [{ id: 1, name: 'OVERWRITE-ME', note: 'kept' }, { id: 2, name: 'b' }, null, { name: 'no-id' }]
    )
    assert.equal(out.length, 2)
    assert.equal(out[0].name, 'a', 'incoming wins existing keys')
    assert.equal(out[0].note, 'kept', 'local fills only missing keys')
    assert.equal(out[1].name, 'b')
    assert.deepEqual(unionMoments(null, []), [])
  })

  test('habit tombstones: union-max merge, apply drops dead ids, prune drops superseded ones', () => {
    const merged = mergeHabitTombstones([{ id: 1, deletedAt: 5 }], [{ id: 2, deletedAt: 9 }, { id: 1, deletedAt: 3 }, null, { deletedAt: 4 }])
    assert.deepEqual(merged, [{ id: 1, deletedAt: 5 }, { id: 2, deletedAt: 9 }])
    assert.equal(mergeMomentTombstones, mergeHabitTombstones, 'moments share the tombstone merge')
    const alive = [{ id: 1 }, { id: 2 }, { id: 3 }]
    assert.deepEqual(applyHabitTombstones(alive, [{ id: 2 }]), [{ id: 1 }, { id: 3 }])
    assert.equal(applyMomentTombstones(alive, []), alive, 'no tombstones: no filtering')
    const tombs = [{ id: 1, deletedAt: 5 }, { id: 2, deletedAt: 50 }]
    assert.deepEqual(pruneSupersededTombstones(tombs, new Set([1]), 10), [{ id: 2, deletedAt: 50 }])
    assert.equal(pruneSupersededTombstones(tombs, new Set([1]), 3), tombs, 'older inbound round prunes nothing')
    assert.equal(pruneSupersededTombstones(tombs, null, 10), tombs)
    assert.equal(pruneSupersededTombstones('x', new Set(), 10), 'x')
  })

  test('habitRecordMapsEqual compares the three ledger maps (missing maps read as empty)', () => {
    const mk = (r, ra, u) => ({ records: r, recordsAt: ra, uncheckedAt: u })
    assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({ d: 1 }, {}, {})), true)
    assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({ d: 2 }, {}, {})), false)
    assert.equal(habitRecordMapsEqual(mk({ d: 1 }, {}, {}), mk({}, {}, {})), false)
    assert.equal(habitRecordMapsEqual(null, mk({}, {}, {})), true, 'both sides read as empty maps')
  })

  test('mergeHabitRow adjudicates every delete/live collision verdict', () => {
    const now = 1700000000000
    // invalid inbound row
    assert.deepEqual(mergeHabitRow(null, null, { now }), { apply: false, verdict: 'rejected' })
    assert.deepEqual(mergeHabitRow({}, { id: '' }, { now }), { apply: false, verdict: 'rejected' })
    // brand-new habit from a peer
    const fresh = mergeHabitRow(null, { id: 'h1', name: 'Run', updatedAt: 100 }, { now })
    assert.equal(fresh.apply, true)
    assert.equal(fresh.verdict, 'applied')
    assert.equal(fresh.row.id, 'h1')
    assert.equal(fresh.row.deleted, 0)
    assert.equal(fresh.row.updatedAt, 100)
    // both deleted: equal stamps skip idempotently, older local skips stale, newer inbound applies
    const del = s => ({ id: 'h', deleted: 1, deletedAt: s, updatedAt: s })
    assert.deepEqual(mergeHabitRow(del(5), { ...del(5), name: 'x' }, { now }), { apply: false, verdict: 'idempotent_skip' })
    assert.deepEqual(mergeHabitRow(del(9), { ...del(5), name: 'x' }, { now }), { apply: false, verdict: 'stale_skip' })
    const delWin = mergeHabitRow(del(5), { ...del(9), name: 'x' }, { now })
    assert.equal(delWin.verdict, 'applied')
    assert.equal(delWin.row.deleted, 1)
    assert.equal(delWin.row.deletedAt, 9)
    // deleted-vs-live
    assert.deepEqual(mergeHabitRow(del(9), { id: 'h', deleted: 0, updatedAt: 5 }, { now }), { apply: false, verdict: 'stale_skip' })
    const tombstoneWins = mergeHabitRow({ id: 'h', deleted: 0, updatedAt: 5 }, { id: 'h', deleted: 1, deletedAt: 9, updatedAt: 9 }, { now })
    assert.equal(tombstoneWins.verdict, 'conflict_tombstone_wins')
    assert.equal(tombstoneWins.row.deleted, 1)
    const editWins = mergeHabitRow(del(5), { id: 'h', deleted: 0, updatedAt: 9, records: { d: true } }, { now })
    assert.equal(editWins.verdict, 'conflict_edit_wins')
    assert.equal(editWins.row.deleted, 0)
    assert.equal(editWins.row.records.d, true, 'revive normalizes the check-in maps')
  })

  test('mergeHabitRow both-live: equal stamps dedupe or bump, older local folds facts in, newer inbound wins config', () => {
    const now = 1700000000000
    const live = (updatedAt, records) => ({ id: 'h', name: 'n', deleted: 0, updatedAt, records, recordsAt: {}, uncheckedAt: {} })
    // equal stamps + identical maps: idempotent skip
    assert.deepEqual(mergeHabitRow(live(5, { d: true }), live(5, { d: true }), { now }), { apply: false, verdict: 'idempotent_skip' })
    // equal stamps and local already knows every incoming fact: the union equals local → skip
    assert.equal(mergeHabitRow(live(5, { d: true, e: true }), live(5, { d: true }), { now }).verdict, 'idempotent_skip')
    // equal stamps + incoming carries an extra check-in fact: applied
    const eq = mergeHabitRow(live(5, { d: true }), live(5, { d: true, e: true }), { now })
    assert.equal(eq.verdict, 'applied')
    assert.equal(eq.row.records.e, true)
    assert.equal(eq.row.records.d, true)
    // local stamp newer, incoming brings only known facts: stale skip
    assert.deepEqual(mergeHabitRow(live(9, { d: true }), live(5, { d: true }), { now }), { apply: false, verdict: 'stale_skip' })
    // local stamp newer, incoming carries a NEW check-in: local config wins, facts fold in
    const fold = mergeHabitRow(live(9, { d: true }), live(5, { d: true, e: true }), { now })
    assert.equal(fold.verdict, 'applied')
    assert.equal(fold.row.updatedAt, 9, 'local config stays authoritative')
    assert.equal(fold.row.records.e, true)
    // inbound stamp newer: incoming config wins
    const inWin = mergeHabitRow(live(5, {}), { ...live(9, { f: true }), name: 'renamed' }, { now })
    assert.equal(inWin.verdict, 'applied')
    assert.equal(inWin.row.name, 'renamed')
    assert.equal(inWin.row.records.f, true)
  })

  test('toggleHabitCheckIn toggles a day with ledger stamps and JSON-clones the result', () => {
    const day = '2026-01-05'
    const checked = toggleHabitCheckIn({ id: 'h', records: {}, recordsAt: {}, uncheckedAt: {}, updatedAt: 100 }, day, 200)
    assert.equal(checked.records[day], true)
    assert.equal(checked.recordsAt[day], 200)
    assert.equal(checked.updatedAt, 200)
    const unchecked = toggleHabitCheckIn(checked, day, 300)
    assert.equal(unchecked.records[day], undefined)
    assert.equal(unchecked.uncheckedAt[day], 300)
    const rechecked = toggleHabitCheckIn(unchecked, day, 400)
    assert.equal(rechecked.records[day], true)
    assert.equal(rechecked.uncheckedAt[day], undefined, 're-check clears the tombstone')
    assert.throws(() => toggleHabitCheckIn(null, day), TypeError)
    assert.throws(() => toggleHabitCheckIn({ records: {} }, ''), TypeError)
  })

  // ==================== day-rail/plans.js ====================

  test('plan chips: uid format, uniquePlanUid avoids loaded ids, validPlanMm gates the mm grammar', () => {
    assert.match(planUid(), /^pl_[0-9a-z]+$/)
    const used = new Set()
    const uid = uniquePlanUid(used)
    assert.ok(!used.has(uid))
    // every roll landing on a used id falls through to the extended-random branch
    const foe = { has: () => true }
    assert.match(uniquePlanUid(foe), /^pl_[0-9a-z]{6,}/)
    assert.equal(validPlanMm('09:30'), true)
    assert.equal(validPlanMm('23:59'), true)
    assert.equal(validPlanMm('24:00'), false)
    assert.equal(validPlanMm('9:30'), false)
    assert.equal(validPlanMm(930), false)
    assert.equal(validPlanMm(null), false)
  })

  test('migratePlansShape upgrades all three plan-map generations and drops invalid entries', () => {
    const migrated = migratePlansShape({
      d1: { t1: '09:30' }, // gen1: one task one slot string
      d2: { t1: ['09:30', '10:00'] }, // gen2: string arrays
      d3: { t1: [{ mm: '11:00', id: 'keep' }, { mm: 'nope', id: 'x' }] }, // gen3 objects
      d4: { t1: { bad: 1 } } // neither string nor array: key deleted
    })
    assert.deepEqual(migrated.d1.t1, [{ mm: '09:30', id: migrated.d1.t1[0].id }])
    assert.equal(migrated.d2.t1.length, 2)
    assert.deepEqual(migrated.d3.t1, [{ mm: '11:00', id: 'keep' }])
    assert.equal(migrated.d4.t1, undefined)
    assert.deepEqual(migratePlansShape('x'), {})
    assert.deepEqual(migratePlansShape({ d: null }).d, null, 'a null day is skipped as-is')
  })

  test('collectUsedPlanIds + bucketPlansByHour shape the rail view model', () => {
    const plans = { d1: { t1: [{ mm: '09:30', id: 'p1' }], t2: [{ mm: '09:45', id: 'p2' }] } }
    assert.deepEqual([...collectUsedPlanIds(plans)].sort(), ['p1', 'p2'])
    const todoList = [
      { taskId: 't1', taskContent: 'Write tests', complete: false },
      { taskId: 't2', taskContent: 'Gone', complete: true }
    ]
    const t = k => k
    const buckets = bucketPlansByHour(plans.d1, todoList, t)
    assert.equal(buckets[9].length, 2)
    assert.equal(buckets[9][0].name, 'Write tests')
    assert.equal(buckets[9][0].count, 1)
    assert.equal(buckets[9][1].name, 'Gone')
    assert.equal(buckets[9][1].done, true)
    // a malformed mm is dropped outright (no ghost rows)
    const bad = bucketPlansByHour({ t9: [{ mm: 'xx:00', id: 'p3' }] }, [], t)
    assert.deepEqual(bad, {})
    assert.deepEqual(bucketPlansByHour(null, todoList, t), {})
  })

  test('applyDropToPlans: first drop creates, later drops append, in-rail moves splice by planId', () => {
    const usedIds = new Set()
    const plans = {}
    // first drop creates the day+task bucket
    let ops = applyDropToPlans(plans, '2026-01-01', 't1', '09:00', null, usedIds)
    assert.deepEqual(ops, [{ op: 'addChips', chips: [{ taskId: 't1', day: '2026-01-01', mm: '09:00', id: ops[0].chips[0].id }] }])
    assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00'])
    // second drop appends another instance of the same task
    ops = applyDropToPlans(plans, '2026-01-01', 't1', '10:00', null, usedIds)
    assert.equal(ops[0].op, 'addChips')
    assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00', '10:00'])
    // in-rail move: the chip with that planId moves slots, id preserved (W54 F1)
    const planId = plans['2026-01-01'].t1[1].id
    ops = applyDropToPlans(plans, '2026-01-01', 't1', '11:30', { taskId: 't1', planId }, usedIds)
    assert.deepEqual(ops, [{ op: 'updateChip', planId, day: '2026-01-01', mm: '11:30' }])
    assert.deepEqual(plans['2026-01-01'].t1.map(c => c.mm), ['09:00', '11:30'])
    assert.equal(plans['2026-01-01'].t1[1].id, planId)
  })

  test('prune keep-window: [-366d, +7d] keys and in-place pruning report dirtiness', () => {
    const localDayKey = d => new Date(+d).toISOString().slice(0, 10)
    const dayShift = (d, n) => new Date(+d + n * 86400000)
    const now = new Date('2026-06-15T12:00:00Z')
    const keep = collectPruneKeepKeys(now, localDayKey, dayShift)
    assert.equal(keep.size, 374, '[-7 back .. +366 forward] inclusive')
    assert.equal(keep.has('2026-06-15'), true)
    assert.equal(keep.has(localDayKey(dayShift(now, -7))), true, 'the past week stays')
    assert.equal(keep.has(localDayKey(dayShift(now, -8))), false)
    assert.equal(keep.has(localDayKey(dayShift(now, 366))), true, 'the ~1-year reachable future horizon stays')
    assert.equal(keep.has(localDayKey(dayShift(now, 367))), false)
    const plans = { '2026-06-15': {}, '1999-01-01': {} }
    assert.equal(prunePlansInPlace(plans, keep), true)
    assert.deepEqual(Object.keys(plans), ['2026-06-15'])
    assert.equal(prunePlansInPlace(plans, keep), false, 'nothing left to prune: not dirty')
  })

  // ==================== dep-view/deps.js ====================

  const byId = {
    a: { taskId: 'a', taskContent: 'A', predecessors: '[]', complete: false },
    b: { taskId: 'b', taskContent: 'B', predecessors: '["a"]', complete: false },
    c: { taskId: 'c', taskContent: 'C', predecessors: '["b","gone"]', complete: true }
  }

  test('missingDeps/missingCount surface only uncompleted prerequisites, first 3', () => {
    assert.deepEqual(missingDeps(byId.b, byId), [{ id: 'a', name: 'A' }])
    assert.equal(missingCount(byId.b, byId), 1)
    // c depends on b (uncompleted → blocks) and 'gone' (unknown id → no row, drops out)
    assert.equal(missingCount(byId.c, byId), 1)
    assert.deepEqual(missingDeps(byId.c, byId), [{ id: 'b', name: 'B' }], 'unknown ids have no p and drop out')
    // slice(0, 3): a task with four blockers reports the first three chips
    const many = { taskId: 'm', predecessors: '["a","b","c","d4"]' }
    const wide = { ...byId, d4: { taskId: 'd4', taskContent: 'D4', predecessors: '[]', complete: false } }
    // a, b, d4 are uncompleted blockers; c (a prereq id that IS completed) does not block
    assert.equal(missingDeps(many, wide).length, 3)
    assert.equal(missingCount(many, wide), 3)
  })

  test('createsCycle walks the FULL live map (cross-project chains), not just the in-scope subset', () => {
    assert.equal(createsCycle(byId.b, 'b', byId), true, 'self-dependency is a cycle')
    assert.equal(createsCycle(byId.a, 'b', byId), true, 'a <- b is a cycle')
    assert.equal(createsCycle(byId.a, 'c', byId), true, 'c -> b -> a: linking c under a closes a cycle')
    assert.equal(createsCycle(byId.a, 'gone', byId), false, 'an id with no live row cannot close a cycle')
    const deep = {
      x: { taskId: 'x', predecessors: '[]', complete: false },
      y: { taskId: 'y', predecessors: '["z"]', complete: false },
      z: { taskId: 'z', predecessors: '["x"]', complete: false }
    }
    assert.equal(createsCycle(deep.x, 'y', deep), true, 'transitive cross-entry cycle detected')
    assert.equal(createsCycle(deep.x, 'q', deep), false)
  })

  test('projectHeaderInfo aggregates milestone/deadline/progress for the project header', () => {
    const t = (k, params) => k + ':' + params.done + '/' + params.total
    const today0 = 1700000000000
    const info = projectHeaderInfo({
      cat: { categoryName: 'Demo', categoryColor: '#123456' },
      meta: { deadline: today0 - 1000 },
      list: [{ complete: true }, { complete: false }, { complete: false }, { complete: true }],
      msList: [{ title: 'old', date: today0 - 5000 }, { title: 'next', date: today0 }],
      today0,
      t
    })
    assert.equal(info.name, 'Demo')
    assert.equal(info.color, '#123456')
    assert.equal(info.msTitle, 'next')
    assert.equal(info.msState, 'today')
    assert.equal(info.dlOver, true, 'a past deadline is overdue')
    assert.equal(info.pct, 50)
    assert.match(info.progressLabel, /2\/4/)
    // no next milestone and no category
    const empty = projectHeaderInfo({ cat: null, meta: {}, list: [], msList: [{ title: 'x', date: today0 - 9 }], today0, t })
    assert.equal(empty.name, '')
    assert.equal(empty.color, 'var(--brand)')
    assert.equal(empty.msState, 'none')
    assert.equal(empty.pct, 0)
  })

  // ==================== settingsMisc.js / buildInfo.js ====================

  test('restoreSettingsTab restores the last tab and falls back to general on unknown/absent values', () => {
    globalThis.localStorage.setItem('settingsTab', 'appearance')
    assert.equal(restoreSettingsTab(), 'appearance')
    globalThis.localStorage.setItem('settingsTab', 'hacked-tab')
    assert.equal(restoreSettingsTab(), 'general')
    globalThis.localStorage.removeItem('settingsTab')
    assert.equal(restoreSettingsTab(), 'general')
  })

  test('customAudioLabel decodes file: names and falls back for local: entries', () => {
    assert.equal(customAudioLabel('file:' + encodeURIComponent('rain heavy.mp3'), 'fb'), 'rain heavy.mp3')
    assert.equal(customAudioLabel('local:picked-noise', 'picked-noise'), 'picked-noise')
    assert.equal(customAudioLabel('https://example.invalid/a.mp3', 'fb'), '')
    assert.equal(customAudioLabel('', 'fb'), '')
  })

  test('resolveBuildFingerprint degrades to unknown sha/channel outside vite and still composes', () => {
    const fp = resolveBuildFingerprint()
    assert.equal(typeof fp, 'string')
    assert.ok(fp.length > 0)
  })

  // ==================== editpanel/taskCopy.js ====================

  function withClipboard (copied, fn) {
    const nav = globalThis.navigator
    const desc = Object.getOwnPropertyDescriptor(nav, 'clipboard')
    Object.defineProperty(nav, 'clipboard', { value: { writeText: s => { copied.push(s); return Promise.resolve() } }, configurable: true })
    return Promise.resolve(fn()).finally(() => {
      if (desc) Object.defineProperty(nav, 'clipboard', desc)
      else { try { delete nav.clipboard } catch (e) { Object.defineProperty(nav, 'clipboard', { value: undefined, configurable: true }) } }
    })
  }

  test('copyTaskFull: no taskId is a no-op; a saved task copies the handoff and toasts success', async () => {
    // no-op path
    await copyTaskFull({ e: {} })
    const copied = []
    const toasts = []
    const ctx = {
      e: { taskId: 't1', title: 'Draft title' },
      flushSave: () => Promise.resolve(true),
      saveFailed: false,
      task: { taskId: 't1', taskContent: 'Real title', note: 'hello #tag1' },
      subList: [], imgList: [], fileList: [],
      curCat: { categoryName: 'Work', categoryColor: '#fff' },
      $store: { getters: { 'projectV2/byId': () => null, 'projectV2/forTask': () => null } },
      tomatoEstimateN: 3, tomatoActual: 1, repeatCount: 0,
      $t: k => k,
      $message: { success: m => toasts.push(['ok', m]), error: m => toasts.push(['err', m]) }
    }
    await withClipboard(copied, () => copyTaskFull(ctx))
    assert.equal(copied.length, 1)
    assert.match(copied[0], /Draft title|Real title/)
    assert.deepEqual(toasts, [['ok', 'statsE.TodoItem.copiedMsg']])
  })

  test('copyTaskFull: a failed save or a vanished task toasts the copy failure instead of copying', async () => {
    const copied = []
    const toasts = []
    const base = () => ({
      e: { taskId: 't1' },
      flushSave: () => Promise.resolve(false),
      saveFailed: true,
      task: { taskId: 't1', taskContent: 'x' },
      subList: [], imgList: [], fileList: [], curCat: null,
      $store: { getters: { 'projectV2/byId': () => null, 'projectV2/forTask': () => null } },
      tomatoEstimateN: 0, tomatoActual: 0, repeatCount: 0,
      $t: k => k,
      $message: { success: m => toasts.push(['ok', m]), error: m => toasts.push(['err', m]) }
    })
    try {
      await withClipboard(copied, () => copyTaskFull(base()))
      assert.deepEqual(toasts, [['err', 'statsE.TodoItem.copyFailMsg']], 'saveFailed=true must not copy a stale snapshot')
      assert.equal(copied.length, 0)
      // task row missing from the store: same failure toast
      const ctx2 = base()
      ctx2.flushSave = () => Promise.resolve(true)
      ctx2.saveFailed = false
      ctx2.task = null
      await withClipboard(copied, () => copyTaskFull(ctx2))
      assert.equal(toasts.length, 2)
      assert.equal(toasts[1][0], 'err')
    } catch (e) {
      assert.fail(e && e.message)
    }
  })
})

describe("repeat-sentinel-delete-guard", () => {
  const isRepeatTask = __u3_isRepeatTask
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

  function extractBlock (src, anchor) {
    const open = src.indexOf('{', src.indexOf(anchor))
    assert.ok(open > -1, 'anchor found: ' + anchor)
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
    }
    assert.ok(false, 'block closed: ' + anchor)
  }

  test('isRepeatTask predicate: legacy null sentinel is not a repeat', () => {
    assert.equal(isRepeatTask({ repeatId: 'null' }), false, "legacy 'null' sentinel is a plain task")
    assert.equal(isRepeatTask({ repeatId: null }), false)
    assert.equal(isRepeatTask({ repeatId: '' }), false)
    assert.equal(isRepeatTask({}), false)
    assert.equal(isRepeatTask(null), false)
    assert.equal(isRepeatTask({ repeatId: 'r1' }), true, 'a real repeatId is a repeat')
  })

  test('DepView.quickDelete routes sentinel tasks to plain delete, real repeats to the modal', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/DepView.vue'), 'utf8')
    const body = extractBlock(src, 'quickDelete (t)')
    const fn = new Function('isRepeatTask', 'deleteWithUndo',
      'return function quickDelete (t) {' + body + '}')
    const calls = { modal: [], plain: [] }
    const store = { commit (type, id) { calls.modal.push([type, id]) } }
    const fakeThis = {
      $store: store,
      rawOf: (t) => t.raw
    }
    const deleteWithUndo = (ctx, st, todo) => { calls.plain.push(todo.taskId) }

    // plain task wearing the legacy 'null' sentinel: plain delete, NOT the repeat modal
    fn(isRepeatTask, deleteWithUndo).call(fakeThis, { raw: { taskId: 't1', repeatId: 'null' } })
    assert.deepEqual(calls.modal, [], "'null' sentinel must not open RepeatDeleteModal")
    assert.deepEqual(calls.plain, ['t1'], "'null' sentinel goes through deleteWithUndo")

    // real repeating instance: RepeatDeleteModal route
    fn(isRepeatTask, deleteWithUndo).call(fakeThis, { raw: { taskId: 't2', repeatId: 'r1' } })
    assert.deepEqual(calls.modal, [['ui/askRepeatDelete', 't2']], 'real repeatId opens the repeat-delete modal')
  })

  test('EditPanel.isRepeat uses the shared predicate (sentinel is not a repeat)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/EditPanel.vue'), 'utf8')
    const body = extractBlock(src, 'isRepeat ()')
    const fn = new Function('isRepeatTask', 'return function isRepeat () {' + body + '}')
    assert.equal(fn(isRepeatTask).call({ e: { repeatId: 'null' } }), false, "'null' sentinel task is not a repeat in the edit panel")
    assert.equal(fn(isRepeatTask).call({ e: { repeatId: 'r9' } }), true)
    assert.equal(fn(isRepeatTask).call({ e: null }), false)
  })
})

describe("todobox-batch-undo-snapshot", () => {
  const require = createRequire(import.meta.url)

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const BOX_SFC = path.join(ROOT, 'renderer/js/views/TodoBoxView.vue')

  let cleanupGlobals = () => {}

  function loadScript (sfcPath, deps) {
    const src = fs.readFileSync(sfcPath, 'utf8')
    const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, sfcPath + ': <script> block not found')
    const code = m[1]
      .replace(/^\s*import\s+[^]+?$/gm, '')
      .replace(/\bas\s+any\b/g, '')
      // TodoBoxView carries general TS casts too (tbTriggerKey: `e.currentTarget as HTMLElement`);
      // a bare `as` identifier only exists as a TS assertion in this codebase (English comments
      // keep working — stripping a word inside a comment cannot break syntax)
      .replace(/\bas\s+[A-Za-z_$][\w$]*(?:\.[\w$]+)*\b/g, '')
      .replace(/:\s*any(?=[\s,)\]=;])/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    const names = Object.keys(deps)
    const prelude = names.map(n => `const ${n} = deps[${JSON.stringify(n)}]`).join('\n')
    return new Function('deps', prelude + '\n' + code)(deps)
  }

  beforeAll(() => {
    const { JSDOM } = require('jsdom')
    const g = globalThis
    const prev = g.window || {}
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
    const w = dom.window
    for (const k of ['dayjs', 'pinyinPro', 'VueI18n', 'localStorage']) {
      if (prev[k] != null) { try { w[k] = prev[k] } catch { /* read-only on the dom window */ } }
    }
    const setGlobal = (k, v) => {
      try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
    }
    for (const [k, v] of Object.entries({
      window: w, document: w.document, navigator: w.navigator,
      HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, SVGElement: w.SVGElement,
      CustomEvent: w.CustomEvent, KeyboardEvent: w.KeyboardEvent
    })) setGlobal(k, v)
    cleanupGlobals = () => {
      for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'CustomEvent', 'KeyboardEvent']) {
        try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
      }
      dom.window.close()
    }
  })

  afterAll(() => { cleanupGlobals() })

  function buildHarness () {
    const TODAY0 = Number(new Date(new Date().toDateString()).getTime()) // local midnight, like window.dayjs().startOf('day')
    const state = {
      todo: { todoList: [], initError: null },
      settings: { todoBoxSortMethod: 'created', todoBoxSortOrder: 'desc', todoBoxCategoryId: -1 },
      ui: { rightSidebarTodoEdit: false },
      category: { list: [{ categoryId: 100001, categoryName: '工作', categoryColor: '#4076C4', delete: false }] }
    }
    const captured = []
    const deps = {
      taskContextMenu: () => {},
      DEFAULT_CAT_COLOR: '#bfbfbf',
      toggleCompleteWithUndo: () => {},
      // capture instead of toast: the defect IS what lands in snap / what revertOf writes back
      batchMoveWithUndo: (vm, opts) => { captured.push(opts) },
      isRepeatTask: () => false,
      getEstimate: () => 0,
      estimateTier: () => 0,
      crossDayMovePatch: undefined, // filled below with the REAL module functions
      crossDayRevertPatch: undefined,
      EmptyState: { render: () => null },
      roleButtonActivate: fn => fn,
      roleCheckboxActivate: fn => fn
    }
    return { TODAY0, state, captured, deps }
  }

  async function mountBox ({ state, deps }) {
    const crossDay = await import('../../../renderer/js/utils/crossDayMove.js')
    const core = await import('../../../renderer/js/utils/core.js')
    deps.crossDayMovePatch = crossDay.crossDayMovePatch
    deps.crossDayRevertPatch = crossDay.crossDayRevertPatch
    deps.DEFAULT_CAT_COLOR = core.DEFAULT_CAT_COLOR
    const Comp = loadScript(BOX_SFC, deps)
    const Vue = require('vue')
    // fake store: updateTodoFields mimics the REAL upsertLocal in-place Object.assign — the
    // in-place semantic is the regression under test
    const store = {
      state,
      getters: { 'category/byId': () => () => null },
      async dispatch (type, payload) {
        if (type === 'todo/updateTodoFields') {
          const { taskId, patch } = payload
          const row = state.todo.todoList.find(t => t.taskId === taskId)
          if (row) Object.assign(row, patch) // in-place, like store/todo.js upsertLocal
          return row
        }
        return null
      },
      commit () {}
    }
    const app = Vue.createApp(Comp)
    const props = {
      $t: (key, params) => key + (params ? ':' + JSON.stringify(params) : ''),
      $announce: () => {},
      $message: { success () {}, error () {}, warning () {}, closeAll () {} },
      $route: { name: 'todo-list-todo-box', params: {} },
      $store: store
    }
    for (const [k, v] of Object.entries(props)) app.config.globalProperties[k] = v
    const host = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(host)
    const vm = app.mount(host)
    return vm
  }

  const seed = state => {
    state.todo.todoList.push(
      { taskId: 't1', taskContent: 'U批量甲', dayStart: 0, todoTime: 0, categoryId: 0, complete: false, delete: false },
      { taskId: 't2', taskContent: 'U批量乙', dayStart: 0, todoTime: 0, categoryId: 0, complete: false, delete: false }
    )
  }

  test('batch-undo: batchToday snapshots PRE-dispatch values, and the revert closure restores the undated state', async () => {
    const h = buildHarness()
    const vm = await mountBox(h)
    seed(h.state)
    vm.checkedIds = ['t1', 't2']
    await vm.batchToday()

    // rows moved to today
    assert.equal(h.state.todo.todoList[0].dayStart, h.TODAY0, 'move applied')
    assert.equal(h.state.todo.todoList[0].todoTime, h.TODAY0, 'no-time task anchored to the new day')
    // THE FIX UNDER TEST: the snapshot must hold the OLD (undated) values, not the post-dispatch ones
    const opts = h.captured[h.captured.length - 1]
    assert.equal(opts.snap.length, 2)
    assert.deepEqual(opts.snap[0].revert, { dayStart: 0, todoTime: 0 },
      'revert must be the pre-dispatch snapshot — the old code recorded the NEW values here')

    // drive the REAL revert closure: undo restores the undated state
    await opts.revertOf(opts.snap[0])
    await opts.revertOf(opts.snap[1])
    assert.equal(h.state.todo.todoList[0].dayStart, 0, 'undo restores dayStart 0')
    assert.equal(h.state.todo.todoList[0].todoTime, 0, 'undo restores todoTime 0')
  })

  test('batch-undo: a second apply/undo pair does not double-apply', async () => {
    const h = buildHarness()
    const vm = await mountBox(h)
    seed(h.state)
    for (let round = 0; round < 2; round++) {
      vm.checkedIds = ['t1', 't2']
      await vm.batchToday()
      assert.equal(h.state.todo.todoList[0].dayStart, h.TODAY0, `round ${round}: moved to today`)
      const opts = h.captured[h.captured.length - 1]
      assert.deepEqual(opts.snap[0].revert, { dayStart: 0, todoTime: 0 },
        `round ${round}: snapshot still the pristine undated pair (no drift from the previous undo)`)
      await opts.revertOf(opts.snap[0])
      await opts.revertOf(opts.snap[1])
      assert.equal(h.state.todo.todoList[0].dayStart, 0, `round ${round}: undo restored`)
      assert.equal(h.state.todo.todoList[0].todoTime, 0, `round ${round}: undo restored todoTime`)
    }
  })

  test('batch-undo: batchCat snapshots the PRE-dispatch categoryId', async () => {
    const h = buildHarness()
    const vm = await mountBox(h)
    seed(h.state)
    vm.checkedIds = ['t1']
    await vm.batchCat(100001)
    assert.equal(h.state.todo.todoList[0].categoryId, 100001, 'move applied')
    const opts = h.captured[h.captured.length - 1]
    assert.deepEqual(opts.snap, [{ id: 't1', categoryId: 0 }],
      'snapshot must hold the pre-dispatch categoryId 0 (the old code recorded 100001 here — silent no-op undo)')
    await opts.revertOf(opts.snap[0])
    assert.equal(h.state.todo.todoList[0].categoryId, 0, 'undo restores 未分类')
  })

  test('batch-undo: a dispatch failure must not leave a phantom undo entry', async () => {
    const h = buildHarness()
    const vm = await mountBox(h)
    seed(h.state)
    // make t2's dispatch throw (dead row mid-batch) — per-row isolation keeps t1 moving
    const realDispatch = vm.$store.dispatch
    vm.$store.dispatch = async (type, payload) => {
      if (type === 'todo/updateTodoFields' && payload.taskId === 't2') throw new Error('dead row')
      return realDispatch(type, payload)
    }
    vm.checkedIds = ['t1', 't2']
    await vm.batchToday()
    const opts = h.captured[h.captured.length - 1]
    assert.deepEqual(opts.snap.map(s => s.id), ['t1'], 'failed row popped from the undo snapshot')
    assert.deepEqual(opts.snap[0].revert, { dayStart: 0, todoTime: 0 })
  })
})

describe("todobox-sort-no-due-option", () => {
  const buildViews = __u5_buildViews
  const require = createRequire(import.meta.url)

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const BOX_SFC = path.join(ROOT, 'renderer/js/views/TodoBoxView.vue')

  let cleanupGlobals = () => {}

  function loadScript (sfcPath, deps) {
    const src = fs.readFileSync(sfcPath, 'utf8')
    const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
    assert.ok(m, sfcPath + ': <script> block not found')
    const code = m[1]
      .replace(/^\s*import\s+[^]+?$/gm, '')
      .replace(/\bas\s+any\b/g, '')
      .replace(/\bas\s+[A-Za-z_$][\w$]*(?:\.[\w$]+)*\b/g, '')
      .replace(/:\s*any(?=[\s,)\]=;])/g, '')
      .replace(/export\s+default\s*\{/, 'return {')
    const names = Object.keys(deps)
    const prelude = names.map(n => `const ${n} = deps[${JSON.stringify(n)}]`).join('\n')
    return new Function('deps', prelude + '\n' + code)(deps)
  }

  beforeAll(() => {
    const { JSDOM } = require('jsdom')
    const g = globalThis
    const prev = g.window || {}
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
    const w = dom.window
    for (const k of ['dayjs', 'pinyinPro', 'VueI18n', 'localStorage']) {
      if (prev[k] != null) { try { w[k] = prev[k] } catch { /* read-only on the dom window */ } }
    }
    const setGlobal = (k, v) => {
      try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
    }
    for (const [k, v] of Object.entries({
      window: w, document: w.document, navigator: w.navigator,
      HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, SVGElement: w.SVGElement,
      CustomEvent: w.CustomEvent, KeyboardEvent: w.KeyboardEvent
    })) setGlobal(k, v)
    cleanupGlobals = () => {
      for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'CustomEvent', 'KeyboardEvent']) {
        try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
      }
      dom.window.close()
    }
  })

  afterAll(() => { cleanupGlobals() })

  function buildHarness (sortMethod) {
    const state = {
      todo: { todoList: [], initError: null },
      settings: { todoBoxSortMethod: sortMethod, todoBoxSortOrder: 'desc', todoBoxCategoryId: -1 },
      ui: { rightSidebarTodoEdit: false },
      category: { list: [] }
    }
    const deps = {
      taskContextMenu: () => {},
      DEFAULT_CAT_COLOR: '#bfbfbf',
      toggleCompleteWithUndo: () => {},
      batchMoveWithUndo: () => {},
      isRepeatTask: () => false,
      getEstimate: () => 0,
      estimateTier: () => 0,
      crossDayMovePatch: () => ({}),
      crossDayRevertPatch: () => ({}),
      EmptyState: { render: () => null },
      roleButtonActivate: fn => fn,
      roleCheckboxActivate: fn => fn
    }
    return { state, deps }
  }

  function mountBox ({ state, deps }) {
    const Comp = loadScript(BOX_SFC, deps)
    const Vue = require('vue')
    const store = { state, getters: {}, async dispatch () { return null }, commit () {} }
    const app = Vue.createApp(Comp)
    const props = {
      $t: (key) => key, // label keys asserted verbatim
      $announce: () => {},
      $message: { success () {}, error () {}, warning () {}, closeAll () {} },
      $route: { name: 'todo-list-todo-box', params: {} },
      $store: store
    }
    for (const [k, v] of Object.entries(props)) app.config.globalProperties[k] = v
    const host = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(host)
    return app.mount(host)
  }

  test('the box sort dropdown no longer offers 按截止日期 (undated rows have no due to sort by)', () => {
    const h = buildHarness('created')
    const vm = mountBox(h)
    const values = vm.sortMethodOptions.map(o => o.value)
    assert.deepEqual(values, ['created', 'difficulty'],
      "the box holds only undated rows — a 'due' option duplicates 按创建时间 and must not be offered")
  })

  test('a legacy persisted todoBoxSortMethod "due" labels as 按创建时间, not the raw key', () => {
    const h = buildHarness('due')
    const vm = mountBox(h)
    assert.equal(vm.sortMethodLabel, 'statsC.TodoBox.sortByCreate',
      "a persisted 'due' must not leak the raw key into the closed dropdown trigger")
  })

  test('legacy persisted "due" sorts the box by createTime (created contract)', async () => {
    const settings = (await import('../../../renderer/js/store/settings.js')).default
    const T = over => ({
      taskId: 't' + Math.random().toString(36).slice(2),
      taskContent: '任务', dayStart: 0, todoTime: 0, createTime: Date.now(),
      updateTime: Date.now(), complete: false, delete: false, taskSort: 0,
      ...over
    })
    const todoState = {
      todoList: [
        T({ taskId: 'd2', todoTime: 200, createTime: 1 }),
        T({ taskId: 'd1', todoTime: 300, createTime: 2 }),
        T({ taskId: 'd3', todoTime: 100, createTime: 3 })
      ],
      recycleList: [], undoStack: [], redoStack: []
    }
    // no store plumbing: buildViews is a pure (state, settings) function — the same call the getter makes
    const boxSettings = { ...settings.state, recycleBinAutoDeleteDays: 30, todoBoxCategoryId: -1, todoBoxSortMethod: 'due', todoBoxSortOrder: 'asc' }
    const v = buildViews(todoState, boxSettings)
    const byCreated = v.todoBox.map(t => t.createTime)
    assert.deepEqual(byCreated, [...byCreated].sort((a, b) => a - b),
      "legacy 'due' must sort by createTime (the created contract) — the old case honored orphaned drifted todoTime that DB hydration never produces")
  })
})
