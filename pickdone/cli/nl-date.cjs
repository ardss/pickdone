/**
 * CLI natural-language date parsing — thin shell over the shared core
 * (shared/nl-date-core.mjs, architecture review item 5). The Chinese rule set
 * lives in the core, shared verbatim with renderer/js/utils/nlDate.js; the
 * renderer additionally carries the English NL branch there.
 * The CLI pins the Chinese full-date label format; renderer passes its
 * locale-aware FMT.cnFull per call.
 * The core is dependency-free ESM loaded via require(esm) (Node >= 22.12);
 * this shell owns the dayjs default base and its isoWeek plugin extension.
 */
const dayjs = require('dayjs')
try { dayjs.extend(require('./dayjs-plugin-isoWeek.js')) } catch (e) { /* degrade to default week start when the plugin is missing */ }

const { parseChineseNaturalDate, peelEnglishTime } = require('../shared/nl-date-core.mjs')

function parseNaturalDate (text, base = dayjs()) {
  const raw = String(text || '').trim()
  if (!raw) return { date: null, label: '', restText: '' }
  // [W94 F3] English time phrases (3pm / 3:30pm / 15:00) peel before the Chinese core —
  // the core's TIME_RE only knows Chinese clock phrases, so "明天 3pm" used to leave the
  // am/pm token stranded in the title. Same mixed-input contract as the renderer's
  // CJK+English dispatch (renderer/js/utils/nlDate.js); the shared peel carries the W88
  // conservative guard (digit boundaries + time-context window).
  const peeled = peelEnglishTime(raw)
  if (!peeled.hasTime) return parseChineseNaturalDate(raw, base, 'YYYY年M月D日')
  const cnResult = parseChineseNaturalDate(peeled.text, base, 'YYYY年M月D日')
  const d = cnResult.date || base.startOf('day')
  const hhmm = String(peeled.h).padStart(2, '0') + ':' + String(peeled.min).padStart(2, '0')
  return {
    date: d.hour(peeled.h).minute(peeled.min).second(0),
    label: (cnResult.label ? cnResult.label + ' ' : '') + hhmm,
    restText: cnResult.restText
  }
}

module.exports = { parseNaturalDate }
