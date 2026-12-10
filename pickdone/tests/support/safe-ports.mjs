// fetch() (WHATWG "bad port" list, enforced by undici and by Chromium) refuses a fixed set of
// ports. A server asked for port 0 gets whatever the OS hands out, and Windows allocates
// ephemeral ports sequentially, so once the allocator walks onto 6665 it stays there: every
// loopback listener started afterwards for a while lands on the same refused port and its
// client dies with "fetch failed (Error: bad port)". installSafePorts() makes a port-0 listen
// that lands on a refused port close silently and draw again. Loaded by
// tests/support/setup.mjs for every test file; worker threads and spawned side processes that
// start servers import it themselves.
import net from 'node:net'

// https://fetch.spec.whatwg.org/#port-blocking
export const BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
  109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515,
  526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049,
  3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080
])

let installed = false

export function installSafePorts () {
  if (installed) return
  installed = true
  const originalListen = net.Server.prototype.listen
  net.Server.prototype.listen = function (...args) {
    const first = args[0]
    const port = first && typeof first === 'object' ? first.port : first
    if (port !== 0) return originalListen.apply(this, args)
    const server = this
    const emit = server.emit
    server.emit = function (event, ...rest) {
      if (event !== 'listening' || !BLOCKED_PORTS.has(server.address().port)) return emit.call(this, event, ...rest)
      // Refused port: nothing can have connected yet (nobody knows the number), so closing is
      // immediate. The caller's own 'listening' listeners stay attached and fire on the retry.
      server.close(() => originalListen.call(server, ...args))
      return false
    }
    server.once('listening', function restore () { if (!BLOCKED_PORTS.has(server.address().port)) server.emit = emit })
    return originalListen.apply(this, args)
  }
}
