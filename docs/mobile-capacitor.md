# WorshipSync Capacitor development

The Capacitor target builds the existing React application into separate production and development stages: `client/dist-capacitor` and `client/dist-capacitor-development`. Its application ID is `net.worshipsync.app`; the storage proof of concept keeps its separate identifier and project.

## Android local development

The existing `client/.env` remains the source for Firebase and CouchDB client configuration. Android development builds resolve their API independently: they use `https://local.worshipsync.net:5000/` by default, even when the shared `.env` contains production settings. To select an isolated remote test API, set `WORSHIPSYNC_ANDROID_DEV_API_URL` in the process environment or in the ignored `client/.env.capacitor-development.local` file. An explicit `VITE_CAPACITOR_API_URL` process override is also supported, but the build stops if it points to `worshipsync.net` or `www.worshipsync.net`. Each Capacitor bundle includes an Android build manifest with its environment and resolved API endpoint. The development sync and install commands verify both the staged JavaScript and the synchronized `android/app/src/main/assets/public` files against that manifest, so stale production assets cannot be installed as a development build.

1. Install the existing public mkcert root CA in the Android emulator's user credential store. The debug network policy trusts user-installed CAs. Do not copy `local.worshipsync.net-key.pem` or the mkcert root private key into Android Studio or the app.
2. From the repository root, run `npm run dev` (or `npm run dev:safe`). This starts the server and client and automatically watches for authorized Android emulators. The proxy starts after the local API health check succeeds, so you can launch an emulator before or after the development command. No emulator is required for normal web/server development.
3. From `client`, run `npm run cap:run:android` when you choose to build, synchronize, and launch the Android app. It builds and verifies the development stage, syncs that stage to Android, checks it again immediately before install, and refuses a production API target. The root development command does not launch Android Studio, build the Capacitor app, or start an emulator.
4. Stop the root development command to restore each connected emulator's previous global proxy and remove its ADB reverse mapping. If ADB is unavailable, set `ADB_PATH`, `ANDROID_HOME`, or `ANDROID_SDK_ROOT`; the watcher will retry while web/server development continues. Set `WORSHIPSYNC_ANDROID_NETWORKING=false` in the environment or root `.env` to disable automatic Android networking. The default is enabled.

`npm run cap:run:android` always selects the development asset stage. It does not take the API from the shared production `.env`; a development endpoint must be local or an explicitly configured non-production HTTPS host. For an unfinished song form, the client also keeps a local recovery draft scoped to its account, church, database, and create context. This recovers form fields; it does not establish offline database writes or replication.

For troubleshooting, the standalone commands remain available from `client`: `npm run cap:network:android` starts the existing proxy for one selected device, and `npm run cap:network:android:cleanup` restores its saved settings after reconnecting that device. They accept `-- --serial emulator-5554` and `-- --adb C:\path\to\adb.exe` when needed. The automatic watcher and standalone helper share a process lock so they cannot launch duplicate proxy listeners.

The helper validates `https://local.worshipsync.net:5000/api/version` with TLS verification enabled, routes that development hostname through `adb reverse tcp:8888 tcp:8888`, and checks Android's proxy readback. CONNECT requests to known external service domains (Firebase, Google APIs, CouchDB from `client/.env`, media providers, and other app integrations) are allowed on HTTPS port 443 only. External names must resolve exclusively to public IP addresses; the proxy pins each connection to a validated address to prevent DNS rebinding. Other hosts and ports are rejected. Add a custom public service host with `WORSHIPSYNC_ANDROID_PROXY_ALLOWED_HOSTS=host.example` as a comma-separated exact-host allowlist. Private, loopback, link-local, and reserved addresses remain blocked. The device's HTTPS connection still validates the destination certificate; the proxy does not intercept TLS. The helper uses the existing `%LOCALAPPDATA%/mkcert/rootCA.pem` as a trust root for its host-side health check when present. It includes no certificate or private key in the app.

