/**
 * feedbackIssueUrl — pure builder for the pre-filled GitHub issue URL (FeedbackModal submit).
 * Pins the safety contract:
 *  - encoding: title/body are encodeURIComponent'd query params on the issues/new URL;
 *  - scrubbing: drive-letter paths (C:\Users\someone\x), UNC paths, POSIX home paths and long
 *    token-like runs NEVER survive into the encoded URL (placeholders instead);
 *  - branches: attachLog=false → no diagnostic block at all; attachLog=true → version/platform/
 *    locale/flags plus the recent-error lines, scrubbed, capped at 30 one-liners.
 * Run: node --test tests/unit/renderer/feedback-issue-url.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFeedbackIssueUrl, scrubFeedbackText, FEEDBACK_ISSUE_BASE } from '../../../renderer/js/components/feedbackIssueUrl.js'

/** Split the built URL back into decoded {title, body}. */
function decode (url) {
  assert.ok(url.startsWith(FEEDBACK_ISSUE_BASE + '?title='), 'the URL targets the issues/new page with a title param')
  const u = new URL(url)
  return { title: decodeURIComponent(u.searchParams.get('title')), body: decodeURIComponent(u.searchParams.get('body')) }
}

const LABELS = {
  contact: 'ZZCONTACTZZ',
  diagnostics: 'ZZDIAGZZ',
  version: 'ZZVERSIONZZ',
  platform: 'ZZPLATFORMZZ',
  locale: 'ZZLOCALEZZ',
  flags: 'ZZFLAGSZZ',
  flagsNone: 'ZZNONEZZ',
  errors: 'ZZERRORSZZ',
  errorsNone: 'ZZNOERRZZ'
}

test('encoding: title/body are proper query params; multi-line desc and unicode survive the round-trip', () => {
  const url = buildFeedbackIssueUrl({
    typeLabel: 'Bug report',
    desc: '第一行\nSecond <line> & "quotes"',
    contact: 'me@example.com',
    attachLog: false,
    labels: LABELS
  })
  assert.ok(url.includes('title='), 'title param present')
  assert.ok(url.includes('body='), 'body param present')
  const { title, body } = decode(url)
  assert.equal(title, 'Bug report: 第一行')
  assert.ok(body.includes('第一行'), 'multi-line desc round-trips')
  assert.ok(body.includes('Second <line> & "quotes"'), 'special chars round-trip')
  assert.ok(body.includes('ZZCONTACTZZ: me@example.com'), 'the contact caption is the caller-supplied i18n label')
  assert.ok(!body.includes('ZZDIAGZZ'), 'attachLog=false: NO diagnostic block in the body')
  assert.ok(!body.includes('ZZVERSIONZZ'), 'attachLog=false: appVersion never leaks')
})

test('scrubbing: personal paths and token-like runs never reach the URL', () => {
  const url = buildFeedbackIssueUrl({
    typeLabel: 'Bug report',
    desc: 'crash opened at C:\\Users\\someone\\x\\todos.db then /home/otheruser/data and \\\\nas\\share\\f broke',
    contact: '',
    attachLog: false,
    labels: LABELS
  })
  const { body } = decode(url)
  assert.ok(!body.includes('someone'), 'windows user profile scrubbed')
  assert.ok(!body.includes('otheruser'), 'posix home user scrubbed')
  assert.ok(!body.includes('C:'), 'drive-letter path scrubbed')
  assert.ok(!body.includes('nas'), 'unc path scrubbed')
  assert.ok(body.includes('[path]'), 'a path placeholder marks the scrubbed spots')

  const scrubbed = scrubFeedbackText('token=abcdef1234567890abcdef1234567890 end')
  assert.ok(!scrubbed.includes('abcdef1234567890'), 'long token-like runs are redacted')
  assert.ok(scrubbed.includes('[redacted]'))

  // bare user-profile fragment without a drive letter
  assert.ok(scrubFeedbackText('at Users\\bobby\\file').includes('[profile]'), 'bare Users\\ fragments scrubbed')
})

