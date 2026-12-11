/**
 * [IPC registry] handlers/registry.js — collectIpcHandlers merges every main-process IPC
 * handler module incrementally and FAILS LOUD on a duplicate channel name instead of
 * letting Object.assign silently shadow the earlier handler.
 *
 * The real handler modules pull in electron, electron-updater and the whole db layer; the
 * registry's own contract is only "call each builder with the same hctx, merge the maps,
 * refuse collisions". The 12 builder modules are therefore stubbed at the Module._load seam
 * (the same pattern tests/unit/main/isSafeExternal-single-source.test.mjs uses). The requires
 * happen INSIDE collectIpcHandlers (lazy builder lambdas), so the Module._load window must
 * span the collect() call itself, not just the module load.
 *
 * Run: node --test tests/unit/main/handlers-registry-duplicate-channel.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'module'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const REGISTRY = path.join(ROOT, 'src/main/handlers/registry.js')

/** Factory stubs: module B returns `moduleA_channel` so every builder is reachable. */
function makeStubModules (hctxSeen) {
  const mod = channels => {
    const fn = ctx => { hctxSeen.push(ctx); return channels }
    return fn
  }
  return {
    './todo': mod({ 'todo:add': () => 1, 'todo:list': () => 2 }),
    './settings': mod({ 'settings:get': () => 3 }),
    './security': mod({ 'security:lock': () => 4 }),
    './backup': mod({ 'backup:create': () => 5 }),
    './attachments': mod({ 'att:list': () => 6 }),
    './csv-import': mod({ 'csv:import': () => 7 }),
    './tomato': mod({ 'tomato:start': () => 8 }),
    './system': mod({ 'sys:open-external': () => 9 }),
    '../win-bind': mod({ 'win-bind:attach': () => 10 }),
    '../cross-platform/bridge-ipc': { bridgeIpcHandlers: mod({ 'crossplatform:get': () => 11 }) },
    '../sync/relay-ipc': { relayIpcHandlers: mod({ 'syncRelay:status': () => 12 }) },
    './extension-connect': { extensionConnectHandlers: mod({ 'extensionConnect:begin': () => 13 }) }
  }
}

/** Load registry fresh and run collectIpcHandlers(hctx) while the stub seam is installed. */
function collectWith (stub, hctx) {
  const require_ = createRequire(import.meta.url)
  const resolved = require_.resolve(REGISTRY)
  delete require_.cache[resolved]
  const Module = require_('module')
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stub, request)) return stub[request]
    return origLoad.call(this, request, parent, isMain)
  }
  try {
    const { collectIpcHandlers } = require_(resolved)
    return collectIpcHandlers(hctx)
  } finally {
    Module._load = origLoad
  }
}

test('collectIpcHandlers merges every handler module and hands the SAME hctx to all 12 builders', () => {
  const hctxSeen = []
  const stub = makeStubModules(hctxSeen)
  const hctx = { db: { ok: true }, i18n: { mt: k => k } }
  const handlers = collectWith(stub, hctx)

  // every channel from every module is present with the exact result its builder wired
  assert.equal(handlers['todo:add'](), 1)
  assert.equal(handlers['todo:list'](), 2)
  assert.equal(handlers['settings:get'](), 3)
  assert.equal(handlers['security:lock'](), 4)
  assert.equal(handlers['backup:create'](), 5)
  assert.equal(handlers['att:list'](), 6)
  assert.equal(handlers['csv:import'](), 7)
  assert.equal(handlers['tomato:start'](), 8)
  assert.equal(handlers['sys:open-external'](), 9)
  assert.equal(handlers['win-bind:attach'](), 10)
  assert.equal(handlers['crossplatform:get'](), 11)
  assert.equal(handlers['syncRelay:status'](), 12)
  assert.equal(handlers['extensionConnect:begin'](), 13)
  assert.equal(Object.keys(handlers).length, 13, 'no channel is dropped and none is invented')
  assert.equal(hctxSeen.length, 12, 'all 12 builder sources were invoked')
  assert.ok(hctxSeen.every(seen => seen === hctx), 'each builder receives the same hctx object')
})

test('a duplicate channel name across two handler modules throws instead of shadowing', () => {
  const hctxSeen = []
  const stub = makeStubModules(hctxSeen)
  stub['./settings'] = () => ({ 'todo:add': () => 'second-module-version' }) // registers AFTER ./todo
  assert.throws(
    () => collectWith(stub, {}),
    e => /duplicate IPC channel registration/.test(e.message) && e.message.includes('"todo:add"'),
    'the error names the colliding channel'
  )
})

test('channels shadowing Object.prototype keys (constructor/toString) register via hasOwnProperty, not `in`', () => {
  const hctxSeen = []
  const stub = makeStubModules(hctxSeen)
  stub['./todo'] = () => ({ constructor: () => 'ctor-handler' })
  stub['./settings'] = () => ({ toString: () => 'tos-handler' })
  const handlers = collectWith(stub, {})
  // a plain `ch in handlers` membership check would false-positive these as duplicates
  assert.equal(handlers.constructor(), 'ctor-handler', 'an own channel named constructor is a real channel')
  assert.equal(handlers.toString(), 'tos-handler', 'an own channel named toString is a real channel')
})
