/**
 * Machine-local settings-row keys — SINGLE SOURCE shared by both sync ends:
 *   - src/main/sync-apply.js (egress hydration filter + ingress apply gate)
 *   - src/main/command-manifest.js (the localKeys classifier the ls-mirror hook reads)
 * (the manifest copy used to be a hand-maintained mirror; cli/check-command-bus.cjs asserts
 * the two ends agree — importing one module makes that hold by construction).
 *
 * ESM (.mjs) consumed from CJS via require(esm) — same precedent as shared/limits.mjs
 * (Node >= 22.12; Electron 39 embeds node 22.x).
 *
 * Domain-1 fix 2026-09-23 (F-A1): the predicate used to catch only sync.* / ^securityLock /
 * _-stamped keys. These MACHINE-level config keys slipped through (e.g.
 * /^securityLock/.test('enableSecurityLock') === false), so a peer holding the pairing
 * secret could push {enableSecurityLock:false} (or a shortcutKeySettings patch) through
 * ingress → foldSettingsIntoBlob → external-settings-changed → writeConfig, silently
 * disabling the security lock or re-registering hotkeys on THIS device — defeating the D7
 * main-ipc-1 decision that a trapped float must not turn the lock off. All four are
 * per-machine preferences (autostart, hotkeys, lock, start behavior), never user data:
 * they must neither egress nor be overwritten by a peer. SECURITY PREDICATE: only ever
 * tightened, never loosened.
 */
export const MACHINE_LOCAL_SETTING_KEYS = [
  'enableSecurityLock',
  'shortcutKeySettings',
  'runWhenComputerStart',
  'hideMainWindowOnStartup',
  'colorMode', // each device owns its display appearance
  // W95 FB (2026-12-05 P2): the W16 float-IPC expansion (FLOAT_FORBIDDEN_SETTINGS_KEYS in
  // src/main/handlers/shared.js) classified 8 MORE keys as machine-config, but that expansion
  // was never carried into THIS sync predicate — sync-apply.js gates settings ingress only on
  // isMachineLocalSettingKey, so a peer could push these rows into device config via ingress.
  // Worst case: aiAllowWrite (the AI write-authorization gate) flipped remotely. Follows the
  // W16 list verbatim; the security predicate is TIGHTENED (only ever tightened, never loosened).
  'winBounds', // main-window geometry on next launch (windows.js)
  'winIsMaximized',
  'closeActionMinimize', // X quits vs hides (close-behavior.js)
  'closeTrayNotified', // tray-notice suppression (close-behavior.js)
  'appLocale', // app-wide language on next boot (i18n.js boot cache)
  'enableHardwareAcceleration', // HW accel on next launch (index.js)
  'autoDownloadUpdates', // updater auto-download consent (updater.js)
  'aiAllowWrite', // AI write-authorization gate — never peer-writable
]

export function isMachineLocalSettingKey (id) {
  const k = String(id)
  // 'sync.' namespace = identity/pairing state (strictly local); 'securityLock*' = password
  // ciphertext (round-3 review: never egresses); leading underscore = CLI bookkeeping stamps;
  // the list above = machine-level config keys (see the F-A1 note).
  return k.startsWith('sync.') || /^securityLock/.test(k) || k.startsWith('_') ||
    MACHINE_LOCAL_SETTING_KEYS.includes(k)
}

// P1-5 (2026-09-19): prefix for dated meta conflict-backup keys (see the meta branch in
// src/main/sync-apply.js applyRowInner). Exported so sync-apply-hydrate.js's re-export keeps
// its existing require surface and the backup writer/list ops derive from one literal.
export const META_CONFLICT_BACKUP_PREFIX = 'metaConflictBackup.'

/**
 * Machine-local META keys — SINGLE SOURCE shared by both sync ends (domain-3 fix 2026-09-28;
 * the same single-sourcing the settings predicate got in F-A1):
 *   - src/main/sync-apply-hydrate.js (egress hydration filter + ingress apply gate)
 *   - src/main/command-manifest.js (the meta.put/meta.delete localKeys classifier)
 * The manifest used to carry a hand-copied 9-family mirror that had already drifted once
 * (META_CONFLICT_BACKUP_PREFIX was inlined as a literal); cli/check-command-bus.cjs asserts
 * the two ends classify an enumerated key corpus identically — importing one module makes
 * that hold by construction.
 *
 * SECURITY-PARITY PREDICATE: only ever tightened, never loosened. Every key excluded here is
 * deliberate machine-local state; any NEW user-data meta key must NOT match this filter or it
 * silently stops syncing.
 */
