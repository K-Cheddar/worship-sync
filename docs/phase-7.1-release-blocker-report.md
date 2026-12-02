# Phase 7.1 — Cloudinary security remediation and release blockers

**Review date:** December 1, 2026<br>
**Repository:** `worship-sync`, branch `in-progress`<br>
**Target:** staging candidate; production remains blocked

## Status summary

| Area | Status | Evidence / remaining condition |
| --- | --- | --- |
| Cloudinary code remediation | **COMPLETE** | Client Cloudinary API key/secret references are removed. Existing signed server endpoints remain in use. Unsigned preset restrictions are still not verified. |
| Production credential rotation | **NOT VERIFIED** | The old key remains active until manually revoked. The replacement pair is configured locally per the operator; Heroku configuration and provider-side use were not changed or independently exercised. |
| Repository stabilization | **COMPLETE** | Browser fixture build is deterministic, production CSS excludes test sources, and Song V2 live-root retention has no production bypass. |
| Automated verification | **PASS** | Full client and clean full server reruns passed; focused regressions, lint, type check, builds, and artifact scans passed. One earlier full server run had transient Firestore emulator failures; see §11. |
| Staging readiness | **BLOCKED** | RTDB permissions, credits behavior, mixed-version rollout, and staging smoke checks remain manual. |
| Physical-device acceptance | **NOT VERIFIED** | Android, installed PWA, and Electron presentation acceptance were not run against staging. |
| Production readiness | **BLOCKED** | Complete credential cutover/revocation and staging/device acceptance first. |

## 1. Cloudinary credential audit

The ordinary browser URL/transform client in `client/src/utils/cloudinaryConfig.ts` needs only the cloud name. The `Cloudinary` instance in `client/src/context/controllerInfo.tsx` now uses only `cloudName`. Searches found no `VITE_CLOUDINARY_KEY` or `VITE_CLOUDINARY_SECRET` references under `client/src`; the prior Phase 7 report retains historical references.

