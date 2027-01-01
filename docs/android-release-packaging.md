# WorshipSync Android release packaging

This runbook covers reproducible APK packaging and future release attachment. It does not authorize a public Android release, deploy production, or change production CouchDB security.

## Current status

- Application ID: `net.worshipsync.app`.
- Android minimum: API 24 (Android 7.0). The release verifier requires an ARM64 build and records every ABI actually present in the universal APK.
- Release signing is optional for normal debug work and mandatory for the signed release command and official CI job. The Gradle release build never falls back to the Android debug key.
- The public `v2.60.1` release contains the expected APK, schema-v2 metadata, and checksum sidecar. The metadata reports version code `2060001`; its APK SHA-256 matches both the checksum sidecar and GitHub asset digest. [WorshipSync v2.60.1 release](https://github.com/K-Cheddar/worship-sync/releases/tag/v2.60.1)
- The release itself is valid. Discovery failed because browser and WebView clients fetched the GitHub release list and binary sidecars directly; the sidecar endpoint can redirect across origins, making delivery depend on browser CORS and redirect behavior. Production Heroku fingerprint configuration still needs to be checked during deployment.
- Phase 5C produced a test-channel APK with a disposable signing key. That artifact predates native controller enablement and is not a Phase 5D test build. Do not use it for controller or upgrade verification.
- Android packaging now verifies that the selected CouchDB auth mode matches the selected API's read-only `/api/version` response. This checkout has no explicit local mode, and this environment cannot reach the public API, so a current APK has not been produced here.
- Development and production Capacitor builds now use separate asset directories. Development defaults to the local API and validates the resolved endpoint and built assets before sync/install; the production build still verifies its selected backend auth mode and audits production assets.
- Release discovery validates official channel, application ID, version, ABI, APK URL, metadata, checksum, and the trusted signing certificate. It accepts either supported CouchDB auth mode without comparing that release mode with the installed client's mode, so legacy clients can discover a signed scoped-mode update. Backend-mode compatibility remains a packaging check against the selected API's `/api/version`.

## Android download discovery in the web app and native About dialog

`GET /api/releases/android/latest` is a public, read-only backend endpoint. The backend queries only the fixed `K-Cheddar/worship-sync` repository, selects published stable releases with exact versioned APK, JSON, and checksum assets, and reads the two small sidecars. It follows only HTTPS redirects to trusted GitHub asset hosts, caps sidecar reads at 16 KiB, and applies an eight-second timeout per upstream request. It never downloads or proxies APK bytes. Verified results and confirmed no-release results are cached for 15 minutes; concurrent lookups share one request. Upstream failures return `unavailable` and remain retryable.

The backend validates schema version, official channel, application ID, version name/code, minimum SDK, ARM64 support, supported CouchDB auth mode, canonical asset URLs, matching APK SHA-256, and the trusted signing certificate. It reads the same public `VITE_ANDROID_RELEASE_CERT_SHA256` value used by the client build. The client calls the backend through `getApiUrl()`, then checks the certificate fingerprint and canonical APK download URL again before exposing a download. Android website users keep the external-browser APK download independently of PWA prompt availability. Native About compares `versionCode` and opens a newer APK in the system browser; it does not install the APK. PWA installation, desktop discovery, and Electron updates continue on their existing paths.

The global CORS policy allows the configured web app and native app origins. Custom Capacitor origins must remain intact during origin normalization so native About can reach this public endpoint.

## Deploying the discovery fix

1. Set Heroku `VITE_ANDROID_RELEASE_CERT_SHA256` to the established public certificate SHA-256 used by repository variable `ANDROID_RELEASE_CERT_SHA256`. Confirm with `heroku config:get VITE_ANDROID_RELEASE_CERT_SHA256 --app <APP>`; never use a signing password or keystore value.
2. For Heroku Cloud Native Buildpacks, confirm Build Time Config Vars is enabled so the Vite production build receives the fingerprint. That setting exposes app config vars to buildpacks; review the app's config-var scope before enabling it. Classic buildpacks expose config vars during builds by default. See [Heroku config vars](https://devcenter.heroku.com/articles/config-vars) and [Heroku Node.js Cloud Native Buildpack builds](https://devcenter.heroku.com/articles/nodejs-cloud-native-buildpack-builds).
3. Deploy the backend route and web build together through the existing deployment workflow. Keep the signing certificate, versioning, GitHub asset publishing, and external-browser APK flow unchanged.
4. After deployment, request `https://www.worshipsync.net/api/releases/android/latest` without authentication. Confirm it returns `available` with the newest verified release, then check the website Install menu and native Android About dialog. For `v2.60.1`, version code `2060001` is current; version code `2060000` has an update.
5. If lookup returns `unavailable`, inspect sanitized `[android-release]` diagnostics for an upstream failure or rejected metadata. Retry after fixing transient GitHub or network conditions; do not treat the failure as an empty release list.

## Phase 5E local verification — December 4, 2026

- `npm run test:android:release`: 25/25 tests passed. `npm test -- --runInBand ...` for the affected controller, song creation, draft recovery, About, release lookup, Home, and App Entry suites: 159/159 tests passed across 10 suites.
- `npm run type-check`, `npm run lint:check`, `npm run build:strict`, and `npm run build:electron` passed. `npm run build:capacitor` produced the production web assets; the Android production asset audit passed across 368 files and found no source maps, local endpoints, development routes, private endpoint settings, or certificate files.
- The local production asset build was not used to query the configured production API. A current production auth-mode check and signed APK therefore remain unverified.
- `npm run cap:sync:android:dev` built and verified the development endpoint, checked all 293 JavaScript assets, and synced `dist-capacitor-development` into the Android project. `npm run cap:run:android` reached its install step but could not install because `adb devices` listed no connected or authorized device. No app was launched or app data changed.
- `npm run test:e2e:song-library-responsive` passed at 390, 768, 1024, and 1440 px. The board-controller mobile and responsive-navigation browser suites could not start: Vite/esbuild was denied access while scanning an ancestor directory (`Cannot read directory "../../../..": Access is denied`). Their runtime paths remain unverified.
- No signed internal APK was built. This checkout has no isolated, reachable test backend configuration or persistent test keystore. The public GitHub release-list check found no Android APK/metadata/checksum trio, so the real release sidecar could not be downloaded or verified.

## One-time signing setup

### Generate the permanent release keystore on Windows

Use a current Java 21 installation. Run PowerShell, set the output path, and let `keytool` prompt for the password. Use a strong password. When `keytool` asks for the key password, press Enter to use the same password as the keystore.

```powershell
$KeystorePath = Join-Path $env:USERPROFILE "worshipsync-android-release.jks"
& (Join-Path $env:JAVA_HOME "bin\keytool.exe") -genkeypair -v `
  -keystore $KeystorePath `
  -storetype JKS `
  -alias worshipsync-release `
  -keyalg RSA -keysize 3072 -sigalg SHA256withRSA -validity 10000 `
  -dname "CN=WorshipSync Android Release, OU=Android, O=WorshipSync, C=US"
```

Check the alias and record the certificate fingerprint. `keytool` prompts for the keystore password; it does not print the password.

```powershell
& (Join-Path $env:JAVA_HOME "bin\keytool.exe") -list -v `
  -keystore $KeystorePath -alias worshipsync-release
```

Do not generate this key in CI or replace it with a later key. Android only accepts an in-place update when the package ID and signing identity match the installed app. Losing this key means existing users cannot install a future APK update over their current app. Google documents the signing-key update requirement in its [app signing guide](https://developer.android.com/studio/publish/app-signing).

### Back up the signing identity

Keep two encrypted copies of the `.jks` file in separate locations, such as an encrypted offline backup drive and a second encrypted backup. Store the alias and passwords in your password manager. Do not put the keystore in Git, an unencrypted shared folder, email, chat, or a support ticket. Verify a backup by reading its certificate fingerprint with `keytool -list -v`; do not send the keystore to another person to test it.

If you move development computers, restore the encrypted keystore to a private path and enter the same four values below into the new computer's process environment. GitHub Actions can keep using its saved repository secrets. Never create a replacement key for an existing release line.

### Configure GitHub Actions

In **GitHub → Settings → Secrets and variables → Actions**, add these repository secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_RELEASE_KEYSTORE_BASE64` | Base64 encoding of the complete `.jks` file, without line breaks |
| `ANDROID_RELEASE_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_RELEASE_KEY_ALIAS` | `worshipsync-release` |
| `ANDROID_RELEASE_KEY_PASSWORD` | Key password; the generation command above uses the keystore password |

Create the base64 value in PowerShell without printing it:

```powershell
$KeystoreBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($KeystorePath))
Set-Clipboard -Value $KeystoreBase64
$KeystoreBase64 = $null
```

Paste the clipboard value directly into the `ANDROID_RELEASE_KEYSTORE_BASE64` secret field, then clear the clipboard. Do not save the encoded value to a file.

The build also needs these **repository variables**. They are public client configuration and are compiled into the APK; they are not server passwords:

- `VITE_CAPACITOR_API_URL` — the selected API base URL, including any path prefix.
- `VITE_CAPACITOR_WEB_URL` — the HTTPS web app base used to create share links. It must be explicit so a test APK cannot fall back to the production website.
- `VITE_COUCHDB_HOST` — production CouchDB HTTPS origin, with no username or password in the URL.
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_DATABASE_URL`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_COUCHDB_AUTH_MODE` — explicitly set to `legacy` or `scoped` to match the selected backend.
- `ANDROID_RELEASE_CERT_SHA256` — the SHA-256 fingerprint of the established production signing certificate. Set this only after the permanent signing identity has been created and verified.
- `VITE_ANDROID_RELEASE_CERT_SHA256` — the same certificate fingerprint for the Heroku web build, so Android browsers only see an APK signed by the trusted WorshipSync identity.

Never put `COUCHDB_USER`, `COUCHDB_PASSWORD`, service account keys, server credentials, or release signing values in `VITE_` variables. Release CI uses the controlled repository variable `VITE_COUCHDB_AUTH_MODE`; it no longer assumes `legacy`. Before building, the packaging verifier reads `/api/version` from the selected `VITE_CAPACITOR_API_URL` and requires its advertised `couchDbAuthMode` to match. A missing or unreachable API, unknown backend mode, or mismatch stops packaging. This check is read-only and does not sign in or modify data. Do not set the release mode until the intended deployment is confirmed.

Finally, create the repository variable `ANDROID_RELEASE_ENABLED` and leave it unset or `false` until you explicitly authorize attaching an official APK to a public release. Setting it to `true` asks the existing `auto-release.yml` pipeline to sign the semantic-release tag and attach the APK, JSON metadata, and checksum to that same GitHub Release. It does not create a second release or publish a separate release stream.

## Version numbering

Android uses the existing semantic-release version from `client/package.json` on the release tag:

- `versionName` is the stable `MAJOR.MINOR.PATCH` release version.
- `versionCode = major × 1,000,000 + minor × 1,000 + patch`.
- Minor and patch components must each remain from 0 to 999, and the result must not exceed Android's `2,100,000,000` limit.

For example, `2.54.0` becomes version code `2054000`; `2.54.1` and `2.55.0` are higher. Retries of the same semantic-release tag produce the same code. A hotfix must receive a higher semantic version. Official releases continue through semantic-release on `master`, so two different release commits cannot reuse one published tag. Test artifacts use a separate filename and signing identity and are never eligible for website discovery.

This integer encoding remains usable if a future Android App Bundle is added. Before using Google Play, decide whether Play should use this same app signing key; Play App Signing with a different app key can prevent updates from crossing between Play and direct APK installs.

## Local signed production APK

Requirements: Node.js 24, Java 21, Android SDK platform/build tools 36, and the permanent release keystore. Set `ANDROID_SDK_ROOT` to the SDK path. `client/.env` must contain the public Firebase and production CouchDB values listed above; stale private or local settings are rejected by the production asset audit if they reach the APK.

In PowerShell:

```powershell
$env:ANDROID_SDK_ROOT = Join-Path $env:LOCALAPPDATA "Android\Sdk"
$env:PATH = "$env:JAVA_HOME\bin;$env:ANDROID_SDK_ROOT\platform-tools;$env:ANDROID_SDK_ROOT\cmdline-tools\latest\bin;$env:PATH"
$env:WORSHIPSYNC_ANDROID_KEYSTORE = Join-Path $env:USERPROFILE "worshipsync-android-release.jks"
$env:WORSHIPSYNC_ANDROID_KEY_ALIAS = "worshipsync-release"
$env:VITE_CAPACITOR_API_URL = "https://www.worshipsync.net/"
$env:VITE_CAPACITOR_WEB_URL = "https://www.worshipsync.net"
$env:VITE_COUCHDB_AUTH_MODE = Read-Host "Auth mode advertised by the selected API (/api/version)"
if ($env:VITE_COUCHDB_AUTH_MODE -notin @("legacy", "scoped")) { throw "Choose the verified backend mode: legacy or scoped." }

function Set-SecretEnvironment([string]$Name, [string]$Prompt) {
  $SecureValue = Read-Host $Prompt -AsSecureString
  $Pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
  try {
    [Environment]::SetEnvironmentVariable($Name, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($Pointer), "Process")
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Pointer)
    $SecureValue.Dispose()
  }
}

