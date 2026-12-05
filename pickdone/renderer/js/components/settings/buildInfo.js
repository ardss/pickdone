/** Build fingerprint resolver — extracted from SettingsModal.vue (structure-size ratchet).
 *  W31 P1: version+SHA+channel; __APP_BUILD_SHA__/__APP_BUILD_CHANNEL__ are vite-define injected
 *  (vite.config.mjs) — undeclared outside vite, try/catch degrades to 'unknown'. */
import { appVersion } from '../../utils/core.js'
import { buildFingerprint, channelFromVersion } from '../../../../shared/build-fingerprint.mjs'

export function resolveBuildFingerprint () {
  let sha = 'unknown'
  let channel = channelFromVersion(appVersion())
  try { sha = __APP_BUILD_SHA__ } catch (e) { /* plain node */ }
  try { channel = __APP_BUILD_CHANNEL__ } catch (e) { /* plain node */ }
  return buildFingerprint({ version: appVersion(), gitSha: sha, channel })
}
