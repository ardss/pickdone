/**
 * Machine-local settings predicate covers device-config keys (sync-security regression):
 * sync-apply.js gates settings ingress only on isMachineLocalSettingKey, so every key the
 * float-IPC filter (FLOAT_FORBIDDEN_SETTINGS_KEYS in src/main/handlers/shared.js) treats as
 * machine-config must ALSO classify machine-local here — otherwise a peer can push the row
 * into device config via ingress (worst case: aiAllowWrite, the AI write-authorization gate).
 *
 * Behavior asserted:
 *  - each W16 device-config key (winBounds, winIsMaximized, closeActionMinimize,
 *    closeTrayNotified, appLocale, enableHardwareAcceleration, autoDownloadUpdates,
 *    aiAllowWrite) is machine-local (never egresses, never overwritten by a peer);
 *  - the pre-existing machine-local keys and prefix families still classify local
 *    (predicate only ever tightened, never loosened);
 *  - genuine user-data settings keys still sync (negative controls stay portable).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { isMachineLocalSettingKey, MACHINE_LOCAL_SETTING_KEYS } = require('../../../shared/machine-local-keys.mjs')

// The float window must not persist these (W16), so a peer must not push them either.
const DEVICE_CONFIG_KEYS = [
  'winBounds',
  'winIsMaximized',
  'closeActionMinimize',
  'closeTrayNotified',
  'appLocale',
  'enableHardwareAcceleration',
  'autoDownloadUpdates',
  'aiAllowWrite',
]

test('device-config keys classify machine-local so peers cannot push them via settings ingress', () => {
  for (const key of DEVICE_CONFIG_KEYS) {
    assert.equal(isMachineLocalSettingKey(key), true, `${key} must be machine-local`)
    assert.ok(MACHINE_LOCAL_SETTING_KEYS.includes(key), `${key} must be listed in MACHINE_LOCAL_SETTING_KEYS`)
  }
})

test('pre-existing machine-local keys and prefix families still classify local (tighten-only)', () => {
  for (const key of [
    ...MACHINE_LOCAL_SETTING_KEYS.filter(k => !DEVICE_CONFIG_KEYS.includes(k)),
    'sync.deviceId', // identity/pairing namespace
    'securityLockPasswordHash', // securityLock* ciphertext family
    '_cliStamp', // CLI bookkeeping stamps
  ]) {
    assert.equal(isMachineLocalSettingKey(key), true, `${key} must stay machine-local`)
  }
})

test('user-data settings keys remain syncable (no over-tightening)', () => {
  for (const key of ['dailyTomatoTarget', 'enableTomatoFloating', 'whiteNoiseAudio', 'themeAccent']) {
    assert.equal(isMachineLocalSettingKey(key), false, `${key} must remain syncable user data`)
  }
})
