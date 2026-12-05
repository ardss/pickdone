/* W87 F3 — finding/decision delta capture: manifest declares finding.put/removeIds and
 * decision.put/removeIds sync:'full' and db/oplog.js carries their capture cases, but the ops
 * were missing from WRITE_OPS — db.call only runs the appendOplog bridge for ops in WRITE_OPS,
 * so finding/decision edits never minted delta pointers and never propagated to paired devices
 * via increments. Asserted behavior (real better-sqlite3 + real db.call, pd20-episode-sync
 * harness doctrine):
 *   T1  a local findingPut captures a row-granular ('finding', id) oplog pointer; the same for
 *       decisionPut / ('decision', id)
 *   T2  removes are result-aware: the ids ACTUALLY tombstoned emit pointers, a ghost id and a
 *       re-delete of a dead id emit none
 * Run: node --test tests/unit/main/finding-decision-sync-capture.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

const pointers = entity => (db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }) || []).filter(r => r.entity === entity)

test('local finding/decision writes capture row-granular oplog pointers (increment propagation)', () => {
  db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'w87-findsync-')))
  const fId = db.call('findingPut', { taskId: 't1', statement: 'Build fails on Node 20', confidence: 'high', createdBy: 'agent:A', ts: 1 })
  const dId = db.call('decisionPut', { taskId: 't1', choice: 'pin Node 22', decider: 'agent:B', ts: 2 })
  for (const [entity, id] of [['finding', fId], ['decision', dId]]) {
    const p = pointers(entity).find(r => r.entityId === String(id))
    assert.ok(p, `a ${entity} oplog pointer was captured for ${id} (without it the edit never reaches paired devices)`)
  }
})

test('finding/decision removes are result-aware: real tombstones emit pointers, ghosts and re-deletes do not', () => {
  db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'w87-findsync-')))
  const fId = db.call('findingPut', { taskId: 't1', statement: 's', createdBy: 'agent:A', ts: 1 })
  db.call('findingRemoveIds', [fId, 'ghost-finding'])
  assert.equal(pointers('finding').filter(r => r.entityId === fId).length, 2, 'one live pointer (put) + one tombstone pointer (remove)')
  assert.equal(pointers('finding').filter(r => r.entityId === 'ghost-finding').length, 0, 'a ghost remove emits NO phantom pointer')
  const before = pointers('finding').length
  db.call('findingRemoveIds', [fId])
  assert.equal(pointers('finding').length, before, 're-tombstoning a dead id emits no pointer')
  // same contract for decisions
  const dId = db.call('decisionPut', { taskId: 't1', choice: 'c', decider: 'a', ts: 2 })
  db.call('decisionRemoveIds', [dId])
  assert.equal(pointers('decision').filter(r => r.entityId === dId).length, 2, 'decision remove emits its tombstone pointer')
})