The tracked `client/.env` no longer has Cloudinary variables. The ignored local `client/.env.local` also has none. The replacement server variables are `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in the root `.env`; `.gitignore` excludes that file. Their values were not printed or copied into this report. No replacement credential was committed.

### Audit output disclosure

A raw `git diff` command in this audit accidentally emitted removed legacy Cloudinary lines and unchanged context from `client/.env` to tool output. The context included values associated with `VITE_DATABASE_STRING`, `VITE_DB_URL`, `VITE_DB_USER`, and `VITE_FIREBASE_API_KEY`. No values are reproduced here, and the replacement server Cloudinary pair was not included. Review the Cloudant credentials under the organization’s exposure process; this audit did not rotate them or change unrelated client configuration. Continue treating the old Cloudinary key as exposed until manual revocation.

## 2. Server authentication retained

No server signing or storage policy was redesigned. `server.js` continues to configure Cloudinary from the server-only variables. `server/providerStorageService.js` continues to create upload intents/signatures, inspect provider assets, commit or cancel uploads, account for quota, and delete assets after authorization checks.

The routes continue requiring an authenticated WorshipSync app session, full app access and church membership/tenant scope for mutations. Existing asset folder/ownership checks, quota accounting, cleanup, and authorized deletion remain. Canva imports and existing Cloudinary delivery URLs were not changed. The browser still uploads image bytes directly to Cloudinary using a server-issued signed intent; Heroku does not proxy the full file.

## 3. Remaining unsigned upload paths

| Workflow | Path | Finding |
| --- | --- | --- |
| Temporary image conversion | `client/src/containers/Media/utils/cloudinaryUpload.ts` | Uploads to a temporary-conversion folder with the unsigned preset, downloads the converted WebP, then requests server deletion. The upload itself has no server signature or quota reservation. |
| Member profile images | `client/src/pages/Teams/managers/MemberManager.tsx` | Uploads directly with the unsigned preset and a client-selected member-profile folder. The app flow is authenticated, but the Cloudinary request itself is public. |
| Church branding logos | `client/src/pages/Controller/AccountFormSections.tsx` | Uploads directly with the unsigned preset and a client-selected church folder. The application save is authorized separately; the provider upload is unsigned. |
| Local image cloud copies | `client/src/components/LocalImageUploadManager/LocalImageUploadManager.tsx` | Uses the signed media-storage intent and commit/cancel flow. Church ownership and quota accounting apply. |
| Video thumbnails | `client/src/hooks/useLocalVideoInputThumbnailPersistence.ts` | Uses the signed upload flow; no unsigned thumbnail path was found. |

The deployed unsigned preset was not inspected, and no preset was changed. Its restrictions cannot be confirmed from repository code. Anyone who knows the cloud and preset may be able to call an unrestricted preset outside the app; folder parameters alone are not an authorization boundary. The profile, branding, and temporary-conversion workflows were not redirected through Media storage because that would change folder/asset accounting and quota semantics. Provider-side preset review remains a security follow-up.

## 4. Media regression coverage

Focused automated checks passed for Cloudinary public URL generation and transformations, signed browser uploads, cancellation and cleanup, provider ownership/quota behavior, Canva imports, local media uploads, video thumbnail persistence, and image/background display. The focused client run was **20 suites / 386 tests passed**. Focused server coverage included `providerStorageService`, backfill guards, Canva service, destructive-route guards, auth/session guards, and volunteer/Firestore flows.

No live Cloudinary API integration or disposable provider asset was used during this audit. The operator reported that the replacement credentials previously worked with Master Admin and that an image upload succeeded; that report was not independently repeated here. Automated provider tests use mocks/emulators and do not prove the live account or preset configuration.

## 5. Release artifact secret scan

The web production build completed with Sentry upload disabled. Web source maps were not generated by the Heroku mode. The Electron renderer build generated source maps, but no Sentry upload token was present and publication was disabled.

The scan compared the current server-side Cloudinary key/secret and the legacy tracked client secret, in memory only. It also searched for Cloudinary environment-variable names. No values or variable-name strings were found in the generated web files, Electron renderer assets/source maps, or packaged `app.asar`. CSS contained no `javascript:alert(1)` fixture payload; common production utility classes remained present.

- Web: `client/dist` web output; no credential matches.
- Electron renderer: `client/dist-electron/renderer`; **630 files**, including **277 source maps**; no credential matches.
- Packaged Windows app: `client/dist/win-unpacked/resources/app.asar`; no credential matches.
- Installer: `client/dist/WorshipSync-Setup-2.41.2.exe`; built locally, not published.

The web build command was `npm run build:heroku --prefix client` with `VITE_API_BASE_PATH=/` and no Sentry token. The Windows package used `npm run electron:build:win --prefix client -- --publish never --config.directories.output=dist-phase71-electron`; after the successful build and scan, its generated files were placed under the ignored standard `client/dist` output directory. The first Electron attempt hit a Windows `EPERM` rename in the default output directory; the isolated-output build succeeded.

## 6. Production credential cutover checklist

1. Keep the replacement pair in server-side configuration only. Verify locally with the upload, `api.config()`, asset inspection, context update, and deletion operations required by the Master Admin key. The operator reports the local upload check already succeeded.
2. Set `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` together in Heroku as one controlled config change. Do not place either in a `VITE_` variable or client config.
3. Deploy/restart the server with the pair, then deploy the client build that has no browser secret. Deploy the Electron update separately if required.
4. In production smoke tests, verify signed upload, cancellation/failed-upload cleanup, commit/quota tracking, authorized deletion, image delivery, and Canva imports. Include an unauthorized and cross-church attempt.
5. Refresh installed PWAs and Electron clients where necessary.
6. Revoke/disable the old exposed Cloudinary key promptly after the replacement is confirmed. Verify the replacement remains functional after revocation and confirm the old key no longer works.

At source level, the Cloudinary client fix can be selected independently of the synchronization changes: it adds no schema or new route and reuses the existing signed API. The production branch must already contain compatible upload-intent, commit/cancel, and delete routes before deploying the client. The worktree is uncommitted, so no cherry-pickable commit was created.

## 7. Volunteer browser failure: root cause and correction

The local browser fixture serves the built operator app and API from one HTTPS origin. Vite loads `.env.local` in all modes, and shell environment variables override env-file values. On this workstation, the ignored `client/.env.local` set an absolute API base, so the built client sent bootstrap requests away from the fixture. The browser route aborted non-fixture requests; the page stayed on “Getting WorshipSync ready / Preparing your workspace…” and the local fixture did not receive `/api/auth/me`. This was a local build-configuration problem, not Firebase Auth recovery, service-worker startup, API host resolution in production, or a Firebase CLI version defect. Vite documents the env-file and priority behavior in its [environment and mode guide](https://vite.dev/guide/env-and-mode).

The CI browser-build step now explicitly sets `VITE_API_BASE_PATH: /`, which also prevents a developer-local override from making the fixture nondeterministic. The rebuilt fixture reached `/api/auth/me`, displayed “Alex Volunteer,” and completed the full browser flow. It passed under Node 24, Firebase CLI 14.4.0, and Java 17—the versions pinned by the repository workflow. No timeout was increased, authentication was not bypassed, and no assertion was weakened.

## 8. Production CSS source boundary

`client/src/index.css` now disables Tailwind’s automatic source discovery, registers `index.html` and the production JS/JSX/TS/TSX sources, and excludes test/spec files and test/mock/fixture directories. Tailwind v4 supports explicit `@source` registration, `source(none)`, and `@source not` exclusions in its [source detection guide](https://tailwindcss.com/docs/detecting-classes-in-source-files).

The web rebuild completed without the previous CSS parser warning. Both generated web CSS files retained common production classes, and neither web nor Electron renderer CSS included the fixture payload. Security fixtures and tests remain in the source tree and in the passing client suite.

## 9. Song V2 child-retention audit

Interactive editing in `client/src/utils/songPersistence.ts` calls `saveSongV2FromBaseline`, whose write plan calls `buildSteps(plan, false)`. Durable autosave recovery uses the baseline-aware path as well. The low-level `saveSongV2` still defaults to physical removal through `buildSteps(plan)`, but it has no production interactive or recovery caller; its current uses are focused tests/tooling. No normal editor bypass was found, so no writer change was needed.

For live roots, orphan reconciliation does not delete unreferenced children, the cleanup queue retains children while the root is live, and hydration follows only the winning manifest’s references. Normal `deleteSong` defers Song V2 deletion; the explicit post-validation whole-song cleanup path records discovery, tombstones the root, then reconciles the bounded queue and legacy document. Migration/retry and arrangement/slide deletion entry points showed no live-root physical-delete bypass. Losing historical branches are not retired automatically.

Existing regression coverage passed in `songV2Writer.indexedDb`, concurrent-editing, and durable autosave-recovery tests. Retained unreferenced children increase storage and replication volume until whole-song deletion; this remains accepted for now.

## 10. Automated verification

| Check | Result |
| --- | --- |
| Focused client media, Canva, Song V2, and display regressions | **PASS** — 20 suites, 386 tests |
| Full client suite, four workers | **PASS** — 839 suites, 10,159 tests (2 more tests than Phase 7) |
| Focused server regressions | **PASS** — 161 passed, 1 skipped |
| Volunteer HTTPS browser/Firestore fixture | **PASS** — one test, full journey completed |
| Full server suite, clean rerun on Node 24 / Firebase CLI 14.4 / Java 17 | **PASS** — 1,565 passed, 0 failed, 23 skipped (1,588 total) |
| Client strict lint | **PASS** |
| TypeScript type check | **PASS** |
| Web production build | **PASS** |
| Windows Electron build, publish disabled | **PASS** |
| Artifact secret and fixture scan | **PASS** — no Cloudinary value/name matches; fixture payload absent |
| `git diff --check` | **PASS** |

The first full server run on the same pinned stack had **1,542 passed, 23 failed, 23 skipped**. Failures clustered around emulator resets and transaction contention. The affected notification and volunteer files passed in focused isolation, and a clean full rerun then passed all 1,565 runnable tests. Treat the first run as a transient emulator/test-order failure observed locally, not as proof of a persistent application defect; no arbitrary retry or timeout was added to product tests.

## 11. Remaining staging acceptance checks

No staging deploy, Firebase rules change, production database operation, Cloudinary asset change, or credential revocation was performed. Run these checks in staging:

1. **RTDB credits parent permissions:** verify only authorized same-church controllers can read/commit `/churchData/{churchId}/credits`; viewers and cross-church users are denied. Display clients can read `publishedList` but cannot write it. Test malformed payloads, stale/out-of-order tickets, and ensure no broad church-root permission was introduced.
2. **Automatic credits sync:** change saved credits on a controller and confirm displays update without manual publishing or a redundant second local save.
3. **Empty/no-op writes:** publish empty credits and repeat an unchanged publish; verify there is no unnecessary parent transaction or sequence increment.
4. **Viewer/cross-church denial:** test both reads and writes with viewer-only and wrong-church accounts, including direct requests rather than UI-only checks.
5. **Mixed-version publishers:** refresh older clients that do not use sequence tickets before enabling multiple active publishers. Then verify ticket order, stale publisher rejection, and display refresh with two current clients.
6. **Older Song V2 clients:** do not co-enable clients that still physically delete live-root children. Refresh them first, then test one offline old client only in an isolated staging fixture and confirm no live manifest can point at a physically missing child.
7. **Android fresh and warm sync:** install the PWA on the target tablet with a clean staging account; capture first sync and cold-restart warm sync, errors, long tasks, memory, and crash/ANR behavior. Keep any profile with unsynced work intact.
8. **Electron/presentation:** install the local candidate against staging; test controller edits, projector, monitor, stream, overlays, image/video backgrounds, OBS capture, transitions, reconnect, and recovery after controller restart.
9. **Cross-client Song V2 recovery:** test independent edits, same-slide edits, arrangements, generated slides, reorder/removal, offline save, lost acknowledgement, cancellation/reconnect, and account/church switches. Confirm each winning manifest hydrates.

Deploy the server/configuration first, then web clients, then Electron. Refresh old PWA/Electron clients before enabling multiple credits publishers or relying on Song V2 child retention. Record build ID, app/device versions, fresh/warm results, diagnostics, and permission outcomes.

## 12. Change scope and final state

The implementation changes are limited to client credential removal already present in the user’s worktree, the CSS source boundary, and a deterministic browser-fixture build setting. No database schema, quota policy, deployed preset, Firebase rule, production media, sync architecture, or Git history was changed. No commit, push, deploy, publish, or release was made.

Remaining blockers are provider-side verification of unsigned preset restrictions, manual credential cutover and old-key revocation, and staging/physical-device acceptance. Production must not be marked secure or ready until those items are complete.