export function isMachineLocalMetaKey (id) {
  const k = String(id)
  // 'crossplatform.*' = mobile/web bridge trust root (pairing secret, session nonce, token
  // revocations, paired-device registry, enabled flags) — Lane A 2026-11-07. Syncing them
  // would replicate THIS machine's pairing credentials onto peers and let a peer's rows
  // overwrite the local trust root (every local token would be forged/rejected).
  return k.startsWith('crossplatform.') || k.startsWith('sync.') || k.startsWith('_') || /^securityLock/.test(k) ||
    // 'cliTomato*' = CLI tomato runtime TRANSIENT state (per-device command/status slots);
    // 'cliSync*' = CLI sync command channel slots (cmd/receipt/seq per-machine transport state,
    // never data — syncing them would replay stale commands on the peer).
    k.startsWith('cliTomato') || k.startsWith('cliSync') ||
    k === 'todosVersion' || // per-device dirty-row cursor
    // [W7-R 2026-10-23 P3] one-time LS→DB category migration flag: it is per-device bookkeeping
    // (marks "THIS device's empty category table was seeded from its LS cache"). A peer's flag
    // row must not sync over — a device that has NOT migrated yet would read the peer's '1' and
    // skip its own migration, silently dropping its entire cached category list forever.
    k === 'categoryLsMigrated' ||
    k.startsWith('firedReminders:') || k === 'reminderLastSeenAt' || // scheduler dedup watermarks
    k.startsWith('settingsRows.src.') || // v6 migration snapshot markers
    k === 'db.tomatoState' || k === 'habitsState' || // retired ledger+habits blobs (migration bookkeeping)
    k.startsWith('snowDedup:') || // M4: per-device bumpSnow dedup watermarks, not data
    // P1-5: meta LWW conflict backups are per-device recovery copies of a LOSING local edit —
    // syncing them would make the peer apply the loser as a live value and mint its own backup
    // of the backup, forever.
    k.startsWith(META_CONFLICT_BACKUP_PREFIX) ||
    // Round-3 P1: migration/bookkeeping keys — a peer's 'schemaVersion' row could REGRESS (or
    // over-advance) the local schema migrator, and legacy 'dayPlanState'/'dayPlanState.*'
    // whole-package chip JSON would re-poison a device already migrated to plan_chips.
    k === 'schemaVersion' || k === 'dayPlanState' || k.startsWith('dayPlanState.')
    // [W16 2026-10-28 P1 → W55 F2 2026-11-14] durable running-tomato session row now lives in the
    // machine-local sync. namespace ('sync.tomatoRunningSession' — covered by the sync.* prefix
    // rule above). W55 F2 documents the P1: the bare legacy key was never genuinely machine-local
    // under the classifier's contract, and keeping it listed blocked the W55 one-shot migration
    // (the legacy row could never be overwritten/retired via synced meta). The bare key is no
    // longer machine-local; tomato-session.js migrates it on first boot and falls back to it only
    // as a read-only legacy source.

    // [W13 2026-10-26 P2 → W52 F2a precedent] tomato-float dismissal state now lives in the
    // machine-local sync. namespace too (sync.tomatoFloatClosedByUser, sync. prefix rule above);
    // the bare legacy key classifies false by the same tighten-only removal W55 F2 applied to
    // the legacy running-session key.
}

// D2 fix (2026-10-21): the settings/habits blob meta keys moved here from sync-apply-hydrate.js
// so db-oplog.js's ring-ingress filter can classify them WITHOUT lazily requiring sync-apply.js
// (which pulls electron-log and dies in the plain-CLI process — the machine-local oplog filter
// then silently disabled itself on every CLI write). Same single-source doctrine as the two
// predicates above; sync-apply-hydrate.js re-exports it.
export function isSyncBlobMetaKey (id) {
  const k = String(id)
  return k === 'db.settingsState' || k === 'db.habitsState'
}

// PD20 (2026-11-05): source_refs that point at THIS machine's filesystem must never egress to
// peers — `file` provider externalIds are local absolute paths (EditPanelWork's Link form and
// handoff exports), and an absolute path is machine-local state by the sync security boundary
// (same class as 'sync.*' identity and securityLock* ciphertext). Remote peers see the task's
// episodes and the LINK row but not the file-backed ref; the episode view model JOIN simply
// hides the missing ref (no dangling UI). http(s)/capture/deeplink refs are portable and sync.
export function isMachineLocalSourceRef (providerId, externalId) {
  return String(providerId || '') === 'file'
}
