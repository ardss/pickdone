/**
 * Pins isDistFresh (scripts/dist-freshness.mjs), the fingerprint app-dev.mjs uses to decide whether
 * `npm start` may skip the vite rebuild. It fingerprints renderer/js, renderer/index.html,
 * vite.config.mjs, shared/** and assets/**, so editing a shared module or an asset never leaves the
 * dist reading as fresh (a stale build would be served silently).
 * - dist newer than ALL sources -> fresh, rebuild skipped.
 * - A shared/** or assets/** change newer than dist -> not fresh; a renderer/js change -> not fresh.
 * - Missing dist -> not fresh (first run must build).
 * - A stat failure inside the recursive walk -> not fresh, no throw.
 * Plain node, temp fixtures (no electron launch, no real %APPDATA%).
 * Run: node --test test/dist-freshness.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDistFresh } from '../scripts/dist-freshness.mjs'

function fixtureAppRoot () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-fresh-'))
  for (const f of [
    ['renderer', 'js', 'app.js'],
    ['renderer', 'index.html'],
    ['vite.config.mjs'],
    ['shared', 'sort-core.mjs'],
    ['assets', 'img', 'logo.png'],
  ]) {
    const p = path.join(root, ...f)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, 'x')
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(p, old, old) // all sources 60s old
  }
  const distIdx = path.join(root, 'renderer-dist', 'index.html')
  fs.mkdirSync(path.dirname(distIdx), { recursive: true })
  fs.writeFileSync(distIdx, 'x')
  return root
}

const touch = (root, segs) => fs.utimesSync(path.join(root, ...segs), new Date(), new Date())
const build = (root) => touch(root, ['renderer-dist', 'index.html']) // dist newer than everything

test('dist newer than ALL sources (incl. shared/assets) → fresh, rebuild skipped', () => {
  const root = fixtureAppRoot()
  build(root)
  assert.equal(isDistFresh(root), true)
})

test('a shared/** change newer than dist → NOT fresh', () => {
  const root = fixtureAppRoot()
  build(root)
  touch(root, ['shared', 'sort-core.mjs'])
  assert.equal(isDistFresh(root), false, 'editing shared/** must invalidate the dist')
})

test('an assets/** change newer than dist → NOT fresh', () => {
  const root = fixtureAppRoot()
  build(root)
  touch(root, ['assets', 'img', 'logo.png'])
  assert.equal(isDistFresh(root), false, 'editing assets/** must invalidate the dist')
})

test('renderer/js change newer than dist → NOT fresh (existing behavior preserved)', () => {
  const root = fixtureAppRoot()
  build(root)
  touch(root, ['renderer', 'js', 'app.js'])
  assert.equal(isDistFresh(root), false)
})

test('missing dist → NOT fresh (first run must build)', () => {
  const root = fixtureAppRoot()
  fs.rmSync(path.join(root, 'renderer-dist'), { recursive: true, force: true })
  assert.equal(isDistFresh(root), false)
})

test('stat failure inside recursive walk → NOT fresh, no throw (no raw EPERM/ENOENT stack)', () => {
  const root = fixtureAppRoot()
  build(root)
  const realStatSync = fs.statSync
  let thrown = false
  try {
    // Simulate TOCTOU/EPERM: stat of one shared/** entry fails mid-walk
    fs.statSync = (p, ...rest) => {
      if (String(p).includes(path.join('shared', 'sort-core.mjs'))) {
        thrown = true
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
      return realStatSync(p, ...rest)
    }
    // must not throw; unknown subtree mtime → Infinity → fail toward rebuild
    assert.equal(isDistFresh(root), false, 'unreadable source must force a rebuild, not crash or read as fresh')
  } finally {
    fs.statSync = realStatSync
  }
  assert.equal(thrown, true, 'fixture must have actually triggered the failing stat')
})
