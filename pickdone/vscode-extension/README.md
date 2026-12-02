# PickDone VS Code Extension

Connects Visual Studio Code to the local PickDone desktop app over its loopback capture door (`http://127.0.0.1:7789` with automatic fallback probing across `7789–7798` verified by the `X-PickDone-Door: 1` header). Nothing ever leaves loopback.

## Setup

1. Open the **PickDone desktop app** and unlock it if locked.
2. Go to **Settings -> Capture**, enable the local Capture Door, and copy the access key.
3. In VS Code, open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **PickDone: Set Access Key**.
4. Paste the key. It is stored exclusively in VS Code `SecretStorage` (never written to `settings.json`).

### Settings

- `pickdone.endpoint` (default: `http://127.0.0.1:7789`): Loopback HTTP URL of the local PickDone desktop capture door. Non-loopback URLs are refused fail-closed. If port `7789` is occupied by another program, the extension probes `7789–7798` via unauthenticated `OPTIONS /capture` checking `X-PickDone-Door: 1` before sending your key.
- `pickdone.webBase` (default: `""`): Optional web/PWA base URL used by **PickDone: Open Task in PickDone (deep link)** to open `#/todo-list/task/<id>` in your browser (when empty, the hash link is copied to the clipboard).

## Commands (9)

1. **PickDone: Set Access Key** (`pickdone.setKey`) — Prompts for the capture door access key and saves it in VS Code `SecretStorage`.
2. **PickDone: Revoke Access Key** (`pickdone.revokeKey`) — Deletes the stored access key from this machine; all commands refuse until paired again.
3. **PickDone: Quick Capture Task** (`pickdone.quickCapture`, shortcut `Ctrl+Alt+Shift+P` / `Cmd+Alt+Shift+P`) — Prompts for an editable task title (pre-filled from selected editor text or the active file basename), sends `POST /capture` with `X-PickDone-Key`, and reports the created `taskId` (or duplicate status).
4. **PickDone: List Tasks** (`pickdone.listTasks`) — Quick-picks open tasks from PickDone and opens the chosen task's WorkEpisode handoff.
5. **PickDone: List Projects** (`pickdone.listProjects`) — Quick-picks both Project V2 entries (`[Project]` badge) and legacy categories (`[List]` badge), then lists matching open tasks.
6. **PickDone: Link Current File/Commit to Task** (`pickdone.linkSource`) — Links the active workspace file (repo-relative path + `git rev-parse HEAD` SHA) to an existing task as a `vscode` SourceRef. **File contents are never sent.**
7. **PickDone: Show Task Handoff** (`pickdone.showHandoff`) — Opens a task's WorkEpisode handoff markdown preview.
8. **PickDone: Capture Current File/Selection/Diagnostics into Task** (`pickdone.captureContext`) — Captures a reference-only SourceRef containing repo-relative path, selection line range, diagnostic counts/sources/line numbers (never diagnostic message text), and git branch/SHA.
9. **PickDone: Open Task in PickDone (deep link)** (`pickdone.openTask`) — Opens `#/todo-list/task/<id>` using `pickdone.webBase` or copies the deep link to the clipboard.

## Error Handling & Security

- **Missing key (fail closed)**: Every command refuses locally without network calls and offers a **Set Key** button.
- **401 Unauthorized**: Reports invalid/rotated key and offers a one-click **Set Key** button.
- **423 Locked**: Tells you to unlock the PickDone desktop app and retry.
- **503 Service Unavailable**: Tells you to enable the Capture Door in **PickDone Settings -> Capture**.
- **Port Occupied / Moved**: Never sends `X-PickDone-Key` to an unverified process on port `7789`; probes `7789–7798` for `X-PickDone-Door: 1`, connects automatically if PickDone moved, and offers to update `pickdone.endpoint`.

## Testing & Packaging

```bash
npm test
npm run pack
```

- `npm test` runs the Node unit test suite (`tests/lib.test.mjs`).
- `npm run pack` runs `scripts/pack-check.mjs`, validating `package.json`, command parity between `package.json` and `extension.js`, README command coverage, and JS syntax, then invokes `vsce package --no-dependencies` if `vsce` is installed (producing `pickdone-vscode-0.3.0.vsix`, installable via `code --install-extension pickdone-vscode-0.3.0.vsix`).
