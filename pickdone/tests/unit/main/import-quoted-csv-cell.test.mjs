/* W80 F7: import cell() used to .trim() every CSV field — including deliberately QUOTED ones,
   so a TickTick export title like "  padded title  " was silently corrupted at import. The
   parser now tracks which fields were double-quoted (RFC 4180) and cell() trims only
   UNQUOTED fields; quoted content is preserved verbatim.
   Run: node --test tests/unit/main/import-quoted-csv-cell.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { rowsToItems } = require_('../../../src/main/import/index.js')

const TICKTICK_CSV = [
  '"Version","3.0"',
  '"TaskID","Title","List Name","Status","Content","Priority","Due Date"',
  '"1","  padded title  ",  Inbox  ,"0","note body","0",""',
  '"2","""escaped"" quotes inside","Inbox","0","","0",""'
].join('\r\n')

test('quoted CSV titles keep their inner whitespace; unquoted fields still get trimmed', () => {
  const items = rowsToItems(TICKTICK_CSV, 'ticktick')
  assert.equal(items.length, 2)
  assert.equal(items[0].title, '  padded title  ', 'a quoted title is preserved verbatim, no trim')
  assert.equal(items[0].list, 'Inbox', 'the quoted-but-unpadded field is unaffected')
  assert.equal(items[1].title, '"escaped" quotes inside', '"" escapes still decode to a single quote')
})

test('parseCsv still splits RFC 4180 basics: quoted commas, CRLF rows, BOM', () => {
  const { parseCsv } = require_('../../../src/main/import/index.js')
  const rows = parseCsv('\uFEFF"a,1","plain"\r\n"x","","y"')
  // rows carry a non-field `quoted` flag property — spread to compare the field values only
  assert.deepEqual([...rows[0]], ['a,1', 'plain'])
  assert.deepEqual([...rows[1]], ['x', '', 'y'])
})
