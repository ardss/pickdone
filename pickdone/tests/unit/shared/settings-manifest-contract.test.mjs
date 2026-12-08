/**
 * Unit tests for shared/settings-manifest.mjs, the CLI settings manifest single source. These are
 * SELF-CONSISTENCY contracts of the manifest data (cross-file drift gates live in the cli gates): every
 * family is disjoint, every ranged / enum / negative / secret key is declared in the right family, every
 * manifest-settable key has a documented effective default, and the blob-only family stays out of the
 * primitive families.
 * Run: node --test tests/unit/shared/settings-manifest-contract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SETTINGS_MANIFEST, SECRET_KEYS } from '../../../shared/settings-manifest.mjs'

const M = SETTINGS_MANIFEST
const settable = new Set([...M.boolean, ...M.number, ...Object.keys(M.enum), ...M.string])

test('the manifest families are disjoint: no key lives in two type families', () => {
  const seen = new Map()
  const dupes = []
  const familyKeys = {
    boolean: M.boolean,
    number: M.number,
    enum: Object.keys(M.enum),
    string: M.string
  }
  for (const [family, keys] of Object.entries(familyKeys)) {
    for (const k of keys) {
      if (seen.has(k)) dupes.push(k + ' in ' + seen.get(k) + ' and ' + family)
      seen.set(k, family)
    }
  }
  assert.deepEqual(dupes, [])
})

test('every enum value list is non-empty and unique per key', () => {
  for (const [k, values] of Object.entries(M.enum)) {
    assert.ok(Array.isArray(values) && values.length >= 2, `enum ${k} needs at least two options`)
    assert.equal(new Set(values).size, values.length, `enum ${k} options are unique`)
  }
})

test('every range entry keys a declared number key with a sane min <= max', () => {
  for (const [k, range] of Object.entries(M.ranges)) {
    assert.ok(M.number.includes(k), `range key ${k} must be a declared number key`)
    assert.ok(range.max > range.min, `range ${k} has min < max`)
  }
})

test('allowNegative keys are number keys whose documented default is negative', () => {
  for (const k of M.allowNegative) {
    assert.ok(M.number.includes(k), `${k} must be numeric`)
    assert.ok(M.defaults[k] < 0, `${k}'s default (${M.defaults[k]}) documents the negative domain (D19-DOM2 #5)`)
  }
})

test('every settable key has an effective default; defaults carry no unknown keys', () => {
  // defaults cover the CLI-settable primitive families only (blobOnly keys are object maps with
  // no primitive default — asserted separately below)
  const missing = [...settable].filter(k => !(k in M.defaults))
  assert.deepEqual(missing, [], 'B11/D19-DOM2 #6: settingsEffective must report the App-run default for every settable key')
  const unknown = Object.keys(M.defaults).filter(k => !settable.has(k))
  assert.deepEqual(unknown, [], 'a default without a manifest key would never be writable or readable')
})

test('blobOnly keys stay out of the primitive families (object maps managed by App UIs)', () => {
  for (const k of M.blobOnly) {
    assert.ok(!settable.has(k), `${k} must not be CLI-settable as a primitive`)
    assert.ok(k in M.defaults === false, `${k} is not reported through the primitive defaults`)
  }
})

test('secret keys are declared once and are not plain manifest keys (security keys are never settable)', () => {
  assert.deepEqual(new Set(SECRET_KEYS).size, SECRET_KEYS.length)
  for (const k of SECRET_KEYS) {
    assert.ok(!settable.has(k), `${k} must never be CLI-settable (SETTINGS_DENIED family)`)
  }
  assert.ok(SECRET_KEYS.every(k => k.startsWith('securityLock')), 'the secret family stays under the securityLock prefix enforced at ingress')
})

test('the enum defaults are members of their own enum families; boolean defaults are booleans; number defaults are numbers', () => {
  for (const [k, values] of Object.entries(M.enum)) {
    assert.ok(values.includes(M.defaults[k]), `default of enum ${k} (${M.defaults[k]}) must be a legal option`)
  }
  for (const k of M.boolean) assert.equal(typeof M.defaults[k], 'boolean', `boolean default ${k}`)
  for (const k of M.number) assert.equal(typeof M.defaults[k], 'number', `number default ${k} (${k}=${M.defaults[k]}) — the CLI used to write strings that failed the renderer's strict filters`)
  for (const k of M.string) assert.equal(typeof M.defaults[k], 'string', `string default ${k}`)
})