For local API development without external delivery or background dispatch, run `npm run dev:safe` from the repository root. It sets `WORSHIPSYNC_DISABLE_EXTERNAL_DELIVERY=true`, `WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS=true`, and disables bulk schedule SMS dispatch while starting the normal server and client; automatic Android networking follows the same default-on behavior and can be disabled with `WORSHIPSYNC_ANDROID_NETWORKING=false`. It explicitly selects legacy CouchDB auth for local compatibility unless `COUCHDB_AUTH_MODE` is already set; legacy mode is not tenant isolation and must not be treated as production remediation. Normal server startup requires an explicit `COUCHDB_AUTH_MODE=legacy` or `COUCHDB_AUTH_MODE=scoped` selection.

## Phase 5B runtime verification

The available Windows host has the `Medium_Phone_API_37.0` AVD and Android API 37 emulator (`emulator-5554`). Recheck the device before each run. If it is stopped, set the SDK path and launch the AVD:

```powershell
$env:ANDROID_SDK_ROOT = Join-Path $env:LOCALAPPDATA "Android\Sdk"
& "$env:ANDROID_SDK_ROOT\platform-tools\adb.exe" devices -l
& "$env:ANDROID_SDK_ROOT\emulator\emulator.exe" -avd Medium_Phone_API_37.0
```

Use a reachable local development backend or an explicitly approved non-production HTTPS API. Keep the API's normal TLS verification enabled, use test accounts and tenant data, and confirm `/api/version` reports the same `couchDbAuthMode` as the client `VITE_COUCHDB_AUTH_MODE`. The default local backend is `https://local.worshipsync.net:5000/`; `npm run dev:safe` from the repository root starts it with external delivery and background workers disabled. For a staging API, set `WORSHIPSYNC_ANDROID_DEV_API_URL` to its approved HTTPS base URL in the development terminal. Do not point a test run at production or change production configuration.

The first native build may need the Gradle 8.14.3 distribution and Android Gradle Plugin/Google Services artifacts. Keep these dependencies in the local Gradle cache or allow the build host to reach `services.gradle.org`, `dl.google.com`, and `repo.maven.apache.org` before starting the install.

Keep `npm run dev:safe` running in one terminal. In a second PowerShell terminal, install and launch the verified development build on the attached API 37 emulator:

```powershell
$env:ANDROID_SDK_ROOT = Join-Path $env:LOCALAPPDATA "Android\Sdk"
npm.cmd run cap:run:android --prefix client -- --serial emulator-5554
```

Before the interactive run, confirm the host can reach the selected `/api/version` endpoint and install the existing public mkcert root CA into the emulator if using the local HTTPS backend. Then verify Google and Microsoft browser handoff with test accounts, email-code verification and resend, return from a warm browser, process kill/reopen after sign-in, and session restoration. Also search the Song Library, inspect details and lyrics, edit and save a song/arrangement, then attach a library song to a test service plan. Exercise nested-dialog back, pending-save back, and route back on the Android hardware-back control. Record backend mode, emulator/API level, app version, and each result; never include tokens or secrets in the report.

For PWA sign-off, serve the built web app from an approved HTTPS test origin, install it through the browser, and check standalone launch, offline launch, reconnect, and a user-approved service-worker update. For Electron sign-off, use a working desktop host with the same approved backend, run `npm.cmd run build:electron --prefix client`, launch the Electron app, and verify provider return, session restoration, external links, Song Library editing, and service-plan attachment. Record a separate result for each runtime; a successful web build does not count as an installed-runtime journey.

For Android Studio development, first run the root `npm run dev` workflow and confirm the local API is ready. Then run `npm run cap:sync:android:dev --prefix client` before clicking Run in Android Studio. This always copies `dist-capacitor-development` into the native project. Open the project with `npm run cap:open:android --prefix client`. After any production packaging or production sync, run the development sync command again before using Android Studio's Run action.

The Android network security override lives only under `app/src/debug`; release builds use normal platform certificate validation. Production Capacitor builds use `https://www.worshipsync.net/` by default and do not need the local proxy.

## Build and open projects

Android builds require a supported JDK. The generated Gradle 8.14.3 wrapper was verified with Java 21; select a Java 21 installation for Android Studio or set `JAVA_HOME` before running Gradle. Java 25 in the current Windows setup is not supported by this wrapper.