Set-SecretEnvironment "WORSHIPSYNC_ANDROID_STORE_PASSWORD" "Android keystore password"
Set-SecretEnvironment "WORSHIPSYNC_ANDROID_KEY_PASSWORD" "Android signing key password"

try {
  npm.cmd ci --prefix client
  npm.cmd run android:release --prefix client
} finally {
  $env:WORSHIPSYNC_ANDROID_STORE_PASSWORD = $null
  $env:WORSHIPSYNC_ANDROID_KEY_PASSWORD = $null
  $env:WORSHIPSYNC_ANDROID_KEY_ALIAS = $null
  $env:WORSHIPSYNC_ANDROID_KEYSTORE = $null
}
```

The command verifies production configuration, builds production Capacitor assets, checks the maintained PouchDB patches, audits the bundle, synchronizes Android, assembles `release`, verifies the APK signature and metadata, then writes the artifact set to `client/dist-android/`:

- `WorshipSync-Android-<version>.apk`
- `WorshipSync-Android-<version>.json`
- `WorshipSync-Android-<version>.apk.sha256`

Gradle fails if a signed release is requested with missing or partial credentials. It does not print the keystore passwords. Signing secrets stay in the Gradle process environment and are never passed to Vite.

## Manual CI packaging test

Use **Actions → Build Android Test APK → Run workflow** and select the commit or branch to package. The workflow has no release-signing secret access. It creates a one-run test keystore, signs and verifies the test APK, uploads it as an Actions artifact for 14 days, and removes the temporary key. The artifact filename contains `Android-Test`. It is not attached to a GitHub Release, is not suitable for public distribution, and cannot update a previous test build because its signing identity is intentionally temporary.

The manual workflow uses dedicated `ANDROID_TEST_*` repository variables for its API, website, CouchDB, auth mode, and Firebase project. It requires an isolated, authorized test environment and fails if those values are missing or if the API does not advertise the selected auth mode. It does not fall back to production configuration or embed the official signing fingerprint, so a test APK will not advertise an official APK that its test signing identity cannot install over. The test workflow creates a one-run signing identity, so its APK cannot update an earlier test APK. Use the separate persistent test keystore procedure below for a genuine two-build in-place upgrade test. Building or installing this artifact does not authorize testing with real church data. Do not use it for sign-in, editing, replication, or destructive upgrade testing against production.

## Verify signature, metadata, and checksum on Windows

```powershell
$Sdk = $env:ANDROID_SDK_ROOT
$BuildTools = Get-ChildItem (Join-Path $Sdk "build-tools") -Directory |
  Sort-Object { [version]$_.Name } -Descending |
  Select-Object -First 1
