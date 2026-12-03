# WorshipSync E2E coverage inventory

This inventory describes the `in-progress` branch and separates checks by how they execute. The root `test:e2e:all` aggregate contains 21 suites: 3 authenticated root Playwright suites and 18 standalone client browser suites. `test:e2e:critical` is a separate opt-in emulator-backed suite. The aggregate consistency test verifies command registration and status. Update this inventory when adding or moving a suite.

The critical journeys and their harness are implemented, but their browser execution is not yet validated. On the current development machine, the command correctly fails closed because Node 24 and Java are unavailable. The three journey runs and the requested cold/warm consecutive run measurements remain outstanding.

## Current coverage

| Area | Existing coverage | Boundary and remaining work |
| --- | --- | --- |
| Authentication and bootstrap | `test:e2e:smoke`, `test:e2e:controller`, `test:e2e:scheduling`; auth policy/refresh suites; server auth lifecycle, recovery, device pairing, request policy and bootstrap tests | Browser suites depend on a saved demo account. They do not cover isolated real multi-user credentials in Firebase emulators; critical E2E adds a synthetic local account path. |
| Presentation Controller | Authenticated `test:e2e:controller` covers song search/details, outline operations, live preview, slide navigation, rapid song switching, and related display/output state. Store and publication Jest tests cover state updates. | Existing browser runtime suppresses live RTDB writes and is deliberately not reused for integration publication. Independent authenticated projector windows and real subscriptions are the critical E2E target. |
| Schedule and service-plan workflows | Authenticated scheduling; quick-member, My Schedule, service-plan refresh, public viewer efficiency, schedule performance and staffing responsiveness; server/Firestore transaction tests | The authenticated scheduling suite writes its owned demo fixtures. Service plan import, full service lifecycle, and complex concurrent operator workflows need broader coverage. |
| Teams and availability | Availability workspace, team availability intake, responsive Teams navigation; server authorization and availability tests | Multi-controller concurrency and organization-wide permissions need further browser-level coverage. |
| Navigation and responsive UI | Smoke/navigation, launcher/home, account navigation, mobile board, mobile modal, resources, thumbnails, schedule layout | Native Electron UI journeys and device-matrix visual review are not broadly covered. |
| Display and media | Controller preview assertions, display window unit/integration tests, stream/monitor settings unit and RTDB emulator tests, local video capture acceptance | Full-window controller-to-projector RTDB publication and offline/rejoin browser behavior are covered by opt-in critical E2E, not the saved-account aggregate. Media uploads/provider integrations remain intentionally outside isolated E2E. |
| Storage and persistence | PouchDB, IndexedDB, store and replication unit/integration tests; manual Chromium/Electron credits-storage fixture | The manual credits check is a raw PouchDB storage fixture, not an app test. It remains separately runnable and is not included in the browser aggregate. |
| Availability/publication isolation | RTDB emulator tests for monitor-settings publication ordering; Firestore transaction tests for schedule ownership and cleanup | The new critical suite exercises local Auth and RTDB in separate app contexts. Emulator coverage must remain isolated from production credentials. |

## Aggregate ownership

`test:e2e:all` runs three authenticated suites (`smoke`, `scheduling`, `controller`) and the 18 client scripts in `scripts/run-test-aggregate.mjs`. Every client `test:e2e:*` script maps exactly once to either the aggregate or manual inventory; the alias `test:e2e:browser` is not counted separately because it repeats member suites. The manual inventory has two checks: raw credits storage sharing and native local-video sharing.

Do not add incomplete or unstable suites to the required CI status. `test:quick` and `test:all` keep their established behavior. The isolated critical command has its own prerequisite checks and reporting.

## Phase 1 critical journeys

The opt-in critical command uses independent Playwright contexts with browser-local IndexedDB, a synthetic server identity, and fresh loopback Auth and Realtime Database emulators. Its three journeys cover:

1. A controller publishes multiple slides through the live projector path; an independent projector window receives them and survives reload from persisted RTDB state. Turning Live off stops subsequent slide changes from replacing the persisted projector state.
2. Two controllers reserve and publish monitor-setting updates in a controlled stale-writer interleaving; the newer RTDB transaction remains authoritative and unrelated fields survive.
3. A projector window disconnects while the controller publishes; after the display reconnects it converges to persisted state, and a new late-joining display reads the same value.

The harness uses actual app Auth bootstrap and RTDB subscribe/write code. A narrow local Couch-compatible fixture stands in for content-database sync, which is outside these RTDB publication journeys. Fixtures are synthetic and owned by one run. The harness blocks non-loopback requests and does not enable real email, SMS, uploads, analytics, or provider integrations.

Run the focused command and each journey separately while developing:

```powershell
npm.cmd run test:e2e:critical
npm.cmd run test:e2e:critical -- --grep "Journey 1"
npm.cmd run test:e2e:critical -- --grep "Journey 2"
npm.cmd run test:e2e:critical -- --grep "Journey 3"
```

Before proposing CI enforcement, run each journey individually, then three complete consecutive invocations on a cold and warm setup. Record exact counts and times in the verification report. A missing Java runtime, Firebase CLI, browser, port, or emulator startup is a failure, never a skip or a pass.

## Phase 2 backlog

- Song V2 editing, alternate arrangements, and content change propagation between independent controllers.
- Current Service workspace and service-plan lifecycle, including refresh, import, publish, and ownership-safe cleanup.
- Permission and tenant-isolation journeys for human, workstation, and display sessions.
- Cross-client content recovery after concurrent edits and browser reload.

## Phase 3 backlog

- Credits and timers, monitor/overlay settings, and output routing across projector, monitor, and stream.
- Image/video media playback, local capture handoff, and uploads using explicitly isolated provider substitutes.
- Offline writes, reconnect, late join, and conflict visibility across more than the critical presentation paths.
- Availability and scheduling ownership, responsive browser/device coverage, and native Electron/PWA acceptance.
