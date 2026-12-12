// The unit tier owns its effects. A test in tests/unit may not write to the disk, start a
// process, listen on a socket or open a worker thread: every one of those hands the test's
// outcome to the machine (a held file operation, a slow process start) and to whatever else
// is running. A test whose SUBJECT is such an effect — real SQLite files, durable writes,
// quarantine renames, a real listener — is an integration test and lives in
// tests/integration, where the budget is sized for real effects.
//
// A named import of a builtin (`import { spawn } from 'node:child_process'`) is bound to the
// function that exists when the module is first linked, so a wrapper installed later is never
// seen. The wrappers are therefore installed as early as a fork can run code: vitest.config.mjs
// preloads this file (--import) in every fork, in the OFF tier (everything passes through). The
// runner itself keeps working; tests/support/setup.mjs arms the guard for the unit project only,
// and an armed call raises EffectViolation naming the operation, so the test fails at the exact
// line that reached out.
// Reading is allowed: the source-anchor tests read repository files, which is cheap and
// side-effect free. PICKDONE_EFFECT_MODE=record turns the raise into a census: the effects of
// each test file are kept in memory and flushed by tests/support/setup.mjs (afterAll) as one
// JSON per test file under PICKDONE_EFFECT_REPORT_DIR.
import { createRequire } from 'node:module'

// node:fs and node:path are required, never imported: an ESM import of a builtin links its named
// exports to what exists at that moment, and this file must wrap before anything links them.
const req = createRequire(import.meta.url)
const fs = req('node:fs')
const path = req('node:path')

export class EffectViolation extends Error {
  constructor (op, detail) {
    super(`unit tier reached outside the process: ${op}(${detail}). A unit test owns its effects — inject a fake (the fsMod / deps seams) or, when the subject is the real effect, move this file to tests/integration.`)
    this.name = 'EffectViolation'
    this.op = op
  }
}

const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_TRUNC

function openIsWrite (flags) {
  if (typeof flags === 'number') return (flags & WRITE_FLAGS) !== 0
  const f = String(flags)
  return /[wa+]/.test(f)
}

function describe (args) {
  const a = args[0]
  if (a === undefined) return ''
  try { return String(a instanceof URL ? a.pathname : Buffer.isBuffer(a) ? a.toString() : typeof a === 'object' && a !== null ? (a.path || '') : a).slice(0, 160) } catch { return '' }
}

const recorded = []
let mode = 'off' // off | throw | record

// A wrapper must answer to everything the original did: util.promisify reads a symbol off the
// function (execFile), callers read fn.name. Own properties travel; prototype and the keys the
// wrapper already owns and cannot redefine stay as they are.
function copyOwnProps (wrapper, original) {
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'prototype') continue
    try {
      Object.defineProperty(wrapper, key, { ...Object.getOwnPropertyDescriptor(original, key), configurable: true })
    } catch { /* non-configurable on the wrapper: it keeps its own */ }
  }
}

function guard (object, name, label, isWrite) {
  const original = object[name]
  if (typeof original !== 'function') return
  const wrapped = function (...args) {
    if (isWrite && !isWrite(args)) return original.apply(this, args)
    if (mode === 'record') {
      if (recorded.length < 50) recorded.push({ op: label, arg: describe(args) })
    }
    if (mode !== 'throw') return original.apply(this, args)
    throw new EffectViolation(label, describe(args))
  }
  copyOwnProps(wrapped, original)
  object[name] = wrapped
}

/** A class constructor: the wrapper must stay a class, or 'new X()' and 'extends X' break. */
function guardClass (object, name, label, isWrite) {
  const Original = object[name]
  if (typeof Original !== 'function') return
  const Wrapped = class extends Original {
    constructor (...args) {
      if (isWrite && !isWrite(args)) super(...args)
      else if (mode !== 'throw') { if (mode === 'record' && recorded.length < 50) recorded.push({ op: label, arg: describe(args) }); super(...args) }
      else throw new EffectViolation(label, describe(args))
    }
  }
  copyOwnProps(Wrapped, Original)
  object[name] = Wrapped
}

/** Preload entry: wrap everything, enforce nothing. */
export function installEffectGuard () {
  const SYNC_WRITES = [
    'writeFileSync', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'renameSync', 'rmSync', 'rmdirSync', 'unlinkSync',
    'copyFileSync', 'cpSync', 'truncateSync', 'ftruncateSync', 'chmodSync', 'fchmodSync', 'utimesSync', 'lutimesSync',
    'symlinkSync', 'linkSync', 'fsyncSync', 'fdatasyncSync', 'writeSync', 'writevSync', 'mkdtempDisposableSync',
    'openSync', 'createWriteStream', 'writeFile'
  ]
  for (const name of SYNC_WRITES) {
    const isWrite = name === 'openSync' ? args => openIsWrite(args[1]) : name === 'writeSync' || name === 'writevSync' ? () => true : undefined
    guard(fs, name, 'fs.' + name, isWrite)
  }
  for (const name of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rename', 'rm', 'rmdir', 'unlink', 'copyFile', 'cp', 'truncate', 'chmod', 'utimes', 'symlink', 'link', 'open', 'createWriteStream']) {
    const isWrite = name === 'open' ? args => openIsWrite(args[1]) : undefined
    guard(fs.promises, name, 'fs.promises.' + name, isWrite)
  }
  guardClass(req('node:worker_threads'), 'Worker', 'new Worker()')
  const cp = req('node:child_process')
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) guard(cp, name, 'child_process.' + name)
  const net = req('node:net')
  guard(net.Server.prototype, 'listen', 'server.listen')
  // A native addon gets the real filesystem, network and process APIs without going through
  // the wrapped entry points: loading one is an effect of its own (the SQLite driver, Electron).
  if (typeof process.dlopen === 'function') guard(process, 'dlopen', 'process.dlopen')
  guard(req('node:dgram').Socket.prototype, 'bind', 'dgram.bind')
}

export function recordedEffects () { return recorded }

/** The preload is loaded natively while setup.mjs and the tests are loaded through Vite, which
 * makes separate module instances: they reach the one installed instance through this global. */
export const EFFECT_GUARD = Symbol.for('pickdone.effectGuard')

export function publishEffectGuard () {
  globalThis[EFFECT_GUARD] = { EffectViolation, setEffectTier, census, writeCensus }
}

/** switchTier() is called by setup.mjs once the tier is known. */
export function setEffectTier (tier) {
  // record (the census) forwards in any tier, so a tier can be surveyed before it is enforced
  mode = process.env.PICKDONE_EFFECT_MODE === 'record' ? 'record' : tier === 'unit' ? 'throw' : 'off'
}

/** Census only: which test file is running (its path names the report) and the first line that
 * reached out, if any — null for a clean file. */
export function census (file) {
  if (mode !== 'record') return null
  return { file, effects: recorded.slice() }
}

/** Census only: write one file's report, bypassing the guarded fs entry points. */
export function writeCensus (dir, report) {
  const raw = req('node:fs')
  raw.mkdirSync(dir, { recursive: true })
  const name = report.file.split(path.sep).join('/').replace(/[^A-Za-z0-9._-]/g, '_').slice(-120)
  raw.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(report))
}