$Apk = Get-ChildItem client\dist-android\WorshipSync-Android-*.apk | Select-Object -First 1

& (Join-Path $BuildTools.FullName "apksigner.bat") verify --verbose --print-certs $Apk.FullName
& (Join-Path $BuildTools.FullName "aapt.exe") dump badging $Apk.FullName |
  Select-String "package:|sdkVersion:|native-code:"
Get-FileHash $Apk.FullName -Algorithm SHA256
Get-Content "$($Apk.FullName).sha256"
```

Check `applicationId='net.worshipsync.app'`, the expected version name/code, API 24, and ARM64 in the output. Compare the SHA-256 value with the `.apk.sha256` sidecar. The JSON sidecar records the full ABI list that the verifier found inside this universal APK.

## Install on a physical Android test device

Use an Android 7.0/API 24 or newer test device. Transfer the APK over USB or a trusted local method. If Android blocks the installer, open **Settings → Apps → Special app access → Install unknown apps**, select the browser or file manager that opened the APK, and allow installs from that source. Menu names vary by Android version. Open the downloaded APK and review Android's installer before choosing Install or Update. Revoke that source permission after installation if you prefer.

Do not grant broad storage permissions; the app does not request them. For a device connected to this Windows computer, the same APK can be installed with:

```powershell
adb devices -l
adb install -r $Apk.FullName
```

Only use `adb install -r` for a build with the same package ID and the same signing identity as the installed app. Do not uninstall the existing emulator or clear app data as part of release checks.

## Test an in-place upgrade without real data

Use a **separate emulator or test phone**, a non-production Firebase/CouchDB/API environment, an authorized test account, and a dedicated persistent test keystore stored outside the repository. Never use the future production keystore for this test. Set `ANDROID_TEST_CERT_SHA256` to the fingerprint of this test key so each build verifies the same identity. Configure all `ANDROID_TEST_*`/`VITE_*` values for the isolated backend; `verify-android-build-config.mjs` must confirm the API's advertised auth mode. A physical device needs an API host reachable over HTTPS from that device; the emulator's local ADB proxy does not provide physical-device connectivity. Build two test APKs with the same keystore and increasing version codes. For each build, run the configuration verifier, build assets, audit them, run `npx cap sync android`, then assemble and verify the APK:

```powershell
# After building Capacitor assets and running npx cap sync android:
$env:WORSHIPSYNC_ANDROID_KEYSTORE = Join-Path $env:USERPROFILE "worshipsync-android-upgrade-test.jks"
$env:WORSHIPSYNC_ANDROID_KEY_ALIAS = "worshipsync-test"
# Set the two signing passwords through Set-SecretEnvironment from the production example above.
# Set ANDROID_TEST_CERT_SHA256 to this test key's SHA-256 fingerprint.

