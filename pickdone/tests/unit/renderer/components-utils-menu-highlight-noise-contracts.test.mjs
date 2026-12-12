/**
 * Renderer components / utils — behavior rules:
 *  - ViewMoreMenu calendar menu opens with a real item, never a leading separator
 *  - highlightHTML wraps the query match and escapes the rest (TodoItem title highlighting)
 *  - DayDateStrip calMonth sync: calMonthFor resolves the popover month from the selected day
 *  - listenStopNoiseEvent wires 'tomato-stop-noise' to the player's stop
 *  - getMetaManyWithFallback: batch op consumed; absent/misaligned op falls back to the per-key
 *    loop (category flag union + auth delta fold use the shared helper)
 *  - noisePlayer decoded cache is LRU-capped (13th entry evicts the oldest; hits refresh recency)
 * Run: node --test tests/unit/renderer/components-utils-menu-highlight-noise-contracts.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

/** Evaluate a "[component-fixes] pure-start/end" marked block from an SFC and return its functions */
function pureFns (file, names) {
  const src = read(file)
  const m = src.match(/\/\/ \[component-fixes\] pure-start[^\n]*\n([\s\S]*?)\/\/ \[component-fixes\] pure-end/)
  assert.ok(m, `${file}: pure block markers missing`)
  const dayjs = globalThis.window.dayjs
  const fn = new Function('dayjs', m[1] + `\nreturn { ${names.join(', ')} }`)
  return fn(dayjs)
}

const noisePlayer = await import('../../../renderer/js/utils/noisePlayer.js')
const core = await import('../../../renderer/js/utils/core.js')
const search = await import('../../../renderer/js/utils/search.js')

/* ---------- [U-13] ViewMoreMenu calendar menu: no leading separator ---------- */

test('MENUS["todo-list-calendar"] first entry is a real item, not a separator', () => {
  const { MENUS } = pureFns('renderer/js/components/ViewMoreMenu.vue', ['MENUS'])
  const cal = MENUS['todo-list-calendar']
  assert.ok(Array.isArray(cal) && cal.length, 'calendar menu has entries')
  assert.equal(cal[0].sep, undefined, 'first entry is NOT a separator (used to open on a stray line)')
  assert.ok(cal[0].labelKey, 'first entry is a real menu item')
  // the other menus never regressed either
  for (const [route, items] of Object.entries(MENUS)) {
    assert.equal(items[0].sep, undefined, `${route} menu must not start with a separator`)
  }
})

/* ---------- [U-15] highlightHTML wraps the match ---------- */

test('hl wraps the query match and escapes the rest (safe for v-html)', () => {
  const out = search.highlightHTML('hello world', 'world')
  assert.ok(out.includes('<span class="search-highlight">world</span>'), 'the match is wrapped')
  assert.ok(out.startsWith('hello '), 'the non-matching prefix is untouched')
  const evil = search.highlightHTML('<img src=x onerror=alert(1)>', 'img')
  assert.ok(!evil.includes('<img'), 'HTML-looking content stays escaped')
  assert.equal(search.highlightHTML('plain', ''), 'plain', 'empty query → unchanged text')
})

test('TodoItem renders the highlight when the query prop is set', () => {
  const src = read('renderer/js/components/TodoItem.vue')
  assert.ok(src.includes('<span v-if="query" v-html="highlightedTitle">'), 'title uses v-html only under a non-empty query')
  assert.ok(src.includes('highlightHTML('), 'the highlight util is wired into the component')
})

/* ---------- [U-16] DayDateStrip calMonth sync ---------- */

test('calMonthFor resolves the popover month from the selected day (month-cross safe)', () => {
  const { calMonthFor } = pureFns('renderer/js/components/DayDateStrip.vue', ['calMonthFor'])
  // a day near a month boundary: the week strip can show next-month days after an arrow shift
  const ts = globalThis.window.dayjs('2026-03-01').startOf('day').valueOf()
  assert.equal(calMonthFor(ts), '2026-03', 'popover month follows the selected day, not a stale month')
  const ts2 = globalThis.window.dayjs('2026-12-31').startOf('day').valueOf()
  assert.equal(calMonthFor(ts2), '2026-12', 'year boundary handled')
  // the open-watcher actually syncs through the helper
  const src = read('renderer/js/components/DayDateStrip.vue')
  assert.ok(src.includes('this.calMonth = calMonthFor(this.selectedTs)'), 'popover open syncs calMonth to the selected day')
})

/* ---------- [U-17] stop-noise event wiring ---------- */

