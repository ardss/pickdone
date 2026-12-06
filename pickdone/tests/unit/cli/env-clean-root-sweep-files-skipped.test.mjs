/**
 * W87-F2 fix 2 regression — cli/env-clean.js: the legacy %TEMP% root sweep was the only sweep
 * without a directory filter, so a stale FILE (>12h old) whose name matched the TEST_TMP_FAMILY
 * prefix (e.g. `pickdone-notes.txt`) was collected and rmSync'd like a directory. The sweep now
 * uses withFileTypes and skips non-directories, matching the pickdone-tests/ loop.
 * Run: node --test tests/unit/cli/env-clean-root-sweep-files-skipped.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
const touchOld = p => { const d = new Date(OLD); fs.utimesSync(p, d, d) }

function buildWorld () {
  const fakeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-root-'))
  const realTmpdir = os.tmpdir
  os.tmpdir = () => fakeTmp
  const require_ = createRequire(import.meta.url)
  const envClean = require_('../../../cli/env-clean.js')
  const appRoot = fs.mkdtempSync(path.join(fakeTmp, 'app-root-'))
  // stale family-matching FILE in the %TEMP% root (old code collected and deleted this)
  const staleFile = path.join(fakeTmp, 'pickdone-stale-file.txt')
  fs.writeFileSync(staleFile, 'data')
  touchOld(staleFile)
  // fresh family-matching file: must survive both before and after the fix
  const freshFile = path.join(fakeTmp, 'pickdone-fresh-file.txt')
  fs.writeFileSync(freshFile, 'data')
  // stale family-matching DIRECTORY: still a legit cleanup target
  const staleDir = path.join(fakeTmp, 'pickdone-stale-family')
  fs.mkdirSync(staleDir)
  touchOld(staleDir)
  return { envClean, fakeTmp, appRoot, staleFile, freshFile, staleDir, restore: () => { os.tmpdir = realTmpdir } }
}

test('a stale family-matching FILE in the tmpdir root is never collected as a cleanup target', () => {
  const w = buildWorld()
  try {
    const targets = w.envClean.collectTargets({ appRoot: w.appRoot }).map(t => t.p)
    assert.ok(!targets.includes(w.staleFile), 'stale root FILE must not be collected')
    assert.ok(targets.includes(w.staleDir), 'stale root DIRECTORY is still collected')
    assert.ok(!targets.includes(w.freshFile), 'fresh file keeps the stale guard')
  } finally { w.restore() }
})

test('a real cleanEnv run deletes the stale directory but leaves root files on disk', () => {
  const w = buildWorld()
  try {
    const r = w.envClean.cleanEnv({ appRoot: w.appRoot })
    assert.equal(r.failedCount, 0)
    assert.ok(fs.existsSync(w.staleFile), 'stale root FILE survives the clean')
    assert.ok(fs.existsSync(w.freshFile), 'fresh root FILE survives the clean')
    assert.ok(!fs.existsSync(w.staleDir), 'stale root DIRECTORY is removed')
  } finally { w.restore() }
})
