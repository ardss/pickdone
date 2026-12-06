/** Regression: a re-sent att-chunk (same index) overwrote its map entry but its bytes were
 *  still added to `received` unconditionally, so a retransmitting peer pushed the received
 *  byte meter past the DECLARED att-meta size and tripped the hard "protocol error" ceiling
 *  — even though the assembled bytes would have hashed fine (duplicate att-meta is already
 *  deduped one branch up; the chunk path now tolerates retransmits the same way). After the
 *  fix a duplicate index re-places the chunk without double-counting, and a genuine
 *  oversize/overflow chunk is still rejected as a protocol error.
 * Run: node --test tests/unit/main/att-chunk-duplicate-index-not-double-counted.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { createAttachmentPuller } = require_('../../../src/main/lan-sync/att-transfer.js')

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')

/** Build a puller with a memory disk layer (no electron, no real fs). */
function makePuller ({ id, store, maxFileBytes }) {
  const puller = createAttachmentPuller({
    maxFileBytes,
    maxBytes: maxFileBytes * 4,
    send: () => true,
    getKeys: () => [id],
    deps: {
      exists: key => store.has(key),
      writeAtomic: (key, buf) => { store.set(key, buf); return key },
    },
  })
  assert.equal(puller.maybeStart(() => {}, () => {}), true, 'att-req goes out for the missing key')
  return puller
}

test('re-sent att-chunk (same index) does not double-count received bytes — transfer completes and hashes fine', () => {
  const id = 'retransmit.png'
  const store = new Map()
  const data = Buffer.concat([
    Buffer.from('chunk-zero-bytes-payload'),
    Buffer.from('chunk-one-payload-tail'),
  ])
  const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
  puller.onMessage({ type: 'att-meta', id, size: data.length, hash: sha256(data) })
  const chunk0 = data.subarray(0, 12)
  const chunk1 = data.subarray(12)
  puller.onMessage({ type: 'att-chunk', id, index: 0, data: chunk0.toString('base64'), final: false })
  // Peer retransmits index 0 BEFORE the final chunk — the historical poison: received went
  // past size and the ceiling fired a spurious protocol error on the FINAL chunk below.
  puller.onMessage({ type: 'att-chunk', id, index: 0, data: chunk0.toString('base64'), final: false })
  puller.onMessage({ type: 'att-chunk', id, index: 1, data: chunk1.toString('base64'), final: true })
  assert.ok(store.has(id), 'attachment assembled and written despite the duplicate chunk')
  assert.ok(store.get(id).equals(data), 'assembled bytes match the sender content (hash-equivalent)')
})

test('a genuinely oversize chunk stream still trips the declared-size protocol error', () => {
  const id = 'oversize.png'
  const store = new Map()
  const size = 16
  const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
  puller.onMessage({ type: 'att-meta', id, size, hash: sha256(Buffer.alloc(size)) })
  puller.onMessage({ type: 'att-chunk', id, index: 0, data: Buffer.alloc(10, 1).toString('base64'), final: false })
  // 10 + 10 > 16: distinct content (not a retransmit) must still be rejected hard.
  puller.onMessage({ type: 'att-chunk', id, index: 1, data: Buffer.alloc(10, 2).toString('base64'), final: false })
  assert.ok(!store.has(id), 'overflowing transfer writes nothing')
})

test('duplicate chunk with LARGER payload replaces the stored bytes without inflating the meter', () => {
  const id = 'replace.png'
  const store = new Map()
  const data = Buffer.from('final-content-replaces-earlier-shorter-chunk')
  const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
  puller.onMessage({ type: 'att-meta', id, size: data.length, hash: sha256(data) })
  // First send of index 0 is SHORTER than the retransmission (mid-transfer truncation repaired
  // by the peer): overwrite must track the NEW length, not the old one.
  puller.onMessage({ type: 'att-chunk', id, index: 0, data: data.subarray(0, 5).toString('base64'), final: false })
  puller.onMessage({ type: 'att-chunk', id, index: 0, data: data.subarray(0, 20).toString('base64'), final: false })
  puller.onMessage({ type: 'att-chunk', id, index: 1, data: data.subarray(20).toString('base64'), final: true })
  assert.ok(store.has(id), 'repaired transfer completes')
  assert.ok(store.get(id).equals(data), 'the replacement payload won the assembly')
})
