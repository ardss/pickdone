/**
 * Renderer CSP keeps the app's own attachment protocol `local:`.
 *
 * Rules (renderer/index.html meta CSP):
 *  1. The CSP exists and is the meta tag this suite pins.
 *  2. `local:` is allowed in img-src (pasted/attached thumbnails), connect-src (attachment
 *     upload/preview channels), media-src (audio/video attachments) and default-src.
 *  3. script-src does NOT gain `local:` (the containment boundary stays).
 *
 * Source-shape test; no window or protocol handler is started.
 * Run: node --test tests/unit/renderer/csp-local-attachment-protocol.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..', '..')
const html = readFileSync(join(ROOT, 'renderer', 'index.html'), 'utf8')
const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)
const csp = meta ? meta[1] : ''

test('renderer CSP exists and is the meta tag we pin', () => {
  assert.ok(meta, 'the CSP meta tag must be present in renderer/index.html')
})

test('local: stays allowed for images (pasted/attached thumbnails)', () => {
  const imgSrc = (csp.match(/img-src [^;]+/) || [])[0] || ''
  assert.match(imgSrc, /\blocal:/, `img-src must contain local: — got "${imgSrc}"`)
})

test('local: stays allowed for fetch (attachment upload/preview channels)', () => {
  const connectSrc = (csp.match(/connect-src [^;]+/) || [])[0] || ''
  assert.match(connectSrc, /\blocal:/, `connect-src must contain local: — got "${connectSrc}"`)
})

test('local: stays allowed for media (audio/video attachments) and default-src', () => {
  const mediaSrc = (csp.match(/media-src [^;]+/) || [])[0] || ''
  assert.match(mediaSrc, /\blocal:/, `media-src must contain local: — got "${mediaSrc}"`)
  assert.match(csp, /default-src [^;]*\blocal:/, 'default-src must contain local:')
})

test('script-src must NOT gain local: (the containment boundary stays)', () => {
  const scriptSrc = (csp.match(/script-src [^;]+/) || [])[0] || ''
  assert.doesNotMatch(scriptSrc, /\blocal:/, 'script-src must never allow local:')
})
