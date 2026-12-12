/**
 * preload —— renderer-process security bridge (replaces the reference nodeIntegration)
 * Channel names align with the reference ipc channels where possible, so it can later be swapped for a real cloud implementation
 */
const { contextBridge, ipcRenderer } = require('electron')

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args)

// Phase-3 (docs/refactor-command-bus.md): the Phase-1 preload write-alias is GONE. dbCall is a
// plain pass-through to todo-db:call; the MAIN-side handler (src/main/handlers/todo.js
// execDbCall: `viaBus = !!bus.commandForOp(op)`) is the single enforcement point that routes
// every manifest write op through the command bus regardless of channel — writes cannot dodge
// the door by choosing a channel, so the preload no longer mirrors the manifest at all.
// Mutations go through window.commands.commit (entity/verb, validated + stamped + fanout by
// the bus); unknown commands throw USAGE in the main process. opts.preserveStamp keeps an
// explicit LWW age (sync-apply internal use).
contextBridge.exposeInMainWorld('commands', {
  commit: (entity, verb, payload, opts) => invoke('commands:commit', { entity, verb, payload, opts }),
  // Batch form: [{ entity, verb, payload, opts? }, ...] → array of results (whole batch is
  // validated before anything executes)
  commitBatch: list => invoke('commands:commit', list)
})

