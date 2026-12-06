/**
 * W91 F2 regression: `list --view` limit slicing and `add --dry-run` guard parity.
 *   1. [P2] with a saved view active, an explicit `--limit N` used to ride the FETCH (overriding
 *      viewFetchOpts's 5000 push-down cap) — the fetch truncated BEFORE applyViewConds
 *      post-filtered (priority conds are not pushed down), yielding a silent partial dataset.
 *      The explicit limit must slice AFTER the post-filter only.
 *   2. [P3] `add --dry-run` validated nothing while the real add path throws USAGE/EMPTY_CONTENT —
 *      the preview must reject date clear-words ('none'), out-of-range priority/difficulty, and
 *      unknown categories, and must still preview clean input with the resolved category.
 *   3. [P3] the unknown-range CliError now carries the structured 'USAGE' code (JSON envelope).
 *
 * Run: node --test tests/unit/cli/view-limit-postfilter-slice-and-dry-add-guards.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '..', '..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')
const CHILD_TIMEOUT_MS = 120000

// Isolated tmp DB pinned before any CLI child spawns (children inherit via env)
const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w91-f2-view-limit-dry-'))

function runCli (args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, TODO_DB_DIR: DB_DIR, TODO_USER_DATA_DIR: DB_DIR }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const out = []
    const err = []
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      reject(new Error(`CLI child timed out: ${args.join(' ')}`))
    }, CHILD_TIMEOUT_MS)
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('error', e => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
    child.on('close', (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

async function runJson (args) {
  const r = await runCli([...args, '--json'])
  assert.equal(r.status, 0, `expected exit 0 for "${args.join(' ')}" — stderr: ${r.stderr}`)
  const envelope = JSON.parse(r.stdout)
  return envelope.data !== undefined ? envelope.data : envelope
}

/* ---------- fix 1: --view fetch cap stays at viewFetchOpts.limit; --limit slices post-filter ---------- */
test('list --view --limit slices AFTER applyViewConds (priority cond is post-filter only)', async () => {
  // 6 matching priority-2 tasks created FIRST, then 4 low-priority fillers LAST: listTodos orders
  // `sort DESC` (add prepends, so later tasks lead the fetch order) — the top of the raw fetch is
  // therefore NON-matching rows. The saved view filters priority==2 via a POST-filter cond (not
  // pushed down to the fetch).
  for (let i = 0; i < 6; i++) await runJson(['add', `w91 match ${i}`, '--priority', '2'])
  for (let i = 0; i < 4; i++) await runJson(['add', `w91 filler ${i}`])
  await runJson(['view', 'add', 'w91p2', '--priority', '2'])

  // Buggy behavior fetched with limit=2 (the first 2 low-priority rows) and post-filtered them
  // away → empty result. Fixed: fetch up to the view cap, filter, then slice → 2 matching rows.
  const rows = await runJson(['list', '--view', 'w91p2', '--limit', '2'])
  assert.equal(rows.length, 2, `expected 2 post-filtered rows, got ${rows.length}: ${JSON.stringify(rows)}`)
  for (const t of rows) assert.equal(t.priority, 2, 'every row must satisfy the view priority cond')

  // A limit larger than the match count returns all matches (not clipped by pre-filter garbage)
  const all = await runJson(['list', '--view', 'w91p2', '--limit', '99'])
  assert.equal(all.length, 6)
  assert.ok(all.every(t => t.priority === 2))

  // No explicit --limit: unchanged behavior (view cap governs, post-filter runs)
  const plain = await runJson(['list', '--view', 'w91p2'])
  assert.equal(plain.length, 6)
})

/* ---------- fix 5: unknown range carries the USAGE code ---------- */
test('list <unknown-range> exits non-zero with a USAGE-coded error envelope', async () => {
  const r = await runCli(['list', 'tommorow', '--json'])
  assert.notEqual(r.status, 0, 'unknown range must exit non-zero')
  const envelope = JSON.parse(r.stderr)
  assert.equal(envelope.error, 'USAGE', `envelope must carry code USAGE, got: ${r.stderr}`)
})

/* ---------- fix 2: add --dry-run mirrors the real-path guards ---------- */
test('add --dry-run rejects date clear-words with USAGE (nothing to clear on a new task)', async () => {
  const r = await runCli(['add', 'w91 dry clear', '--date', 'none', '--dry-run', '--json'])
  assert.notEqual(r.status, 0)
  const envelope = JSON.parse(r.stderr)
  assert.equal(envelope.error, 'USAGE')
})

test('add --dry-run rejects out-of-range priority with USAGE (real-path parity)', async () => {
  for (const flag of [['--priority', '5'], ['--difficulty', '9']]) {
    const r = await runCli(['add', 'w91 dry range', ...flag, '--dry-run', '--json'])
    assert.notEqual(r.status, 0, `${flag.join(' ')} must fail the dry run`)
    const envelope = JSON.parse(r.stderr)
    assert.equal(envelope.error, 'USAGE', `expected USAGE for ${flag.join(' ')}, got: ${r.stderr}`)
  }
})

test('add --dry-run rejects an unknown category with USAGE (resolution runs before preview)', async () => {
  const r = await runCli(['add', 'w91 dry cat', '--category', 'no-such-w91-category', '--dry-run', '--json'])
  assert.notEqual(r.status, 0)
  const envelope = JSON.parse(r.stderr)
  // In a fresh DB resolveCategory throws NO_CATEGORIES (same structured CliError the real
  // path throws); with categories present an unknown name is a USAGE miss. Either way the
  // failure must fire BEFORE the preview — the key assertion is a non-zero exit and no dryRun.
  assert.ok(['USAGE', 'NO_CATEGORIES'].includes(envelope.error), `expected a structured resolution error, got: ${r.stderr}`)
  assert.ok(!JSON.stringify(r.stdout).includes('dryRun'), 'no preview may be emitted for unresolvable input')
})

test('add --dry-run still previews clean input with the resolved category', async () => {
  const cat = await runJson(['category', 'add', 'w91-dry-cat'])
  const catId = cat.categoryId
  const r = await runCli(['add', 'w91 dry ok', '--category', 'w91-dry-cat', '--dry-run', '--json'])
  assert.equal(r.status, 0, `clean dry run must pass — stderr: ${r.stderr}`)
  const envelope = JSON.parse(r.stdout)
  assert.equal(envelope.data.dryRun, true)
  assert.equal(envelope.data.content, 'w91 dry ok')
  assert.equal(envelope.data.category, catId, 'preview must carry the RESOLVED category id')
})
