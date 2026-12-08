/* liveServerSockets adoption rule: adoptLiveSocket only adopts an inbound socket when there is
 * no ref, the incumbent is destroyed, or it IS the incumbent. A STALE half-open connection's late
 * message never overwrites the live per-peer socket ref (last-writer-wins would make
 * notifyUnpaired "succeed" by writing into a dead peer). Run:
 * node --test tests/unit/lan-sync/live-server-socket-adoption.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)

test('adoptLiveSocket never lets a stale half-open socket overwrite the live ref', () => {
  const { adoptLiveSocket } = require_('../../../src/main/lan-sync/index.js')
  const map = new Map()
  const live = { destroyed: false }
  const stale = { destroyed: false }
  assert.equal(adoptLiveSocket(map, 'p1', live), true)
  // late message from the stale half-open connection: must NOT replace the live socket
  assert.equal(adoptLiveSocket(map, 'p1', stale), false, 'stale socket rejected while the incumbent is alive (red before the fix: last-writer-wins)')
  assert.equal(map.get('p1'), live)
  // a destroyed incumbent is reclaimed by the next inbound socket
  live.destroyed = true
  assert.equal(adoptLiveSocket(map, 'p1', stale), true)
  assert.equal(map.get('p1'), stale)
  // same-socket re-adoption (repeat messages) is a no-op set
  assert.equal(adoptLiveSocket(map, 'p1', stale), true)
})
