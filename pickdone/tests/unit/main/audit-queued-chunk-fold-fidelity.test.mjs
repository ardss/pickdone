/** Regression lock (W83 F3, 2026-11-25): the async flush path pre-serializes each chunk's text
 *  when it queues it into `inFlight`, and the pump writes that frozen text verbatim. The no-op
 *  fold in appendEntry must therefore NEVER mutate an entry whose chunk is already queued — the
 *  C16 seal (sealNoopIfDrained at flushAsync/flushNow drain time) nulls lastNoop before the
 *  chunk text freezes, so an identical record landing in the queue window starts a fresh line
 *  instead of silently mutating a frozen one. Contract under test: record fidelity across a
 *  flush boundary = sum of per-line repeat counts; no folded increment may be lost to frozen
 *  text, and every landed line carries an honest repeat count.
 *
 *  Run: node --test tests/unit/main/audit-queued-chunk-fold-fidelity.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const FLUSH_DELAY_MS = 100
const audit = require_('../../../src/main/audit.js')

function makeDir () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-fold-'))
  audit.setDirResolver(() => dir)
  return dir
}

const noopLines = dir => fs.readFileSync(path.join(dir, 'cli-audit.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(JSON.parse)
  .filter(e => e.action === 'thing.repeat')

test('an identical noop appended after the queued flush lands as its own line — no fold into the frozen chunk', async () => {
  const dir = makeDir()
  try {
    audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
    // Let the FLUSH_DELAY_MS timer drain the buffer: flushAsync seals lastNoop, freezes the
    // chunk text into inFlight, and the pump writes it on its setImmediate tick.
    await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
    // Queue-window append: identical (action + argv + targets) noop after the drain boundary.
    audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
    await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
    audit.flushNow()
    const lines = noopLines(dir)
    assert.equal(lines.length, 2, 'each flush window lands its own line (no cross-window fold)')
    for (const line of lines) {
      assert.equal(line.repeat, 1, 'no line may claim repeats that were folded into frozen text')
      assert.equal(line.note, 'note A', 'the frozen chunk note must not be rewritten by a later fold')
    }
  } finally { audit.resetForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('identical noops WITHIN one flush window still fold into one line with an honest repeat count', async () => {
  const dir = makeDir()
  try {
    audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
    audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
    audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
    await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
    audit.flushNow()
    const lines = noopLines(dir)
    assert.equal(lines.length, 1, 'same-window identical records fold into one line')
    assert.equal(lines[0].repeat, 3, 'the fold count reaches disk')
    assert.ok(String(lines[0].note).includes('×3'), 'the ×N note lands')
  } finally { audit.resetForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
})
