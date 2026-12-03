# Active-Stream Revocation Assessment

## Current behavior

`GET /api/churches/:churchId/teams/stream` validates the church and broad Teams view when the connection opens, then registers the response in an in-memory church client set. A keep-alive is sent every 25 seconds. The connection is removed on socket close, but there is no periodic membership, device, session-expiry, or permission-revision check and no revocation event closes it. `server/teamsSse.js` broadcasts to the registered responses. Teams producers can emit complete schedule documents in `schedule-updated` payloads; `client/src/hooks/useTeamsLiveSync.ts` consumes that schedule payload.

Consequently, a user whose membership/device/grant is revoked can continue to receive subsequent schedule payloads over an already-open stream. REST authorization on the next request does not revoke data already delivered by SSE. The registry is process-local, so a mutation on another server instance will not reach this instance's set without shared pub/sub or another coordination mechanism.

## Minimum safe containment

Preferred target is an invalidation-only event (opaque schedule ID plus revision), followed by an authorized REST refetch using the current projection. Bind each stream to principal, church, session/device, permission revision and expiry. Close the stream on a known revocation/revision change, and revalidate on a short bounded heartbeat/reconnect path as defense in depth. Never rely only on the browser to close its own stream.

If immediate fan-out cannot yet reach every instance, the event payload must not contain restricted schedule data; bounded server revalidation should close the stale stream before the next invalidation event. The maximum revalidation interval and resulting revocation exposure window need product/security approval. A periodic check alone does not recover data already sent.

## Implementation plan for the planned phase

1. Replace full-document schedule SSE payloads with invalidation identifiers/revisions.
2. Register the authenticated principal, credential kind, church, and authorization revision with the connection.
3. Close connections on logout, membership removal, role/grant revision, trusted-device revocation, and session expiry. Revalidate on a bounded heartbeat and before any sensitive event.
4. Use cross-instance pub/sub or a versioned revocation source so all app instances observe changes. Define behavior during pub/sub outage: stop sensitive events and require reauthorization.
5. Update `useTeamsLiveSync.ts` to refresh through authorized REST reads and reconnect with bounded backoff; discard cached restricted data on deny/revoke.
6. Test active human, workstation, and display/unsupported principal cases; revoke mid-stream; multi-instance mutation; expired session; cross-church stream; missed pub/sub; and ensure no full schedule document reaches a stale connection.

## Status

No SSE behavior was changed in this Phase 0 task. F-10 remains **open**. The in-memory implementation is not multi-instance revocation and the 25-second keepalive is not an authorization recheck.
