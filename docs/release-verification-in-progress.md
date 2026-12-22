# Release verification for `in-progress`

**Reviewed:** 2026-12-22  
**Scope:** Existing release blockers only. No production infrastructure, credentials, Firebase rules, Cloudinary settings, or production data were changed.

## Current decision

The checkpoint-aware CouchDB test fix and the main Checks workflow passed on commit `ab912fe5eb65e2442b226a55ba03c7a5316dfc7e`. Android APK assembly initially failed after Maven Central returned HTTP 429, then passed on the existing-job retry. The multi-display suite did not complete on this Windows host because Electron 45.8.2 is installed under a path whose ACL blocks Chromium AppContainer access. Staging and production cutover remain gated by the checks below.

| Gate | Current status |
| --- | --- |
| CouchDB run 51125008417 and fix verification | Root cause isolated to cancellation during a live replication checkpoint. The harness now waits for the document's successful checkpoint before canceling. Run 51144171876 passed the CouchDB 3.3.3 integration on commit `ab912fe5eb65e2442b226a55ba03c7a5316dfc7e`. |
| Remaining CI checks | Checks run 51144172512 passed, including client shards, server tests, lint/type checks, RTDB emulator, Electron and Heroku builds, Android APK assembly, and the aggregate required-check job. Android passed after a retry of the initial Maven Central HTTP 429 failure. |
| Electron 45 multi-display E2E | Not completed. Current host has no authorized install location with the required inherited AppContainer read access. Exact manual steps are below. |
| CouchDB production identity and tenant isolation | Blocking. Production cutover and credential revocation remain outstanding. |
| Firebase RTDB production authorization | Blocking. Deployed rules are not in this repository and have not been verified. |
| Cloudinary rotation and unsigned preset limits | Blocking. The previously exposed key has not been confirmed revoked, and deployed preset restrictions are unknown. |
| Physical-device and mixed-version acceptance | Not run. Required in staging before production. |

## CouchDB AbortError investigation

Run `51125008417` passed the initial scoped pulls, then logged aborted `_changes`, database-info, and `_local/<replication-id>` requests before the harness failed on an unhandled `AbortError` for a checkpoint document. This matches the test order in the board live-replication scenario.

PouchDB 9 emits the replication `change` event after the received documents have been written locally. It starts the checkpoint request afterward. `waitForDocumentValue()` therefore proved that the live post was visible but did not prove that the remote `_local` checkpoint request had settled. The harness called `cancel()` immediately after that document check. Cancellation aborts any pending request, including the checkpoint read, and scheduling or network timing determines whether that request is still active. That explains the intermittent timing and the `_local` AbortError.

