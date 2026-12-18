# Aggregate test commands

Run these commands from the repository root:

| Command | Includes |
| --- | --- |
| `npm run test:quick` | The existing `npm run checks` pipeline: server tests, client Jest tests, ESLint, and TypeScript checking. It does not run browser E2E suites. |
| `npm run test:e2e:all` | The three authenticated Playwright suites and every standalone client browser suite listed below. It runs E2E only. |
| `npm run test:e2e:critical` | Three isolated Controller, Projector, and Monitor journeys plus one publication-utility integration test using local Firebase Auth and Realtime Database emulators. It does not use the saved church account or live services. |
| `npm run test:all` | Quick checks followed by all E2E suites, even if the quick checks fail. |

The aggregates run sequentially. A failed suite does not stop later suites. Each attempted suite has a status and duration in the final report. Failed and skipped suites are listed at the end. The process exits unsuccessfully if a check or suite fails, or if a required suite cannot run because a prerequisite is missing.

## GitHub Actions checks

Every pull request and manual `Checks` run uses the same four ordinary Jest shards; CI does not collect or enforce coverage. Concurrency cancels stale pushes for the same branch, stale runs for the same PR, and older manual runs for the same ref. Event-specific groups keep manual runs independent from automated push and PR validation. The final required status remains **`npm run checks`** and aggregates all four client shards, server tests, lint/type checking, and Heroku and Electron builds. Local coverage commands remain available for development.

The emulator jobs use Node 24, Eclipse Temurin Java 21, and Firebase CLI `14.4.0` with the isolated `demo-worshipsync` project. The Firestore job sets `FIRESTORE_EMULATOR_REQUIRED=true`; its admin transaction and Teams integration tests fail when the emulator is missing instead of silently skipping. Keep `.github/scripts/verify-checks-status.test.cjs` aligned with this toolchain and `.github/workflows/checks.yml`.

## E2E inventory and individual commands

`test:e2e:all` runs these suites once each, in this order:

| Suite | Individual command |
| --- | --- |
| Smoke / navigation | `npm run test:e2e:smoke` |
| Scheduling workflows | `npm run test:e2e:scheduling` |
| Presentation Controller | `npm run test:e2e:controller` |
| Account responsive navigation | `npm run test:e2e:responsive-navigation --prefix client` |
| Home launcher | `npm run test:e2e:home-launcher --prefix client` |
| Home navigation | `npm run test:e2e:home-navigation --prefix client` |
| Mobile board controller | `npm run test:e2e:board-controller-mobile --prefix client` |
| Mobile modal behavior | `npm run test:e2e:modal-mobile-focus --prefix client` |
| Scheduling quick-member workflow | `npm run test:e2e:schedule-quick-member --prefix client` |
| My Schedule cards | `npm run test:e2e:my-schedule-cards --prefix client` |
| Service-plan refresh | `npm run test:e2e:service-plan-refresh --prefix client` |
| Unavailable-source thumbnail layering | `npm run test:e2e:unavailable-source-thumbnail --prefix client` |
| Availability workspace | `npm run test:e2e:availability-workspace --prefix client` |
| Team availability intake | `npm run test:e2e:team-availability-intake --prefix client` |
| Schedule shadow-chip layout | `npm run test:e2e:schedule-shadow-chip-layout --prefix client` |
| Resources responsive | `npm run test:e2e:resources-responsive --prefix client` |
| Teams responsive navigation | `npm run test:e2e:teams-responsive-navigation --prefix client` |
| Teams responsive-navigation smoke | `npm run test:e2e:responsive-navigation:smoke --prefix client` |
| Schedules performance | `npm run test:e2e:schedules-performance --prefix client` |
| Schedule staffing responsive | `npm run test:e2e:schedule-staffing-responsive --prefix client` |

The existing `npm run test:e2e:browser --prefix client` alias still runs Account responsive navigation, mobile board controller, and schedule quick-member. The aggregate invokes each once by its standalone command. `run-browser-suite.mjs`, Playwright setup, and fixture-management or policy scripts are utilities or safeguards, not independent browser suites.

Two commands are intentionally manual and are not in `test:e2e:all`:

| Check | Individual command | Why separate |
| --- | --- | --- |
| Credits storage sharing | `npm run test:e2e:credits-storage-sharing --prefix client` | Raw PouchDB fixture across Chromium and Electron storage partitions; it does not boot WorshipSync. |
| Local video sharing | `npm run test:e2e:local-video-sharing --prefix client` | Native Electron/Chromium capture acceptance check with platform media requirements. |

The full command-to-status map is checked by `npm run test:aggregate-runner`. See [coverage inventory](coverage-inventory.md) for covered behaviors, known gaps, and the isolated critical suite rollout state.

## Prerequisites

