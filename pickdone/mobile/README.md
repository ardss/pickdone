# PickDone Mobile

Vue 3 + Vite + Capacitor 8. Android uses a separate native SQLite database named `pickdone_mobile`; the browser preview uses a separate IndexedDB database named `pickdone-mobile-v1`. Neither store reads desktop user data.

## Sync (desktop bridge)

Mobile syncs with the PickDone desktop app over the desktop's local HTTP bridge (Lane A contract):

- `POST /crossplatform/pair` — exchange a pairing challenge for a scoped session token
- `POST /crossplatform/refresh` — silent token refresh
- `POST /crossplatform/pull` / `POST /crossplatform/push` — convergence cycles (READ scope pulls; push requires WRITE scope)

Pairing: click "Add device" on the desktop, then either scan the compact `pickdone://pair?...` QR code with the phone camera (the `pickdone://pair` deep link opens the app, fills the pairing payload and pairs immediately) or paste the pairing info (`pickdone://pair?...`, JSON, or the bare 6-digit code) into the Sync tab. The desktop can flip a device between READ and WRITE; the client picks up the new scope on the next request. Offline edits land in a durable local outbox and are flushed only after a real pull+push cycle converges. Capacitor builds use native HTTP (`native-transport.js`) instead of WebView fetch, restrict cleartext http to loopback/private LAN hosts, and never follow redirects, so the scoped token cannot leak to another host.

## Run and verify

- `npm ci`
- `npm test` — project, task, completion and episode persistence after reopening the repository.
- `npm run build`
- `npx vite preview --host 127.0.0.1`
- `npm run test:ui` — real Chromium journey against the preview URL. Set `MOBILE_URL` if the preview port differs from 4173 and `CHROME_PATH` if Chrome or Edge is not in a standard Windows installation directory.
- `npm run android:sync` — build + copy web assets into the Android project.
- `cd android && gradlew.bat assembleDebug` — requires Android SDK platform 36, build tools, Gradle Wrapper download or cache, and JDK 21.
- `npm run android:apk` — the above two steps combined.

Android app data is local to the app; Android cloud backup is disabled. Device restart persistence and the QR pairing deep link need verification on a connected Android device before runtime acceptance.
