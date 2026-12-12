import test from 'node:test'
import assert from 'node:assert/strict'
import { detectSite, detectYouTube, detectBilibili, detectDouyin } from '../shared/site-detect.js'

// Table-driven site detection cases: [rawUrl, expected fields]
const detectCases = [
  // YouTube: watch with t=, youtu.be short link, mobile host, /shorts/ path
  {
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90',
    site: 'youtube', kind: 'video',
    canonicalUri: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90'
  },
  {
    url: 'https://youtu.be/dQw4w9WgXcQ?t=90',
    site: 'youtube', kind: 'video',
    canonicalUri: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90'
  },
  {
    url: 'https://m.youtube.com/watch?v=abc123&start=45&feature=share',
    site: 'youtube', kind: 'video',
    canonicalUri: 'https://www.youtube.com/watch?v=abc123&t=45'
  },
  {
    url: 'https://www.youtube.com/shorts/xyz789abcd?t=15',
    site: 'youtube', kind: 'video',
    canonicalUri: 'https://www.youtube.com/watch?v=xyz789abcd&t=15'
  },
  // Bilibili: p/t params kept, tracking dropped, bvid-only, mobile host, legacy av id
  {
    url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=30&spm_id_from=333.788',
    site: 'bilibili', kind: 'video',
    canonicalUri: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=30'
  },
  {
    url: 'https://www.bilibili.com/video/BV1xx411c7mD/',
    site: 'bilibili', kind: 'video',
    canonicalUri: 'https://www.bilibili.com/video/BV1xx411c7mD'
  },
  {
    url: 'https://www.bilibili.com/video/BV1xx411c7mD?vd_source=abc&t=30',
    site: 'bilibili', kind: 'video',
    canonicalUri: 'https://www.bilibili.com/video/BV1xx411c7mD?t=30'
  },
  {
    url: 'https://m.bilibili.com/video/BV1xx411c7mD?p=2&t=30',
    site: 'bilibili', kind: 'video',
    canonicalUri: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=30'
  },
  {
    url: 'https://www.bilibili.com/video/av9250',
    site: 'bilibili', kind: 'video',
    canonicalUri: 'https://www.bilibili.com/video/av9250'
  },
  // Douyin: /video/, /note/, www vs m hosts, short link labelled but NOT followed
  {
    url: 'https://www.douyin.com/video/7301234567890123456?previous_page=web_search',
    site: 'douyin', kind: 'video',
    canonicalUri: 'https://www.douyin.com/video/7301234567890123456'
  },
  {
    url: 'https://www.douyin.com/note/7301234567890123456',
    site: 'douyin', kind: 'note',
    canonicalUri: 'https://www.douyin.com/note/7301234567890123456'
  },
  {
    url: 'https://m.douyin.com/video/7301234567890123456',
    site: 'douyin', kind: 'video',
    canonicalUri: 'https://www.douyin.com/video/7301234567890123456'
  },
  {
    url: 'https://v.douyin.com/iRNBho6/',
    site: 'douyin', kind: 'video',
    canonicalUri: 'https://v.douyin.com/iRNBho6',
    shortLink: true
  },
  // Generic fallback: tracking stripped, plain pages, non-URL garbage
  {
    url: 'https://example.com/article?utm_source=x&id=7#top',
    site: 'generic', kind: 'page',
    canonicalUri: 'https://example.com/article?id=7'
  },
  {
    url: 'https://github.com/facebook/react',
    site: 'generic', kind: 'page',
    canonicalUri: 'https://github.com/facebook/react'
  },
  {
    url: 'not a url',
    site: 'generic', kind: 'page',
    canonicalUri: 'not a url'
  }
]

test('detectSite table: youtube/bilibili/douyin recognized, everything else falls back to generic', () => {
  for (const c of detectCases) {
    const got = detectSite(c.url)
    assert.equal(got.site, c.site, `site for ${c.url}`)
    assert.equal(got.kind, c.kind, `kind for ${c.url}`)
    assert.equal(got.canonicalUri, c.canonicalUri, `canonicalUri for ${c.url}`)
    if (c.shortLink !== undefined) {
      assert.equal(got.shortLink, c.shortLink, `shortLink for ${c.url}`)
    } else {
      assert.notEqual(got.shortLink, true, `no shortLink label for ${c.url}`)
    }
    assert.equal(typeof got.canonicalUri, 'string', `canonicalUri type for ${c.url}`)
  }
})

test('detectSite never follows douyin share short links (canonical stays the short URL)', () => {
  const got = detectSite('https://v.douyin.com/iRNBho6/?f=share&utm_source=x')
  assert.equal(got.site, 'douyin')
  assert.equal(got.canonicalUri, 'https://v.douyin.com/iRNBho6')
  assert.equal(got.shortLink, true)
  assert.equal(got.titleHint, 'Douyin share link (short URL)')
})

test('YouTube host that is not one video page falls back to generic (homepage)', () => {
  const got = detectSite('https://www.youtube.com/feed/subscriptions')
  assert.equal(got.site, 'generic')
  assert.equal(got.kind, 'page')
})

test('individual detectors reject foreign URLs (return null)', () => {
  assert.equal(detectYouTube('https://www.bilibili.com/video/BV1xx411c7mD'), null)
  assert.equal(detectBilibili('https://www.youtube.com/watch?v=x'), null)
  assert.equal(detectBilibili('https://www.bilibili.com/video/notabvid'), null)
  assert.equal(detectDouyin('https://v.douyin.com/'), null)
  assert.equal(detectDouyin('https://www.douyin.com/user/MS4wLjABAAAA'), null)
})

test('every detection result carries no network promise shape (plain object only)', () => {
  for (const c of detectCases) {
    const got = detectSite(c.url)
    assert.equal(typeof got, 'object')
    assert.ok(!('then' in got), `result for ${c.url} must not be a promise-like`)
  }
})
