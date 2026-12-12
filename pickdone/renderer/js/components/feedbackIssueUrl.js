/**
 * feedbackIssueUrl — pure builder for the pre-filled GitHub issue URL the FeedbackModal opens
 * on submit (2026-12-03: replaces the dead local-only staging path; there is no backend — the
 * issue page IS the submit channel).
 *
 * Safety contract (unit-pinned, see tests/unit/renderer/feedback-issue-url.test.mjs):
 *  - The builder composes ONLY what the user typed into the form (description / contact) plus
 *    the optional safe-by-construction diagnostic block the caller passes in. It never reads
 *    the DB, the task list, settings values or any file — user task content cannot enter the
 *    issue by construction.
 *  - Every free-text fragment goes through scrubFeedbackText: drive-letter paths, UNC paths,
 *    POSIX home paths, user-profile fragments and long token-like runs are replaced BEFORE the
 *    text is URL-encoded — no local usernames / machine paths / tokens leak into the report.
 *  - All USER-FACING scaffolding labels (version/platform/locale/flags/errors captions) are
 *    passed in by the caller from the i18n pack; nothing is hardcoded here.
 */

export const FEEDBACK_ISSUE_BASE = 'https://github.com/ardss/pickdone/issues/new'

/** Address-bar safety caps (browsers choke well before GitHub's own limits). */
const MAX_TITLE_CHARS = 80
const MAX_BODY_CHARS = 3000
const MAX_ERROR_LINES = 30
const MAX_ERROR_LINE_CHARS = 200

/** Collapse any whitespace run to single spaces (error stacks must become one-liners). */
function oneLine (s) {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

/** Scrub one free-text fragment: paths / user-profile segments / long token-like runs out. */
export function scrubFeedbackText (s) {
  let out = String(s || '')
  // Drive-letter paths (run before the bare-profile rule so the whole path collapses into one placeholder)
  out = out.replace(/[A-Za-z]:[\\/][^\s"'`]+/g, '[path]')
  // UNC paths
  out = out.replace(/\\\\[^\s"'`]+/g, '[path]')
  // POSIX home paths
  out = out.replace(/(^|[\s(])\/(?:Users|home)\/[^\s"'`]+/g, '$1[path]')
  // Bare user-profile fragments left over: Users\someone / Users/someone
  out = out.replace(/\bUsers[\\/][^\s"'`]+/g, '[profile]')
  // Long token-like runs (>=32 chars of word/hyphen chars) — keys, tokens, session ids
  out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
  return out
}

/** Build the diagnostic block (caller supplies i18n labels + already-safe summary fields). */
function buildDiagnostics (o, labels) {
  const lines = []
  lines.push('---')
  lines.push(labels.diagnostics || 'Diagnostics')
  lines.push((labels.version || 'App version') + ': ' + oneLine(o.appVersion || ''))
  lines.push((labels.platform || 'Platform') + ': ' + oneLine(o.platform || ''))
  lines.push((labels.locale || 'Locale') + ': ' + oneLine(o.locale || ''))
  const flags = Array.isArray(o.flags) ? o.flags.filter(f => typeof f === 'string' && f.trim() !== '').map(oneLine) : []
  lines.push((labels.flags || 'Experimental flags') + ': ' + (flags.length ? flags.join(', ') : (labels.flagsNone || 'none')))
  // [pd20 promotion 2026-12-04] graduated modules (deps view / projects / work episodes) report
  // under their own caption so they are no longer labelled experiments. Rendered only when the
  // caller supplies the array (older callers without it keep the exact previous output).
  if (Array.isArray(o.featureFlags)) {
    const ff = o.featureFlags.filter(f => typeof f === 'string' && f.trim() !== '').map(oneLine)
    lines.push((labels.featureFlags || 'Feature switches') + ': ' + (ff.length ? ff.join(', ') : (labels.featureFlagsNone || 'none')))
  }
  const errs = Array.isArray(o.recentErrors) ? o.recentErrors : []
  if (!errs.length) {
    lines.push((labels.errors || 'Recent renderer errors') + ': ' + (labels.errorsNone || 'none recorded'))
  } else {
    lines.push(labels.errors || 'Recent renderer errors')
    for (const e of errs.slice(-MAX_ERROR_LINES)) {
      const line = oneLine(scrubFeedbackText(e && e.msg != null ? e.msg : e)).slice(0, MAX_ERROR_LINE_CHARS)
      if (line) lines.push('- ' + line)
    }
  }
  return lines.join('\n')
}

/**
 * Build the full issue URL.
 * @param {object} o
 *  - typeLabel {string} i18n'd feedback-type label (title prefix)
 *  - desc {string} user description (the form already caps it at 500 chars)
 *  - contact {string} optional user contact
 *  - attachLog {boolean} when true, append the diagnostic block
 *  - appVersion/platform/locale {string} safe environment summary
 *  - flags {string[]} experimental settings keys that are ON (identifiers, not copy)
 *  - featureFlags {string[]} optional graduated feature switches that are ON (own caption; only
 *    rendered when supplied)
 *  - recentErrors {Array<{ts,msg}|string>} the logger's retained error ring (last entries)
 *  - labels {object} i18n captions: contact, diagnostics, version, platform, locale, flags,
 *    flagsNone, featureFlags, featureFlagsNone, errors, errorsNone
 * @returns {string} FEEDBACK_ISSUE_BASE?title=...&body=...
 */
export function buildFeedbackIssueUrl (o) {
  const opts = o || {}
  const labels = opts.labels || {}
  // The description keeps its user line breaks (only runs of spaces/tabs collapse); scrubbed
  // and capped like every other free-text fragment.
  const desc = scrubFeedbackText(opts.desc).replace(/[ \t]+/g, ' ').trim().slice(0, 500)
  const firstLine = (desc.split('\n').find(l => l.trim()) || '').trim()
  let title = oneLine(opts.typeLabel ? opts.typeLabel + ': ' + firstLine : firstLine)
  if (title.length > MAX_TITLE_CHARS) title = title.slice(0, MAX_TITLE_CHARS - 1) + '…'

  const parts = []
  if (desc) parts.push(desc)
  const contact = oneLine(scrubFeedbackText(opts.contact)).slice(0, 60)
  if (contact && labels.contact) parts.push(labels.contact + ': ' + contact)
  if (opts.attachLog) parts.push(buildDiagnostics(opts, labels))
  let body = parts.join('\n\n')
  if (body.length > MAX_BODY_CHARS) body = body.slice(0, MAX_BODY_CHARS)
  return FEEDBACK_ISSUE_BASE + '?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body)
}
