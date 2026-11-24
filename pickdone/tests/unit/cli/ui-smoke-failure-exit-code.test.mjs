/**
 * W81 F2 — ui-smoke.js must PROPAGATE its failure count to the process exit code.
 *
 * The walkthrough set `process.exitCode = 1` on the failed path but then called
 * `process.exit(0)` unconditionally — the smoke gate exited green even with failed checks
 * (same fake-green family as tests/ui-smoke.mjs, which already exits with the failure count).
 *
 * Behavioral proof: a stub CDP surface (HTTP /json/list + a minimal WebSocket endpoint that
 * answers Runtime.evaluate) makes the walkthrough run to completion with every assertion
 * FAILING; the process must exit non-zero. Under the old unconditional exit(0) this exits 0.
 *
 * Run: node --test tests/unit/cli/ui-smoke-failure-exit-code.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import crypto from 'node:crypto'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const UI_SMOKE = path.join(PICKDONE, 'cli', 'ui-smoke.js')
const PORT = 9333

// —— minimal CDP stub (built-ins only) ——

/** Unmasked server → client text frame (opcode 0x81). */
function wsFrame (str) {
  const payload = Buffer.from(str, 'utf8')
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

/** Parse one complete masked client text frame out of buf; returns { msg, rest } or { msg: null, rest: buf }. */
function wsRead (buf) {
  if (buf.length < 2) return { msg: null, rest: buf }
  const len0 = buf[1] & 0x7f
  let off = 2
  let len = len0
  if (len0 === 126) { if (buf.length < 4) return { msg: null, rest: buf }; len = buf.readUInt16BE(2); off = 4 }
  else if (len0 === 127) { if (buf.length < 10) return { msg: null, rest: buf }; len = Number(buf.readBigUInt64BE(2)); off = 10 }
  const mask = buf.subarray(off, off + 4); off += 4
  if (buf.length < off + len) return { msg: null, rest: buf }
  const data = Buffer.from(buf.subarray(off, off + len))
  for (let i = 0; i < len; i++) data[i] ^= mask[i % 4]
  return { msg: data.toString('utf8'), rest: buf.subarray(off + len) }
}

/** One Runtime.evaluate result value; everything fails except the ready-loop's probe. */
function stubEvalValue (expr) {
  return expr.includes('$store.state.todo.todoList)') ? true : false
}

function startStub () {
  let sock = null
  const server = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify([{
        description: '', devtoolsFrontendUrl: '', id: 'stub-page', title: 'stub',
        type: 'page', url: 'http://127.0.0.1/#/todo-list',
        webSocketDebuggerUrl: `ws://127.0.0.1:${PORT}/stub-page`
      }]))
      return
    }
    res.writeHead(404); res.end()
  })
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
    sock = socket
    let buf = Buffer.alloc(0)
    socket.on('data', d => {
      buf = Buffer.concat([buf, d])
      for (;;) {
        const { msg, rest } = wsRead(buf)
        buf = rest
        if (msg === null) return
        let parsed; try { parsed = JSON.parse(msg) } catch { continue }
        if (parsed.method === 'Runtime.evaluate') {
          socket.write(wsFrame(JSON.stringify({ id: parsed.id, result: { result: { value: stubEvalValue(parsed.params.expression) } } })))
        } else {
          socket.write(wsFrame(JSON.stringify({ id: parsed.id, result: {} })))
        }
      }
    })
    // The walkthrough's process.exit(…) tears the socket down mid-stream — without an error
    // handler the resulting ECONNRESET crashes the stub server mid-test.
    socket.on('error', () => { try { socket.destroy() } catch { /* already dead */ } })
  })
  return new Promise((res, rej) => {
    server.once('error', rej)
    server.listen(PORT, '127.0.0.1', () => res({
      close: () => new Promise(done => { try { if (sock) sock.destroy() } catch { /* already dead */ } server.close(() => done()) })
    }))
  })
}

test('ui-smoke exits non-zero when walkthrough assertions fail (exit code propagation)', async t => {
  // A real App on 9333 makes the stub unreachable — skip rather than flake
  const occupied = await new Promise(res => {
    const probe = http.get({ host: '127.0.0.1', port: PORT, path: '/json/list', timeout: 500 }, r => { res(true); r.resume() })
    probe.on('error', () => res(false)); probe.on('timeout', () => { probe.destroy(); res(false) })
  })
  if (occupied) return t.skip('a real CDP App is listening on 9333 — stub test skipped')

  const stub = await startStub()
  try {
    // async spawn, NOT spawnSync: the stub must keep serving the walkthrough's HTTP/WS traffic
    // while the child runs — a blocking spawnSync would freeze the stub's event loop and hang
    // the child on its very first CDP request.
    const child = spawn(process.execPath, [UI_SMOKE], { cwd: PICKDONE, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = await new Promise((resolve, reject) => {
      let acc = ''
      const timer = setTimeout(() => reject(new Error('ui-smoke did not exit within 60s')), 60000)
      child.stdout.on('data', d => { acc += d })
      child.stderr.on('data', d => { acc += d })
      child.on('error', reject)
      child.on('exit', code => { clearTimeout(timer); resolve({ code, output: acc }) })
    })
    assert.match(out.output, /failed/, 'the run must reach the failure summary (stub made every assertion fail)')
    assert.notEqual(out.code, 0, 'red before the fix: the unconditional exit(0) swallowed the failure exitCode')
    assert.equal(out.code, 1, 'failure count must surface as exit code 1 (parity with tests/ui-smoke.mjs)')
  } finally {
    await stub.close()
  }
})
