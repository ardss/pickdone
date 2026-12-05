/**
 * Regression (W95 maintenance wave) — run-all native-crash whole-corpus rerun persists the
 * absorbed files through the flake ledger. The rerun-once doctrine absorbed a GREEN second
 * pass silently: nothing was counted, persisted, or loud, violating the 2026-10-25
 * signal-integrity doctrine ("every absorbed red is: counted, persisted, loud") — and
 * downstream hasFlakeLedgerHistory never learned the crash-flake class, so the 30s settle
 * never fired for a file whose only red was a native abort. A green crash rerun now writes a
 * loud nativeCrash-class ledger entry via the same recordFlake path.
 * Driven end-to-end through GATE_META_APP_ROOT: the fixture file exits 134 (the CSPRNG/teardown
 * native-abort TAP shape: `exitCode: 134` in the not-ok block) on its first execution and
 * passes on the rerun.
 * Run: node --test tests/unit/cli/run-all-native-crash-rerun-ledger.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const RUN_ALL = path.join(PICKDONE, 'tests', 'run-all.mjs')

// First execution of this file inside the sandbox aborts with the native-crash exit code
// (134 — the CSPRNG startup-abort class); every later execution passes, so the whole-corpus
// rerun absorbs the crash and the run ends green.
const CRASH_ONCE = [
  'import test from "node:test"',
  'import fs from "node:fs"',
  'const marker = process.env.CRASH_MARKER',
  'if (marker && !fs.existsSync(marker)) { fs.writeFileSync(marker, "crashed"); process.exit(134) }',
  'test("crash-once fixture passes on rerun", () => {})',
  '',
].join('\n')

test('a green native-crash rerun is absorbed LOUDLY: ledger entry with the nativeCrash class marker', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-all-crash-ledger-'))
  const spec = path.join(dir, 'tests', 'unit', 'main', 'crash-flake.test.mjs')
  fs.mkdirSync(path.dirname(spec), { recursive: true })
  fs.writeFileSync(spec, CRASH_ONCE)
  const env = { ...process.env, GATE_META_APP_ROOT: dir, TEST_CONCURRENCY: '1', CRASH_MARKER: path.join(dir, 'crash-marker.txt') }
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT') delete env[k]
  const r = spawnSync(process.execPath, [RUN_ALL], { cwd: dir, encoding: 'utf8', timeout: 180000, env })
  const stderr = r.stderr || ''
  assert.equal(r.status, 0, `crash-once run must absorb to green, stderr=${stderr} stdout=${r.stdout}`)
  assert.match(stderr, /native teardown crash/, 'pass1 must be recognized as crash-only')
  assert.match(stderr, /native-crash rerun GREEN/, 'the green rerun must be announced')
  assert.match(stderr, /⚑FLAKY ledger updated/, 'the absorption must hit the ledger loudly')
  const ledgerPath = path.join(dir, 'tests', '.artifacts', 'flake-files.json')
  assert.ok(fs.existsSync(ledgerPath), 'flake ledger file must exist in the sandbox')
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'))
  const entry = ledger.find(e => e && e.nativeCrash === true)
  assert.ok(entry, 'a nativeCrash-class entry must be persisted: ' + JSON.stringify(ledger))
  assert.equal(entry.absorbed, true)
  assert.ok(entry.files.some(f => f.endsWith('crash-flake.test.mjs')), 'the crashed file must be named: ' + JSON.stringify(entry.files))
})

test('a crash rerun that stays red records NO absorption entry (pass1 red stands)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-all-crash-ledger-red-'))
  const spec = path.join(dir, 'tests', 'unit', 'main', 'crash-always.test.mjs')
  fs.mkdirSync(path.dirname(spec), { recursive: true })
  fs.writeFileSync(spec, 'process.exit(134)\n') // deterministic crash: rerun red too
  const env = { ...process.env, GATE_META_APP_ROOT: dir, TEST_CONCURRENCY: '1' }
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT') delete env[k]
  const r = spawnSync(process.execPath, [RUN_ALL], { cwd: dir, encoding: 'utf8', timeout: 180000, env })
  assert.equal(r.status, 1, `a twice-crashing suite must stay red, stderr=${r.stderr}`)
  const stderr = r.stderr || ''
  assert.ok(!/native-crash rerun GREEN/.test(stderr), 'no green absorption may be announced')
  const ledgerPath = path.join(dir, 'tests', '.artifacts', 'flake-files.json')
  if (fs.existsSync(ledgerPath)) {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'))
    assert.ok(!ledger.some(e => e && e.nativeCrash && e.absorbed), 'no absorbed crash entry may exist on a red rerun')
  }
})
