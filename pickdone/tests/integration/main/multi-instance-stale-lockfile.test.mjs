/* Stale singleton lockfile handling in multi mode:
 *   - on POSIX unlink() succeeds on a LIVE holder's open lockfile, so staleness must be proven
 *     from the lockfile content's holder pid (Chromium writes 'hostname-pid'): a live holder is
 *     never unlinked (reported as liveHolder), a dead holder or an unparseable/missing lockfile
 *     is cleared as stale — two instances must never run one data dir (SQLite double-writer);
 *   - the Windows stale-wait is bounded at 8s (not a 20s synchronous main-thread stall
 *     pre-window) and logs at wait start.
 * Run: node --test tests/integration/main/multi-instance-stale-lockfile.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const mi = require('../../../src/main/multi-instance')

function tmpDir (label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd15-' + label + '-'))
  return dir
}

test('lockfileHolderPid parses Chromium hostname-pid content', () => {
  assert.equal(mi.lockfileHolderPid('somehost-12345'), 12345)
  assert.equal(mi.lockfileHolderPid('somehost-12345\n'), 12345)
  assert.equal(mi.lockfileHolderPid(''), null)
  assert.equal(mi.lockfileHolderPid('junk-without-pid'), null)
})

test('a lockfile held by a LIVE pid is never unlinked — reported as liveHolder', () => {
  const ud = tmpDir('c2-live')
  const lockPath = path.join(ud, 'lockfile')
  fs.writeFileSync(lockPath, 'thishost-' + process.pid) // provably alive pid
  try {
    const res = mi.clearStaleSingletonLockFileSync(ud, { platform: 'linux', maxWaitMs: 1000, pollMs: 100 })
    assert.equal(res.cleared, false, 'a live holder must never be unlinked (red before the fix: unlink-loop deleted a live lockfile)')
    assert.equal(res.liveHolder, true, 'surface WHY: proven live holder')
    assert.equal(fs.existsSync(lockPath), true, 'the live holder\'s lockfile still exists')
  } finally { fs.rmSync(ud, { recursive: true, force: true }) }
})

test('a lockfile whose holder pid is dead IS cleared as stale', () => {
  const ud = tmpDir('c2-dead')
  const lockPath = path.join(ud, 'lockfile')
  // a pid that cannot exist (overflow) — dead per the signal-0 probe
  fs.writeFileSync(lockPath, 'thishost-999999999')
  try {
    const res = mi.clearStaleSingletonLockFileSync(ud, { platform: 'linux', maxWaitMs: 1000, pollMs: 100 })
    assert.equal(res.cleared, true, 'dead holder = proven stale')
    assert.equal(fs.existsSync(lockPath), false)
  } finally { fs.rmSync(ud, { recursive: true, force: true }) }
})

test('a lockfile with NO parseable pid is a leftover, cleared', () => {
  const ud = tmpDir('c2-junk')
  const lockPath = path.join(ud, 'lockfile')
  fs.writeFileSync(lockPath, 'junk')
  try {
    const res = mi.clearStaleSingletonLockFileSync(ud, { platform: 'linux', maxWaitMs: 1000, pollMs: 100 })
    assert.equal(res.cleared, true)
    assert.equal(fs.existsSync(lockPath), false)
  } finally { fs.rmSync(ud, { recursive: true, force: true }) }
})

test('a missing lockfile reports cleared immediately', () => {
  const ud = tmpDir('c2-none')
  try {
    const res = mi.clearStaleSingletonLockFileSync(ud, { platform: 'linux', maxWaitMs: 1000, pollMs: 100 })
    assert.deepEqual(res, { cleared: true, waitedMs: 0 })
  } finally { fs.rmSync(ud, { recursive: true, force: true }) }
})

test('the Windows stale-wait bound is no longer 20s (main-thread stall) and logs at start', () => {
  assert.ok(mi.STALE_LOCKFILE_MAX_WAIT_MS <= 10_000, 'red before the fix: 20s of synchronous pre-window stall')
  const ud = tmpDir('c3-log')
  const lockPath = path.join(ud, 'lockfile')
  fs.writeFileSync(lockPath, 'held')
  const orig = fs.unlinkSync
  let warned = ''
  const origWarn = console.warn
  console.warn = (...a) => { warned += a.join(' ') }
  // keep the file "held" (EBUSY) so the wait loop actually engages, with a short budget
  fs.unlinkSync = () => { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e }
  try {
    // Pin the Windows branch explicitly (the subject of this test): on POSIX the function
    // proves staleness from the holder pid and never enters the unlink-probe wait loop.
    const res = mi.clearStaleSingletonLockFileSync(ud, { platform: 'win32', maxWaitMs: 200, pollMs: 50 })
    assert.equal(res.cleared, false)
    assert.match(warned, /waiting out a possibly-stale singleton lockfile/, 'the stall must be attributable (logged before waiting)')
  } finally {
    fs.unlinkSync = orig
    console.warn = origWarn
    fs.rmSync(ud, { recursive: true, force: true })
  }
})