contextBridge.exposeInMainWorld('todoAPI', {
  // Version is injected by the main process via env var (app.getVersion()), avoiding hardcoded drift in the renderer
  version: process.env.APP_VERSION || '0.0.0',

  // Data-directory isolation flag (TODO_USER_DATA_DIR injected = isolated test/dev instance). Attach-mode smoke tests use this to refuse writing the real user database
  isDataIsolated: !!process.env.TODO_USER_DATA_DIR,

  // ---- Database ----
  // Phase-3: read channel (getAll/getMeta/queryTodos/planAll/...). Writes sent through this
  // channel are STILL routed through the command bus main-side (handlers/todo.js), but the
  // renderer contract is: writes go through window.commands.commit (renderer/js/utils/commandBus.js).
  dbCall: (op, params) => invoke('todo-db:call', op, params),
  // CONTRACT (2026-09-20, F-UI): batch meta read — getMetaMany(['a','b']) → [{key,value|null}] aligned to input order
  getMetaMany: keys => invoke('todo-db:call', 'getMetaMany', keys),
  // Dangerous purge goes through a dedicated channel (bypasses the todo-db:call op whitelist; executed inside the main process)
  purgeRecycleBin: () => invoke('db:purge-recycle-bin'),
  purgeSeedTodos: () => invoke('db:purge-seed-todos'),
  logWrite: entries => invoke('log:write', entries),
  openLogsDir: () => invoke('log:open-dir'),
  setAppLocale: locale => invoke('set-app-locale', locale),

  // ---- AI integration (Settings -> AI; main window only) ----
  aiGetStatus: () => invoke('ai:get-status'),
  aiSetWritePolicy: allow => invoke('ai:set-write-policy', allow === true),
  aiSkillInstall: targets => invoke('ai:skill-install', targets),
  aiSkillUninstall: targets => invoke('ai:skill-uninstall', targets),
  aiMcpConfig: (client, allowWrites) => invoke('ai:mcp-config', client, allowWrites === true),
  aiAuditLog: opts => invoke('ai:audit-log', opts || {}),

  // ---- Settings / config ----
  getSettings: () => invoke('get-settings'),
  updateSettings: patch => invoke('notify-settings-updated', patch),
  writeCriticalStateBackup: jsonText => invoke('write-critical-state-backup', jsonText),
  runAutoBackup: (jsonText, opts) => invoke('run-auto-backup', jsonText, opts),
  listAutoBackups: backupDir => invoke('list-auto-backups', backupDir),
  readAutoBackup: (backupDir, fileName) => invoke('read-auto-backup', backupDir, fileName),
  pickBackupDir: () => invoke('pick-backup-dir'),
  getDefaultBackupDir: () => invoke('get-default-backup-dir'),
  // F-RELOC data storage location: read-only info + relocate (main pops the dir picker when
  // targetDir is omitted; migration closes the DB, copies, writes the boot file and relaunches)
  getDataLocationInfo: () => invoke('data:location-info'),
  relocateDataDir: targetDir => invoke('data:relocate', { targetDir }),
  // Migration progress push (data-migrate-progress): the relocate modal renders
  // {phase:'copy'|'verify'|'boot', done?, total?} and blocks closing while it runs
  onMigrateProgress: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('data-migrate-progress', h)
    return () => ipcRenderer.removeListener('data-migrate-progress', h)
  },
  encryptSecret: plain => invoke('encrypt-secret', plain),
  // r3 dead-channel removal (2026-09-28): decryptSecret had zero renderer callers while keeping
  // a reachable main-window IPC door to the lock-screen plaintext — deleted on both ends.
  readCriticalStateBackup: () => invoke('read-critical-state-backup'),
  // One-click CSV migration (other todo apps → 拾事): pick file + preview / run by path; engine lives in main-process cli/import.js
  importCsvPickPreview: () => invoke('import:pick-preview'),
  importCsvRun: file => invoke('import:run', file),

  // ---- Security lock (verification happens inside the main process; the plaintext password never leaves it) ----
  quickAddHide: () => invoke('quick-add-hide'),
  onQuickAddFocus: cb => {
    const h = () => cb()
    ipcRenderer.on('quick-add-focus', h)
    return () => ipcRenderer.removeListener('quick-add-focus', h)
  },
    lockApp: () => invoke('lock-app'),
  verifyLockPassword: plain => invoke('verify-lock-password', plain),
  unlockApp: () => invoke('unlock-app'),

  // ---- Auto update ----
  checkForUpdates: () => invoke('updater:check'),
  downloadUpdate: () => invoke('updater:download'),
  quitAndInstall: () => invoke('updater:quit-and-install'),
  updaterStatus: () => invoke('updater:status'),
  onUpdaterEvent: cb => {
    const h = (_e, d) => cb(d)
    ipcRenderer.on('updater:event', h)
    return () => ipcRenderer.removeListener('updater:event', h)
  },

  // ---- Window ----
  minimize: () => invoke('minimize-main-window'),
  maximize: () => invoke('maximize-main-window'),
  isMaximized: () => invoke('is-maximized'),
  closeRequest: () => invoke('close-main-window-request'),

  // ---- Window binding (T7 win-bind) ----
  // Dedicated channels (NOT dbCall — same dedicated-channel precedent as purgeRecycleBin, so
  // the ALLOWED_RENDERER_OPS three-way whitelist stays untouched). identify takes ZERO args:
  // the physical cursor position never leaves the main process's PowerShell probe.
  // IdentifyResult: { window: WinBindWindowRef|null, reason: 'NO_WINDOW'|'OWN_WINDOW'|'DESKTOP'|
  // 'BUTTON_DOWN'|'ADAPTER_ERROR'|'TIMEOUT'|null } — window non-null ⟹ reason null.
  winBindIdentify: () => invoke('win-bind:identify'),
  // ref must be the identify result verbatim (main re-verifies hwnd+pid against a fresh
  // snapshot before persisting — forged/closed windows come back STALE_REF).
  winBindBind: (taskId, ref) => invoke('win-bind:bind', taskId, ref),
  // ActivationResult: one entry (entryId given) → { ok:true, via } | { ok:false, reason, flashed?,
  // candidates? }; the whole workspace (no entryId) → { ok, entries, failed, results:[{ id, ok,
  // reason, via }] }. flashed=true means main degraded to a taskbar flash; candidates only on
  // AMBIGUOUS. via: HWND_FASTPATH|PID|PID_TITLE|PROCESS_UNIQUE|PROCESS_TITLE|PAGE_SHOWING|
  // TAB_SELECTED|URL_OPENED — a page entry either puts its tab in front or opens the URL again.
  winBindActivate: (taskId, entryId) => invoke('win-bind:activate', taskId, entryId),
  // one entry (entryId given) or the task's whole workspace; idempotent: a missing taskId
  // resolves { ok:true, removed:false }, never rejects.
  winBindUnbind: (taskId, entryId) => invoke('win-bind:unbind', taskId, entryId),
  // hydration pull; the renderer filters orphan bindings by its known taskIds.
  winBindList: () => invoke('win-bind:list'),
  // hover preview of one bound window: { ok:true, image: dataURL } | { ok:false, reason }
  // (NO_BINDING | NO_IMAGE — the window is gone, minimized or on another desktop).
  winBindPreview: (taskId, entryId) => invoke('win-bind:preview', taskId, entryId),
  // Multi-window badge sync: main broadcasts { reason:'bind'|'update'|'unbind', taskId, entryId? }
  // to all windows ('update' = a browser page URL was read after the entry was written).
  onWinBindChanged: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('win-bind-changed', h)
    return () => ipcRenderer.removeListener('win-bind-changed', h)
  },

  // ---- Attachments ----
  uploadAttachment: payload => invoke('upload-attachment', payload), // {taskId,name,dataBase64}
  openFile: url => invoke('open-file', url),
  deleteFile: url => invoke('delete-file', url),
  deleteTodoFilesRelevant: id => invoke('delete-todo-files', id), // clean up attachments when a task is permanently deleted
  deleteTodoFilesMany: ids => invoke('delete-todo-files-many', ids), // batch twin — one IPC for a multi-id purge

  // ---- Running-tomato cross-device announcements (feature: live remote focus chip) ----
  // Report a local focus transition (start/attach change/give up/complete) to the main
  // process, which writes the synced meta announce row; and read the current snapshot.
  tomatoRunAnnounce: payload => invoke('tomato-run-announce', payload),
  tomatoRunAnnounces: () => invoke('tomato-run-announces'),

  // ---- Export ----
  exportXlsx: payload => invoke('export-todos-to-xlsx', payload),

  // ---- Reminders/notifications ----
  notification: opt => invoke('notification', opt),

  // ---- Widgets ----

  // ---- Pomodoro float window ----
  showTomatoFloat: () => invoke('show-tomato-float'),
  hideTomatoFloat: () => invoke('hide-tomato-float'),
  tomatoFloatShown: () => invoke('tomato-float-shown'),
  // Erase DWM ghost residue after content transitions (called on expand/collapse of the abandon popover)
  flushTomatoFloat: () => invoke('flush-tomato-float'),
  setTomatoFloatBounds: () => invoke('set-tomato-float-bounds'),
  // W16 (2026-10-28) diagnostics: layered float self-check (route/DOM/paint) — main window only.
  tomatoFloatDiagnose: () => invoke('tomato-float-diagnose'),
  startTomatoFloatDrag: () => invoke('start-tomato-float-drag'),
  stopTomatoFloatDrag: () => invoke('stop-tomato-float-drag'),
  ensureWindowWidth: w => invoke('ensure-window-width', w),
  restoreWindowWidth: w => invoke('restore-window-width', w),
  // Expanded-layer state report (⋮ menu/♪ noise/abandon confirm): the main process expands the hit area from the card strip to the whole window accordingly
  tomatoFloatPanel: open => invoke('set-tomato-float-panel', open),
  // Double-click the float card to summon the main window (the main process validates that the sender is the float window itself)
  showMainFromFloat: () => invoke('show-main-from-float'),
  // Taskbar trio state push (progress bar/title countdown/thumbnail toolbar) + taskbar button callback
  pushTomatoTaskbar: payload => invoke('update-tomato-taskbar', payload),
  // TQ-1 (2026-10-03): durable running-session transition report (start|clear). Main owns the
  // 'tomatoRunningSession' meta row consumed by the quit guards + startup reconciliation.
  tomatoRunningSession: payload => invoke('tomato-running-session', payload),
  // TQ-3 (2026-10-03): main-process compare-and-set phase claims (cross-window completion dedupe).
  tomatoClaimPhase: phase => invoke('tomato-claim-phase', phase),
  tomatoReleasePhase: (phase, token) => invoke('tomato-release-phase', { phase, token }),
  // W52 F2b: success path permanently marks the phase done (no 30s-lease re-claim window).
  tomatoMarkPhaseDone: phase => invoke('tomato-mark-phase-done', phase),
  onTomatoTaskbarCmd: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('tomato-taskbar-cmd', h)
    return () => ipcRenderer.removeListener('tomato-taskbar-cmd', h)
  },

  // ---- Project baseline data migration ----

  // ---- Misc ----
  openExternal: url => invoke('open-external-url', url),
  pickAudioFile: () => invoke('select-user-white-noise-audio-file'),
  // Main process broadcasts this after a custom white-noise file is (re)saved, so the renderer
  // can drop its decoded-audio cache (otherwise the old file keeps playing until restart)
  onWhiteNoiseUpdated: cb => {
    const h = () => cb()
    ipcRenderer.on('white-noise-updated', h)
    return () => ipcRenderer.removeListener('white-noise-updated', h)
  },
  onShortcutConflict: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('shortcut-conflict', h)
    return () => ipcRenderer.removeListener('shortcut-conflict', h)
  },
  // D6 (P2 2026-10-22): reminder-notification click locate — the main process pushes {taskId}
  // after the lock-aware focus; the renderer routes to the task's view and opens the edit panel
  // (same wrapper/disposer contract as onShortcutConflict above)
  onReminderOpenTask: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('reminder-open-task', h)
    return () => ipcRenderer.removeListener('reminder-open-task', h)
  },
  onShortcutAction: fn => {
    const h = (_e, action) => fn(action)
    ipcRenderer.on('shortcut-action', h)
    return () => ipcRenderer.removeListener('shortcut-action', h)
  },
  // F-D3 (maint/dw 2026-09-23): while the settings tab records a new combo, tell the main
  // process to suppress shortcut-action dispatch (before-input-event fires first; a recorded
  // bound combo used to execute its real action, e.g. ctrl+d deleting the selected task)
  setShortcutCapturing: flag => ipcRenderer.send('shortcut-capturing', !!flag),
  // Reminder sound: the main process sends the audio file path, the renderer plays it with Audio (see notify-sound.js)
  onPlaySound: fn => {
    const h = (_e, file) => fn(file)
    ipcRenderer.on('play-sound', h)
    return () => ipcRenderer.removeListener('play-sound', h)
  },
  onSecurityLock: fn => {
    const h = () => fn()
    ipcRenderer.on('security-lock-on', h)
    return () => ipcRenderer.removeListener('security-lock-on', h)
  },
  onSecurityUnlock: fn => {
    const h = () => fn()
    ipcRenderer.on('security-lock-off', h)
    return () => ipcRenderer.removeListener('security-lock-off', h)
  },
  onTodosChanged: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('todos-changed', h)
    return () => ipcRenderer.removeListener('todos-changed', h)
  },
  // 番茄账本行存储:任一窗/CLI 落账后主进程广播,各窗重载记录(账本唯一源=DB)
  onTomatoRecordsChanged: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('tomato-records-changed', h)
    return () => ipcRenderer.removeListener('tomato-records-changed', h)
  },
  // CLI settings set hot-sync: the main process watcher pushes this event after diffing changed keys, and the renderer dispatches settings/update.
  // [J-audit P2 fix] the 2nd arg is the origin blob's _savedAt — the renderer suppresses its own mirror's echoes (stale-generation bounce).
  onExternalSettingsChanged: fn => {
    const h = (_e, patch, originSavedAt) => fn(patch, originSavedAt)
    ipcRenderer.on('external-settings-changed', h)
    return () => ipcRenderer.removeListener('external-settings-changed', h)
  },
  // LAN sync hot-apply: applied db.habitsState fields pushed by the bootstrap fold (mirrors external-settings-changed)
  onExternalHabitsChanged: fn => {
    const h = (_e, patch) => fn(patch)
    ipcRenderer.on('external-habits-changed', h)
    return () => ipcRenderer.removeListener('external-habits-changed', h)
  },
  // Pre-quit flush signal: broadcast by the main process on before-quit; the renderer's debounced mirror flushes to disk immediately
  onAppQuittingFlush: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('app-quitting-flush', h)
    return () => ipcRenderer.removeListener('app-quitting-flush', h)
  },
  // Flush-ack handshake: the renderer calls this after dispatching its flush writes so the main process
  // can wait for them (bounded) instead of a blind fixed delay before closing the DB
  notifyQuitFlushDone: payload => ipcRenderer.send('app-quitting-flush-ack', payload),
  // CLI tomato command channel: forwarded by the main process after detecting meta cliTomatoCmd changes (pickdone tomato start/stop/attach)
  onCliTomatoCmd: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('cli-tomato-cmd', h)
    return () => ipcRenderer.removeListener('cli-tomato-cmd', h)
  },

  // ---- Device Center / LAN sync ----
  // Single event channel from the LAN sync node; payload is self-describing: {type, at, ...}
  // with type ∈ peer-online | peer-offline | pair-request | pair-accepted | pair-rejected |
  // round-done | round-error | pair-throttled
  onSyncEvent: fn => {
    const h = (_e, p) => fn(p)
    ipcRenderer.on('syncEvent', h)
    return () => ipcRenderer.removeListener('syncEvent', h)
  },
  // Two-way confirmed pairing: answer a pending inbound request ({accept: boolean}) or
  // dial a peer and ask ({host, port?}). Both dispatch through the db-op whitelist.
  syncPairRespond: payload => invoke('todo-db:call', 'syncPairRespond', payload || {}),
  syncPairRequest: payload => invoke('todo-db:call', 'syncPairRequest', payload || {}),
  // X4 (2026-09-20): meta conflict backup recovery. List returns [{key, originalKey, lostAt,
  // preview(<=200 chars)}]; restore re-applies a backup's value to its original key ({key} param).
  syncConflictBackupsList: () => invoke('todo-db:call', 'syncConflictBackupsList', {}),
  syncConflictBackupRestore: payload => invoke('todo-db:call', 'syncConflictBackupRestore', payload || {})
})

