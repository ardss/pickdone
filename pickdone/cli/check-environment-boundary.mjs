#!/usr/bin/env node
// Prevent personal machine settings from entering the product repository.
// Run locally and in existing CI; do not duplicate the project's release process.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const rules = [
  // W85 F4 (2026-11-26): the enumeration missed this repo's real on-disk layout
  // (drive letter + "Project" / "Active-Projects" segments) — those were never flagged, so
  // the rule was a no-op on the actual machine. Add both real repo path segments.
  ['machine-specific Windows path', /\b[A-Z]:[\\/](?:Users|AIControl|ZPROJECT|pickdone-drill|PickDone|Project|Active-Projects)(?:[\\/]|(?=['"\s]|$))/i],
  ['private LAN address', /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
  // Machine-name rule: Windows auto-generated names are one alphanumeric token that
  // always contains a digit after the vendor prefix. Requiring the digit (and banning
  // '-' in the suffix) keeps real names detected while ordinary compound identifiers
  // such as the mobile lane's desktop-contract module no longer false-positive.
  ['personal Windows computer name', /\bDESKTOP-[A-Za-z0-9]*[0-9][A-Za-z0-9]*\b/],
  ['absolute personal home path', /\/(?:home|Users)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._~/-]+/i]
]

// Ignore generated dependencies and tests (which may contain negative fixtures).
// Cover source, ops scripts, workflows, agent instructions and public documentation.
export const isScannedPath = name => {
  const p = name.replaceAll('\\', '/')
  if (/^(?:pickdone\/(?:tests|test|vendor|node_modules)\/|tests\/|node_modules\/)/.test(p)) return false
  if (!/\.(?:md|mjs|cjs|js|json|ya?ml|sh|ps1|ts|vue)$/.test(p)) return false
  return /^(?:pickdone\/|\.github\/|docs\/|CONTRIBUTING\.md$|README\.md$)/.test(p)
}

// W85 F4 (2026-11-26): registered historical evidence docs that legitimately record this
// repo's own absolute path (convergence master plan table + journey audit logs). Adding the
// Project/Active-Projects segments to the machine-path rule surfaced them all at once; they
// are committed audit evidence, not shipped source, so the machine-path rule is waived for
// exactly these paths (same narrow shape as the i18n example-IP exception below). The rule
// itself stays fully in force everywhere else, including every other docs file.
const MACHINE_PATH_EVIDENCE = [
  'docs/AI-CONVERGENCE-MASTER-PLAN.md',
  'docs/journey-findings/pd-audit-evidence/d2-i18n-log-v2-boot-defect.json',
  'docs/journey-findings/pd-audit-evidence/journeyA1b-log.json',
  'docs/journey-findings/pd-audit-evidence/journeyB-log.json',
  'docs/journey-findings/pd-audit-evidence/journeyR2C-log.json',
  'docs/journey-findings/pd-audit-evidence/journeyR2F-log.json'
]

export const findLeaks = (name, source) => {
  const found = []
  for (const [label, re] of rules) {
    // Locale files display two generic example addresses; all other
    // local network addresses are still blocked.
    // Registered evidence docs are waived only for the machine-path rule.
    const inspected = label === 'machine-specific Windows path' && MACHINE_PATH_EVIDENCE.includes(name.replace(/\\/g, '/'))
      ? source.replace(/\b[A-Za-z]:[\\/](?:Project|Active-Projects)\b/g, 'REPO_PATH')
      : label === 'private LAN address' && /\/renderer\/js\/i18n\//.test(name)
        ? source.replace(/\b192\.168\.1\.(?:20|64)\b/g, 'EXAMPLE_IP')
        : source
    const match = re.exec(inspected)
    if (match) {
      const line = source.slice(0, match.index).split('\n').length
      found.push(name + ':' + line + ': ' + label)
    }
  }
  return found
}
export const checkPrTitle = title =>
  /^(?:feat|fix|chore|docs|refactor|test|ci|perf|build)(?:\([a-z0-9-]+\))?: .{6,}$/.test(title)

export function auditRepository (repoRoot = root) {
  const names = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0').filter(Boolean).filter(isScannedPath)
  if (names.length === 0) throw new Error('No tracked source files found; refusing a false-green check')
  const staged = new Set(execFileSync('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean))
  const violations = []
  for (const name of names) {
    try {
      const source = staged.has(name) ? execFileSync('git', ['show', ':' + name], { cwd: repoRoot, encoding: 'utf8' }) : readFileSync(path.join(repoRoot, name), 'utf8')
      violations.push(...findLeaks(name, source))
    } catch (err) {
      if (err && err.code === 'ENOENT') continue // staged deletion, checked in CI after commit
      throw err
    }
  }
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const eventFile = process.env.GITHUB_EVENT_PATH
    if (!eventFile) violations.push('PR title: GITHUB_EVENT_PATH missing (fail closed)')
    else {
      const pr = JSON.parse(readFileSync(eventFile, 'utf8')).pull_request
      if (!pr || !checkPrTitle(pr.title || '')) violations.push('PR title: must use type(scope): description')
    }
  }
  return { inspected: names.length, violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = auditRepository()
    if (result.violations.length) {
      console.error('Project boundary check FAILED:\n' + result.violations.join('\n'))
      process.exitCode = 1
    } else console.log('Project boundary check PASS (' + result.inspected + ' tracked source files)')
  } catch (err) {
    console.error('Project boundary check FAILED: ' + err.message)
    process.exitCode = 1
  }
}