| Task | Command |
| --- | --- |
| Production Capacitor web assets | `npm run build:capacitor` |
| Local development Capacitor assets | `npm run build:capacitor:dev` |
| Build and sync Android | `npm run cap:sync:android` |
| Build and sync local development Android assets | `npm run cap:sync:android:dev` |
| Open Android Studio | `npm run cap:open:android` |
| Build Android | `npm run cap:build:android` |
| Build a signed production Android APK | `npm run android:release` (see [Android release packaging](android-release-packaging.md)) |
| Run Android development app | `npm run cap:run:android` |
| Build and sync iOS | `npm run cap:sync:ios` |
| Open Xcode | `npm run cap:open:ios` |

Normal web, PWA, and Electron targets keep their existing build output and API URL behavior. Development and production Capacitor assets use separate directories; production packaging still audits `dist-capacitor` before sync. Capacitor retains the `app.worshipsync.net` WebView origin, and the SQLite-compatible build defines `global` as `globalThis`.

## Native mobile feature scope

The app uses Capacitor's native-platform API to choose mobile capabilities. Screen size, touch support, and user-agent strings do not change this scope, so mobile browsers, installed web PWAs, and Electron keep the controller and display workflows they already support.

Runtime surface capabilities in `client/src/utils/platformCapabilities.ts` distinguish desktop browser, mobile browser, installed PWA, Electron, and Capacitor. Responsive layout still follows the available width. Native Home keeps its supported navigation, About, and What's New actions; the Song Library shortcut follows the existing library-access permission. Native menus place the existing zoom control in Preferences > Appearance.

Capacitor does not show browser or PWA install prompts, desktop installer downloads, web-version enforcement, service-worker update checks, or web-update badges. About reads the installed version and build from Capacitor and labels backend version separately. Native development builds also show a sanitized API environment and origin in About; production builds do not show this diagnostic. On Android, About checks the public WorshipSync GitHub releases for a stable APK with matching release metadata and checksum. It compares the APK's Android version code with the installed build and offers only a newer APK. A missing release or offline lookup does not block the app. The Android update check is separate from `/api/version`; refreshing the WebView does not install a native update. What's New remains available, with copy that does not present web releases as installable native updates. Google and Microsoft sign-in buttons on Login use the native browser handoff described below; email/password remains available.

In an Android browser, the Install menu keeps **Install web app** separate from **Download Android app**. The APK option appears only when a public stable release contains the official APK, metadata, and checksum assets. Native Android never shows the browser Install menu or PWA installation instructions; iOS browser and desktop browser options remain on their existing paths.

Public links generated by Capacitor use `VITE_CAPACITOR_WEB_URL`, which defaults to `https://www.worshipsync.net` when unset or invalid. Set it explicitly to an externally reachable staging or development website when building those environments. `VITE_CAPACITOR_API_URL` remains the independent API endpoint setting; the bundled WebView asset origin is never used as a public share origin.

The standalone `/song-library` route is available on all supported surfaces with the existing route and library permission checks. It shows songs only and omits controller-only outline actions; controller filters, Add to outline, and service-plan attachment behavior remain in their existing contexts. Its list switches between a wrapped compact layout and a sortable table using measured content width while retaining virtualization and permission-gated selection actions.

Native Home is focused on service preparation. Users with the existing permissions can open the Song Library and edit songs, browse Service Plans, use the Current Service Workspace, view schedules and teams, manage resources, and use supported board moderation and credits tools. The song library reuses the shared library and song detail editor; it does not add songs directly to a live outline.

Native now exposes the existing Presentation Controller, Overlay Controller, and profile-configured auxiliary controllers. Controller routes and Home navigation follow the centralized platform capabilities. The native app synchronizes controller profiles and display output metadata from Home so operators can assign remote outputs. Presentation state subscriptions and the timer manager start on controller, overlay, auxiliary-controller, Current Service, and service-plan routes; ordinary native Home and Song Library sessions retain only the lightweight registries and shared service-time subscription. Web and Electron keep their existing always-on presentation runtime.