node client\scripts\verify-android-build-config.mjs
npm.cmd run build:capacitor --prefix client
node client\scripts\audit-android-production-assets.mjs client\dist-capacitor
npx.cmd cap sync android --prefix client

node client\scripts\build-android-release.mjs --test-artifact --version 2.54.0
Copy-Item client\dist-android\WorshipSync-Android-Test-2.54.0.apk $env:TEMP\WorshipSync-Android-first.apk
adb install $env:TEMP\WorshipSync-Android-first.apk

node client\scripts\verify-android-build-config.mjs
npm.cmd run build:capacitor --prefix client
node client\scripts\audit-android-production-assets.mjs client\dist-capacitor
npx.cmd cap sync android --prefix client
node client\scripts\build-android-release.mjs --test-artifact --version 2.54.1
adb install -r client\dist-android\WorshipSync-Android-Test-2.54.1.apk
```

Enter test keystore passwords with the secure prompt helper from the previous section rather than replacing the placeholders with literal passwords. After the upgrade, verify sign-in restoration, SQLite databases, cached songs/content, preferences, replication checkpoints, and pending edits before exercising sync. Do not assert a successful upgrade if Android was uninstalled, the signing key changed, or app data was cleared.

The existing debug install may use the Android debug signing identity. The permanent release key will differ. Android can reject installing an official release over that debug install; do not uninstall it until its test data is disposable and you explicitly choose to remove it. The new production APK keeps the same application ID, WebView origin (`https://app.worshipsync.net`), native database names, secure-storage plugin, and Firebase Auth persistence, which Android needs to preserve app-private data across an in-place signed update.

