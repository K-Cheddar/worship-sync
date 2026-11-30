# WorshipSync Capacitor development

The Capacitor target builds the existing React application into `client/dist-capacitor`. Its application ID is `net.worshipsync.app`; the storage proof of concept keeps its separate identifier and project.

## Android local development

From `client`, install the workspace dependencies and start the local API plus Vite/backend services used by your normal development setup. The existing `client/.env` remains the source for Firebase and CouchDB client configuration. `capacitor-development` defaults the app API to `https://local.worshipsync.net:5000/`; set `VITE_CAPACITOR_API_URL` only when deliberately selecting a different API endpoint.

1. Install the existing public mkcert root CA in the Android emulator's user credential store. The debug network policy trusts user-installed CAs. Do not copy `local.worshipsync.net-key.pem` or the mkcert root private key into Android Studio or the app.
2. In one terminal, run `npm run cap:network:android`. It finds ADB from `ADB_PATH`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, or the standard Windows SDK path. If more than one device is connected, pass `-- --serial emulator-5554` to the npm command. You can pass an explicit ADB binary with `-- --adb C:\path\to\adb.exe`.
3. In a second terminal, run `npm run cap:run:android`. This builds the actual React app in development mode, synchronizes the Android project, and launches it.
4. Stop the proxy with Ctrl+C; it restores the emulator's prior global proxy and removes the ADB reverse mapping. If its terminal was closed without cleanup, run `npm run cap:network:android:cleanup` after reconnecting the same emulator. The cleanup command accepts the same `-- --serial` and `-- --adb` arguments.

The helper validates `https://local.worshipsync.net:5000/api/version` with TLS verification enabled, routes that development hostname through `adb reverse tcp:8888 tcp:8888`, and checks Android's proxy readback. CONNECT requests to known external service domains (Firebase, Google APIs, CouchDB from `client/.env`, media providers, and other app integrations) are allowed on HTTPS port 443 only. External names must resolve exclusively to public IP addresses; the proxy pins each connection to a validated address to prevent DNS rebinding. Other hosts and ports are rejected. Add a custom public service host with `WORSHIPSYNC_ANDROID_PROXY_ALLOWED_HOSTS=host.example` as a comma-separated exact-host allowlist. Private, loopback, link-local, and reserved addresses remain blocked. The device's HTTPS connection still validates the destination certificate; the proxy does not intercept TLS. The helper uses the existing `%LOCALAPPDATA%/mkcert/rootCA.pem` as a trust root for its host-side health check when present. It includes no certificate or private key in the app.

For local API development without external delivery or background dispatch, run `npm run dev:safe` from the repository root. It sets `WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY=true`, `WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS=true`, and disables bulk schedule SMS dispatch while starting the normal server and client. It explicitly selects legacy CouchDB auth for local compatibility unless `COUCHDB_AUTH_MODE` is already set; legacy mode is not tenant isolation and must not be treated as production remediation. Normal server startup requires an explicit `COUCHDB_AUTH_MODE=legacy` or `COUCHDB_AUTH_MODE=scoped` selection.

The Android network security override lives only under `app/src/debug`; release builds use normal platform certificate validation. Production Capacitor builds use `https://www.worshipsync.net/` by default and do not need the local proxy.

## Build and open projects

Android builds require a supported JDK. The generated Gradle 8.14.3 wrapper was verified with Java 21; select a Java 21 installation for Android Studio or set `JAVA_HOME` before running Gradle. Java 25 in the current Windows setup is not supported by this wrapper.

| Task | Command |
| --- | --- |
| Production Capacitor web assets | `npm run build:capacitor` |
| Local development Capacitor assets | `npm run build:capacitor:dev` |
| Build and sync Android | `npm run cap:sync:android` |
| Open Android Studio | `npm run cap:open:android` |
| Build Android | `npm run cap:build:android` |
| Run Android development app | `npm run cap:run:android` |
| Build and sync iOS | `npm run cap:sync:ios` |
| Open Xcode | `npm run cap:open:ios` |

Normal web, PWA, and Electron targets keep their existing build output and API URL behavior. Capacitor assets use a separate output directory, and the SQLite-compatible build defines `global` as `globalThis`.

## Authentication and replication status

Capacitor uses the existing Firebase email/password and WorshipSync human session flows. The WorshipSync bearer token and Firebase Auth persistence use the native secure-storage plugin, backed by Android Keystore and iOS Keychain; browser cookie authentication and packaged Electron behavior remain on their existing paths. Google and Microsoft login still need a system-browser plus app-link return flow before they should be considered supported on native.

The app's production code still creates its remote PouchDB connections and uses the existing replication protocol. The legacy `/db` bridge is authenticated and checks the requested content database against the caller's app session, but direct PouchDB clients connect to CouchDB and bypass this bridge. The production `AuthSession` cookie issued by `/api/getDbSession` has been confirmed reusable against any church database. This is a P0 cross-tenant vulnerability. The endpoint signs into CouchDB with the server's `COUCHDB_USER` and `COUCHDB_PASSWORD`; this repository does not configure per-church `_security` membership or document validators. An authenticated WorshipSync session before issuing the cookie does not constrain the issued CouchDB identity. See [CouchDB tenant isolation and credential cutover](security/couchdb-tenant-isolation.md) for the containment plan, JWT design, exact rollout sequence, and authorization acceptance tests. Do not treat native sync as tenant-safe until CouchDB itself rejects cross-tenant requests and the old broad cookie and identity fail the post-cutover tests.

Do not use the native demo app to replicate a real tenant until CouchDB access is scoped and verified. The next server change needs to issue a short-lived CouchDB identity restricted to the authenticated church database (including both read and write rights required by bidirectional sync), or use an equivalent audited transport. Verify `_changes`, `_bulk_docs`, `_bulk_get`, `_revs_diff`, attachments, long polling, cancellation, checkpoints, and recovery with the actual PouchDB fetch path before enabling demo writes. This Windows environment cannot verify the iOS WebView cookie path; iOS currently needs the same scoped identity or transport before replication can be called supported.

## Developer diagnostics

In a Capacitor development build, open `/dev/native-storage` to inspect the runtime, local database metadata, SQLite adapter verification, storage size, document count, and content replication status. This route is absent from production builds and does not read document bodies or credentials.

## Verification limits

Automated tests and builds can verify client configuration and code paths. They do not establish successful Firebase login, native secure storage, demo tenant isolation, real CouchDB replication, offline restart behavior, or performance on a device. Record Android emulator, physical Android, and macOS/iOS results separately; do not infer iOS support from the shared TypeScript build.
