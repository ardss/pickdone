/**
 * tests/support/safe-ports.mjs: a port-0 listen must never settle on a port fetch() refuses.
 * Windows hands out ephemeral ports sequentially, so one walk onto 6665 made every loopback
 * server started next unreachable ("fetch failed (Error: bad port)") — a random red per run.
 * The refused-port path is exercised by marking the port the OS just drew as refused.
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { BLOCKED_PORTS } from '../../support/safe-ports.mjs'

const refused = BLOCKED_PORTS

async function startHttp () {
  const server = http.createServer((req, res) => { res.end('ok') })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

test('an ephemeral listen settles on a port fetch() can reach', async () => {
  const server = await startHttp()
  try {
    const { port } = server.address()
    assert.equal(refused.has(port), false, 'the settled port must not be one fetch() refuses')
    const res = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(await res.text(), 'ok')
  } finally { await new Promise(resolve => server.close(resolve)) }
})

test('a listen that lands on a refused port is redrawn before "listening" fires', async () => {
  const server = http.createServer((req, res) => { res.end('ok') })
  const seenPorts = []
  server.on('listening', () => { seenPorts.push(server.address().port) })
  // Mark the next port the OS will draw: a throwaway listener takes one, and its number is
  // (on a sequential allocator) what the server under test would have taken; refuse any
  // port in a small window after it so the redraw is deterministic on any allocator.
  const probe = http.createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const probePort = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const marked = []
  for (let p = probePort; p < probePort + 64; p++) { refused.add(p); marked.push(p) }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address()
    assert.equal(refused.has(port), false, 'the settled port is not a refused one')
    assert.equal(seenPorts.length, 1, '"listening" fired exactly once: the refused draw was never announced')
    const res = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(await res.text(), 'ok')
  } finally {
    for (const p of marked) refused.delete(p)
    await new Promise(resolve => server.close(resolve))
  }
})

test('a listen on an explicit port is never touched', async () => {
  const server = http.createServer()
  const probe = http.createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  refused.add(port)
  try {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    assert.equal(server.address().port, port)
  } finally {
    refused.delete(port)
    await new Promise(resolve => server.close(resolve))
  }
})
