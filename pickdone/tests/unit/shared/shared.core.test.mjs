// Consolidated unit suite (shared, 6 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { validateCategoryStructure as __u1_validateCategoryStructure } from "../../../shared/category-structure.mjs"
import { localDayKey as __u2_localDayKey } from "../../../shared/date-key.mjs"
import __u3_dayjs from "dayjs"
import { parseChineseNaturalDate as __u3_parseChineseNaturalDate } from "../../../shared/nl-date-core.mjs"
import { CONTROL_RE as __u4_CONTROL_RE, sanitizeText as __u4_sanitizeText, stripDangerous as __u4_stripDangerous, sanitizeMultiline as __u4_sanitizeMultiline } from "../../../shared/sanitize-text.mjs"
import { SETTINGS_MANIFEST as __u5_SETTINGS_MANIFEST, SECRET_KEYS as __u5_SECRET_KEYS } from "../../../shared/settings-manifest.mjs"

describe("audit-rotate-cap-content-surrogate-safe", () => {
  const require = createRequire(import.meta.url)
  const { capContent, CONTENT_CAP } = require('../../../shared/audit-rotate.cjs')

  const hasLoneSurrogate = s => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

  test('capContent: astral-heavy content truncates whole code points (no lone surrogates)', () => {
    // 60 emoji code points = 120 UTF-16 units; the old slice(0,50) cut mid-pair at index 50
    const emoji = '\u{1F680}'.repeat(60)
    const capped = capContent(emoji)
    assert.ok(capped.length > 0)
    assert.ok(!hasLoneSurrogate(capped), 'capped output must not contain lone surrogates')
    // the prefix before the '…(N chars)' marker is whole emoji code points
    const prefix = capped.split('…(')[0]
    assert.equal(Array.from(prefix).length, CONTENT_CAP)
    assert.ok(prefix.startsWith('\u{1F680}'.repeat(CONTENT_CAP)))
  })

  test('capContent: mixed BMP + astral text truncates on code-point boundaries', () => {
    // 'a' + 60 emoji: code point 0 is BMP, the rest astral — a code-unit cut would split emoji 25
    const s = 'a' + '\u{1F4A9}'.repeat(60)
    const capped = capContent(s)
    const prefix = capped.split('…(')[0]
    assert.ok(!hasLoneSurrogate(prefix))
    assert.equal(Array.from(prefix).length, CONTENT_CAP)
    assert.equal(prefix, 'a' + '\u{1F4A9}'.repeat(CONTENT_CAP - 1))
  })

  test('capContent: short content passes through unchanged; marker still reports true length', () => {
    assert.equal(capContent('short'), 'short')
    const long = '\u{1F3AF}'.repeat(CONTENT_CAP + 1)
    const capped = capContent(long)
    assert.ok(capped.endsWith(`(${(CONTENT_CAP + 1) * 2} chars)`), 'marker counts UTF-16 length as before')
  })
})

