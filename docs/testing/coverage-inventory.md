# WorshipSync E2E coverage inventory

This inventory describes the `in-progress` branch and separates checks by how they execute. The root `test:e2e:all` aggregate contains 21 suites: 3 authenticated root Playwright suites and 18 standalone client browser suites. `test:e2e:critical` is a separate opt-in emulator-backed suite. The aggregate consistency test verifies command registration and status. Update this inventory when adding or moving a suite.

Phase 1B critical E2E validation passed locally on 2026-12-03 with Node 24.12.0, Firebase CLI 15.13.0, Java 21.0.13.1, Docker 29.10.1, CouchDB 3.5.3, and Playwright 1.64.0. The three user-facing journeys and the publication utility integration passed in three consecutive complete runs. The full suite took 88.7, 89.1, and 88.8 seconds. All three runs reported successful cleanup. Repository quick checks remain blocked by one unrelated client portal test failure, recorded below.

## Current coverage

| Area | Existing coverage | Boundary and remaining work |
| --- | --- | --- |
| Authentication and bootstrap | `test:e2e:smoke`, `test:e2e:controller`, `test:e2e:scheduling`; auth policy/refresh suites; server auth lifecycle, recovery, device pairing, request policy and bootstrap tests | Browser suites depend on a saved demo account. They do not cover isolated real multi-user credentials in Firebase emulators; critical E2E adds a synthetic local account path. |
| Presentation Controller | Authenticated `test:e2e:controller` covers song search/details, outline operations, live preview, slide navigation, rapid song switching, and related display/output state. Store and publication Jest tests cover state updates. | Existing browser runtime suppresses live RTDB writes and is deliberately not reused for integration publication. Independent authenticated projector windows and real subscriptions are the critical E2E target. |
| Schedule and service-plan workflows | Authenticated scheduling; quick-member, My Schedule, service-plan refresh, public viewer efficiency, schedule performance and staffing responsiveness; server/Firestore transaction tests | The authenticated scheduling suite writes its owned demo fixtures. Service plan import, full service lifecycle, and complex concurrent operator workflows need broader coverage. |
| Teams and availability | Availability workspace, team availability intake, responsive Teams navigation; server authorization and availability tests | Multi-controller concurrency and organization-wide permissions need further browser-level coverage. |
| Navigation and responsive UI | Smoke/navigation, launcher/home, account navigation, mobile board, mobile modal, resources, thumbnails, schedule layout | Native Electron UI journeys and device-matrix visual review are not broadly covered. |
| Display and media | Controller preview assertions, display window unit/integration tests, stream/monitor settings unit and RTDB emulator tests, local video capture acceptance; critical E2E now covers Controller-to-Projector publication, Controller/Monitor settings convergence, and RTDB reconnect/late join | The critical browser journeys passed three consecutive complete runs using real app interfaces and isolated services. Media uploads/provider integrations remain intentionally outside isolated E2E. |
| Storage and persistence | PouchDB, IndexedDB, store and replication unit/integration tests; manual Chromium/Electron credits-storage fixture | The manual credits check is a raw PouchDB storage fixture, not an app test. It remains separately runnable and is not included in the browser aggregate. |
| Availability/publication isolation | RTDB emulator tests for monitor-settings publication ordering; Firestore transaction tests for schedule ownership and cleanup | The new critical suite exercises local Auth and RTDB in separate app contexts. Emulator coverage must remain isolated from production credentials. |

## Aggregate ownership

`test:e2e:all` runs three authenticated suites (`smoke`, `scheduling`, `controller`) and the 18 client scripts in `scripts/run-test-aggregate.mjs`. Every client `test:e2e:*` script maps exactly once to either the aggregate or manual inventory; the alias `test:e2e:browser` is not counted separately because it repeats member suites. The manual inventory has two checks: raw credits storage sharing and native local-video sharing.

Do not add incomplete or unstable suites to the required CI status. `test:quick` and `test:all` keep their established behavior. The isolated critical command has its own prerequisite checks and reporting.

## Phase 1 critical journeys

The opt-in critical command uses independent Playwright contexts with browser-local IndexedDB, a synthetic server identity, and fresh loopback Auth and Realtime Database emulators. Its intended journeys are:

