/**
 * Natural-language date / quick-add rules:
 *
 *   [1] nlDate mixed CJK+English peel: a bare H:MM carries the same time-context guard the
 *       pure-English branch has, plus digit boundaries, so an illegal run ("明天 25:00 meet")
 *       cannot re-anchor the hour group to "5:00" and book a bogus 05:00 reminder with a mangled
 *       title; a legal bare H:MM with a time-context or date word is still consumed.
 *   [2] nlDate English branch: a numeric date match that FAILS range validation
 *       ("2026-13-45 next friday") falls through to month-name/weekday parsing instead of
 *       short-circuiting the whole chain; a VALID numeric date is untouched by the fall-through.
 *   [3] main.js quick-add hotkey: Ctrl+N outside editors requires plain Ctrl (no Shift/Alt),
 *       matching the z-branch modifier discipline; the in-editor guard still holds. Verified by
 *       extracting the real window keydown handler from main.js and dispatching synthetic events.
 *   [4] quickAddDate.submitRestText: under the explicit "no date" chip (pickedDate === 0) a
 *       consumed NL time is re-injected into the title as HH:mm ("明天3pm 买牛奶" → "买牛奶 15:00")
 *       instead of vanishing; the reminder stays 0 (no day to anchor it); every other
 *       pickedDate state keeps the restText contract.
 *
 * Run: node --test tests/unit/renderer/nl-date-mixed-time-guard-and-no-date-title.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

/* ---------- [1] mixed CJK+English bare H:MM guard ---------- */

test('mixed input with an illegal numeric run does not re-anchor to a bogus clock time', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-11-27T16:00:00')
  // the old peel matched "5:00" inside "25:00" → booked tomorrow 05:00 with restText "2 meet"
  const r = parseNaturalDate('明天 25:00 meet', base)
  assert.ok(r.date, 'the CJK date word still parses')
  assert.equal(r.date.hour(), 0, 'no bogus 05:00 reminder booked from an illegal 25:00')
  assert.ok(r.restText.includes('25:00'), 'the illegal token stays visible in restText, got ' + r.restText)
  const r2 = parseNaturalDate('今天 99:00 meet', base)
  assert.equal(r2.date.hour(), 0, 'no 09:00 re-anchored from "99:00"')
  assert.ok(r2.restText.includes('99:00'), 'the illegal token stays visible in restText')
  assert.ok(!/\d{2}:\d{2}/.test(r2.label), 'label never carries a time derived from an illegal run')
})

test('mixed input with a time-context or date word still consumes a legal bare H:MM', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-11-27T16:00:00') // Friday
  // legit phrasing documented by h7-bilingual-boundaries must keep working
  const r1 = parseNaturalDate('周五15:00', base)
  assert.equal(r1.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00', '周X + bare H:MM still consumed')
  const r2 = parseNaturalDate('明天 2:45 提醒', base)
  assert.equal(r2.date.format('YYYY-MM-DD HH:mm'), '2026-11-28 02:45', 'date word + bare H:MM still consumed')
  const r3 = parseNaturalDate('周五 15:00 吃饭', base)
  assert.equal(r3.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00')
  assert.equal(r3.restText, '吃饭')
})

/* ---------- [2] numeric-date range failure falls through ---------- */

test('an out-of-range numeric date does not suppress weekday parsing', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-11-27T10:00:00') // Friday
  const r = parseNaturalDate('2026-13-45 next friday', base)
  assert.ok(r.date, 'a date IS produced (was null before the fall-through)')
  assert.equal(r.date.format('YYYY-MM-DD'), '2026-12-04', 'next friday = 2026-12-04 from the Friday base')
  assert.equal(r.label, 'next friday')
  assert.ok(r.restText.includes('2026-13-45'), 'the impossible numeric token stays in the title')
  assert.ok(!r.restText.includes('next friday'), 'the consumed weekday phrase is stripped')
})

test('an out-of-range numeric date falls through to month-name parsing too', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-11-27T10:00:00')
  const r = parseNaturalDate('2026-13-45 jan 5', base)
  assert.ok(r.date, 'a date IS produced')
  assert.equal(r.date.format('YYYY-MM-DD'), '2027-01-05', 'bare Jan 5 rolls to next year (already past in 2026)')
  assert.ok(r.restText.includes('2026-13-45'))
})

test('a VALID numeric date is untouched by the fall-through', async () => {
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const base = dayjs('2026-11-27T16:00:00')
  const r = parseNaturalDate('2026-01-15 3pm', base)
  assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-01-15 15:00', 'valid numeric stays literal (explicit-year contract)')
  const r2 = parseNaturalDate('2026-01-15', base)
  assert.equal(r2.date.format('YYYY-MM-DD'), '2026-01-15')
})

/* ---------- [3] main.js quick-add hotkey modifier discipline ---------- */

