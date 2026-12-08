/*
 * Unit tests for renderer/js/utils/qrSvg.js — the zero-dependency QR Code (Byte mode,
 * ECC level L, versions 1..10) matrix encoder + SVG renderer used by the desktop pairing UI.
 * Asserts real encoder properties from the QR spec: symbol size per version, finder and
 * separator shapes, timing pattern alternation, the fixed dark module, format-independent
 * determinism, the version-1..10 capacity cliff, UTF-8 byte accounting, and the SVG output
 * shape (quiet zone, viewBox, one path segment per dark module).
 * Run: node --test tests/unit/utils/qr-svg-renderer.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeQrMatrix, qrToSvg } from '../../../renderer/js/utils/qrSvg.js'

const countDark = m => m.reduce((n, row) => n + Array.from(row).filter(v => v === 1).length, 0)

test('version 1 payload yields a 21x21 matrix with standard finder pattern geometry', () => {
  const m = encodeQrMatrix('PICKDONE')
  assert.ok(m, 'short ASCII payload encodes')
  assert.equal(m.length, 21, 'version 1 symbol is 21 modules wide')
  assert.ok(m.every(row => row.length === 21), 'matrix is square')
  // Finder pattern top-left: 7x7 with dark border ring, light inner ring, dark 3x3 center.
  assert.equal(m[0][0], 1)
  assert.equal(m[0][6], 1)
  assert.equal(m[6][0], 1)
  assert.equal(m[6][6], 1, 'finder border corners are dark')
  assert.equal(m[1][1], 0, 'finder inner ring is light')
  assert.equal(m[3][3], 1, 'finder center block is dark')
  assert.equal(m[2][3], 1, 'finder center is a solid 3x3 dark block')
  assert.equal(m[3][2], 1)
  // One-module light separator around the finder: row 7 / col 7 stay light.
  assert.equal(m[7][0], 0, 'separator below the top-left finder is light')
  assert.equal(m[0][7], 0, 'separator right of the top-left finder is light')
  // The same geometry mirrors onto the other two corners.
  assert.equal(m[0][20], 1)
  assert.equal(m[0][14], 1, 'separator column inside the top-right finder')
  assert.equal(m[20][0], 1)
  assert.equal(m[14][0], 1)
})

test('timing patterns alternate along row 6 and column 6, and the dark module is fixed', () => {
  const m = encodeQrMatrix('https://pair.example/download')
  const size = m.length
  assert.equal(m[size - 8][8], 1, 'the dark module at (size-8, 8) is always dark')
  for (let i = 8; i < size - 8; i++) {
    assert.equal(m[6][i], i % 2 === 0 ? 1 : 0, `timing row 6 alternates at column ${i}`)
    assert.equal(m[i][6], i % 2 === 0 ? 1 : 0, `timing column 6 alternates at row ${i}`)
  }
})

test('matrix values are binary and encoding is deterministic', () => {
  const a = encodeQrMatrix('deterministic-input')
  const b = encodeQrMatrix('deterministic-input')
  assert.deepEqual(a, b, 'same input encodes to the identical matrix (no random masking)')
  for (const row of a) for (const v of row) assert.ok(v === 0 || v === 1, 'modules are strictly binary')
  const c = encodeQrMatrix('deterministic-inpuu')
  assert.notDeepEqual(a, c, 'different payloads produce different matrices')
})

test('symbol size grows with payload byte length per the ECC-L capacity table', () => {
  // v1 holds 19 data codewords (16 payload bytes); v3 holds 55 (53 payload bytes), so
  // 40 ASCII bytes land on v3 (29x29) and 60 on v4 (80 codewords) -> 33x33; 100 bytes
  // need v5 (108 data codewords) -> 37x37.
  assert.equal(encodeQrMatrix('a'.repeat(10)).length, 21, '10 bytes stay on version 1')
  assert.equal(encodeQrMatrix('a'.repeat(40)).length, 29, '40 bytes land on version 3')
  assert.equal(encodeQrMatrix('a'.repeat(60)).length, 33, '60 bytes land on version 4')
  assert.equal(encodeQrMatrix('a'.repeat(100)).length, 37, '100 bytes land on version 5')
})

test('UTF-8 multi-byte characters count by bytes, not code points', () => {
  // 60 CJK characters are 180 UTF-8 bytes -> a larger version than 60 ASCII bytes.
  const cjk = encodeQrMatrix('拾'.repeat(60))
  const ascii = encodeQrMatrix('a'.repeat(60))
  assert.ok(cjk.length > ascii.length, '60 CJK chars (180 bytes) need a bigger symbol than 60 ASCII')
})

test('payloads beyond the version 10 capacity return null and qrToSvg degrades to an empty string', () => {
  // v10-L holds 274 data codewords minus 3 overhead bytes -> 271 payload bytes max.
  assert.equal(encodeQrMatrix('a'.repeat(271)).length, 57, 'the largest encodable payload still encodes (v10)')
  assert.equal(encodeQrMatrix('a'.repeat(280)), null, 'over-capacity payload refuses to encode')
  assert.equal(encodeQrMatrix('a'.repeat(5000)), null)
  assert.equal(qrToSvg('a'.repeat(5000)), '', 'renderer emits no SVG for an unencodable payload')
})

test('version info bits are placed symmetrically for versions >= 7', () => {
  // 153 ASCII bytes exactly fill version 7 (v6 caps at 153 data codewords minus overhead,
  // so 153 bytes overflow v6) -> size 45, version info present.
  const m = encodeQrMatrix('a'.repeat(153))
  const size = m.length
  assert.equal(size, 45, '160 bytes land on version 7')
  // Version info occupies an 3x6 block at the top-right and its mirror at the bottom-left,
  // written as (r, c) and (c, r) with the same bit -> the two blocks must match cell-wise.
  for (let r = 0; r < 6; r++) {
    for (let c = size - 11; c < size - 8; c++) {
      assert.equal(m[r][c], m[c][r], `version info cell (${r},${c}) mirrors (${c},${r})`)
    }
  }
})

test('qrToSvg renders a square SVG with a 4-module quiet zone and one path segment per dark module', () => {
  const text = 'PAIR:198.51.100.7:5175'
  const m = encodeQrMatrix(text)
  const svg = qrToSvg(text)
  assert.equal(typeof svg, 'string')
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'svg root with namespace')
  assert.ok(svg.endsWith('</svg>'), 'svg closes')
  assert.ok(svg.includes('width="184"'), 'default pixel size is 184')
  assert.ok(svg.includes('height="184"'))
  const dim = m.length + 8 // 4-module quiet zone on each side
  assert.ok(svg.includes(`viewBox="0 0 ${dim} ${dim}"`), 'viewBox covers the symbol plus quiet zone')
  assert.ok(svg.includes('shape-rendering="crispEdges"'))
  assert.ok(svg.includes('role="img"') && svg.includes('aria-label="QR Code"'))
  assert.ok(svg.includes('fill="#ffffff"'), 'white background rect for scanners')
  const segments = svg.match(/M\d+,\d+h1v1h-1z/g) || []
  assert.equal(segments.length, countDark(m), 'one path segment per dark module, no more')
  assert.ok(segments.length > 100, 'a real payload produces a dense symbol')
})

test('qrToSvg honours an explicit pixel size', () => {
  const svg = qrToSvg('size-check', 320)
  assert.ok(svg.includes('width="320"') && svg.includes('height="320"'))
})
