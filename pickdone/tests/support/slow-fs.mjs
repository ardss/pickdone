// Reports synchronous file operations that took far longer than they should.
//
// A test's wall-clock budget cannot tell a stuck program from a stalled machine: when one
// 20 ms writeFileSync is held for 40 s the test reads as a plain 30 s timeout and the report
// names only the test. This monitor wraps the sync fs entry points, and any call held longer
// than LIMIT_MS is printed the moment it returns with the operation, the path and the time —
// so the failure output says "writeFileSync held 41 s at 04:40:02" instead of leaving the
// cause to guesswork. It observes only: every call is forwarded unchanged.
import fs from 'node:fs'

const LIMIT_MS = Number(process.env.PICKDONE_SLOW_FS_MS) || 2000

const SYNC_OPS = [
  'readFileSync', 'writeFileSync', 'appendFileSync', 'renameSync', 'existsSync', 'statSync', 'lstatSync',
  'mkdirSync', 'mkdtempSync', 'readdirSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'copyFileSync', 'openSync',
  'fsyncSync', 'closeSync', 'fstatSync', 'readSync', 'writeSync', 'realpathSync', 'accessSync', 'chmodSync',
  'utimesSync', 'linkSync', 'symlinkSync', 'truncateSync', 'ftruncateSync', 'fchmodSync'
]

let installed = false

export function installSlowFsMonitor () {
  if (installed) return
  installed = true
  for (const op of SYNC_OPS) {
    const original = fs[op]
    if (typeof original !== 'function') continue
    fs[op] = function (...args) {
      const started = process.hrtime.bigint()
      try { return original.apply(this, args) } finally {
        const ms = Number(process.hrtime.bigint() - started) / 1e6
        if (ms >= LIMIT_MS) {
          const target = args.find(a => typeof a === 'string' || a instanceof URL || Buffer.isBuffer(a))
          let what = ''
          try { what = target === undefined ? 'fd ' + args[0] : String(target instanceof Buffer ? target.toString() : target) } catch { what = '?' }
          // printed raw: a console call here would itself go through the wrapped fs on some reporters
          process.stderr.write(`[slow-fs] ${op} held ${Math.round(ms / 1000)}s (ended ${new Date().toISOString()}) ${what.slice(0, 200)}\n`)
        }
      }
    }
  }
}

export { LIMIT_MS }
