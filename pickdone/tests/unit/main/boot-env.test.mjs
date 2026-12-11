/**
 * [boot-env] src/main/boot-env.js — the boot-time environment switches that must be decided
 * BEFORE app ready (W79 size-split from index.js).
 *
 * The module runs its whole body at require time, so the test drives each boot scenario
 * through a fresh require with the electron / fs / data-location seams stubbed at
 * Module._load (the established pattern: tests/unit/main/isSafeExternal-single-source.test.mjs).
 * Pinned contract:
 *   - 'disable-http-cache' is always appended (stale-ESM blank-screen root cause);
 *   - userData priority: TODO_USER_DATA_DIR env > boot redirect file > electron default;
 *   - config.json enableHardwareAcceleration:false disables HW accel, any other content
 *     (or a missing file — first launch) leaves it alone;
 *   - bootRedirectState is snapshotted at module init and exported verbatim.
 *
 * Run: node --test tests/unit/main/boot-env.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'
import { fixtureDir } from '../../support/fixture-dir.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const BOOT_ENV = path.join(ROOT, 'src/main/boot-env.js')

/** Require boot-env fresh (cache cleared) with the three seams stubbed. Returns the spies. */
function bootWith ({ redirect = null, state = { source: 'redirect', dir: null }, configJson } = {}) {
  const require_ = createRequire(import.meta.url)
  const resolved = require_.resolve(BOOT_ENV)
  delete require_.cache[resolved]
  const Module = require_('module')
  const calls = { switches: [], setPath: [], hwDisabled: 0 }
  const electronStub = {
    app: {
      commandLine: { appendSwitch: (...args) => calls.switches.push(args[0]) },
      setPath: (name, value) => calls.setPath.push([name, value]),
      getPath: () => path.join(ROOT, 'unused-userdata'),
      disableHardwareAcceleration: () => { calls.hwDisabled += 1 }
    }
  }
  const realFs = fs
  const fsStub = Object.assign({}, realFs, {
    readFileSync: (p, enc) => {
      if (String(p).endsWith('config.json')) {
        if (configJson === undefined) {
          // first launch: no config file next to userData
          throw Object.assign(new Error('ENOENT: no config on first launch'), { code: 'ENOENT' })
        }
        return configJson
      }
      return realFs.readFileSync(p, enc)
    }
  })
  const dataLocationStub = {
    readBootRedirect: () => redirect,
    readBootRedirectState: () => state
  }
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === 'fs') return fsStub
    if (request === './data-location.cjs') return dataLocationStub
    return origLoad.call(this, request, parent, isMain)
  }
  try {
    const mod = require_(resolved)
    return { calls, bootRedirectState: mod.bootRedirectState }
  } finally {
    Module._load = origLoad
  }
}

test('boot always disables the http cache; TODO_USER_DATA_DIR wins over the boot redirect file', () => {
  const savedEnv = process.env.TODO_USER_DATA_DIR
  const isolated = fixtureDir('boot-env-isolated')
  process.env.TODO_USER_DATA_DIR = isolated
  try {
    const { calls, bootRedirectState } = bootWith({ redirect: 'X:\\boot-redirect', state: { source: 'redirect', dir: 'X:\\boot-redirect' } })
    assert.deepEqual(calls.switches, ['disable-http-cache'], 'the stale-renderer-cache switch is appended on every boot')
    assert.deepEqual(calls.setPath, [['userData', isolated]], 'the env data dir is the highest-priority userData')
    assert.equal(calls.hwDisabled, 0, 'no config on first launch leaves HW acceleration alone')
    assert.deepEqual(bootRedirectState, { source: 'redirect', dir: 'X:\\boot-redirect' }, 'the boot-redirect state is snapshotted at module init and exported verbatim')
  } finally {
    if (savedEnv === undefined) delete process.env.TODO_USER_DATA_DIR
    else process.env.TODO_USER_DATA_DIR = savedEnv
  }
})

test('without TODO_USER_DATA_DIR the boot redirect file decides the userData dir', () => {
  const savedEnv = process.env.TODO_USER_DATA_DIR
  delete process.env.TODO_USER_DATA_DIR
  try {
    const { calls } = bootWith({ redirect: 'Y:\\relocated-data' })
    assert.deepEqual(calls.setPath, [['userData', 'Y:\\relocated-data']], 'the boot redirect wins over the electron default')
  } finally {
    if (savedEnv !== undefined) process.env.TODO_USER_DATA_DIR = savedEnv
  }
})

test('config.json enableHardwareAcceleration:false disables HW acceleration (must be decided before ready)', () => {
  const savedEnv = process.env.TODO_USER_DATA_DIR
  process.env.TODO_USER_DATA_DIR = fixtureDir('boot-env-hwoff')
  try {
    const { calls } = bootWith({ configJson: '{"enableHardwareAcceleration":false}' })
    assert.equal(calls.hwDisabled, 1, 'the explicit opt-out is honored exactly once')
  } finally {
    if (savedEnv === undefined) delete process.env.TODO_USER_DATA_DIR
    else process.env.TODO_USER_DATA_DIR = savedEnv
  }
})

test('any other config content (opt-in flag, garbage JSON) keeps HW acceleration on', () => {
  const savedEnv = process.env.TODO_USER_DATA_DIR
  process.env.TODO_USER_DATA_DIR = fixtureDir('boot-env-hwon')
  try {
    const on = bootWith({ configJson: '{"enableHardwareAcceleration":true}' })
    assert.equal(on.calls.hwDisabled, 0, 'an explicit opt-in does not disable')
    const garbage = bootWith({ configJson: '{ not json' })
    assert.equal(garbage.calls.hwDisabled, 0, 'a broken config is tolerated (first-launch shape), not fatal')
  } finally {
    if (savedEnv === undefined) delete process.env.TODO_USER_DATA_DIR
    else process.env.TODO_USER_DATA_DIR = savedEnv
  }
})
