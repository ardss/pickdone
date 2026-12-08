/*
 * What the CDP client promises when the other side misbehaves: a non-JSON body, a socket that
 * closes mid-call and a peer that never answers all reject the caller instead of throwing
 * out of an event handler or hanging.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { getJSON, cdpConnect } = require('../../../cli/lib-cdp-client.cjs')

const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label}: still pending after ${ms}ms`)), ms))
])
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)))

test('getJSON rejects a non-JSON body without an uncaught exception', async () => {
  const uncaught = []
  const onUncaught = e => uncaught.push(e)
  process.on('uncaughtException', onUncaught)
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<html>stale service</html>')
  })
  const port = await listen(server)
  try {
    await assert.rejects(withTimeout(getJSON(port, '/json/version'), 3000, 'getJSON'), /non-JSON response/)
    assert.deepEqual(uncaught, [])
  } finally {
    server.close()
    process.off('uncaughtException', onUncaught)
  }
})

test('a socket that closes mid-call rejects the pending send and evalJS', async () => {
  const conns = []
  // Completes the WebSocket handshake, then drops the connection.
  const server = net.createServer(sock => {
    conns.push(sock)
    let buf = ''
    sock.on('data', d => {
      buf += d
      if (!buf.includes('\r\n\r\n')) return
      const key = /Sec-WebSocket-Key:\s*(\S+)/i.exec(buf)
      if (!key || sock.upgraded) return
      sock.upgraded = true
      sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${crypto.createHash('sha1').update(key[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`)
      setTimeout(() => sock.destroy(), 100)
    })
  })
  const port = await listen(server)
  try {
    const c = cdpConnect(`ws://127.0.0.1:${port}/devtools/browser/x`)
    await c.open
    await assert.rejects(withTimeout(c.send('Runtime.evaluate', {}), 3000, 'send on closed socket'), /CDP/)
    await assert.rejects(withTimeout(c.evalJS('1+1'), 3000, 'evalJS on closed socket'), /CDP/)
  } finally {
    conns.forEach(s => s.destroy())
    server.close()
  }
})

test('timeoutMs rejects against a peer that accepts the socket and never answers', async () => {
  const conns = []
  const server = net.createServer(sock => conns.push(sock))
  const port = await listen(server)
  try {
    const c = cdpConnect(`ws://127.0.0.1:${port}/x`, { timeoutMs: 200 })
    await assert.rejects(withTimeout(c.open, 3000, 'open timeout'), /timed out/)
    await assert.rejects(withTimeout(c.evalJS('1+1'), 3000, 'evalJS timeout'))
  } finally {
    conns.forEach(s => s.destroy())
    server.close()
  }
})