The integration harness now registers for the matching `change` and waits for the subsequent PouchDB `checkpoint` event before issuing cancellation. It does not suppress rejection handling or relax any assertion. A timeout or replication error still fails the test. The existing workflow for CouchDB 3.3.3 passed on the pushed fix in run [51144171876](https://github.com/K-Cheddar/worship-sync/actions/runs/51144171876). Its single integration job completed successfully.

**Production impact:** The reproduced race is in test sequencing. Production uses the same PouchDB checkpoint flow, so a genuine account or tenant switch can still cancel a checkpoint request in flight. Current production replication owners handle terminal errors or settled events, and the scoped transport invalidates credentials before teardown. The expected effect is a canceled/failed replication attempt followed by the existing reconnect or local-cache path. The evidence reviewed here does not show an unhandled production rejection or data loss. Keep the full scoped-session switch, reconnect, and local-pending-write checks in staging. Do not treat the integration harness's global unhandled-rejection trap as a production behavior change.

## Electron 45 multi-display verification

The existing command is `node e2e/multi-display.mjs` from `client`. It builds the current client, starts the isolated Firebase RTDB emulator, verifies Chromium, then launches Electron and repeats the display checks. The Electron package is 45.8.2 and Java plus the cached RTDB emulator are available on this host.

The local attempt stopped at Electron startup with an `install_dir_access` fatal error. Windows denied the Chromium sandbox token access to `client/node_modules/electron/dist` because the directory ACL did not include `ALL APPLICATION PACKAGES` read access. The host's standard temporary directories also lack that grant. The Program Files test directory is not writable by the current account, and an authorized write attempt was denied. No ACL was changed, the Chromium sandbox stayed enabled, and the test is not marked passed.

Manual verification requires an authorized Windows test administrator or managed test image to place the same Electron 45.8.2 distribution in a dedicated installation directory whose existing inherited ACL grants `ALL APPLICATION PACKAGES` read and execute access. Do not change ACLs on Windows Temp or weaken any other ACL. Use a per-test temporary directory whose existing policy permits the sandboxed process, then run:

```powershell
Set-Location <checkout>\client
$env:ELECTRON_OVERRIDE_DIST_PATH = '<approved Electron 45.8.2 distribution directory>'
$env:TEMP = '<approved per-test temporary directory>'
$env:TMP = $env:TEMP
$env:FIREBASE_CLI_PATH = '<installed firebase-tools>\lib\bin\firebase.js'
$env:FIREBASE_EMULATORS_PATH = '<cached Firebase emulator directory>'
$env:WORSHIPSYNC_E2E_SCREENSHOT_DIR = Join-Path $env:TEMP 'screenshots'
node e2e/multi-display.mjs
```

The override directory must contain the `electron.exe` named by `client/node_modules/electron/path.txt`. The run passes only if the command exits zero and reports the multi-display checks passed in both Chromium and Electron. Preserve its test output and screenshots with the release evidence. If the managed environment cannot provide the existing ACL grants, the E2E remains an explicit staging/release blocker.

## Cutover readiness before staging deployment

Complete these items before deploying this candidate to staging:

- [x] Commit and push the scoped fix to `in-progress`. The CouchDB integration passed on the exact commit in run [51144171876](https://github.com/K-Cheddar/worship-sync/actions/runs/51144171876).
- [x] Complete the normal required checks on that commit. Checks run [51144172512](https://github.com/K-Cheddar/worship-sync/actions/runs/51144172512) passed all jobs. Android APK assembly passed on retry after its first attempt received HTTP 429 responses from Maven Central. The aggregate required-check job is green.
- [ ] Run the existing lockfile-based dependency review in an environment that can reach the npm audit endpoint. The tracked `dependabot-alerts.json` is a 94-entry snapshot, not a current audit. `npm audit --json` could not retrieve the registry bulk advisory response from this host. At the time of push, GitHub's Security and quality page showed 96 default-branch vulnerability alerts, comprising 4 critical, 62 high, 24 moderate, and 6 low. That repository/default-branch count is not a current audit of this candidate branch and differs from the stale local snapshot.
- [ ] Provision staging CouchDB with the production-matched 3.3.3 configuration, staging-only users/keys, explicit per-tenant `_security`, and the expected validators. Record and restore-test a staging backup before any migration rehearsal.
- [ ] Obtain the authoritative Firebase RTDB rules and token/claim model. The repository's permissive demo-emulator rules are not evidence of production authorization. Load the reviewed intended rules into an isolated staging emulator or test project.
- [ ] Create a staging-only Cloudinary replacement credential, confirm server-side signed upload routes, inspect the deployed unsigned preset, and define the old-key revocation step.
- [ ] Pick staging web, PWA, Electron, iOS, and Android versions and owners. Identify the oldest writer that may remain open and agree on how it will be drained or blocked.
- [ ] Confirm the physical test devices and the approved Electron installation path are available. Keep synthetic staging accounts and data separate from production.

## Staging acceptance checklist

### CouchDB scoped authentication and tenant isolation

- [ ] Check every staging node for the expected CouchDB version, JWT verification key ID, issuer, required claims, authentication handlers, `require_valid_user`, and `default_security`. Confirm cookie auth is not an alternate path for the new client.
- [ ] Provision two test churches, a shared Bible DB, and two tenant board DBs. Inspect each `_security` object and validator revision before issuing client credentials.
- [ ] Issue a short-lived token from a real staging login. Confirm the server derives `sub`, one church role, capabilities, and database allowlist from the validated session. Confirm the client cannot request another church, role, or DB.
- [ ] With church A's token, prove allowed content/Bible/board reads and only explicitly approved writes. Prove church B, the shared legacy boards DB, `_all_dbs`, DB administration, design-document writes, `_security` changes, and database deletion are denied. Repeat with church B's token.
- [ ] Verify an expired token and a token for a removed member fail. Verify the previous signing key fails after the overlap window. Confirm remote failure leaves local PouchDB data and pending edits intact.
- [ ] Rehearse a scoped board migration from a restored synthetic backup. Verify the inventory, ownership decisions, revision trees, attachment hashes, lifecycle records, tenant routing, and final delta. Never infer tenant ownership from a document ID alone.
- [ ] Switch churches and accounts during active content, Bible, and board replications. Confirm old handles settle, no old-tenant request carries the new token, reconnection resumes, and pending local writes survive.

### Firebase RTDB authorization and service-field separation

- [ ] At `churches/{churchId}/data/services`, allow a service-management identity to change definitions such as name, recurrence, schedule time/date, visual options, service grouping, requirements, and planning metadata.
- [ ] Allow a runtime/controller identity only the approved runtime field updates, including `overrideDateTimeISO` for a service-time adjustment. Deny it from adding/removing a service or changing schedule definitions. Confirm display-only identities cannot write.
- [ ] At `churches/{churchId}/data/timerInfo`, confirm authorized presentation-controller writes and same-church reads. Deny display-only writes and cross-church reads/writes. Test representative `TimerInfo` fields such as `status`, `isActive`, `remainingTime`, `startedAt`, and `endTime`.
- [ ] Test using actual authenticated staging identities and server-derived claims. A client `writeCapabilities` flag alone is not authorization.
- [ ] Verify transactions remain atomic and that negative tests cover unauthenticated users, viewers, other-church members, malformed payloads, and unrelated fields. Confirm no broad parent write permission makes the service-field separation ineffective.
- [ ] Exercise credits publication and monitor settings separately. Verify the credits publication sequence cannot advance out of order and that monitor settings validate `__worshipSyncPublicationSequence`, `__worshipSyncPublishedSequence`, and `__worshipSyncPouchRevision` without granting unrelated writes.

### Cloudinary rotation and preset restrictions

- [ ] Configure the replacement `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` only in the staging server secret store. Confirm values never enter web, PWA, Electron, iOS, or Android artifacts, URLs, source maps, or logs.
- [ ] Exercise authenticated signed upload-intent, upload, commit, cancel, and delete routes using staging assets. Verify tenant ownership and quota limits remain enforced.
- [ ] Inspect the live unsigned preset. Restrict allowed resource types, formats, size, transformations, folders, and delivery behavior to the exact remaining unsigned flows. Confirm a caller cannot select arbitrary tenant folders or use the preset for a more privileged resource type.
- [ ] Test the existing unsigned media conversion, member profile, and church logo paths independently. Do not treat folder parameters as authorization.
- [ ] Revoke the old exposed credential in staging and prove it fails while the replacement continues to work. Record the provider result and rotation timestamp.

### Mixed-version compatibility and rollback

- [ ] Test the oldest supported web/PWA/Electron client against the candidate server and staging data. Include a client left open across deployment and one restarted onto current assets.
- [ ] Confirm APIs, CouchDB paths, Firebase field semantics, and persisted records remain compatible during the approved overlap. Block or drain old writers before enabling any schema mutation they cannot read.
- [ ] For board aggregate v2, keep the first v2 mutation disabled until all active writers are compatible and the write-freeze/drain procedure is demonstrated. Older server versions do not read posts embedded in v2 alias documents.
- [ ] Rehearse rollback before a v2 mutation by restoring the prior application artifact while preserving local pending writes. After a v2 mutation, keep a schema-aware server active and stop board writes if needed. An older server rollback is unsafe until a separately tested reverse conversion is available.
- [ ] Never roll back by restoring a broad CouchDB client credential, re-enabling legacy cookie authentication, or reopening unrestricted `/db`. Keep any revoked Cloudinary key revoked.

### Physical-device and Electron acceptance

- [ ] On an iOS 15 device, install/update the staging app and verify login, local PouchDB open, scoped sync, service plan import, display/controller flows, foreground/background return, and offline recovery. Confirm the shipped minimum OS remains iOS 15.
- [ ] On representative Android hardware, verify a fresh install and warm restart, scoped sync, service plans, media, and local recovery.
- [ ] Run the Electron 45.8.2 multi-display E2E in the authorized Windows path above. Then test a real second monitor/projector with mixed scaling, window placement, reconnect, and controller restart.
- [ ] Exercise real display routing for projector, monitor, stream, overlays, image/video backgrounds, transitions, and recovery. Check both actual physical output and UI state rather than screenshots alone.
- [ ] Capture app versions, OS versions, display resolution/scaling, test account role, result, and failure logs. Use only synthetic staging content.

## Production cutover checklist

Production work requires a separately approved change window. This document authorizes no production changes.

1. **Freeze and protect recovery.** Confirm the service owner and rollback owner, freeze relevant board/service mutations, take provider-native backups, perform a restore test, record CouchDB update sequences, and verify Firebase and Cloudinary recovery contacts.
2. **Review credentials and deployed rules.** Approve a per-node CouchDB configuration diff, tenant DB ACL/validator inventory, Firebase RTDB rules diff, Cloudinary replacement credentials and preset policy, artifact secret scan, and exact app versions. Do not proceed while any legacy broad CouchDB identity remains available to clients.
3. **Apply server-side security before issuing access.** Configure and verify scoped CouchDB JWT trust on every node. Secure each tenant DB and validator before granting its tenant role. Deploy server-only provisioning credentials separately from runtime credentials. Apply the reviewed Firebase rules that enforce church identity and field-level service ownership.
4. **Migrate and verify CouchDB data.** Run the reviewed inventory and migration against the frozen source. Reconcile the final delta. Verify every destination's ACL, validator, revision/attachment data, Bible access, board alias owner, and tenant routing before client traffic switches.
5. **Deploy server, then clients.** Deploy the compatible server first, then web/PWA clients, then Electron and mobile releases. Use the staged min-version/drain control before enabling writes that older clients cannot safely perform.
6. **Rotate Cloudinary.** Set the replacement server-only key pair, exercise signed routes, restrict the required unsigned preset, and revoke the exposed old key. Confirm the old credential fails after revocation.
7. **Canary and monitor.** Start with a limited tenant canary. Monitor CouchDB authorization and replication errors, Firebase denied writes, upload failures, quota accounting, old-client traffic, and tenant routing. Validate public links, controller/display views, offline state, and audit logs.
8. **Enable writes and retain a safe rollback.** Reopen writes only after acceptance. Preserve verified backups and the shared CouchDB source according to the approved recovery window. Keep the compatible server capable of reading any v2 board data. Retire the source and old credentials only after the separate retention and revocation gates pass.

## Individual dependency findings

The review compares the checked-in lockfiles with the tracked 94-entry alert snapshot. The snapshot is stale evidence, and the registry audit request failed in this host. GitHub showed 96 default-branch vulnerability alerts at push time, consisting of 4 critical, 62 high, 24 moderate, and 6 low. This count may include different alert scope and does not establish the candidate branch's current exposure. The table below distinguishes package presence from a reachable production exploit. No dependency was upgraded in this phase, and no additional major upgrade is proposed. Re-run a current audit in an approved network environment before production.

| Package and locked version | Finding | Reachability in this application | Decision |
| --- | --- | --- | --- |
| `pdfjs-dist` 5.7.284, direct client dependency | CVE-2026-16633 affects versions before 6.2.108 when PDF scripting is enabled and no restrictive CSP is present. | The app loads a locally selected Planning Center PDF with `getDocument({ data })` and extracts text. It does not instantiate PDF.js's viewer or scripting manager, render PDF annotations, or enable scripting. The advisory's script-execution path is therefore not reached by the current call site. This finding must be revisited if PDF viewing or scripting is added. | Retain iOS 15 compatibility and do not take a major PDF.js upgrade in this phase. Keep this use constrained to text extraction and add a security regression if the viewer surface changes. |
| `@grpc/grpc-js` 1.9.16, client transitive through `@firebase/firestore` | CVE-2026-101915 concerns server method-handler error disclosure. CVE-2026-101916 concerns `getAuthContext()` when a particular optional client-certificate configuration is used. Fixed releases are 1.13.6 and 1.14.5. | Client source uses Firebase's browser SDK. This transitive Node gRPC package is not the browser Firestore transport, and the app does not run gRPC method handlers or call `getAuthContext()`. No affected production path was found. | Classify as unused by the production browser runtime. Recheck if a Node Firestore or gRPC server path is introduced. Root lock resolves 1.14.5, while the client lock still has 1.9.16. |
| `glob` 13.0.7 in client tools and 13.0.6 in root npm's bundled tooling | CVE-2026-118773 affects abortable glob walks that continue filesystem traversal after cancellation. Fixed in 14.0.2. | Installed consumers found are Jest and Sentry/build tooling. The app has no runtime glob call. The documented exploit requires attacker-influenced patterns or directory trees plus cancellation-based traversal limits. This is a conditional build/test resource-use risk, not a production request path. | Record as a dev/build-only finding. Do not force a major override during this phase. Reassess when parent tools support the fixed line or if CI starts feeding untrusted patterns to glob. |
| `minimatch` 10.2.6 in client tooling and 10.2.5 in root npm's bundled tooling | CVE-2026-118764 is an input-amplification denial of service. The advisory database's range is broad and the described optimizer behavior is documented in minimatch 10.2.6. Fixed in 11.0.1. | Current consumers are test, lint, packaging, and build dependencies. No production app path supplies attacker-controlled patterns to minimatch. Version 10.2.6 remains an affected scanner match in the client tree. | Record separately from `glob`. Keep the pattern inputs controlled and do not force the ESM-only major 11 line through this release. Recheck with the build-tool owners before a later dependency change. |
| `uuid` 8.3.2 and nested native-adapter `uuid` 3.2.1 | CVE-2026-41907 affects `v3()`, `v5()`, and `v6()` when callers supply an undersized output buffer or invalid offset. | The application does not import `uuid` v3/v5/v6 or pass a caller-controlled output buffer. The inspected PouchDB implementation uses `uuid.v4()` for generated IDs. The vulnerable APIs are not reached by current app code. | Keep this as an API-specific unused finding. Reassess if custom-buffer UUID calls are introduced. |
| `picomatch` 4.0.7 and 4.0.4 in build/test trees | CVE-2026-112366 was withdrawn on 2026-11-18 because it is not a security issue. | No active finding remains from this advisory. | Do not count it as an open vulnerability or upgrade to chase this alert. |

Other entries in the tracked snapshot are outside their affected ranges or absent from the current locks. Examples include `body-parser` 2.4.0, `brace-expansion` 5.0.12, `dompurify` 3.5.2, Electron 45.8.2, `esbuild` 0.27.7/0.28.2, `fast-uri` 3.1.9, `fast-xml-parser` 5.12.1, `follow-redirects` 1.16.3, `form-data` 4.0.6 and 2.5.6, `handlebars` 4.7.10, `ip-address` 10.7.5, `postcss-selector-parser` 7.1.6, `proxy-addr` 2.0.8, `qs` 6.17.1, `re2js` 2.10.0, `semver` 7.8.6 and 5.7.3, `serialize-javascript` 7.1.4, `shell-quote` 1.12.0, `source-map-js` 1.2.2, `tough-cookie` 4.1.4/5.1.2, and `undici` 7.30.2/6.29.1. `request`, `clean-css`, and `constantinople` are not installed as active packages in the current lock tree. Confirm these results against the fresh registry audit before production because the local audit service was unavailable.

## Production blockers

Production remains blocked until all of the following are evidenced:

- CouchDB no longer accepts the shared client cookie/identity, every tenant database has verified scoped authorization, and both old and new credential paths have been tested.
- Authoritative Firebase RTDB rules enforce tenant identity and separate service-management fields from Controller runtime fields. The current permissive emulator rules cannot satisfy this gate.
- The Cloudinary replacement is confirmed in the server secret store, the previously exposed key is revoked, and the live unsigned preset has an approved restriction set.
- The full candidate CI set passes, including the checkpoint-aware CouchDB integration and Android packaging retry. A fresh dependency audit is available from the approved network.
- The exact Electron 45 multi-display E2E passes in the suitable Windows environment. Staging acceptance covers iOS 15, Android, web/PWA, and physical projector/monitor output.
- Mixed-version deployment and rollback have been rehearsed with the first v2 board mutation disabled until every active writer is compatible.

No merge to another branch, staging deployment, production deployment, production infrastructure change, credential rotation, or production data operation was performed.