// ---- Cross-platform sync bridge (Lane A, 2026-11-07) ----
// Settings-surface only: every channel is main-window-gated in the main process and
// responses are sanitized (no pairing secrets, no tokens, no user rows).
contextBridge.exposeInMainWorld('crossPlatformAPI', {
  status: () => invoke('crossplatform:status'),
  setEnabled: (enabled, opts) => invoke('crossplatform:set-enabled', { enabled: !!enabled, ...(opts && typeof opts.lan === 'boolean' ? { lan: opts.lan } : {}) }),
  setLan: enabled => invoke('crossplatform:set-lan', { enabled }),
  issuePairing: (label, scope) => invoke('crossplatform:pair-issue', { label, scope }),
  setScope: (deviceId, scope) => invoke('crossplatform:set-scope', { deviceId, scope }),
  setLabel: (deviceId, label) => invoke('crossplatform:set-label', { deviceId, label }),
  revoke: deviceId => invoke('crossplatform:revoke', { deviceId }),
  port: () => invoke('crossplatform:port')
})

// ---- One-click extension connect (2026-12-04, loopback handshake) ----
// Settings-surface only, main-window-gated like crossplatform:* (channels live in
// src/main/handlers/extension-connect.js). Responses carry NO secrets: connect returns the
// nonce-gated loopback /connect URL for the default browser; status reports the door's
// enabled flag + endpoint and the last handshake timestamp — never the access key.
contextBridge.exposeInMainWorld('extensionConnectAPI', {
  connect: () => invoke('extensionConnect:connect'),
  status: () => invoke('extensionConnect:status')
})

// ---- Self-hosted relay sync (Sync v2, 2026-12-03) ----
// Settings-surface only, main-window-gated like crossplatform:* (channels live in
// src/main/sync/relay-ipc.js); responses are sanitized — status reports has* booleans,
// never the secrets themselves. configure({endpoint, account, token}) persists config
// (token encrypted at rest via the OS keyring when available); setEnabled(true) turns the
// transport on LIVE from the saved config — no restart needed.
contextBridge.exposeInMainWorld('syncRelayAPI', {
  status: () => invoke('syncRelay:status'),
  configure: payload => invoke('syncRelay:configure', payload),
  setEnabled: enabled => invoke('syncRelay:set-enabled', { enabled: !!enabled }),
  syncNow: () => invoke('syncRelay:sync-now'),
  forget: () => invoke('syncRelay:forget')
})
