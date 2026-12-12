/**
 * [process guards] src/main/process-error-guards.js — the process must survive a broken log
 * stream (EPIPE family) and must leave a trace before dying of anything else.
 *
 * The module registers its handlers at require time; the test takes a listener baseline
 * before the require, then drives the registered listeners DIRECTLY (calling the listener
 * functions instead of re-emitting process events — a handler that rethrows inside
 * process.emit would turn into a real second uncaughtException and kill the test fork).
 * electron-log is real (a plain node dependency); its file transport is disabled by the
 * unit-tier setup, so the breadcrumb assertions spy on the logger methods themselves.
 *
 * Run: node --test tests/unit/main/process-error-guards.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)

// Baseline BEFORE the module under test loads: vitest machinery owns whatever is registered now.
const baselineUncaught = process.listeners('uncaughtException').length
const baselineRejection = process.listeners('unhandledRejection').length
const baselineStdoutErr = process.stdout.listenerCount('error')
const baselineStderrErr = process.stderr.listenerCount('error')

require_('../../../src/main/process-error-guards.js')

const newUncaught = process.listeners('uncaughtException').slice(baselineUncaught)
const newRejection = process.listeners('unhandledRejection').slice(baselineRejection)

/** Breadcrumb spy: patch electron-log's methods (writable own props in v5) while `fn` runs,
 * collect the calls, restore in finally so later tests (and vitest itself) see the real logger. */
function withLogSpy (fn) {
  const log = require_('electron-log')
  const errors = []
  const warns = []
  const origError = log.error
  const origWarn = log.warn
  log.error = (...args) => errors.push(args)
  log.warn = (...args) => warns.push(args)
  try {
    return fn({ errors, warns })
  } finally {
    log.error = origError
    log.warn = origWarn
  }
}

test('the module registers exactly one uncaughtException and one unhandledRejection guard, and error-listens on both std streams', () => {
  assert.equal(newUncaught.length, 1, 'exactly one uncaughtException handler added by the module')
  assert.equal(newRejection.length, 1, 'exactly one unhandledRejection handler added by the module')
  assert.ok(process.stdout.listenerCount('error') > baselineStdoutErr, 'stdout gained an error listener')
  assert.ok(process.stderr.listenerCount('error') > baselineStderrErr, 'stderr gained an error listener')
})

test('the uncaughtException guard swallows the whole broken-stream family (EPIPE / ERR_STREAM_DESTROYED / ERR_STREAM_WRITE_AFTER_END)', () => {
  const guard = newUncaught[0]
  for (const code of ['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']) {
    const e = new Error('write failed')
    e.code = code
    assert.doesNotThrow(() => guard(e), code + ' must not pop the crash dialog')
  }
})

test('any other uncaughtException leaves a log breadcrumb and is RETHROWN (real bugs are not masked)', () => {
  withLogSpy(({ errors }) => {
    const guard = newUncaught[0]
    const boom = new Error('real bug: null deref')
    assert.throws(() => guard(boom), /real bug: null deref/, 'non-stream errors rethrow through the default dialog')
    assert.equal(errors.length, 1, 'exactly one breadcrumb before the rethrow')
    assert.equal(errors[0][0], '[uncaughtException]', 'the breadcrumb is tagged for post-mortem grep')
    assert.match(String(errors[0][1]), /null deref/, 'the breadcrumb carries the stack')
  })
})

test('the breadcrumb survives an error with no stack (string/throw-literal shape)', () => {
  withLogSpy(({ errors }) => {
    const guard = newUncaught[0]
    const fake = { code: 'SOMETHING', stack: undefined, message: 'no stack here' }
    assert.throws(() => guard(fake), v => v === fake, 'the original value is rethrown as-is')
    assert.equal(errors[0][1], fake, 'the fallback logs the error object itself when stack is absent')
  })
})

test('the unhandledRejection guard only logs — a single-point IO failure must not kill the window', () => {
  withLogSpy(({ warns }) => {
    const guard = newRejection[0]
    const reason = new Error('write failed: disk full')
    assert.doesNotThrow(() => guard(reason), 'a rejection is tolerated, never rethrown')
    assert.equal(warns.length, 1)
    assert.equal(warns[0][0], '[unhandledRejection]')
    assert.match(String(warns[0][1]), /disk full/, 'the reason stack lands in the log')
    // the reason fallback chain: no stack -> message; no message -> the reason itself
    const messageOnly = { message: 'plain object rejection' }
    assert.doesNotThrow(() => guard(messageOnly))
    assert.equal(warns[1][1], 'plain object rejection', 'a stack-less reason degrades to its message')
    assert.doesNotThrow(() => guard(42))
    assert.equal(warns[2][1], 42, 'a primitive reason is logged as-is')
    // string reasons (throw-literal rejections) and null reasons are tolerated too
    assert.doesNotThrow(() => guard('plain string rejection'))
    assert.doesNotThrow(() => guard(null))
  })
})

test('a THROWING logger cannot break the guards: the breadcrumb catches are defensive no-throw points', () => {
  const log = require_('electron-log')
  const origError = log.error
  const origWarn = log.warn
  log.error = () => { throw new Error('log sink exploded') }
  log.warn = () => { throw new Error('log sink exploded') }
  try {
    const guard = newUncaught[0]
    const boom = new Error('real bug with a dead log sink')
    assert.throws(() => guard(boom), /real bug with a dead log sink/, 'the original error is still rethrown after the breadcrumb failure')
    const rejection = newRejection[0]
    assert.doesNotThrow(() => rejection(new Error('rejected with a dead log sink')), 'the rejection guard stays silent even when the log sink throws')
  } finally {
    log.error = origError
    log.warn = origWarn
  }
})

test('a broken stdout pipe raises the swallowed stream error without crashing the process', () => {
  // the no-op 'error' listeners installed at require time keep a dead parent pipe from
  // turning a console.log into an uncaught exception — emit one for real
  assert.doesNotThrow(() => process.stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })))
  assert.doesNotThrow(() => process.stderr.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })))
})
