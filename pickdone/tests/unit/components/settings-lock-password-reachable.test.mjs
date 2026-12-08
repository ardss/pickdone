/**
 * Pins that the security-lock password is reachable in Settings (source-level assertions on
 * SettingsModal.vue).
 * onLockToggle refuses to enable the lock until a password is stored (lockNeedsPassword), so the
 * password row must never be gated behind that switch.
 * - The lock password row is always rendered (also while the lock is OFF) and routes through
 *   saveLockPassword.
 * - "Lock now" renders only while the lock is enabled.
 * - The lockNeedsPassword hint shows only until a password is stored.
 * - No stored password still blocks enabling.
 * - The replay-onboarding comment matches live behaviour (runJourney hands-on tour, not a spotlight).
 * Run: node --test tests/unit/components/settings-lock-password-reachable.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const modal = read('renderer/js/components/SettingsModal.vue')

test('lock password row is reachable while the lock is OFF (not v-if-gated behind enableSecurityLock)', () => {
  // The exact dead form: password form-item gated on the very switch it must precede.
  assert.ok(!/v-if="st\.enableSecurityLock"[^>]*>(?:<div class="form-item__meta">)?<span class="form-item__label">\{\{ \$t\('statsE\.SettingsModal\.lockPasswordLabel'\) \}\}/.test(modal),
    'password row must not be gated behind st.enableSecurityLock')
  // The ROW OPENING TAG carries no condition (the lock-now button inside may keep its own v-if).
  const openTag = modal.match(/<div class="form-item"(?:\s[^>]*)?>\s*(?:<div class="form-item__meta">\s*)?<span class="form-item__label">\{\{ \$t\('statsE\.SettingsModal\.lockPasswordLabel'\) \}\}/)
  assert.ok(openTag, 'password form-item opening tag found')
  assert.ok(!/<div class="form-item"\s+v-if/.test(openTag[0]), 'password row opening tag has no v-if')
  const row = modal.match(/<div class="form-item"(?:\s[^>]*)?>\s*(?:<div class="form-item__meta">\s*)?<span class="form-item__label">\{\{ \$t\('statsE\.SettingsModal\.lockPasswordLabel'\) \}\}[\s\S]*?<\/div><\/div>/)
  assert.match(row[0], /show-password/, 'password input keeps show-password')
  assert.match(row[0], /@change="saveLockPassword\(\$event\)"/, 'password input routes through saveLockPassword')
})

test('"Lock now" only renders while the lock is enabled', () => {
  assert.match(modal, /<button\s+v-if="st\.enableSecurityLock"\s+(?:type="button"\s+)?class="mini"\s+@click="setLockTest">/)
})

test('hint (lockNeedsPassword) shows only until a password is stored', () => {
  const row = modal.match(/<div class="form-item"(?:\s[^>]*)?>\s*(?:<div class="form-item__meta">\s*)?<span class="form-item__label">\{\{ \$t\('statsE\.SettingsModal\.lockPasswordLabel'\) \}\}[\s\S]*?<\/div><\/div>/)
  assert.ok(row, 'password form-item found')
  assert.match(row[0], /v-if="!st\.securityLockPassword"[^>]*class="tip"/, 'tip is gated on !st.securityLockPassword')
  assert.match(row[0], /lockNeedsPassword/, 'tip reuses the existing guard copy, no new i18n key')
})

test('enable-guard intact: no stored password still blocks enabling (lockNeedsPassword)', () => {
  const fn = modal.match(/onLockToggle \(v\) \{[\s\S]*?\n {4}\},/)
  assert.ok(fn, 'onLockToggle found')
  assert.match(fn[0], /if \(v && !this\.st\.securityLockPassword\)/)
  assert.match(fn[0], /lockNeedsPassword/)
  assert.match(fn[0], /return/)
})

test('replay-onboarding comment matches live behavior (runJourney hands-on tour, not a spotlight)', () => {
  // [re-anchor] replayOnboarding moved to settings/settingsMisc.js (structure-size ratchet); the
  // parent keeps a one-line delegation. Same contract: full hands-on runJourney(true), never a
  // spotlight.
  const misc = read('renderer/js/components/settings/settingsMisc.js')
  const fn = misc.match(/export function replayOnboarding \(ctx\) \{[\s\S]*?\n\}/)
  assert.ok(fn, 'replayOnboarding found')
  assert.match(fn[0], /runJourney\(true\)/)
  const comment = misc.match(/\/\*\*? Replay onboarding:[\s\S]*?\*\//)
  assert.ok(comment, 'replay comment found')
  assert.match(comment[0], /runJourney/)
  assert.ok(!/today-page spotlight \*\//.test(comment[0]), 'stale "spotlight" wording replaced')
  assert.match(modal, /replayOnboarding \(\) \{ return replayOnboarding\(this\) \}/, 'the parent delegates to the shared helper')
})
