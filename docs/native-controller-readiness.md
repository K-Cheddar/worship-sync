# Native controller readiness

This matrix separates client code support from runtime evidence. “Verified” below means an automated test or the specific emulator observation listed; it does not imply a complete live-service verification.

## Capability matrix

| Area | Status | Current behavior and evidence |
| --- | --- | --- |
| Presentation Controller route and Home entry | Supported and emulator smoke verified | Native route access and Home navigation are enabled. The updated API 37 emulator opened the Presentation Controller, displayed its service-plan/outline panel, and showed a synced status. An existing `Test Presentation` outline was selected and its slides were sent to the paired desktop Projector. Outline editing and saving remain unverified. |
| Controller profile registry | Supported; emulator registry load observed | Native Home displayed Presentation, Overlays, and Visual Technician profiles, and the Presentation Controller opened. Profile-specific assignment has automated coverage; switching profiles with a connected remote display remains unverified. |
| Display output metadata | Supported; emulator output list observed | The controller output drawer displayed Projector, Monitor, and Stream entries on native. Output registry synchronization remains independent of native display launching; switching profile-specific assignments remains unverified. |
| Firebase presentation subscriptions and timers | Partially verified | The native controller connected and published slide selections to the remote Projector, confirming the specific presentation subscription/publication path. Live state listeners and `TimerManager` start on controller, overlay, auxiliary-controller, Current Service, and service-plan routes. They detach on ordinary native routes; route-change and stale-callback behavior has focused tests. Timer publication remains unverified. |
| Remote output control | Supported; basic emulator-to-desktop path verified | On the user-confirmed isolated Demo test church, Android sent Page 4 and Page 5 from the existing `Test Presentation` outline to the desktop Electron Projector. The remote display changed for each selection; switching back to Page 4 reversed navigation. The Projector was then cleared through its per-output control, verified blank, and deselected so the controller was left idle. Song, scripture, timer, background, profile-switch, auxiliary-output, and concurrent-controller workflows remain unverified. |
| Overlay Controller | Implemented; awaiting device verification | Existing route, overlay state, and publication code are available on native. Overlay creation, update, and clear have not been exercised against a remote output on Android. |
| Dynamically configured auxiliary controllers | Implemented; awaiting device verification | Registry profiles and auxiliary routes are enabled. Profile selection, separate outline scope, and independent output control have automated coverage but no Android end-to-end result yet. |
| In-controller output preview | Partially supported; local-source fallback observed | Shared preview components remain available, but the Current Service Workspace hides its display-preview section while native display launching is disabled. In the Presentation Controller, an existing local video showed the `Local source on another device` fallback. Native playback, cloud fallback, and general output-preview rendering remain unverified. |
| Launch projector, monitor, stream, or board display on the Android device | Intentionally deferred | The `displayOutputs` capability remains false on native. These routes continue to fall back to Home. The controller toolbar now applies the same capability gate to local display-launch actions. |
| Electron display-window management | Unsupported on native | Window placement, discovery, capture-source management, and media-cache calls depend on `window.electronAPI`. They remain Electron-only. |
| Standalone Song Library | Supported; automated tests and emulator navigation smoke | Home's Song Library card opened the independent song list and a song detail view on Android. No song was edited, and no outline action was used. |
| Native Google/Microsoft sign-in | Intentionally deferred | A system-browser and app-link return flow is still needed. |

## Media behavior

| Media type or operation | Native behavior | Limitation |
| --- | --- | --- |
| Static remote images | Shared WebView renders the original remote URL; Electron-only local path resolution is skipped. | Requires reachable media URL and compatible server CORS. Android runtime playback/rendering has not been checked here. |
| Cloud-hosted video and video backgrounds | Controllers can publish the shared cloud-media reference for another display to resolve. | Autoplay, codec, CORS, DRM, and remote-display playback remain dependent on the destination browser/device. No Android-to-desktop playback test has been completed. |
| Electron media download/cache | Not available on native | `getLocalMediaPath`, `syncMediaCache`, and `ensureMediaCached` are guarded by `window.electronAPI`; native uses network URLs instead. |
| Local video file references | The Android controller displayed the existing local-video ownership fallback. | Playback on the owning Android device, cloud fallback, WebView persistence, large-file memory use, and codec support are unverified. Browser uploads are capped at 500 MB when no Electron API is present. |
| Desktop/USB video capture | Not available on native | The capture host and saved Electron capture-source IDs are Electron-specific. No native capture port is part of this phase. |

## Startup behavior

Native Home keeps only the compact controller-profile and display-output registries plus shared service-time synchronization. The heavier presentation subscriptions and timer manager mount only on controller or service-workflow routes. Web and Electron preserve their existing always-on runtime. Leaving a native controller tears down its presentation listeners; a generation check ignores stale callbacks after the route changes.

The change does not alter SQLite ownership, PouchDB adapter patches, query limits, replication budgets, pagination, secure credential storage, offline behavior, or Song V2 conflict handling.

## Current emulator evidence

- Device: Android Studio Medium Phone, API 37, x86_64 emulator.
- User confirmed that the logged-in emulator is an isolated test church.
- The branch's debug APK was installed in place over version `2.41.2`, with the existing debug signing identity. App data was neither cleared nor uninstalled. The app version remains `2.41.2`, so this was not a version-increment upgrade test.
- The Presentation Controller and its outline/service-plan panel opened. The emulator showed `Synced` as `KCTester`; the desktop Electron session also showed `Synced` in the Demo church with two active sessions. The existing `Test Presentation` outline's Page 4 and Page 5 were selected from Android and observed on the desktop Projector. Returning to Page 4 reversed the remote slide change. The Projector was cleared individually, verified blank, and deselected; Monitor and Stream were not cleared. The Projector remains blank with no live slide active. Returning to Home worked, and Home's standalone Song Library card opened the song list and a song details view. No song or outline edits or saves were made.
- The editor preview for the existing local `World Pathfinder Day Video` item displayed `Local source on another device`, matching the existing unavailable-local-source contract. No video playback was tested.
- During later editor/create-item navigation the controller intermittently showed `Sync is reconnecting. New changes may be delayed.` It returned to `Synced` without a manual reconnect. No request-level sanitized diagnostics were collected, so the cause (Firebase, CouchDB session renewal, Android proxy, TLS, or another network failure) is unresolved. The test item draft was not saved, and no outline edit was persisted.
- A single controller-screen memory sample reported Java heap 14,504 KB used / 37,044 KB max, native heap 21,496 KB, total PSS 131,628 KB, and total RSS 304,944 KB. This is not a before/after or settled performance comparison.
- No physical ARM64 phone is attached. Song/scripture/timer/background publication, output-profile switching, concurrent controller updates, outline edits/saves, comparative memory/performance measurements, and upgrade/data-preservation checks remain outstanding.

## Readiness gate

Implementation and focused automated coverage are in place, and basic live slide selection, reverse navigation, and per-output clearing have been observed on the test Projector. Runtime/release readiness remains incomplete until representative outline edit/save, song/scripture/timer/background, profile-switch, auxiliary-output, and concurrency workflows are exercised; the intermittent reconnect behavior is attributed with sanitized request diagnostics; memory is measured before/during/after controller use; a version-increment upgrade is checked; and a signed internal APK is built from explicitly verified test-backend configuration. The `Synced` indicators establish connected session status, while the live-slide observations establish only the specific Projector path described above. Official distribution stays disabled until the permanent signing identity, deployed auth mode, and documented CouchDB security rollout are complete.