function loadMainKeydownHandler () {
  const src = read('renderer/js/main.js')
  const anchor = "window.addEventListener('keydown', e => {"
  const start = src.indexOf(anchor)
  assert.ok(start > -1, 'window keydown handler found in main.js')
  const bodyStart = start + anchor.length
  // brace-match the handler body so the REAL shipped handler runs in the test
  let depth = 1
  let i = bodyStart
  while (depth > 0 && i < src.length) {
    const ch = src[i++]
    if (ch === '{') depth++
    else if (ch === '}') depth--
  }
  const inner = src.slice(bodyStart, i - 1)
  return new Function('focusQuickAdd', 'store', 'modalOpen', 'document', 'i18n', 'window',
    'return (' + 'e => {' + inner + '}' + ')')
}

function makeHotkeyCtx ({ inEditor = false } = {}) {
  const calls = { focused: 0, prevented: 0, dispatched: [] }
  const handler = loadMainKeydownHandler()(
    () => { calls.focused++ },
    { dispatch: p => { calls.dispatched.push(p); return Promise.resolve({ ok: true }) } },
    () => false,
    { activeElement: { tagName: inEditor ? 'INPUT' : 'BODY', isContentEditable: false } },
    { global: { t: k => k } },
    {}
  )
  const press = mods => {
    handler({ key: 'n', ctrlKey: true, shiftKey: !!mods.shift, altKey: !!mods.alt, preventDefault: () => { calls.prevented++ } })
  }
  return { calls, press }
}

test('plain Ctrl+N outside editors focuses quick-add', () => {
  const { calls, press } = makeHotkeyCtx()
  press({})
  assert.equal(calls.focused, 1, 'focusQuickAdd ran')
  assert.equal(calls.prevented, 1, 'default prevented')
})

test('Ctrl+Shift+N and Ctrl+Alt+N do not trigger quick-add outside editors', () => {
  const { calls, press } = makeHotkeyCtx()
  press({ shift: true })
  press({ alt: true })
  press({ shift: true, alt: true })
  assert.equal(calls.focused, 0, 'no focus steal for modified Ctrl+N combos')
  assert.equal(calls.prevented, 0)
})

test('the in-editor guard still holds for plain Ctrl+N', () => {
  const { calls, press } = makeHotkeyCtx({ inEditor: true })
  press({})
  assert.equal(calls.focused, 0, 'inside an input the hotkey stays inert')
})

/* ---------- [4] no-date chip re-injects the consumed NL time into the title ---------- */

test('submitRestText re-injects the stripped HH:mm under the explicit no-date chip', async () => {
  const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const parsed = parseNaturalDate('明天3pm 买牛奶', dayjs('2026-11-27T16:00:00'))
  assert.equal(parsed.restText, '买牛奶', 'parser contract: time stripped from restText (unchanged)')
  const title = submitRestText({ pickedDate: 0, parsed, raw: '明天3pm 买牛奶' })
  assert.equal(title, '买牛奶 15:00', 'the consumed time re-enters the title, got ' + title)
})

test('a pure date+time input under the no-date chip still yields the time as the title', async () => {
  const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
  const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
  const { dayjs } = await importMod('renderer/js/utils/core.js')
  const parsed = parseNaturalDate('明天3pm', dayjs('2026-11-27T16:00:00'))
  const title = submitRestText({ pickedDate: 0, parsed, raw: '明天3pm' })
  assert.equal(title, '15:00', 'nothing is lost even when restText is empty, got ' + title)
})

test('every other pickedDate state keeps the restText contract', async () => {
  const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
  const parsed = { restText: '买牛奶', label: '明天 15:00', date: {} }
  assert.equal(submitRestText({ pickedDate: null, parsed, raw: 'raw-x' }), '买牛奶', 'no chip: plain restText, no re-injection')
  assert.equal(submitRestText({ pickedDate: 1700000000000, parsed, raw: 'raw-x' }), '买牛奶', 'a picked day: plain restText, no re-injection')
  assert.equal(submitRestText({ pickedDate: 0, parsed: { restText: '买牛奶', label: '明天' }, raw: 'raw-x' }), '买牛奶', 'date-only parse: no time token to re-inject')
  assert.equal(submitRestText({ pickedDate: 0, parsed: null, raw: 'raw-x' }), 'raw-x', 'nothing parsed: raw')
  assert.equal(submitRestText({ pickedDate: null, parsed: { restText: '', label: '明天' }, raw: 'raw-x' }), 'raw-x', 'empty restText falls back to raw (no-date refusal contract intact)')
})

test('the no-date chip suppresses the reminder (time is title fidelity only)', async () => {
  const { reminderTsFromParse } = await importMod('renderer/js/utils/quickAddDate.js')
  const TS = 1700000000000
  assert.equal(reminderTsFromParse({ pickedDate: 0, parsed: { date: { valueOf: () => TS }, label: '明天 15:00' } }), 0,
    'a no-date task has no day to anchor a reminder to')
})