1. A controller publishes multiple slides through the live projector path; an independent projector window receives them and survives reload from persisted RTDB state. Turning Live off stops subsequent slide changes from replacing the persisted projector state.
2. Two real controllers update the supported Monitor clock setting and independent paired Monitor screens render and reload the saved value. A separately named publication-utility integration test exercises the existing RTDB sequence guard with delayed stale writes; it does not stand in for the Controller UI journey.
3. A projector window disconnects while the controller publishes; after the display reconnects it converges to persisted state, and a new late-joining display reads the same value.

The harness uses normal application routes, real app Auth bootstrap, and RTDB subscribe/write code. Content and Bible documents are seeded once in the isolated remote databases and obtained by each browser through normal replication. The runner starts a disposable real CouchDB 3.5.3 container for the app's PouchDB replication path. The suite does not yet assert concurrent CouchDB revision-conflict selection; its publication utility integration covers stale RTDB sequence ordering separately. Fixtures are synthetic and owned by one run. Browser HTTP and WebSocket requests are restricted to the loopback app and emulators; no unexpected browser egress was recorded in the successful runs. The harness does not enable real email, SMS, uploads, analytics, or provider integrations.

Run the focused command and each journey separately while developing:

```powershell
npm.cmd run test:e2e:critical
npm.cmd run test:e2e:critical -- --grep "Journey 1"
npm.cmd run test:e2e:critical -- --grep "Journey 2"
npm.cmd run test:e2e:critical -- --grep "Journey 3"
```

Each journey was run individually and then the full suite passed three times consecutively. The optional manually dispatched GitHub Actions workflow is [`critical-e2e-optional.yml`](../../.github/workflows/critical-e2e-optional.yml); it uses the supported Node, Java, Firebase CLI, and local services. It does not feed the required `checks` status. A missing Java runtime, Firebase CLI, browser, port, or emulator startup is a failure, never a skip or a pass.

### Phase 1B verification record

| Run | Report | Result | Tests | Total | CouchDB | Firebase emulators | App/Vite | Playwright | Cleanup |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `2026-12-03T21-36-14-614Z-129940` | Passed | 4/4 | 88.7 s | 1.6 s | 10.2 s | 2.5 s | 58.6 s | Passed |
| 2 | `2026-12-03T21-37-50-777Z-87464` | Passed | 4/4 | 89.1 s | 1.6 s | 9.8 s | 2.3 s | 59.6 s | Passed |
| 3 | `2026-12-03T21-39-27-773Z-31712` | Passed | 4/4 | 88.8 s | 1.7 s | 10.5 s | 2.5 s | 58.2 s | Passed |

These were consecutive process-start observations with dependencies and emulator binaries already cached, not clean-machine installation times. Retained sanitized reports are under `artifacts/test-critical/2026-12-03T21-36-14-614Z-129940/`, `artifacts/test-critical/2026-12-03T21-37-50-777Z-87464/`, and `artifacts/test-critical/2026-12-03T21-39-27-773Z-31712/`. Each includes `summary.json`, `preflight.json`, per-test metrics, and sanitized logs.

The latest shared browser preflight took 15.4 seconds and recorded 0.64 seconds for fixture provisioning, 14.08 seconds for Controller initialization, and 1.34 seconds for the independent Projector. Across the three full runs, Journey 1 took 6.8–7.0 seconds, Journey 2 took 16.1–16.4 seconds, the separately classified publication utility integration took 6.8–7.0 seconds, and Journey 3 took 11.2–12.0 seconds. The isolated app/Vite server became ready in 2.3–2.5 seconds; this dev-server measurement includes startup, while dependency optimization is not reported as a separate stage. The harness does not run a production build.

A later invocation failed closed at the Docker engine availability check before starting services: 0 tests ran, all three journeys were blocked, and wrapper cleanup passed (`artifacts/test-critical/2026-12-03T21-47-15-784Z-64156/`). Eleven older, inactive harness temp directories from earlier attempts were verified to contain only runner-generated paths and removed. The engine was unavailable for a controlled SIGINT-during-run check, so active-interruption cleanup remains unverified.

The separate `npm run test:quick` check reached the client Jest suite after the hermetic server tests passed. Jest initially discovered the Playwright critical spec; the Jest config now excludes that directory. On the corrected run, 10,240 client tests passed and one existing `src/public/PublicApp.portal.test.tsx` case failed because the portal stayed in its loading state. Running that file alone reproduced the same failure (11 passed, 1 failed). Client lint and TypeScript checks passed separately. The unrelated portal failure remains open and prevents a clean `test:quick` result.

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