test('attachLog=true: diagnostics block carries version/platform/locale/flags + scrubbed, capped error lines', () => {
  const errs = []
  for (let i = 0; i < 40; i++) errs.push({ ts: 't' + i, msg: 'boom ' + i + ' at C:\\Users\\someone\\log' })
  const url = buildFeedbackIssueUrl({
    typeLabel: 'Bug report',
    desc: 'it broke',
    contact: '',
    attachLog: true,
    appVersion: '0.40.0',
    platform: 'win32',
    locale: 'zh-CN',
    // pd20 promotion (2026-12-04): workEpisode/showDepsModule are FEATURE switches now.
    // 2026-12-06: the Today (Lab) view was retired — only developerMode / habit stay in the
    // experimental group (FeedbackModal EXPERIMENT_FLAG_KEYS).
    flags: ['developerMode', 'showHabitModule'],
    featureFlags: ['showDepsModule', 'workEpisode'],
    recentErrors: errs,
    labels: { ...LABELS, featureFlags: 'ZZFEATZZ', featureFlagsNone: 'ZZFEATNONEZZ' }
  })
  const { body } = decode(url)
  assert.ok(body.includes('ZZDIAGZZ'), 'diagnostics header present')
  assert.ok(body.includes('ZZVERSIONZZ: 0.40.0'), 'app version line present')
  assert.ok(body.includes('ZZPLATFORMZZ: win32'), 'platform line present')
  assert.ok(body.includes('ZZLOCALEZZ: zh-CN'), 'locale line present')
  assert.ok(body.includes('ZZFLAGSZZ: developerMode, showHabitModule'), 'experimental flag summary present')
  assert.ok(body.includes('ZZFEATZZ: showDepsModule, workEpisode'), 'graduated features report under the feature-switch caption, not as experiments')
  assert.ok(body.includes('boom 39'), 'the newest errors are kept (ring keeps the tail)')
  assert.ok(!body.includes('boom 0\n'), 'oldest beyond the cap dropped')
  const errLines = body.split('\n').filter(l => l.startsWith('- boom'))
  assert.ok(errLines.length <= 30, 'at most 30 error lines (got ' + errLines.length + ')')
  assert.ok(!body.includes('someone'), 'error lines are scrubbed too')

  const emptyUrl = buildFeedbackIssueUrl({
    typeLabel: 'Bug', desc: 'x', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
    flags: [], featureFlags: [], recentErrors: [],
    labels: { ...LABELS, featureFlags: 'ZZFEATZZ', featureFlagsNone: 'ZZFEATNONEZZ' }
  })
  const empty = decode(emptyUrl)
  assert.ok(empty.body.includes('ZZFLAGSZZ: ZZNONEZZ'), 'no flags on -> explicit none marker')
  assert.ok(empty.body.includes('ZZFEATZZ: ZZFEATNONEZZ'), 'no feature switches on -> explicit none marker')
  assert.ok(empty.body.includes('ZZNOERRZZ'), 'no errors recorded -> explicit none marker')

  // Backward compat: a caller that does not supply featureFlags keeps the exact previous output
  const legacyUrl = buildFeedbackIssueUrl({
    typeLabel: 'Bug', desc: 'x', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
    flags: [], recentErrors: [], labels: LABELS
  })
  const legacy = decode(legacyUrl)
  assert.ok(!legacy.body.includes('ZZFEATZZ'), 'no featureFlags array -> no feature line at all')
})

test('caps: title truncated to 80 chars, huge body truncated to the address-bar-safe cap', () => {
  const { title } = decode(buildFeedbackIssueUrl({ typeLabel: 'Bug', desc: 'x'.repeat(500), labels: LABELS }))
  assert.ok(title.length <= 80, 'title within 80 chars (got ' + title.length + ')')
  const longErr = { ts: 't', msg: 'y'.repeat(400) }
  const url = buildFeedbackIssueUrl({
    typeLabel: 'Bug', desc: 'd', attachLog: true, appVersion: '1', platform: 'p', locale: 'l',
    flags: [], recentErrors: Array.from({ length: 30 }, () => longErr), labels: LABELS
  })
  const { body } = decode(url)
  assert.ok(body.length <= 3000, 'body capped for the address bar (got ' + body.length + ')')
  // each error line is individually one-line-collapsed + truncated
  const lines = body.split('\n').filter(l => l.startsWith('- '))
  for (const l of lines) assert.ok(l.length <= 200 + 2, 'error line truncated to 200 chars')
})
