'use strict'
/**
 * extension-bridge/door-file — the companion-extension handshake file ("door file").
 *
 * Part A of the companion-extension connection: when the local capture door is ENABLED,
 * the desktop publishes its live endpoint + 48-hex access key to ONE small JSON file in
 * a STABLE per-user location that companion extensions (the VS Code extension) can find
 * WITHOUT any copy/paste:
 *
 *   Windows:  %APPDATA%\pickdone\capture-door.json
 *   macOS:    ~/Library/Application Support/pickdone/capture-door.json
 *   Linux:    ${XDG_CONFIG_HOME|~/.config}/pickdone/capture-door.json
 *
 * The directory mirrors the app's DEFAULT userData name ('pickdone' — src/main/index.js
 * app.setName) but is computed from raw env/homedir, NOT from app.getPath('userData'),
 * because a relocated or dev-isolated instance would otherwise move the file out from
 * under the readers. Resolution order (doorFilePath):
 *   1. explicit `file` (tests / DI),
 *   2. PICKDONE_DOOR_FILE env (escape hatch for tooling),
 *   3. an isolation dir (TODO_DB_DIR / TODO_USER_DATA_DIR) — dev/test instances keep
 *      their door file INSIDE the isolated data dir and never touch the real user's,
 *   4. the conventional per-user path above.
 *
 * File permissions: 0600 on POSIX. On Windows the conventional location inherits the
 * user-profile ACLs (other standard users cannot read it) — the strongest per-user
 * restriction available without extra ACL churn.
 *
 * Lifecycle: written whenever the door is enabled with a live port + key (boot,
 * key regenerate, port move); DELETED when the door is disabled or the app stops.
 * The file's existence IS the "door available" signal for companion extensions.
 *
 * Pure Node, no electron import: unit-testable in plain node --test.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')

const DOOR_FILE_NAME = 'capture-door.json'
const DOOR_FILE_VERSION = 1
/** 48 hex chars — the same shape capture-endpoint/secret.js mints. */
const KEY_RE = /^[0-9a-f]{48}$/

/**
 * Resolve the door-file path. Every input is injectable; `env`/`homedir` default to the
 * live process so production callers can pass nothing.
 */
function doorFilePath (opts = {}) {
  if (opts.file) return opts.file
  const env = opts.env || process.env
  if (env.PICKDONE_DOOR_FILE) return env.PICKDONE_DOOR_FILE
  const isolation = env.TODO_DB_DIR || env.TODO_USER_DATA_DIR
  if (isolation) return path.join(isolation, DOOR_FILE_NAME)
  const home = opts.homedir || os.homedir()
  const platform = opts.platform || process.platform
  if (platform === 'win32') {
    const appData = env.APPDATA
    if (!appData) return null // mirror user-dir.js: an empty APPDATA must not CWD-join
    return path.join(appData, 'pickdone', DOOR_FILE_NAME)
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'pickdone', DOOR_FILE_NAME)
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config')
  return path.join(configHome, 'pickdone', DOOR_FILE_NAME)
}

/** Validate one payload before it ever touches disk. The endpoint is the FULL capture
 *  door URL (the contract literal shape, `http://127.0.0.1:<port>/capture` — same grammar
 *  extension/shared/endpoint-contract.js validates on the extension side). Returns the
 *  clean payload or null. */
function validateDoorPayload (payload) {
  if (!payload || typeof payload !== 'object') return null
  const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint : ''
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/capture$/.test(endpoint)) return null
  const port = Number(payload.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  const key = typeof payload.key === 'string' ? payload.key : ''
  if (!KEY_RE.test(key)) return null
  return { endpoint, port, key }
}

/**
 * Atomically write the door file (tmp in the SAME directory + rename, so a crash can
 * never leave a half-written credential file). Restricts to the current user on POSIX.
 * @returns {string} the written path
 */
function writeDoorFile (filePath, payload) {
  const clean = validateDoorPayload(payload)
  if (!filePath) throw new Error('door-file: no path resolved')
  if (!clean) throw new Error('door-file: refusing to write an invalid payload')
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const body = JSON.stringify({
    version: DOOR_FILE_VERSION,
    endpoint: clean.endpoint,
    port: clean.port,
    key: clean.key,
    updatedAt: new Date().toISOString()
  }, null, 2) + '\n'
  const tmp = filePath + '.tmp-' + process.pid
  fs.writeFileSync(tmp, body, 'utf8')
  try {
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, filePath)
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* best-effort residue cleanup */ }
    throw e
  }
  return filePath
}

/**
 * Read + validate a door file. Returns { endpoint, port, key, updatedAt } or null on
 * ANY problem (missing, corrupt JSON, wrong version, non-loopback endpoint, bad key
 * shape) — readers fail closed, never hand back garbage.
 */
function readDoorFile (filePath) {
  if (!filePath) return null
  let raw = null
  try { raw = fs.readFileSync(filePath, 'utf8') } catch { return null }
  let j = null
  try { j = JSON.parse(raw) } catch { return null }
  if (!j || typeof j !== 'object' || j.version !== DOOR_FILE_VERSION) return null
  const clean = validateDoorPayload(j)
  if (!clean) return null
  return Object.assign({ updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : '' }, clean)
}

/** Remove the door file (idempotent — a missing file is already "removed"). */
function removeDoorFile (filePath) {
  if (!filePath) return false
  try { fs.rmSync(filePath, { force: true }); return true } catch { return false }
}

module.exports = {
  DOOR_FILE_NAME,
  DOOR_FILE_VERSION,
  KEY_RE,
  doorFilePath,
  validateDoorPayload,
  writeDoorFile,
  readDoorFile,
  removeDoorFile
}
