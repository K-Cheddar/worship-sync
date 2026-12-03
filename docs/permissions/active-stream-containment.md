# Teams and Services Active Stream Containment

**Updated:** 2026-12-03 (America/New_York)
**Checkout:** `worship-sync-4`, branch `in-progress-4`
**Reviewed base HEAD:** `ebb5e3a59bf81607dfcf776196fb84326993581c`
**Status:** Shared lifecycle, cross-instance revision recovery, and a safe same-instance targeted schedule refresh are implemented in source. Phase 0 acceptance remains incomplete pending representative workload and browser/Electron evidence.

## Before and after

Before this increment, Teams and Services had separate stream lifecycles. Teams emitted broad payload-free invalidations, while Services had separate authorization and did not use the same fresh delivery checks. A single Firestore revision could not reliably tell a reconnecting client which data families had changed.

Now both channels use `createAuthenticatedSseRouteHandler` with their own current-authority policy. The handler checks access at admission, before each protected event, and on a bounded heartbeat; authorizations time out after 10 seconds; connections end after 15 minutes; revocation closes the connection; and subscriber/timer cleanup runs on close. Teams requires broad church-wide Teams view. Services independently requires Services view, so a Services-only user does not need Teams access.

## Event and revision design

Teams and Services deliver generic family invalidations rather than schedules, plans, participants, contact information, notes, or other resource payloads. For one same-instance schedule update, the Teams stream may include that schedule ID because the channel requires admin or church-wide Teams edit authority. The client refreshes the selected schedule through its authorized detail endpoint. Multiple schedule IDs, an unselected schedule, deletions, and other unknown structural changes use the broader authorized bootstrap. The cross-instance revision document carries no resource IDs, so cross-instance Teams changes also use that broad fallback. The Services stream has separate plan and template invalidations. Teams and Services event policies enforce separate allowlists and projections.

Each church has one hashed-ID Firestore checkpoint document with `teamsRevision`, `servicePlansRevision`, and `templatesRevision`. Atomic increments preserve concurrent writes; a 100 ms server-side coalescer batches related families. One Firestore snapshot listener is shared by active subscribers of that church on each server instance. The initial snapshot is delivered, family changes are derived independently, listener failures retry with bounded backoff, and listeners stop when the church has no active subscribers. Missing, reset, or untrusted revision state causes a safe broader refresh.

Clients serialize stream reconciliation. A family checkpoint advances only after its authorized REST reconciliation succeeds. A missed revision or reconnect triggers reconciliation; an update arriving during an existing refresh is queued for another pass. The Teams revision document intentionally contains no resource identifiers, so a cross-instance Teams invalidation still performs the authorized Teams bootstrap and, when a schedule is selected, a schedule-detail read. The selected-schedule path therefore does not yet meet the requested narrow refresh target for routine assignment changes. Services plan changes refresh the active plan in the editor/viewer, while Teams service summaries share one authorized summary read.

## Access loss and failure behavior

- Admission and protected delivery require a fresh authoritative result. Failed or timed-out authorization fails closed; revocation closes the stream.
- SSE 401 uses the existing one-time authentication recovery. Confirmed 403/revocation clears only the affected Teams or Services state and invalidates pending results. Account/church identity changes reset scoped state.
- Connectivity and 5xx failures preserve authorized offline state and retry. A disconnected device cannot be remotely wiped.
- A small unavoidable window remains between a successful current-authority check and writing the generic SSE event. No permission-version shortcut is used; reliable atomic permission revisions remain future AUTH-001/AUTH-002 work.

The church service-timezone stream was reviewed and left unchanged. It emits only a narrow timezone revision to its existing church-member/display consumers and carries no Teams or Services projection.

## Verification and remaining evidence

The shared lifecycle/transport/route tests passed 18/18, including same-instance targeted event projection, duplicate suppression, and mixed-family origin handling. The selected-schedule client state suite passed 37/37, including targeted detail-only refresh, broader fallback for coalesced IDs, and a local edit arriving during a pending targeted refresh. The Services-only stream API authorization test passed 1/1; `server/teamsApi.test.js` passed 320 with 2 skipped. Two-server Firestore stream tests passed 2/2, covering cross-instance delivery, missed snapshots/reconnect, revocation, atomic family counters, and coalesced writes. The emulator suite ran against local Firestore emulator 1.20.4 under Node `v24.12.0` and Temurin Java `21.0.13.1` using local Firebase CLI `15.13.0`; CI is pinned to CLI `14.4.0`.

The mocked refresh tests measured incremental request counts after page load: one known selected-schedule event used 0 bootstrap requests plus 1 schedule-detail request; the broad multi-schedule fallback used 1 bootstrap plus 1 selected-schedule detail request. A mocked coalescer test emitted 100 rapid family changes and observed one Firestore `set`. The Firestore emulator burst test confirms fewer than 40 writes for a 40-event mixed-family burst, but does not record the exact count. These are reproducible unit/emulator checks, not a representative workload benchmark. No representative multi-subscriber workload was measured for authorization reads, Firestore reads, contention, response payload sizes, refresh latency, batch edits, or reconnect. The board-only browser fixture could not reach browser launch because Vite/esbuild was blocked by the workspace filesystem boundary; Electron acceptance and the complete repository regression were not verified. The full server suite also remains incomplete because an existing desktop-broker test requires a Firebase network request unavailable in this environment.

No deployment, production data, or live service was accessed. This note records source behavior and local test evidence; it is not a production release sign-off.
