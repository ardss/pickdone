/**
 * cli/journey-sync.cjs killInstance removes its !KEEP mkdtemp user-data dir on EVERY platform
 * (the cleanup runs ahead of the platform branch) and still kills the child; with --keep the dir
 * survives. process.platform is patched per test to exercise the non-win32 branch.
 * Run: node --test tests/unit/cli/journey-sync-tempdir-cleanup.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const JOURNEY = fileURLToPath(new URL('../../../cli/journey-sync.cjs', import.meta.url))
const require = createRequire(pathToFileURL(JOURNEY))
const { killInstance } = require(JOURNEY)

const withPlatform = (platform, fn) => {
  const real = process.platform
  Object.defineProperty(process, 'platform', { value: platform })
  return Promise.resolve().then(fn).finally(() => {
    Object.defineProperty(process, 'platform', { value: real })
  })
}

test('non-win32 killInstance removes the mkdtemp user-data dir and still kills the child', async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-journey-clean-'))
  let killed = 0
  await withPlatform('linux', () => killInstance({ child: { kill () { killed++ } }, ud }))
  assert.ok(!fs.existsSync(ud), 'tmp user-data dir must be cleaned up on non-win32 too')
  assert.equal(killed, 1, 'child.kill must still be invoked on the non-win32 branch')
})

test('--keep preserves the tmp user-data dir on non-win32 (cleanup respects KEEP)', async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-journey-keep-'))
  // KEEP is read at require time from process.argv — push the flag before a fresh child require
  const code = `
    process.argv.push('--keep')
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const { killInstance } = require(${JSON.stringify(JOURNEY)})
    killInstance({ child: { kill () {} }, ud: ${JSON.stringify(ud)} }).then(() => console.log('done'))
  `
  await new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', code], { timeout: 30000 }, err => err ? reject(err) : resolve())
  })
  assert.ok(fs.existsSync(ud), '--keep must keep the tmp user-data dir')
  fs.rmSync(ud, { recursive: true, force: true })
})
