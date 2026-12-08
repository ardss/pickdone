/*
 * Unit tests for src/main/critical-backup-restore.js — the boot-time JSON-restore wiring.
 * The command bus door is intercepted (Module._load for './command-bus' — the real bus drags
 * the whole db layer in), so the test pins the wiring itself: every segment rides the command
 * bus with preserveStamp (restore replays the backup's own row ages; re-stamping would skew LWW
 * against peers), settings restore lands in settings_rows (NOT the meta table — the sync-identity
 * keys live there), a degraded dump is logged, and describeRecoveryDegraded maps the two
 * degradable segments to their user-facing surfaces.
 * Run: node --test tests/unit/main/critical-backup-restore-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Module, createRequire } from 'node:module'

const busCalls = []
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './command-bus' && parent && /critical-backup-restore\.js$/.test(String(parent.filename))) {
    return {
      commit: (entity, verb, payload, opts) => {
        busCalls.push({ entity, verb, payload, opts: { ...opts } })
        return { ok: true }
      }
    }
  }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const require = createRequire(import.meta.url)
const { createCriticalBackupRestore } = require('../../../src/main/critical-backup-restore.js')

const warns = []
const log = { warn: (...a) => warns.push(a.join(' ')), info: () => {}, error: () => {} }

test('restoreFromCriticalBackup replays every segment through the command bus with preserveStamp', () => {
  busCalls.length = 0
  warns.length = 0
  let capturedDoors = null
  const dbRecovery = {
    restoreSegmentsFromCriticalBackup (ud, putMany, catPut, tomatoAppend, extra) {
      capturedDoors = { putMany, catPut, tomatoAppend, ...extra }
      return { tasks: 5, imported: 5, failedSegments: [], unconsumedSegments: [] }
    }
  }
  const { restoreFromCriticalBackup } = createCriticalBackupRestore({ dbRecovery, log })
  const r = restoreFromCriticalBackup('K:/ud')
  assert.deepEqual(r, { tasks: 5, imported: 5, failedSegments: [], unconsumedSegments: [] })

  capturedDoors.putMany([{ taskId: 't1' }])
  capturedDoors.catPut({ id: 1 })
  capturedDoors.tomatoAppend([{ tomatoId: 'f1' }])
  capturedDoors.filterPutMany([{ id: 'flt' }])
  capturedDoors.planPutMany([{ id: 'chip' }])
  capturedDoors.habitsPut(['habits.x', '{}'])
  capturedDoors.metaPut(['repeatRules', '{}'])
  capturedDoors.settingsPut(['sync.deviceId', 'device-1'])

  assert.deepEqual(busCalls, [
    { entity: 'todo', verb: 'putMany', payload: [{ taskId: 't1' }], opts: { preserveStamp: true } },
    { entity: 'category', verb: 'put', payload: { id: 1 }, opts: { preserveStamp: true } },
    { entity: 'tomato', verb: 'appendMany', payload: [{ tomatoId: 'f1' }], opts: { preserveStamp: true } },
    { entity: 'filter', verb: 'putMany', payload: [{ id: 'flt' }], opts: { preserveStamp: true } },
    { entity: 'plan', verb: 'putMany', payload: [{ id: 'chip' }], opts: { preserveStamp: true } },
    { entity: 'meta', verb: 'put', payload: ['habits.x', '{}'], opts: { preserveStamp: true } },
    { entity: 'meta', verb: 'put', payload: ['repeatRules', '{}'], opts: { preserveStamp: true } },
    { entity: 'setting', verb: 'put', payload: { key: 'sync.deviceId', value: 'device-1' }, opts: { preserveStamp: true } }
  ], 'every door goes through the bus; settingsPut is the settings_rows door (sync identity)')
})

test('a degraded dump is surfaced in a warning naming the missing segments', () => {
  busCalls.length = 0
  warns.length = 0
  const dbRecovery = {
    restoreSegmentsFromCriticalBackup: () => ({ tasks: 1, degradedSegments: ['planState', 'metaState'] })
  }
  const { restoreFromCriticalBackup } = createCriticalBackupRestore({ dbRecovery, log })
  restoreFromCriticalBackup('K:/ud')
  assert.equal(warns.length, 1, 'exactly one warning')
  assert.ok(warns[0].includes('degraded'), 'the warning names the degradation')
  assert.ok(warns[0].includes('planState') && warns[0].includes('metaState'))
})

test('describeRecoveryDegraded maps the two degradable segments to user-facing surfaces', () => {
  const { describeRecoveryDegraded } = createCriticalBackupRestore({ dbRecovery: {}, log })
  assert.equal(describeRecoveryDegraded(['planState', 'metaState']), 'planState (schedule chips), metaState (repeat rules/estimates/project meta)')
  assert.equal(describeRecoveryDegraded(['todoState']), '', 'a fully present segment list has nothing to disclose')
  assert.equal(describeRecoveryDegraded(undefined), '', 'a non-array degraded marker discloses nothing')
  assert.equal(describeRecoveryDegraded([]), '')
})