test('dispatching tomato-stop-noise stops the player', () => {
  const listeners = {}
  const fakeTarget = { addEventListener: (name, fn) => { listeners[name] = fn } }
  noisePlayer.listenStopNoiseEvent(fakeTarget)
  assert.ok(typeof listeners['tomato-stop-noise'] === 'function', 'the event handler is registered')
  // inject a live source through the test seam, then dispatch the event: the handler must stop it
  const { setCurrent, getCurrent } = noisePlayer._testInternals
  const stopped = []
  setCurrent({ src: { stop: () => stopped.push('stop') }, gain: { gain: { value: .5 } }, key: 'k' })
  listeners['tomato-stop-noise']()
  assert.deepEqual(stopped, ['stop'], 'the live source was stopped')
  assert.equal(getCurrent(), null, 'the playing slot is cleared (noise stopped)')
})

/* ---------- [U-18] getMetaManyWithFallback ---------- */

test('batch op is consumed when present; per-key loop is the fallback', async () => {
  const savedTodoAPI = globalThis.window.todoAPI
  try {
    // 1) batch op present: ONE call, aligned values returned
    let batchCalls = 0
    globalThis.window.todoAPI = {
      getMetaMany: async keys => { batchCalls++; return keys.map(k => ({ key: k, value: k === 'a' ? '1' : null })) },
      dbCall: async () => { throw new Error('per-key loop must not run when the batch op exists') }
    }
    assert.deepEqual(await core.getMetaManyWithFallback(['a', 'b']), ['1', null], 'aligned values from the batch op')
    assert.equal(batchCalls, 1, 'exactly one batch IPC')
    // 2) op absent: falls back to the per-key loop
    globalThis.window.todoAPI = { dbCall: async (op, k) => (op === 'getMeta' && k === 'a' ? 'x' : null) }
    assert.deepEqual(await core.getMetaManyWithFallback(['a', 'b']), ['x', null], 'fallback loop returns per-key values')
    // 3) op present but MISALIGNED length → fallback, never a wrong mapping
    globalThis.window.todoAPI = { getMetaMany: async () => [{ key: 'a', value: 'wrong' }], dbCall: async (op, k) => (k === 'a' ? 'right' : null) }
    assert.deepEqual(await core.getMetaManyWithFallback(['a', 'b']), ['right', null], 'misaligned batch response falls back')
    // 4) batch op throws → fallback
    globalThis.window.todoAPI = { getMetaMany: async () => { throw new Error('ipc down') }, dbCall: async (op, k) => (k === 'a' ? 'ok' : null) }
    assert.deepEqual(await core.getMetaManyWithFallback(['a']), ['ok'], 'batch failure falls back')
  } finally {
    globalThis.window.todoAPI = savedTodoAPI
  }
})

test('consumers use the shared helper (category flag union + auth delta fold)', () => {
  assert.ok(read('renderer/js/store/category.js').includes('getMetaManyWithFallback(rows.map(r => projectFlagKey(r.categoryId)))'),
    'category init batches the flag reads')
  assert.ok(read('renderer/js/store/auth.js').includes('await getMetaManyWithFallback(keys)'),
    'auth gamification fold batches the delta reads')
})

/* ---------- [U-20] decoded cache LRU cap ---------- */

test('the 13th decoded entry evicts the oldest; a cache hit refreshes recency', () => {
  const { decoded, MAX_DECODED, cacheDecoded } = noisePlayer._testInternals
  decoded.clear()
  const buf = i => ({ id: i })
  for (let i = 1; i <= MAX_DECODED; i++) cacheDecoded('k' + i, buf(i))
  assert.equal(decoded.size, MAX_DECODED, 'at cap')
  // touch k1 (oldest) through the cache seam — like getBuffer's hit path does
  const hit = decoded.get('k1')
  cacheDecoded('k1', hit)
  assert.equal(hit.id, 1, 'hit returns the cached buffer')
  cacheDecoded('k-new', buf(99))
  assert.equal(decoded.size, MAX_DECODED, 'cap holds after insert')
  assert.equal(decoded.has('k1'), true, 'touched k1 survived (recency refreshed)')
  assert.equal(decoded.has('k2'), false, 'untouched oldest (k2) was evicted')
  assert.equal(decoded.get('k-new').id, 99, 'the new entry is cached')
  decoded.clear()
})

