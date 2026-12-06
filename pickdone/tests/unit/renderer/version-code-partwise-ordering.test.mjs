/**
 * [W87 F1] versionCodeOf must order monotonically across component widths. The old 2-digit-part
 * encoding inverted once a minor/patch component reached 100: 1.9.100 (0109100) outranked
 * 1.10.0 (011000). Fixed-width 3-digit parts preserve part-wise numeric order.
 *
 * Run: node --test tests/unit/renderer/version-code-partwise-ordering.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { versionCodeOf } from '../../../renderer/js/utils/core.js'

test('ordering holds for components >= 100 (the old inversion case)', () => {
  assert.ok(versionCodeOf('1.10.0') > versionCodeOf('1.9.100'), '1.10.0 ranks above 1.9.100')
  assert.ok(versionCodeOf('1.9.100') > versionCodeOf('1.9.99'), 'patch 100 ranks above patch 99')
  assert.ok(versionCodeOf('2.0.0') > versionCodeOf('1.999.999'), 'major dominates any lower major')
})

test('prerelease suffix is ignored; equal mains encode equal', () => {
  assert.equal(versionCodeOf('3.14.0-beta'), versionCodeOf('3.14.0'))
  assert.equal(versionCodeOf('3.14.0'), 3014000, '3-digit fixed-width encoding')
})

test('monotonic across a realistic upgrade chain', () => {
  const chain = ['0.9.9', '1.0.0', '1.0.10', '1.9.99', '1.10.0', '1.100.0', '2.0.0']
  const codes = chain.map(versionCodeOf)
  for (let i = 1; i < chain.length; i++) {
    assert.ok(codes[i] > codes[i - 1], `${chain[i]} ranks above ${chain[i - 1]}`)
  }
})