describe("category-structure-guards", () => {
  const validateCategoryStructure = __u1_validateCategoryStructure
  /** findRow over a small id -> row map (rows carry the normalized view shape). */
  const finderOf = rows => id => rows.find(r => r.id === id) || null

  const FOLDERS = [
    { id: 'f1', isFolder: true, deleted: false, parentId: null },
    { id: 'f2', isFolder: true, deleted: false, parentId: 'f1' }
  ]

  test('a top-level category or a category under a live folder is legal (null)', () => {
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: null }, finderOf(FOLDERS)), null)
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f1' }, finderOf(FOLDERS)), null)
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false }, null), null, 'no parentId at all')
  })

  test('no parent id (null / empty string / 0) short-circuits to legal', () => {
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: null }, () => null), null)
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: '' }, () => null), null)
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 0 }, () => null), null, '0 is "no parent"')
  })

  test('self-parent is the simplest cycle', () => {
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c1' }, finderOf(FOLDERS))
    assert.equal(e.code, 'CATEGORY_CYCLE')
    assert.ok(e.message.length > 0, 'a structured message rides the code')
  })

  test('a cycle through the ancestor chain is detected by the upward walk', () => {
    // c1 -> f2 -> f1 -> c1: the cycle is behind the direct parent, not the parent itself.
    const rows = [
      { id: 'c1', isFolder: false, deleted: false, parentId: 'f2' },
      { id: 'f2', isFolder: true, deleted: false, parentId: 'f1' },
      { id: 'f1', isFolder: true, deleted: false, parentId: 'c1' }
    ]
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f2' }, finderOf(rows))
    assert.equal(e.code, 'CATEGORY_CYCLE', 'the cycle is the more specific error (CLI move order)')
  })

  test('a parent id with no row at all is deliberately allowed through (buffered sync children)', () => {
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'ghost' }, finderOf(FOLDERS)), null)
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'ghost' }, null), null, 'no finder at all too')
  })

  test('a tombstoned parent row is refused (the dangling-reference bug this module exists to stop)', () => {
    const rows = [{ id: 'f1', isFolder: true, deleted: true, parentId: null }]
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'f1' }, finderOf(rows))
    assert.equal(e.code, 'CATEGORY_NOT_FOUND')
  })

  test('a category may only nest inside a folder', () => {
    const rows = [{ id: 'c0', isFolder: false, deleted: false, parentId: null }]
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c0' }, finderOf(rows))
    assert.equal(e.code, 'CATEGORY_NOT_FOLDER')
  })

  test('folders are roots only: a nested folder is refused', () => {
    const e = validateCategoryStructure({ id: 'f3', isFolder: true, parentId: 'f1' }, finderOf(FOLDERS))
    assert.equal(e.code, 'CATEGORY_NESTED_FOLDER')
  })

  test('ids are compared string-wise so number/string shapes never false-positive', () => {
    // Row ids as numbers (app shape), parentId as string (JSON shape) — and vice versa.
    const rows = [{ id: 42, isFolder: true, deleted: false, parentId: null }]
    assert.equal(validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 42 }, finderOf(rows)), null)
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'c1' }, finderOf([{ id: 'c1', isFolder: true, deleted: false, parentId: null }]))
    assert.equal(e.code, 'CATEGORY_CYCLE', 'self-cycle via number/string id equality')
  })

  test('a deleted row deeper in the ancestor chain stops the cycle walk safely', () => {
    // The walk breaks on a deleted ancestor instead of looping forever on a malformed chain.
    const rows = [
      { id: 'a', isFolder: true, deleted: true, parentId: 'a' } // malformed: deleted self-parent
    ]
    const e = validateCategoryStructure({ id: 'c1', isFolder: false, parentId: 'a' }, finderOf(rows))
    assert.equal(e.code, 'CATEGORY_NOT_FOUND', 'the deleted direct parent is refused')
  })
})

describe("date-key-invalid-input", () => {
  const localDayKey = __u2_localDayKey
  test('an invalid Date instance no longer yields the NaN-NaN-NaN key', () => {
    const bad = new Date('not-a-date')
    assert.equal(Number.isNaN(bad.getTime()), true, 'fixture is genuinely an invalid Date')
    assert.equal(localDayKey(bad), '1970-01-01', 'invalid Date falls back to the epoch-0 path')
  })

  test('a non-numeric input still falls back to the epoch-0 key (existing contract)', () => {
    assert.equal(localDayKey(undefined), '1970-01-01')
    assert.equal(localDayKey('garbage'), '1970-01-01')
  })

  test('valid Date and ms-timestamp keys are unchanged by the guard', () => {
    assert.equal(localDayKey(new Date(2026, 11, 5, 14, 30)), '2026-12-05')
    // epoch-0 itself reads 1970-01-01 in the local timezone (the guard's fallback target)
    assert.equal(localDayKey(new Date(0)), '1970-01-01')
  })
})