## Official release, download discovery, and native updates

When `ANDROID_RELEASE_ENABLED=true`, a semantic-release on `master` checks out the new release tag, installs Node 24, Java 21 and the Android SDK, installs dependencies reproducibly, verifies the PouchDB patches and public client configuration, builds production assets, scans them, signs the universal APK, verifies the signature, app ID, version, minimum SDK and ABIs, writes a SHA-256 sidecar, then uploads the assets to the existing release publication job. The publisher attaches them alongside the existing Electron files to the same GitHub Release. If the gate is false, the Android job is skipped and the current desktop and web release behavior continues. If signing fails, desktop assets can still publish, while the failed Android job contributes no APK.

The website and native About dialog call the backend release endpoint. The backend verifies the stable GitHub assets and sidecars; the website presents the APK download independently of PWA prompt availability, while About compares native `versionCode` and offers only a newer APK. Both keep APK downloads in an external browser. Release authenticity accepts either supported CouchDB auth mode, while packaging still checks the selected backend mode. This does not compare Android against the web/backend version or install an APK automatically. Release lookups are cached briefly; closing About dismisses the nonblocking update information.

## Production compatibility and distribution prerequisites

The native client has bearer-token authentication paths in the server code. Server CORS explicitly allows the Capacitor origin `https://app.worshipsync.net` and permits the `Authorization` header. CI now requires a configured CouchDB auth-mode variable and checks it against the selected API's `/api/version` response. These source checks do not prove the deployed server, Firebase project, or production CouchDB configuration is ready.