Native controllers can publish changes to sanctuary displays and streaming outputs running on other devices. In the isolated Demo test church, Android slide selection, next/reverse navigation, and per-output clearing were observed on the paired desktop Electron Projector; see the [native controller readiness matrix](native-controller-readiness.md) for exact limits. The separate native display-launch routes remain disabled (`displayOutputs: false`), as does Electron window management. The Current Service Workspace hides its church-wide display preview section while those local display-output capabilities are disabled. Native preview rendering and remote media/video playback have not yet been verified on a device. Display metadata is independently enabled with `displayOutputMetadata`, so controller output assignment does not depend on enabling native display launch.

Board moderation remains available, but its Open Board display action is hidden. Credits Editor remains available without its Presentation and Overlay Controller shortcuts. These restrictions and the enabled native controller surfaces are listed in the [native controller readiness matrix](native-controller-readiness.md). Authentication, secure storage, content and Bible database synchronization, song caching, service-plan synchronization, board synchronization, offline data, church switching, and authorization checks remain in place. These UI and startup gates do not change database adapters or replication settings.

## Authentication and replication status

Capacitor uses the existing Firebase email/password and WorshipSync human session flows. The WorshipSync bearer token and Firebase Auth persistence use the native secure-storage plugin, backed by Android Keystore and iOS Keychain; browser cookie authentication and packaged Electron behavior remain on their existing paths.

### Google and Microsoft browser handoff

Native Login creates a short-lived desktop-auth broker request with `clientType: "capacitor"`, stores its secret in native secure storage, and opens the existing hosted Firebase sign-in page with `@capacitor/browser`. Firebase's JavaScript redirect flow runs in the system browser surface (Android Custom Tabs or iOS SFSafariViewController), outside the embedded app WebView. Firebase manages the OAuth redirect state and nonce. On completion, the hosted page returns to `worshipsync://auth/callback?desktopAuthId=<opaque-request-id>`; the app accepts the callback only when the ID matches the pending request in secure storage, then polls and exchanges the broker's one-time code. No Firebase ID token, OAuth token, broker secret, or reusable session credential is placed in the app callback URL. The same browser flow can resume after a warm return or a cold start, and the pending request secret remains in secure storage while the app is backgrounded.

Capacitor registration is in `client/android/app/src/main/AndroidManifest.xml` and `client/ios/App/App/Info.plist`. The callback URI is app-owned routing only; it is not registered as a Google or Microsoft provider redirect. `@capacitor/app` handles `appUrlOpen` and `getLaunchUrl`. `@capacitor/browser` is synchronized with the native projects by `npx cap sync`.

Configure the existing Firebase **Web App** OAuth clients in Firebase Console:

1. Enable Google and Microsoft under Firebase Authentication > Sign-in method. Keep the Microsoft account/tenant policy and provider-linking behavior aligned with the existing web app.
2. Include the hosted WorshipSync web origin in Firebase Authentication's authorized domains.
3. Register the Firebase redirect handler for the configured `VITE_FIREBASE_AUTH_DOMAIN`: `https://<VITE_FIREBASE_AUTH_DOMAIN>/__/auth/handler`. For a custom auth domain, register that exact handler URL in the Google Cloud OAuth web client and the Microsoft Entra app's Web redirect URIs, and set the same host as `authDomain` in the Firebase Web App configuration. With Firebase's default project domain, use the actual provisioned `<project>.firebaseapp.com` host. The `/__/auth/handler` suffix is required.
4. Keep the Google web client ID and secret, and Microsoft application client ID and secret, in the existing Firebase provider configuration. Do not add provider secrets to the app bundle or use Google/Microsoft access tokens as a substitute for Firebase identity.

No separate Android OAuth client ID, iOS OAuth client ID, SHA-1 fingerprint registration, or provider registration of `worshipsync://` is needed for this design: the provider redirect is handled by the existing Firebase Web App, and the native scheme returns only the broker request ID. The app's native signing identity and Firebase provider configuration must still be set for the deployed app environment. When changing the public web origin or Firebase auth domain, update and verify the matching Firebase authorized-domain and OAuth redirect entries before release.

### Back navigation, app resume, and external links