- Install dependencies at the repository root and in `client/`, and install Playwright Chromium. See [client browser test setup](../../client/e2e/README.md).
- Use the repository Node version from `.nvmrc` (Node 24); the existing focused client browser checks explicitly require Node 24.
- `test:quick` needs the same environment as `npm run checks`.
- Authenticated suites require a running local renderer/API at a valid `E2E_BASE_URL`, `E2E_TEST_EMAIL`, and the existing saved browser state at `playwright/.auth/worshipsync-user.json`. The aggregate checks that Chromium can launch, the configured target responds, and the saved state is present before those suites run. It does not start a server or deployment.
- The built-in church identity is `demo`; `E2E_DEMO_CHURCH_ID` is not required. If the deprecated variable is supplied, it must equal `demo`; smoke and scheduling are skipped if it names another church.
- The authenticated demo account needs application access for the workflows selected by `test:e2e:all`. The runner reads `/api/auth/me` in a saved-session browser context, checks Home and workspace navigation, and reports permission prerequisites before the affected suites. It blocks non-read API requests during this inspection and never changes account permissions.
- To configure the dedicated account using WorshipSync's existing controls, open **Account → People**, find the test account, choose **Edit access**, and save only the required access levels. Keep its role as **Member**. Smoke/navigation needs **Global Teams access: Edit** (it opens team and member editors) and **Service access: View**; controller navigation also needs operator-controller access and an enabled Presentation Controller profile. The Presentation Controller E2E suite needs **Controller access: Full** because it edits its outline and songs. Scheduling alone can use **Global Teams access: Edit** or a per-team **Edit** scope for `e2e-scheduling-2a97516c354b6884` (`WorshipSync E2E Scheduling`). Existing admin access also satisfies these requirements, but the test setup does not grant it.
- Scheduling additionally needs the existing Firebase Admin configuration (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, and `FIREBASE_DATABASE_URL`). The runner checks permission on the reserved team before launching the suite, and the scheduling fixture repeats the authenticated `demo` identity and exact edit-scope assertion before fixture writes. Missing credentials skip only that suite; the runner does not create a church or grant access.
- Client browser suites use their local browser fixtures and need the ports each fixture reserves to be free. The aggregate executes them one at a time.
- The isolated critical suite pins Node.js 24.x, Java 21.x, Firebase CLI 15.13.0, CouchDB 3.5.3, and the repository Playwright Chromium build. Install the Firebase CLI once with `npm install --global firebase-tools@15.13.0`, download the Realtime Database emulator once with `firebase setup:emulators:database`, and pull the container image with `docker pull couchdb:3.5.3`. On Windows PowerShell, use `npm.cmd` and `firebase.cmd`; Java 21 must be on `PATH` or under the supported Eclipse Adoptium / Java installation folders. The optional GitHub Actions workflow installs these pinned prerequisites on its fresh Linux runner. The suite never downloads dependencies during ordinary local execution: it checks the CLI version, cached emulator, Docker engine, and image, starts fresh Auth and Realtime Database emulators on loopback, and fails closed when a prerequisite is missing. Run artifacts are retained under `artifacts/test-critical/<run-id>/`; raw temporary emulator configuration and Playwright results are removed during cleanup.

- Ordinary `test:server` runs are always hermetic: developer Firebase Admin and provider credentials are removed, dotenv reads a runner-owned empty file, and only a loopback Firestore emulator address is retained. Authenticated E2E and staging integration workflows remain separate from this test command.

## Authentication and fixture safety

Before authenticated suites, the runner executes `npm run test:e2e:auth:validate`, which selects only Playwright's existing `setup` project. That code validates and safely reuses the saved session, including its existing silent recovery path. If validation fails or needs an email code, the authenticated suites are reported as skipped with a prerequisite failure. No password sign-in, verification email, MailSlurp request, or SMS/invitation/notification is attempted. The aggregate excludes both `test:e2e:auth` and the explicit `test:e2e:auth:refresh` workflow. The authenticated Playwright projects keep their own setup dependencies and browser safety guards.

Scheduling and Presentation Controller continue using their existing ownership markers and `finally` cleanup. Cleanup failures fail the suite and are included in its log. A hard process interruption may bypass `finally`; inspect the manifest under `playwright/.fixtures/` and use the existing inventory tools before any manual recovery. The aggregate never performs cleanup recovery or removes ambiguous records.

The isolated critical suite owns a fresh emulator project namespace, synthetic local identities, and short-lived browser contexts. It uses a disposable real CouchDB 3.5.3 container plus local Auth and RTDB emulators. It has no email, SMS, cloud upload, analytics, production Firebase credentials, or non-loopback browser access. It blocks and reports unexpected browser egress and retains sanitized startup/test diagnostics. A parent wrapper removes the runner-owned Windows temp directory after the worker exits. Three consecutive local full-suite runs passed on 2026-12-03; cleanup passed each time. The optional manually dispatched workflow [`Optional Critical E2E`](../../.github/workflows/critical-e2e-optional.yml) uses the same pinned runtime versions and isolated services, uploads sanitized reports, and is not part of the required `checks` status. Keep the critical suite opt-in until the optional CI workflow has also been exercised on the supported CI runner.

## Results and troubleshooting

The console report shows every E2E suite, including suites skipped by preflight, with `PASS`, `FAIL`, or `SKIPPED` and its duration. It prints failed suites and skipped suites separately at the end. Detailed, credential-redacted logs for each aggregate run and its `summary.json` are saved under `test-results/aggregate/<run-id>/`. The existing Playwright HTML report remains available through `npm run test:e2e:report`; it represents the latest Playwright invocation, while aggregate logs retain output from all suites.

If a suite fails, review its log and the suite's existing fixture diagnostics. Later unrelated suites still run. When a shared workflow prerequisite is missing, the preflight reports its specific cause once and marks dependent suites `SKIPPED`; cleanup errors are never treated as passes.
