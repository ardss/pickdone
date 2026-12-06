/* W86-F3 regression — prune ordering across writers with variable-width pids.
 * compareNumericSuffix used whole-suffix (length, lex) ordering; a `<ms><pid><seq>` suffix
 * minted by a writer with a WIDER pid looks "newer" than a later-ms archive from a narrow-pid
 * writer, so pruneArchives could delete the NEWEST archive and keep an older one. Ordering
 * must be field-wise: ms stamp first (numerically), pid+seq remainder after.
 * Run: node --test tests/unit/main/audit-rotate-variable-width-suffix-order.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { pruneArchives } = require_('../../../shared/audit-rotate.cjs')

function makeDirWith (names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-rotate-order-'))
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x')
  return dir
}

function survivorAfterPrune (names, keep = 1) {
  const dir = makeDirWith(names)
  try {
    pruneArchives(path.join(dir, 'cli-audit.jsonl'), keep)
    return fs.readdirSync(dir).sort()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('a later-ms archive with a SHORTER suffix survives over an older long-suffix one', () => {
  // old ms + wide pid + seq = 25-digit suffix; later ms + narrow pid = 16-digit suffix.
  // Whole-suffix length ordering kept the 25-digit (OLDER) archive and deleted the real newest.
  const olderLong = 'cli-audit.jsonl.1760000000000999999999991'
  const newerShort = 'cli-audit.jsonl.1760000000009121'
  const left = survivorAfterPrune([olderLong, newerShort])
  assert.deepEqual(left, [newerShort], 'prune keeps the later-ms archive, not the longer suffix')
})

test('same-ms archives order by pid value, independent of pid digit width', () => {
  const MS = '1760000000000'
  // same ms: pid 12345678901 (10 digits, larger value) vs pid 987654321 (9 digits, smaller
  // value but LONGER total suffix under whole-suffix lex). The larger pid is the later write.
  const laterWrite = `cli-audit.jsonl.${MS}123456789011`
  const earlierWrite = `cli-audit.jsonl.${MS}9876543211`
  const left = survivorAfterPrune([laterWrite, earlierWrite])
  assert.deepEqual(left, [laterWrite], 'larger pid value (later writer) survives')
})

test('regular rotations still keep the newest keep entries (no regression)', () => {
  const left = survivorAfterPrune([
    'cli-audit.jsonl.17600000000001111',
    'cli-audit.jsonl.17600000000011111',
    'cli-audit.jsonl.17600000000021111'
  ], 2)
  assert.deepEqual(left.sort(), [
    'cli-audit.jsonl.17600000000011111',
    'cli-audit.jsonl.17600000000021111'
  ], 'oldest of three pruned, newest two kept')
})
