/**
 * PickDone VS Code extension — door-file reader (zero-copy connect, 2026-12-04).
 *
 * The PickDone desktop app publishes its live capture-door endpoint + 48-hex access key
 * to ONE stable per-user JSON file while the door is enabled ("door file",
 * extension-bridge/door-file.js on the desktop side):
 *   Windows:  %APPDATA%\pickdone\capture-door.json
 *   macOS:    ~/Library/Application Support/pickdone/capture-door.json
 *   Linux:    ${XDG_CONFIG_HOME|~/.config}/pickdone/capture-door.json
 *
 * This module is the PURE reader half (no vscode import — Node-testable):
 *   - defaultDoorFilePath: the conventional per-user location (same OS-user as the app);
 *   - readDoorInfo: fail-closed parse + validation (corrupt JSON / non-loopback endpoint /
 *     bad key shape → error, never garbage).
 *
 * The "PickDone: Connect to Desktop" command reads this file, stores the key in
 * SecretStorage and points the endpoint setting at the door — no copy/paste. The key is
 * NEVER logged and never lands in settings.json.
 */

const fs = require('fs')
const path = require('path')

const DOOR_FILE_NAME = 'capture-door.json'
const DOOR_FILE_VERSION = 1
const KEY_RE = /^[0-9a-f]{48}$/

/**
 * Conventional per-user door-file location (mirrors the desktop's packaged userData name
 * 'pickdone'; a relocated/isolated desktop instance keeps its door file inside its own
 * data dir, which users/tests can point at via the `pickdone.doorFile` setting).
 */
function defaultDoorFilePath ({ platform = process.platform, env = process.env, homedir = require('os').homedir() } = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA
    if (!appData) return null
    return path.join(appData, 'pickdone', DOOR_FILE_NAME)
  }
  if (platform === 'darwin') return path.join(homedir, 'Library', 'Application Support', 'pickdone', DOOR_FILE_NAME)
  const configHome = env.XDG_CONFIG_HOME || path.join(homedir, '.config')
  return path.join(configHome, 'pickdone', DOOR_FILE_NAME)
}

function isLoopbackHttpBase (endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return false
  try {
    const u = new URL(endpoint)
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
  } catch {
    return false
  }
}

/**
 * Read + validate the door file. Resolves {ok, endpoint?, port?, key?, updatedAt?, error?}
 * — fail-closed on every problem class (missing file, corrupt JSON, wrong version,
 * non-loopback endpoint, malformed key/port).
 */
function readDoorInfo (filePath, { fs: fsMod = fs } = {}) {
  if (!filePath) return { ok: false, error: 'no door-file path' }
  let raw = null
  try {
    raw = fsMod.readFileSync(filePath, 'utf8')
  } catch {
    return { ok: false, error: 'door file not found (' + filePath + '). Start PickDone, enable the capture door (Settings -> Connections), or run the one-click connect there first.' }
  }
  let j = null
  try {
    j = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'door file is not valid JSON (' + filePath + ')' }
  }
  if (!j || typeof j !== 'object' || j.version !== DOOR_FILE_VERSION) {
    return { ok: false, error: 'door file has an unsupported format (version ' + (j && j.version) + ')' }
  }
  const key = typeof j.key === 'string' ? j.key : ''
  if (!KEY_RE.test(key)) return { ok: false, error: 'door file carries an invalid access key' }
  const port = Number(j.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'door file carries an invalid port' }
  }
  if (!isLoopbackHttpBase(j.endpoint)) {
    return { ok: false, error: 'door file carries a non-loopback endpoint (refused)' }
  }
  return {
    ok: true,
    endpoint: String(j.endpoint),
    port,
    key,
    updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : ''
  }
}

module.exports = { DOOR_FILE_NAME, DOOR_FILE_VERSION, KEY_RE, defaultDoorFilePath, readDoorInfo, isLoopbackHttpBase }
