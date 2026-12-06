/**
 * W77-F3 hygiene batch — regression pins for five rot fixes (2026-11-22):
 *   P1  i18n rot: the dead `previewSuffix` locale key (empty string in BOTH D shards) and its
 *       dead `{{ $t('statsD.RepeatModal.previewSuffix') }}` interpolation in RepeatModal.vue
 *       are removed — the prefix alone carries the meaning, and the i18n gate cannot see
 *       empty-string slots.
 *   P2  boot-contract.test.mjs: the tautological assert
 *       (`firstRead === -1 || firstRead === iso || firstRead === fallback || firstRead > -1`
 *       — always true) is gone; the real ordering pins (iso/fallback < consumer < mount) remain.
 *   P3  header rot: dw2-taskmenu-copy-guard.test.mjs no longer claims a TodoItem.vue "twin
 *       implementation" (maint-0925 A16 removed it; taskMenu.js is the sole copy site), and
 *       misc-ipc-domain-fixes.test.mjs's header lists only the three actually-covered sites.
 *   P4  tmp fossil family: the sweeper manifests (tests/lib/tmp-dir.mjs FAMILY_FALLBACK and
 *       cli/env-clean.js TEST_TMP_FAMILY — a hand-synced pair across the ESM/CJS boundary)
 *       now cover `.tmp-` prefixed fixture orphans, the family that leaked two repo-tree
 *       fossil dirs (.tmp-gate-golden-i18n-nonascii-*, .tmp-w36-i18n-mixed-*).
 *
 * Run: node --test pickdone/tests/unit/cli/locale-and-sweeper-hygiene.test.mjs (formerly w77-f3-hygiene.test.mjs)
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('P1 previewSuffix key is absent from both D locale shards', () => {
  for (const shard of ['en-US-D.js', 'zh-CN-D.js']) {
    const src = read(`renderer/js/i18n/locales/${shard}`)
    assert.ok(!src.includes('previewSuffix'), `${shard} must not carry the dead previewSuffix key`)
    assert.ok(src.includes('previewPrefix'), `${shard} must keep the load-bearing previewPrefix`)
  }
})

test('P1 RepeatModal.vue no longer interpolates the dead previewSuffix slot', () => {
  const src = read('renderer/js/components/RepeatModal.vue')
  assert.ok(!src.includes('previewSuffix'), 'RepeatModal.vue must not reference previewSuffix')
  assert.ok(src.includes('previewPrefix'), 'RepeatModal.vue must keep the previewPrefix interpolation')
})

test('P2 boot-contract.test.mjs no longer contains the tautological firstRead assert', () => {
  const src = read('tests/unit/renderer/boot-contract.test.mjs')
  assert.ok(!src.includes("firstRead === -1 || firstRead === iso || firstRead === fallback || firstRead > -1"),
    'the always-true sanity assert must stay deleted')
  // The real ordering pins must still be present.
  assert.ok(src.includes('iso < consumer'), 'isoWeek-before-consumer pin retained')
  assert.ok(src.includes('fallback < consumer'), 'fallback-before-consumer pin retained')
})

test('P3 dw2-taskmenu-copy-guard header names taskMenu.js as the sole copy site (no TodoItem twin claim)', () => {
  const src = read('tests/unit/renderer/dw2-taskmenu-copy-guard.test.mjs')
  const header = src.slice(0, src.indexOf('*/'))
  assert.ok(header.includes('taskMenu.js'), 'header must cite taskMenu.js as the sole copy site')
  assert.ok(!/TodoItem\.vue's twin/i.test(header), 'header must not resurrect the deleted TodoItem.vue twin claim')
})

test('P3 misc-ipc-domain-fixes header lists only the three actually-covered sites', () => {
  const src = read('tests/unit/renderer/misc-ipc-domain-fixes.test.mjs')
  const header = src.slice(0, src.indexOf('*/'))
  for (const site of ['cli/lib-tomato.cjs', 'store/tomato.js', 'DepView.vue']) {
    assert.ok(header.includes(site), `header must cite covered site ${site}`)
  }
  assert.ok(!header.includes('main.js'), 'header must not claim main.js coverage')
  assert.ok(!header.includes('core.js'), 'header must not claim core.js coverage')
  assert.ok(!header.includes('db-sync-ops'), 'header must not claim db-sync-ops coverage')
})

test('P4 both sweeper manifests cover the .tmp- fixture orphan family (synced pair)', () => {
  const esm = read('tests/lib/tmp-dir.mjs')
  const cjs = read('cli/env-clean.js')
  assert.ok(esm.includes('|\\.tmp-|'), 'tmp-dir.mjs FAMILY_FALLBACK must include the .tmp- alternation')
  assert.ok(cjs.includes('|\\.tmp-|'), 'env-clean.js TEST_TMP_FAMILY must include the .tmp- alternation')
  // Behavioral check: both regexes actually match the observed fossil shapes and both forms
  // behave identically (the w29 hand-sync contract).
  const esmSrc = esm.match(/FAMILY_FALLBACK = (.+)$/m)[1]
  const cjsSrc = cjs.match(/TEST_TMP_FAMILY = (.+)$/m)[1]
  const esmRe = eval(esmSrc) // eslint-disable-line no-eval -- pinned literals in our own repo
  const cjsRe = eval(cjsSrc) // eslint-disable-line no-eval
  const fossilNames = [
    '.tmp-gate-golden-i18n-nonascii-GyIac4',
    '.tmp-w36-i18n-mixed-JI9vzH',
    '.tmp-gate-golden-foot-'
  ]
  for (const n of fossilNames) {
    assert.ok(esmRe.test(n) && cjsRe.test(n), `both manifests must match fossil ${n}`)
  }
  // Safety: the family must NOT claim real source-shaped names. (todo-src is NOT listed —
  // the pre-existing `todo-` alternation intentionally owns it; the w29 narrowing precedent
  // only guards the d/r enumerated families.)
  for (const safe of ['d1-tools', 'r42-notes', 'README.md']) {
    assert.ok(!esmRe.test(safe) && !cjsRe.test(safe), `family must not match non-fixture name ${safe}`)
  }
})

test('P4 env-clean.js collects stale repo-tree .tmp-* fixture dirs', () => {
  const src = read('cli/env-clean.js')
  assert.ok(src.includes(".startsWith('.tmp-')"), 'collectTargets must sweep repo-tree .tmp-* dirs')
})