/* ---------- [NP] startNoise / stopNoise / invalidate playback path ----------
 * The real WebAudio graph is unavailable under Node, so a FakeAudioContext stands in for
 * window.AudioContext and fetch is stubbed: the player decodes my fake bytes through the REAL
 * decode/cache/seamless/start chain and only the browser primitives are faked. */

class FakeAudioContext {
  constructor () {
    this.state = 'suspended' // the resume branch of audioCtx() must run once
    this.destination = {}
    this.resumes = 0
  }

  async resume () { this.resumes++; this.state = 'running' }

  createBuffer (numberOfChannels, length, sampleRate) {
    const chans = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
    return {
      numberOfChannels, length, sampleRate,
      getChannelData: c => chans[c]
    }
  }

  createBufferSource () {
    return { buffer: null, loop: false, started: 0, connect () { return { connect () {} } }, start () { this.started++ } }
  }

  createGain () { return { gain: { value: 0 }, connect () { return { connect () {} } } } }
}

/** A 1s @3kHz mono buffer whose energy JUMPS at the fade start: after makeSeamless the tail must
 *  be a cross-fade of that jump with the head (no hard seam at the loop point). */
function rawJumpBuffer () {
  const L = 3000; const sampleRate = 3000
  const data = new Float32Array(L)
  for (let i = 0; i < L; i++) data[i] = i < 2250 ? 0.1 : 0.9
  return {
    numberOfChannels: 1, length: L, sampleRate, duration: 1,
    getChannelData: () => data
  }
}

// ONE shared fake context for the whole section: noisePlayer caches its AudioContext at module
// level, so every install must hand back the same instance or the cached one goes stale.
const sharedCtx = new FakeAudioContext()

function installAudioStubs ({ decode = rawJumpBuffer, fetchImpl = null } = {}) {
  const fetchLog = []
  const prevCtxCtor = globalThis.window.AudioContext
  const prevFetch = globalThis.fetch
  globalThis.window.AudioContext = function () { return sharedCtx }
  globalThis.fetch = fetchImpl || (async url => {
    fetchLog.push(String(url))
    return { arrayBuffer: async () => new ArrayBuffer(8) }
  })
  const prevDecode = sharedCtx.decodeAudioData
  sharedCtx.decodeAudioData = async () => decode()
  return { ctx: sharedCtx, fetchLog, restore () { globalThis.window.AudioContext = prevCtxCtor; globalThis.fetch = prevFetch; sharedCtx.decodeAudioData = prevDecode } }
}

test('startNoise decodes through the registry URL, resumes a suspended ctx, cross-fades and starts a seamless loop', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const x = installAudioStubs()
  const { fetchLog } = x
  try {
    await noisePlayer.startNoise('rain', 0.55)
    const cur = getCurrent()
    assert.ok(cur, 'a playing slot exists after start')
    assert.equal(cur.key, 'rain')
    assert.equal(cur.src.started, 1, 'the buffer source started exactly once')
    assert.equal(cur.gain.gain.value, 0.55, 'the requested volume is applied')
    assert.deepEqual(fetchLog, ['app://app/assets/media/rain.mp3'], 'preset ids resolve through the media registry URL')
    assert.equal(x.ctx.resumes, 1, 'a suspended AudioContext is resumed')
    assert.equal(x.ctx.state, 'running')
    const cached = decoded.get('rain')
    assert.ok(cached, 'the decode result is cached under the key')
    assert.equal(cached.length, 3000, 'the seamless ring keeps the original length')
    const ch = cached.getChannelData(0)
    assert.ok(Math.abs(ch[2250] - 0.9) < 1e-6, 'cross-fade starts at the raw tail value (fade weight 0)')
    assert.ok(ch[2999] < 0.11 && ch[2999] > 0.09, 'cross-fade ends at the head value — the loop point is seamless')
    assert.ok(ch[2500] > 0.1 && ch[2500] < 0.9, 'the middle of the fade region is a blend of tail and head')
  } finally {
    noisePlayer.stopNoise()
    decoded.clear()
    x.restore()
  }
})

test('startNoise on the SAME key only syncs the volume (clamped to 0..1), never restarts', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const x = installAudioStubs()
  try {
    await noisePlayer.startNoise('whitenoise', 0.2)
    const first = getCurrent()
    await noisePlayer.startNoise('whitenoise', 2) // > 1 must clamp to 1
    assert.equal(getCurrent(), first, 'the same sound keeps its source node (no replay)')
    assert.equal(first.gain.gain.value, 1, 'volume above 1 clamps to the maximum')
    await noisePlayer.startNoise('whitenoise', -3) // < 0 must clamp to 0
    assert.equal(first.gain.gain.value, 0, 'negative volume clamps to silence')
    assert.equal(first.src.started, 1, 'still only one start')
  } finally {
    noisePlayer.stopNoise()
    decoded.clear()
    x.restore()
  }
})

