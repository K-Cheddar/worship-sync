# Active-Stream Authorization Containment

**Updated:** 2026-12-03 (America/New_York)
**Status:** Source implementation present; emulator, load, browser, and deployment verification remain incomplete.

## Before behavior

`GET /api/churches/:churchId/teams/stream` checked broad Teams access only at admission. The process-local stream registry then broadcast complete schedule documents and other producer payloads until the socket closed. A revoked member or workstation could continue receiving later changes; another server instance could not notify the local registry.

## Implemented source behavior

- The route requires an authenticated app session and a matching church at admission. It makes an uncached authorization call to `requireBroadTeamsViewSession`, which reloads current human membership or workstation state.
- Every Teams invalidation is authorized immediately before delivery. A fresh membership/device lookup failure denies access, sends only `access-revoked`, closes the stream, and removes its subscriber record.
- A 25-second heartbeat also revalidates current access. Connections are closed after 15 minutes to bound the lifetime and force new admission.
- Teams SSE carries only `{type:"teams-data-changed", scope}`. It does not include schedule IDs, assignments, volunteer data, private notes, contact fields, service-plan content, or producer payloads. Service Plans keeps its separate plan-key channel.
- Firestore provides cross-instance delivery through one opaque revision document per church and a snapshot listener only while that process has an active Teams subscriber for that church. Event bursts are coalesced for 100 ms into one transaction; mixed scopes become `all`. The revision document contains only the church ID, revision, instance ID, scope, and update time.
- Teams and Controller clients refresh current data through existing authorized REST projections, not the stream payload. The Teams view debounces refresh by 300 ms, deduplicates an in-flight bootstrap, coalesces further invalidations, and hydrates only the selected schedule through the authorized detail endpoint. The Controller and plan source use their existing authorized bootstrap, plan, and assignment reads; current Service Plan editors use the Services-only plan invalidation channel.
- The restricted Teams bootstrap and schedule-detail JSON endpoints return `Cache-Control: private, no-store`; shared caches must not retain those authorized projections.
- A shared projection generation prevents a slower earlier bootstrap or schedule-detail result from overwriting newer state. An `access-revoked` event closes the stream permanently for the current hook instance and clears restricted Teams state from memory. REST 403 also clears access.
- Services plan/template invalidations use their existing authorized list/detail refresh flows. No new persistent cache or paid service was added.

## Current guarantees and residual window

No restricted schedule document is sent over the Teams stream. An unauthorized subscriber cannot open the route; if membership, workstation validity, or broad Teams authority changes, the next event check or heartbeat closes the stream. Authorization lookup failures fail closed. Cross-instance changes are forwarded through the Firestore revision listener while a subscriber is active.

The maximum idle detection interval is one heartbeat (25 seconds), plus lookup/close latency. A mutation can race after an authorization lookup succeeds but before the event write; the next event/heartbeat detects the change. The stream carries no protected document during that interval, but the client may learn that a generic change occurred. Already-delivered client state cannot be remotely wiped on a disconnected device; the connected client clears its in-memory Teams state on revoke.

## Request and cost model

- A connected idle stream performs about 2.4 heartbeat revalidations per minute (`60 / 25`), deduplicated with a simultaneous event check for that response. Actual Firestore reads per authorization call depend on the existing auth bootstrap path and were not measured in this increment.
- Each active church/server process watches one revision document regardless of its subscriber count. Each process-local burst within 100 ms creates one Firestore transaction read/write; different churches have independent queues. The emulator transaction/read counts and real production cost have not yet been measured.
- Each client burst within the 300 ms window starts one Teams bootstrap. An invalidation that arrives during a request schedules at most one follow-up pass. This is behavioral coalescing evidence, not a load benchmark.
- A single scope-specific event is retained cross-instance; mixed event types in one burst use `all`, which can fetch more authorized data. This favors correctness over narrow refresh under mixed bursts.

## Verification

`server/teamsSse.test.js` exercises payload redaction, Services channel compatibility, event-time authorization, auth failure, per-client in-flight scope coalescing, remote revision snapshots, and a synthetic burst of 100 changes coalesced to one Firestore revision. `server/teamsStreamRoute.test.js` exercises route admission, church mismatch, fresh checks before event delivery, heartbeat revocation, payload redaction, and bounded connection lifetime. The complete `server/teamsApi.test.js` file passed 320 tests with 2 skipped. Client Teams-state, Controller plan-source, Service Plan editor, and both stream-hook suites passed; the latter consumer changes refresh through authorized APIs. Focused tests passed under Node 24; see [Phase 0 status](phase-0-status.md).

Not verified: actual Firestore emulator event propagation, Firestore read/write counts and latency, high-concurrency request volume, browser/Electron reconnect behavior, production session/device revocation, and deployed instance topology. F-10 remains High until those required gates are satisfied.