Capacitor's Android back event is handled at the component that owns the current workflow. The Lyrics Editor, service-plan library picker, and item creation flow send Escape through the active DOM overlay stack. The top dialog consumes the event before it can reach a parent route; a busy dialog still consumes back while it blocks dismissal. With no child overlay, the Lyrics Editor retains its existing unsaved-change check. The implementation is covered by unit tests, but Android hardware back and iOS gesture behavior still need device verification.

`@capacitor/app` foreground and URL-open listeners restore the pending native authentication operation after warm or cold returns. The app also refreshes lifecycle and online state when the WebView becomes visible or connectivity returns. Pending broker secrets remain in secure storage. Unit coverage exercises the callback and cold-start restoration; the Phase 5 device run did not kill/restart the app or complete a live provider exchange.

The shared `openExternalUrl` helper routes valid external resource URLs through `@capacitor/browser` on Capacitor and keeps its existing browser and Electron paths. The plugin provides the native browser surface; a live provider or resource handoff still needs a reachable backend and device verification.

Mobile navigation bars and dialog footers use the bottom safe-area inset, and the Lyrics Editor applies top and bottom insets. The app does not globally set `viewport-fit=cover`; review status-bar, keyboard, and top safe-area behavior on iOS before changing that viewport contract. The Android API 37 emulator smoke run left the status and gesture bars visible. Record real keyboard-resize and safe-area results with each supported device rather than inferring them from browser tests.

The app's production code still creates direct remote PouchDB connections and uses the existing replication protocol. The production `AuthSession` cookie issued by `/api/getDbSession` has been confirmed reusable against any church database. This is a P0 cross-tenant vulnerability; no production configuration or credential changes have been made. The scoped implementation uses a short-lived JWT over the existing transport. Once the shared Bible DB is securely provisioned, that credential is restricted to the current tenant content DB and `worship-sync-bibles`. If Bible security inspection fails, issuance omits the Bible role and path while leaving tenant content sync available. Bible replication is pull-only; `ws:bible:reader` and a CouchDB document validator deny all client Bible writes, including writes from church administrators and Full-access users. See [CouchDB tenant isolation and credential cutover](security/couchdb-tenant-isolation.md) for the rollout and required CouchDB configuration.

Capacitor keeps the existing `worship-sync-bibles` local database name and creates it through the native SQLite adapter. Tenant boards use a local `worship-sync-boards-${database}` store and the remote `worship-sync-$boards-<canonical-key>` DB; the shared remote board DB is never included in a scoped client credential. Bible and board replication use the shared scoped credential lifecycle. When the server removes a role, the affected replication pauses while local documents and checkpoints remain available, then resumes after authorization returns. Temporary renewal errors retry within the token lifetime. Native PouchDB handles are reference-counted so overlapping screens cannot close each other's database; final release closes SQLite handles before a later open, while destructive cleanup is limited to legacy mode. Temporary native storage diagnostics close their SQLite handles after inspection.

Before using a real tenant, provision the Bible and tenant board validators and roles, then run the real PouchDB integration harness and verify the production cutover gates. Builds do not establish successful native sign-in, SQLite restart recovery, or physical iOS WebView behavior; record Android and iOS device verification separately.

## Developer diagnostics

In a Capacitor development build, open `/dev/native-storage` to inspect the runtime, local database metadata, SQLite adapter verification, storage size, document count, and content replication status. This route is absent from production builds and does not read document bodies or credentials.

## Verification limits

Automated tests and builds can verify client configuration and code paths. They do not establish successful Firebase login, native secure storage, demo tenant isolation, real CouchDB replication, offline restart behavior, or performance on a device. Record Android emulator, physical Android, and macOS/iOS results separately; do not infer iOS support from the shared TypeScript build.

The Android release build keeps the application ID `net.worshipsync.app`, the `app.worshipsync.net` WebView origin, and the existing SQLite database names and paths. Android preserves app-private data across an in-place update only when the package ID and signing identity remain the same. See [Android release packaging](android-release-packaging.md) for signing, versioning, APK verification, download discovery, and the current production-readiness gates.