Do not distribute the app to selected real users until the production security rollout has resolved the documented P0 issue: the current `/api/getDbSession` CouchDB session can be reused against other church databases. Complete the scoped CouchDB rollout and Bible/board provisioning in [CouchDB tenant isolation and credential cutover](security/couchdb-tenant-isolation.md), verify deployed auth mode and direct CouchDB CORS for `https://app.worshipsync.net`, and run the real PouchDB integration gates. No credentials, production databases, or security settings are changed by this packaging work. `npm run dev:safe` is not an isolated database environment.

The logged-in Android 37 medium-phone emulator and desktop Electron session both showed a synced session in the user-confirmed isolated Demo test church after the debug APK was updated in place. The controller opened and loaded its outline panel. Android sent Page 4 and Page 5 from the existing `Test Presentation` outline to the Electron Projector; both changes and reverse navigation were observed remotely. The Projector was then cleared individually, verified blank, and deselected, without clearing Monitor or Stream; it remains blank with no live slide active. Returning to Home worked, and the standalone Song Library card opened its list and a song details view. The controller preview for an existing local video showed `Local source on another device`, but no video playback was tested. During later editor/create-item navigation, `Sync is reconnecting. New changes may be delayed.` appeared intermittently and returned to `Synced` without a manual reconnect. No sanitized request-level diagnostics were collected to attribute this to Firebase, CouchDB renewal, Android proxy, TLS, or another network cause. A test item draft was not saved, and no outline or song edits were persisted. This is basic remote slide-control evidence only. Fresh sign-in, outline edits/saves, song, scripture, timer, background, profile-switch, auxiliary-output, concurrent-controller, offline-restart, authenticated What's New, and a version-increment data-preservation upgrade remain unverified. The emulator app data was not cleared or uninstalled. No physical Android phone is attached. Do not infer these runtime results from APK assembly.

The current checkout does not contain the dedicated `ANDROID_TEST_*` backend configuration or a persistent test signing identity, so no signed internal test APK was produced. Use the manual test workflow only after those isolated backend values are configured and `/api/version` reports the selected auth mode. The updated emulator debug APK is not a physical-install artifact and its debug certificate is not a persistent internal release identity.

Direct GitHub APK distribution does not require a Google Play listing. Android's initial developer-verification enforcement began September 30, 2026 for certified devices in Brazil, Indonesia, Singapore, and Thailand; the initial rollout excludes direct sideloaded APKs. Google says global protections expand during 2027. Before broad distribution, you must personally create the appropriate Android Developer Console account, verify the publisher identity, and register package `net.worshipsync.app` with proof from its signed APK as the rollout requires. See the official [Android developer verification guide](https://developer.android.com/developer-verification) and [verification FAQ](https://developer.android.com/developer-verification/guides/faq). This is separate from creating the Android signing keystore.

## Recovery and recurring release steps

### One-time actions that need you

1. Generate and securely back up the permanent signing keystore.
2. Add the four `ANDROID_RELEASE_*` repository secrets and required public `VITE_FIREBASE_*`/`VITE_COUCHDB_HOST` repository variables.
3. Keep `ANDROID_RELEASE_ENABLED` disabled until you explicitly approve public Android release attachment.
4. Complete the production CouchDB security and CORS prerequisites before selected-user distribution.
5. Complete Android developer verification/registration before broad distribution as the rollout requires.
6. Supply an authorized test account and separate test environment/device for authenticated runtime and upgrade verification.

### Each official release

1. Use the normal semantic-release workflow on `master`; do not create a second Android version or release tag.
2. Confirm Android release signing is enabled and the release job has the configured secrets.
3. Review the `android-release` job's signature, package, version, API, ABI, and checksum results.
4. Confirm the APK, metadata JSON, and checksum are attached to the same GitHub Release.
5. Verify the website Install menu and native About dialog discover that published release. Website users can still install the PWA when no APK is available; native users get an update action only when the published `versionCode` is higher.

If signing fails, keep the permanent keystore unchanged, restore the last verified encrypted backup if needed, correct the repository secret or build configuration, then rerun the failed workflow. Never replace the official key to get a release through.
