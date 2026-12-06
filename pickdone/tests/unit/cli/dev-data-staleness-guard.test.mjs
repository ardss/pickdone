/** W94 F4 regression: `.dev-data` must carry the SAME staleness guard as every other
 *  sweep family in cli/env-clean.js. It used to be pushed as a cleanup target
 *  UNCONDITIONALLY, and cleanEnv rmSync's targets recursive — a LIVE dev App's data dir
 *  was deleted mid-session. Now: a recently modified (in-use) .dev-data is skipped; only
 *  one quiet for longer than the 12h STALE_MS window is collected.
 *  Behavioral: exercises collectTargets against a real temp appRoot (utimes sets mtime).
 * Run: node --test tests/unit/cli/dev-data-staleness-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { collectTargets } = require_('../../../cli/env-clean.js')

const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
const touchOld = p => { const d = new Date(OLD); fs.utimesSync(p, d, d) }

test('a freshly modified .dev-data (live dev App) is NEVER a cleanup target', () => {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-fresh-'))
  const devData = path.join(appRoot, '.dev-data')
  fs.mkdirSync(devData)
  fs.writeFileSync(path.join(devData, 'db.sqlite'), 'live data')
  try {
    const targets = collectTargets({ appRoot })
    assert.equal(targets.some(t => t.p === devData), false, 'in-use .dev-data is skipped')
  } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
})

test('a stale .dev-data (quiet > 12h) is still collected', () => {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-stale-'))
  const devData = path.join(appRoot, '.dev-data')
  fs.mkdirSync(devData)
  fs.writeFileSync(path.join(devData, 'db.sqlite'), 'abandoned')
  touchOld(devData)
  try {
    const targets = collectTargets({ appRoot })
    assert.equal(targets.some(t => t.p === devData), true, 'stale .dev-data is a legit cleanup target')
  } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
})

test('a missing .dev-data contributes no target (no crash, no phantom entry)', () => {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-none-'))
  try {
    const targets = collectTargets({ appRoot })
    assert.equal(targets.some(t => t.p === path.join(appRoot, '.dev-data')), false)
  } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
})