describe("nl-date-core-lingchen-midnight", () => {
  const dayjs = __u3_dayjs
  const parseChineseNaturalDate = __u3_parseChineseNaturalDate
  const base = dayjs('2026-11-26T10:00:00')

  test('凌晨12点 maps to 00:00 of the anchored day', () => {
    const r = parseChineseNaturalDate('11月26日凌晨12点提交', base)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:00', '凌晨12点 = midnight, not noon')
  })

  test('凌晨12点半 maps to 00:30', () => {
    const r = parseChineseNaturalDate('11月26日凌晨12点半', base)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:30')
  })

  test('凌晨1..11点 keep their early-morning hours (no regression)', () => {
    const r1 = parseChineseNaturalDate('11月26日凌晨1点', base)
    assert.equal(r1.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 01:00')
    const r7 = parseChineseNaturalDate('11月26日凌晨7点半', base)
    assert.equal(r7.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 07:30')
    const r11 = parseChineseNaturalDate('11月26日凌晨11点', base)
    assert.equal(r11.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 11:00')
  })

  test('晚上12点 midnight rule is untouched', () => {
    const r = parseChineseNaturalDate('11月26日晚上12点', base)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-11-26 00:00')
  })
})

describe("sanitize-text-del-c1-control-strip", () => {
  const CONTROL_RE = __u4_CONTROL_RE
  const sanitizeText = __u4_sanitizeText
  const stripDangerous = __u4_stripDangerous
  const sanitizeMultiline = __u4_sanitizeMultiline
  test('CONTROL_RE: DEL (U+007F) is stripped', () => {
    assert.equal('a\u007Fb'.replace(CONTROL_RE, ''), 'ab')
  })

  test('CONTROL_RE: C1 controls (U+0080-U+009F) are stripped', () => {
    assert.equal('a\u0080\u009B\u009Fb'.replace(CONTROL_RE, ''), 'ab')
    // every single C1 code point
    let s = ''
    for (let c = 0x80; c <= 0x9f; c++) s += String.fromCharCode(c) + 'x'
    assert.equal(s.replace(CONTROL_RE, ''), 'x'.repeat(32))
  })

  test('CONTROL_RE: legacy coverage is preserved (tighten-only)', () => {
    assert.equal('a\u0000\u001Fb'.replace(CONTROL_RE, ''), 'ab')
    assert.equal('to\u202Edo\u2066evil\u200F!'.replace(CONTROL_RE, ''), 'todoevil!')
    assert.equal('a\uFEFFb'.replace(CONTROL_RE, ''), 'ab')
    // visible printable text (incl. adjacent U+00A0 nbsp, which is NOT in the class) is untouched
    assert.equal('hello world'.replace(CONTROL_RE, ''), 'hello world')
    assert.equal('caf\u00E9 \u00A0ok'.replace(CONTROL_RE, ''), 'caf\u00E9 \u00A0ok')
  })

  test('sanitizeText / stripDangerous strip DEL and C1 too', () => {
    assert.equal(sanitizeText('todo\u007Fnext\u0093step'), 'todonextstep')
    assert.equal(stripDangerous('title\u0081here\u007F'), 'titlehere')
  })

  test('sanitizeMultiline keeps its newline-preserving shape (C0 stripped, layout intact)', () => {
    // MULTILINE_CONTROL_RE (the sibling rule keeping \n) is intentionally unchanged by this fix —
    // only CONTROL_RE consumers (sanitizeText/stripDangerous) tighten.
    assert.equal(sanitizeMultiline('line1\u0000\nline2'), 'line1\nline2')
  })

  test('sanitizeText: clean text is unchanged and clamping still works (no behavior drift)', () => {
    assert.equal(sanitizeText('plain task'), 'plain task')
    assert.equal(sanitizeText('abc', 2), 'ab')
  })
})

describe("settings-manifest-contract", () => {
  const SETTINGS_MANIFEST = __u5_SETTINGS_MANIFEST
  const SECRET_KEYS = __u5_SECRET_KEYS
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
})
