/** Boot-environment switches, extracted from index.js (W79 size-split; responsibility boundary:
 *  "everything that must be decided about the environment BEFORE app ready"). Registration order
 *  matters — require this at the same index.js position the block used to occupy.
 */
const { app } = require('electron')
const fs = require('fs')
const path = require('path')

// Disable HTTP disk cache for renderer ESM modules (app:// already sends no-cache but Chromium still caches, which once made revised JS ineffective — the root cause of both blank-screen and stale-logic incidents); reading local resources directly has no performance cost
app.commandLine.appendSwitch('disable-http-cache')
// Test isolation: TODO_USER_DATA_DIR gives test instances a separate data directory coexisting with the dev instance (SQLite WAL multi-process safety is backstopped by external-write detection)
// Data-location priority: TODO_USER_DATA_DIR env (test isolation, unchanged) > boot redirect file (data-location.cjs) > electron default userData.
const bootRedirect = require('./data-location.cjs').readBootRedirect()
if (process.env.TODO_USER_DATA_DIR) app.setPath('userData', process.env.TODO_USER_DATA_DIR)
else if (bootRedirect) app.setPath('userData', bootRedirect)
// Boot-location honesty (boot-notice.cjs): snapshotted at module init — before whenReady.
const bootRedirectState = require('./data-location.cjs').readBootRedirectState()
// Hardware acceleration switch (aligned with the reference enableHardwareAcceleration; must be called before ready)
try {
  const c = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'))
  if (c.enableHardwareAcceleration === false) app.disableHardwareAcceleration()
} catch (e) { /* no config on first launch */ }

module.exports = { bootRedirectState }