test('an unknown preset id (and a legacy file: key) never plays and never fetches', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const warnings = []
  const prevWarn = console.warn
  console.warn = (...a) => warnings.push(a.map(String).join(' '))
  const x = installAudioStubs()
  const { fetchLog } = x
  try {
    await noisePlayer.startNoise('not-a-preset')
    await noisePlayer.startNoise('file:C://old-custom.mp3')
    assert.equal(getCurrent(), null, 'no playing slot for an unknown id')
    assert.deepEqual(fetchLog, [], 'unknown ids resolve to no URL: nothing is fetched')
    assert.ok(warnings.some(w => w.includes('legacy custom audio path')), 'the legacy file: key warns about re-selection')
  } finally {
    console.warn = prevWarn
    decoded.clear()
    x.restore()
  }
})

test('local: custom keys play from the local:// protocol with the name URL-encoded', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const x = installAudioStubs()
  try {
    await noisePlayer.startNoise('local:my rain file', 0.5)
    assert.deepEqual(x.fetchLog, ['local://my%20rain%20file'], 'local keys map to the local:// protocol, name encoded')
    assert.equal(getCurrent().key, 'local:my rain file')
  } finally {
    noisePlayer.stopNoise()
    decoded.clear()
    x.restore()
  }
})

test('a decode failure warns and leaves nothing playing', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const warnings = []
  const prevWarn = console.warn
  console.warn = (...a) => warnings.push(a.map(String).join(' '))
  const x = installAudioStubs()
  globalThis.fetch = async () => { throw new Error('storage gone') }
  try {
    await noisePlayer.startNoise('rain')
    assert.equal(getCurrent(), null, 'a failed decode never starts playback')
    assert.ok(warnings.some(w => w.includes('[noise] load failed') && w.includes('rain')), 'the failure is warned with the key')
    assert.equal(decoded.has('rain'), false, 'the failed decode is not cached')
  } finally {
    console.warn = prevWarn
    decoded.clear()
    x.restore()
  }
})

test('a start finished while a newer start owns playback never starts (token guard)', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  let releaseA
  const gateA = new Promise(r => { releaseA = r })
  // 'rain' parks in the decode await; 'whitenoise' is a real preset so its decode resolves at once
  const x = installAudioStubs({
    fetchImpl: async url => ({
      arrayBuffer: () => (String(url).includes('rain') ? gateA : Promise.resolve(new ArrayBuffer(8)))
    })
  })
  try {
    const slow = noisePlayer.startNoise('rain') // parked decoding
    const fast = noisePlayer.startNoise('whitenoise') // stopNoise() invalidates the parked one
    releaseA()
    await Promise.all([slow, fast])
    const cur = getCurrent()
    assert.equal(cur && cur.key, 'whitenoise', 'only the newest start owns playback')
    assert.equal(cur.src.started, 1, 'the stale decode never started a source')
    assert.equal(decoded.has('rain'), true, 'the stale decode still cached its work (only playback is stale-guarded)')
  } finally {
    noisePlayer.stopNoise()
    decoded.clear()
    x.restore()
  }
})

test('invalidate drops the cached decode; invalidating the playing key also stops it', async () => {
  const { decoded, getCurrent } = noisePlayer._testInternals
  decoded.clear()
  const x = installAudioStubs()
  const { fetchLog } = x
  try {
    await noisePlayer.startNoise('rain', 0.5)
    assert.equal(decoded.get('rain').length, 3000)
    noisePlayer.default.invalidate('rain')
    assert.equal(decoded.has('rain'), false, 'the cache entry is dropped')
    assert.equal(getCurrent(), null, 'the playing slot for that key is stopped')
    const after = fetchLog.length
    await noisePlayer.startNoise('rain', 0.5)
    assert.equal(fetchLog.length, after + 1, 'the next start RE-decodes (fetches) — no stale audio resurrected')
    assert.equal(decoded.size, 1, 'one cache entry after the re-decode')
    noisePlayer.default.invalidate() // no key = everything
    assert.equal(decoded.size, 0, 'the whole decode cache is cleared')
    assert.equal(getCurrent(), null)
  } finally {
    noisePlayer.stopNoise()
    decoded.clear()
    x.restore()
  }
})
