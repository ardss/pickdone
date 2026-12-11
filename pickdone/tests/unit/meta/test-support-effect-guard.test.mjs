// The effect guard is what makes "unit" mean something: this file fails if a unit test could
// again write to the disk, start a process, open a socket or use a worker thread unnoticed.
import assert from 'node:assert/strict'
import cp, { spawn } from 'node:child_process'
import fs, { mkdirSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { test } from 'vitest'
import { EFFECT_GUARD } from '../../support/effect-guard.mjs'

// the class comes from the installed instance (see setup.mjs), not from this file's import
const { EffectViolation } = globalThis[EFFECT_GUARD]
// record mode (the migration census) forwards instead of raising, so there is nothing to assert
const effect = process.env.PICKDONE_EFFECT_MODE === 'record' ? op => op() : op => assert.throws(op, EffectViolation)

test('the unit tier is the guarded tier', () => {
  assert.equal(process.env.PICKDONE_TIER, 'unit')
})

test('a unit test cannot write to the disk', () => {
  effect(() => fs.writeFileSync(path.join(os.tmpdir(), 'guard-probe.txt'), 'x'))
  effect(() => mkdirSync(path.join(os.tmpdir(), 'guard-probe-dir')))
  effect(() => fs.promises.writeFile(path.join(os.tmpdir(), 'guard-probe.txt'), 'x'))
  effect(() => fs.createWriteStream(path.join(os.tmpdir(), 'guard-probe.txt')))
})

test('a unit test cannot start a process or a worker thread', () => {
  effect(() => spawn(process.execPath, ['--version']))
  effect(() => cp.execSync(''))
  effect(() => new Worker(path.join(os.tmpdir(), 'guard-probe.mjs'), {}))
})

test('a unit test cannot load a native addon', () => {
  effect(() => process.dlopen({ exports: {} }, 'nonexistent-guard-probe.node'))
})

test('a unit test cannot listen on a socket', () => {
  const server = http.createServer()
  effect(() => server.listen(0))
})

test('reading the repository stays allowed (source-anchor tests depend on it)', () => {
  assert.ok(fs.readFileSync(new URL(import.meta.url), 'utf8').includes('reading the repository'))
  assert.ok(fs.existsSync(new URL('./', import.meta.url)))
})
