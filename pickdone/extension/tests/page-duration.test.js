import test from 'node:test'
import assert from 'node:assert/strict'
import { extractPageDuration } from '../shared/page-duration.js'

// Fake page "scope" (the function normally runs with the page's globalThis as scope).
function fakeScope ({
  lengthSeconds = null,
  ldJson = [],
  initialStateDuration = null,
  metas = {},
  videoDuration = null
} = {}) {
  const document = {
    querySelectorAll (selector) {
      if (String(selector).includes('ld+json')) return ldJson
      return []
    },
    querySelector (selector) {
      const sel = String(selector)
      if (sel === 'video') return videoDuration != null ? { duration: videoDuration } : null
      for (const [needle, value] of Object.entries(metas)) {
        if (sel.includes(needle)) return { content: value }
      }
      return null
    }
  }
  const scope = { document }
  if (lengthSeconds != null) {
    scope.ytInitialPlayerResponse = { videoDetails: { lengthSeconds } }
  }
  if (initialStateDuration != null) {
    scope.__INITIAL_STATE__ = { videoData: { duration: initialStateDuration } }
  }
  return scope
}

test('extractPageDuration reads YouTube playerResponse lengthSeconds', () => {
  assert.equal(extractPageDuration(fakeScope({ lengthSeconds: '212' })), 212)
  assert.equal(extractPageDuration(fakeScope({ lengthSeconds: '0' })), null)
  assert.equal(extractPageDuration(fakeScope({ lengthSeconds: 'junk' })), null)
})

test('extractPageDuration reads JSON-LD VideoObject duration/timeRequired (ISO 8601)', () => {
  const single = fakeScope({
    ldJson: [{ textContent: JSON.stringify({ '@type': 'VideoObject', duration: 'PT4M13S' }) }]
  })
  assert.equal(extractPageDuration(single), 253) // 4*60 + 13

  const arrayForm = fakeScope({
    ldJson: [{ textContent: JSON.stringify([{ '@type': 'VideoObject', timeRequired: 'PT2M5S' }]) }]
  })
  assert.equal(extractPageDuration(arrayForm), 125)

  const malformed = fakeScope({ ldJson: [{ textContent: '{not json' }] })
  assert.equal(extractPageDuration(malformed), null)

  const wrongType = fakeScope({
    ldJson: [{ textContent: JSON.stringify({ '@type': 'Article', duration: 'PT1M' }) }]
  })
  assert.equal(extractPageDuration(wrongType), null)
})

test('extractPageDuration reads bilibili __INITIAL_STATE__.videoData.duration', () => {
  assert.equal(extractPageDuration(fakeScope({ initialStateDuration: 321 })), 321)
  assert.equal(extractPageDuration(fakeScope({ initialStateDuration: 0 })), null)
})

test('extractPageDuration reads duration meta tags (douyin-style plain seconds and ISO)', () => {
  assert.equal(extractPageDuration(fakeScope({ metas: { 'video:duration': '45' } })), 45)
  assert.equal(extractPageDuration(fakeScope({ metas: { 'itemprop="duration"': 'PT1M30S' } })), 90)
  assert.equal(extractPageDuration(fakeScope({ metas: { '"duration"': 'abc' } })), null)
})

test('extractPageDuration falls back to the <video> element duration', () => {
  assert.equal(extractPageDuration(fakeScope({ videoDuration: 95.7 })), 96)
  assert.equal(extractPageDuration(fakeScope({ videoDuration: Infinity })), null)
  assert.equal(extractPageDuration(fakeScope({ videoDuration: NaN })), null)
})

test('extractPageDuration prefers the earliest lookup chain hit', () => {
  const scope = fakeScope({
    lengthSeconds: '60',
    ldJson: [{ textContent: JSON.stringify({ '@type': 'VideoObject', duration: 'PT9M' }) }],
    initialStateDuration: 500,
    metas: { 'video:duration': '30' },
    videoDuration: 10
  })
  assert.equal(extractPageDuration(scope), 60)
})

test('extractPageDuration returns null on pages that expose nothing', () => {
  assert.equal(extractPageDuration(fakeScope()), null)
})

test('extractPageDuration is defensive against hostile/garbage scopes', () => {
  assert.equal(extractPageDuration(null), null)
  assert.equal(extractPageDuration(undefined), null)
  assert.equal(extractPageDuration({}), null)
  assert.equal(extractPageDuration({ document: { querySelectorAll: () => { throw new Error('boom') } } }), null)
  assert.equal(extractPageDuration({ ytInitialPlayerResponse: null }), null)
  assert.equal(extractPageDuration({ __INITIAL_STATE__: { videoData: 'oops' } }), null)
})
