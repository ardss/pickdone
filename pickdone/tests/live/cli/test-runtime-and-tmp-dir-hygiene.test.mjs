/* What this file pins:
 *   - tests/lib/runtime.mjs spawnApp seeds an empty todos.db ONLY into auto-created user-data
 *     dirs: exactly one seeding write, inside the auto-dir guard; an externally supplied
 *     userDataDir is reused as-is (pinned at source level).
 *   - tests/lib/tmp-dir.mjs sweepStaleTmpDirs sweeps stale `todo-cov-*` dirs, keeps fresh ones,
 *     and leaves non-family dirs alone.
 * Run: node --test tests/live/cli/test-runtime-and-tmp-dir-hygiene.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sweepStaleTmpDirs } from '../../lib/tmp-dir.mjs'

const PICKDONE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('spawnApp seeds todos.db only for auto-created dirs (source pin)', () => {
  // spawnApp unconditionally spawned Electron, so the seeding branch is pinned at source
  // level: exactly one todos.db write, and it must live inside the `if (autoDir)` guard.
  const src = fs.readFileSync(path.join(PICKDONE, 'tests', 'lib', 'runtime.mjs'), 'utf8')
  const needle = "fs.writeFileSync(path.join(userDataDir, 'todos.db'), '')"
  const first = src.indexOf(needle)
  assert.ok(first !== -1, 'the empty-todos.db seed must still exist')
  assert.equal(src.indexOf(needle, first + 1), -1, 'exactly one seeding site (no re-introduced unconditional write)')
  const guard = src.indexOf('if (autoDir) {')
  assert.ok(guard !== -1 && guard < first, 'the seed must be inside the if (autoDir) guard')
  const guardEnd = src.indexOf('\n  }', guard)
  assert.ok(first < guardEnd, 'the seed must be inside the if (autoDir) block body')
  // external dirs keep the reuse contract: no write before the guard either
  assert.ok(!src.slice(0, guard).includes("fs.writeFileSync(path.join(userDataDir"), 'no unconditional write may precede the guard')
})

test('sweep family covers todo-cov- dirs (stale swept, fresh kept, foreign untouched)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-sweep-probe-root-'))
  const mk = (name, ageHours) => {
    const d = path.join(root, name)
    fs.mkdirSync(d, { recursive: true })
    fs.mkdirSync(path.join(d, 'inner'), { recursive: true })
    const old = new Date(Date.now() - ageHours * 3600 * 1000)
    fs.utimesSync(d, old, old)
    return d
  }
  const stale = mk('todo-cov-abcd1234', 13) // no pid encoding -> age guard alone applies
  const fresh = mk('todo-cov-fresh', 0)
  const foreign = mk('unrelated-prefix-dir', 13)
  const res = sweepStaleTmpDirs(root)
  assert.ok(!fs.existsSync(stale), 'stale todo-cov- dir must be swept')
  assert.ok(fs.existsSync(fresh), 'fresh todo-cov- dir must never be swept (mtime guard)')
  assert.ok(fs.existsSync(foreign), 'non-family dirs must be untouched')
  assert.ok(res.scanned >= 2, `family scan must have considered the todo-cov- entries (scanned=${res.scanned})`)
  fs.rmSync(root, { recursive: true, force: true })
})
