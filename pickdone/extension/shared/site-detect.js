// PickDone capture extension — site-aware capture detectors ("watching -> scheduled").
// Pure functions: URL string in, detection result out. NO network calls, NO chrome.* —
// a share short link (v.douyin.com) is recognized and labelled, never followed/resolved.
//
// Result shape: { site, kind: 'video'|'note'|'page', canonicalUri, titleHint?, shortLink? }
//   - youtube : watch/youtu.be/shorts/live URLs (canonical watch?v=<id>[&t=<sec>])
//   - bilibili: BV/av video pages, keeps p=<page> and t=<seconds>, drops everything else
//   - douyin  : /video/<id> (video), /note/<id> (note), v.douyin.com short links (labelled)
//   - generic : fallback for every other http(s) page (tracking params stripped)

import { normalizeUrl } from './capture-url.js'

const YOUTUBE_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'
])

const BILIBILI_HOSTS = new Set([
  'bilibili.com', 'www.bilibili.com', 'm.bilibili.com'
])

const DOUYIN_HOSTS = new Set([
  'douyin.com', 'www.douyin.com', 'm.douyin.com', 'v.douyin.com'
])

// BV ids: BV + 8..12 alphanumerics seen in the wild; av ids: legacy numeric form.
const BILIBILI_ID_RE = /^(BV[0-9A-Za-z]{6,16}|av\d{1,15})$/i
// Douyin item ids are long numeric strings (e.g. 7301234567890123456).
const DOUYIN_ID_RE = /^\d{4,25}$/
// v.douyin.com/<code> short-link codes: short opaque slugs.
const DOUYIN_SHORT_CODE_RE = /^[A-Za-z0-9._~-]{1,64}$/

function stripTrailingSlash (path) {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

/**
 * YouTube detector. Delegates canonicalization to normalizeUrl (single source of truth
 * for t=/start= handling); returns null when the URL is YouTube but not one video page
 * (e.g. the homepage) so the caller can fall back to the generic page detector.
 */
export function detectYouTube (rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null
  const norm = normalizeUrl(rawUrl)
  if (!norm.videoId) return null
  return {
    site: 'youtube',
    kind: 'video',
    canonicalUri: norm.canonicalUri,
    videoId: norm.videoId,
    tSeconds: norm.tSeconds
  }
}

/**
 * Bilibili detector: /video/<BV|av id> (or ?bvid=<BV>) pages. Canonical form keeps the
 * video id plus only p=<page> and t=<seconds>; all other query params (spm_id_from,
 * vd_source, ...) and the hash are dropped.
 */
export function detectBilibili (rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (!BILIBILI_HOSTS.has(url.hostname.toLowerCase())) return null
  const segments = stripTrailingSlash(url.pathname).split('/').filter(Boolean)
  let videoId = null
  if (segments.length === 2 && segments[0] === 'video' && BILIBILI_ID_RE.test(segments[1])) {
    videoId = segments[1]
  } else if (segments.length === 1 && segments[0] === 'video') {
    const bvid = (url.searchParams.get('bvid') || '').trim()
    if (BILIBILI_ID_RE.test(bvid)) videoId = bvid
  }
  if (!videoId) return null

  let canonical = 'https://www.bilibili.com/video/' + videoId
  const page = Number(url.searchParams.get('p'))
  const startSec = Number(url.searchParams.get('t'))
  const params = []
  if (Number.isInteger(page) && page >= 1) params.push('p=' + page)
  if (Number.isInteger(startSec) && startSec > 0) params.push('t=' + startSec)
  if (params.length) canonical += '?' + params.join('&')
  return {
    site: 'bilibili',
    kind: 'video',
    canonicalUri: canonical,
    videoId,
    tSeconds: Number.isInteger(startSec) && startSec > 0 ? startSec : null
  }
}

/**
 * Douyin detector. /video/<id> -> video, /note/<id> -> note, and v.douyin.com share
 * short links -> recognized and labelled (shortLink: true) WITHOUT being followed:
 * the canonical URI stays the short URL itself (resolving needs a network call, which
 * detectors must never make).
 */
export function detectDouyin (rawUrl) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (!DOUYIN_HOSTS.has(host)) return null
  const segments = stripTrailingSlash(url.pathname).split('/').filter(Boolean)

  if (host === 'v.douyin.com') {
    const code = segments[0] || ''
    if (!code || !DOUYIN_SHORT_CODE_RE.test(code)) return null
    return {
      site: 'douyin',
      kind: 'video',
      canonicalUri: 'https://v.douyin.com/' + code,
      titleHint: 'Douyin share link (short URL)',
      shortLink: true
    }
  }

  if (segments.length === 2 && (segments[0] === 'video' || segments[0] === 'note') && DOUYIN_ID_RE.test(segments[1])) {
    const kind = segments[0] === 'note' ? 'note' : 'video'
    return {
      site: 'douyin',
      kind,
      canonicalUri: 'https://www.douyin.com/' + segments[0] + '/' + segments[1]
    }
  }
  return null
}

/**
 * Detect the site/kind of a captured URL. ALWAYS returns a result (generic fallback:
 * kind 'page', tracking-stripped canonical URI) so callers never need a null branch.
 */
export function detectSite (rawUrl) {
  return detectYouTube(rawUrl) ||
    detectBilibili(rawUrl) ||
    detectDouyin(rawUrl) || {
    site: 'generic',
    kind: 'page',
    canonicalUri: normalizeUrl(rawUrl).canonicalUri
  }
}
