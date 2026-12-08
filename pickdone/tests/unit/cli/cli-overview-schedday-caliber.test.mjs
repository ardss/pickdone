/**
 * CLI overview() keys every day bucket (today, overdue, upcoming7days, noDate) on the same
 * schedDay caliber as the renderer (dayStart || startOfDay(todoTime)): a pure-todoTime row
 * (dayStart=0) counts into overdue / upcoming7days / today and stays OUT of noDate.
 * Pure function: lib-tasks.cjs overview is built with an injected dayjs, no DB.
 * Run: node --test tests/unit/cli/cli-overview-schedday-caliber.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')

test('CLI overview: pure-todoTime (dayStart=0) rows count into overdue/upcoming7days by schedDay and stay OUT of noDate', () => {
  const d = dayjs
  const mkRow = (id, over = {}) => ({ taskId: id, complete: false, dayStart: 0, todoTime: 0, delete: false, ...over })
  const rows = [
    // pure todoTime yesterday -> overdue (was invisible: dayStart>0 required)
    mkRow('ovr', { todoTime: +d().subtract(1, 'day').hour(10) }),
    // pure todoTime in 3 days -> upcoming7days (was invisible)
    mkRow('up', { todoTime: +d().add(3, 'day').hour(9) }),
    // pure todoTime today -> counted in today, NOT in noDate (was miscounted into noDate)
    mkRow('td', { todoTime: +d().hour(8) }),
    // genuinely no date
    mkRow('nd')
  ]
  const lib = require_('../../../cli/lib-tasks.cjs')({
    dayjs: d,
    CliError: class CliError extends Error {},
    parseDate: x => x,
    normKey: x => x,
    open: () => ({ call: (name) => name === 'queryTodos' ? rows : [] })
  })
  const ov = lib.overview()
  assert.equal(ov.overdue, 1, 'pure-todoTime yesterday counts as overdue')
  assert.equal(ov.upcoming7days, 1, 'pure-todoTime +3d counts as upcoming7days')
  assert.equal(ov.noDate, 1, 'only the genuinely undated row stays in noDate (today pure-todoTime excluded)')
  assert.equal(ov.today.total, 1, 'today caliber unchanged')
  // regression against the old reading: dayStart-only caliber would report overdue=0, upcoming=0, noDate=3
  assert.ok(ov.overdue === 1 && ov.upcoming7days === 1 && ov.noDate === 1, 'full schedDay caliber on all three buckets')
})
