/* W79 F2: pure entry decision for quitFromTrayInner (extracted to quit-guards.js so plain-node
 * tests can pin it — index.js cannot be require()d without booting Electron). Once the will-quit
 * flush window has opened (quitting) or the flush completed (flushDone), a tray-quit click (or a
 * deferred exit-mode requestUserQuit) must NOT re-enter: the quit is unstoppable and the confirm
 * dialog would pop mid-teardown over a closing DB.
 * Run: node --test tests/unit/main/quit-confirm-entry-decision.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { shouldRunQuitConfirm } = require('../../../src/main/quit-guards.js')

test('W79 F2: quit confirm allowed in the normal pre-quit state (no flush window open)', () => {
  assert.equal(shouldRunQuitConfirm({ quitting: false, flushDone: false }), true)
})

test('W79 F2 RED: a tray-quit click DURING the flush window (quitting=true) must not re-enter', () => {
  assert.equal(shouldRunQuitConfirm({ quitting: true, flushDone: false }), false)
})

test('W79 F2 RED: a re-entry after the flush completed (flushDone=true) must not re-enter', () => {
  assert.equal(shouldRunQuitConfirm({ quitting: false, flushDone: true }), false)
})

test('W79 F2: a truthy quit state in either flag blocks entry (defensive both-set case)', () => {
  assert.equal(shouldRunQuitConfirm({ quitting: true, flushDone: true }), false)
})
