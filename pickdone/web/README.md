# PickDone Web

Independent Vue 3 / Vite PWA. Tasks, projects and work episodes live in this browser's IndexedDB; nothing reads the desktop database directly and there is no Electron `window.todoAPI`.

## Sync (desktop bridge)

Web syncs with the PickDone desktop app over the desktop's local HTTP bridge (Lane A contract, `shared/cross-platform/client-sdk.mjs`):

- `POST /crossplatform/pair` — exchange a pairing challenge for a scoped session token
- `POST /crossplatform/refresh` — silent token refresh
- `POST /crossplatform/pull` / `POST /crossplatform/push` — convergence cycles (pull with READ scope, push requires WRITE scope)

Pairing: click "Add device" on the desktop, then scan the compact `pickdone://pair?...` QR code or paste it (JSON bundle or bare 6-digit code) into the web pairing input. Scopes are READ (pull only) or WRITE (pull + push); the desktop can switch a device between them, and the client learns the new scope on the next request. Offline edits go to a durable outbox (IndexedDB `outbox` store, written in the same transaction as the row) and are coalesced and flushed only after a real push+pull cycle converges — "queued" never pretends to be "synced". A desktop device can be revoked at any time from Sync & Devices.

## Run

Requires Node 22.12+. From `pickdone/web`:

```sh
npm ci
npm test
npm run build
npm run preview
```

Open the printed URL on the same computer. The production build registers a service worker on localhost or HTTPS (a LAN HTTP address is not a PWA secure context; use HTTPS for LAN devices). Development mode does not register the service worker.

## Data and recovery

Task titles map to `content`; deletes keep `deleted`/`deletedAt`/`updatedAt` tombstones; unknown optional fields survive edits and sync round trips. Use **Backup → Export JSON backup** regularly and store the file outside the browser; clearing site data or switching profiles loses the local copy (and pairing credentials), and **Restore from JSON** replaces this browser's tasks, projects and work logs after confirmation. Backups are plain text and may contain sensitive content — keep them private.

## Acceptance

`npm test` covers the DTO mapping, outbox semantics and backup shape. For browser acceptance use the built preview: create/edit/complete/delete a task, project and episode; pair with a running desktop app and pull; edit offline and confirm the outbox badge, then flush and confirm convergence on both sides.
