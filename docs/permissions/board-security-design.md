# Public Board Security Design and Compatibility

## Current Phase 0B.1 authorization decision (2026-12-03)

Board moderation is independent from Controller, Teams, and Services. Active church admins and Full Controller users retain inherited authority; eligible paired Full workstations retain their prior authority; an explicit human `permissions.boards.moderate === true` grant enables moderation only. Malformed grants fail closed. Cross-church and display principals are denied.

Routine moderation (hidden-post retrieval, hide/unhide, highlight/unhighlight) is separate from board administration. Creating aliases, renaming/deleting boards, resetting sessions, and changing persistent presentation configuration require admin/Full inherited board-administration authority. The server checks current session, effective permission, church/database ownership, and resource state. UI gating is not authorization.

Board-only humans can reach Board Controller without presentation, media, Bible replication, or unrelated controller initialization. The Home launcher exposes Boards; the shared user menu retains personal display-name/email-notification settings and sign-out. Church administration remains admin-only. A board grant does not authorize Teams schedules, Services, volunteer data, presentation operations, or church account administration. The direct PouchDB path remains outside this HTTP policy, so SEC-001 and the related data-confidentiality gap remain open.

## Security boundary

An alias identifies a public board session; it is not proof that a caller owns a post. A participant ID remains display/session identity only. Public callers may read active visible posts and public display projections. Only a currently authorized board moderator with matching church/database ownership may read hidden posts or moderate them.

## Implemented behavior

- `server/boardPostRoutes.js` owns public post list/create/update/delete, public display projection, and guarded hidden/moderation endpoints. Public list ignores `includeHidden`, filters hidden and deleted posts, and returns a restricted serializer. Public display projection also excludes hidden/deleted posts.
- Create generates a cryptographically random `bpo_` credential. The raw value is returned once on successful creation with `Cache-Control: no-store`. It is not written to the Pouch/Couch post, public serializer, SSE payload, or application log.
- `authService.js` stores an SHA-256 hash in the server-only Firestore `boardPostOwnerCredentials` collection, bound to alias, board session, post document, normalized participant ID, and a 90-day expiry. Verification checks the binding, expiry, hash length, and constant-time digest equality. The collection is protected by the existing deny-all client Firestore rules.
- The client stores the raw credential in tab-scoped `sessionStorage`, keyed by alias and post and checked against board ID and expiry. It is not placed in `localStorage`. A new tab/device does not inherit edit authority.
- Update/delete require the owner credential and current alias/board/post/participant binding. The route removes the credential from the parsed request body before subsequent validation or write errors can reach error reporting. Old posts without credentials cannot be edited/deleted by participant ID; the UI directs the attendee to a moderator. Delete remains idempotent while the valid credential record remains available.
- Hidden-post reads and routine moderation writes require effective board moderation, current authentication, and ownership of the board database. Board creation/reset/title/delete/persistent configuration additionally require board administration.
- Cookie-authenticated state changes require the server CSRF check and an approved browser Origin. Public attendee mutations require an approved Origin. Explicit validated bearer/workstation-token flows remain supported; an active cookie session cannot bypass Origin by also sending a token header.
- Public create/update/delete calls use the existing in-process rate limiter with alias/post/IP-oriented keys and conservative thresholds.
- Soft reset and alias deletion attempt to remove associated owner-credential records. Failure is logged without including credential material. Hard reset invalidates credentials through board-ID mismatch.

## Lifecycle and compatibility decisions

The owner capability expires after 90 days and is only recoverable from the tab session that created the post. Closing the tab/browser or switching to another device can remove the attendee's edit capability; moderators retain the recovery path. This is deliberate capability minimization. `sessionStorage` behavior varies with tab duplication and browser lifecycle, so supported browser behavior still needs user-flow testing.

### Ownership persistence options reviewed

| Option | Security and usability | Decision |
|---|---|---|
| Retain per-post credentials in tab `sessionStorage` | Limits persistence on shared/kiosk devices; refresh in the same tab works; closing the tab or using another device loses edit authority. | Keep for this increment. Cross-device editing is not required, and each credential is already post/session bound. The Board page tells the attendee to keep the tab open and offers moderator help if local storage is unavailable or proof is missing. |
| Persist per-post proof in `localStorage` | Survives browser restarts and shares with same-origin tabs, but leaves long-lived edit capabilities on shared devices and needs explicit cleanup/rotation UX. | Not selected; the convenience does not justify longer-lived anonymous secrets on shared/kiosk browsers in this phase. |
| Server-issued board-scoped attendee credential | Easier to recover multiple posts, but creates a broader capability, requires a mapping/claim lifecycle, and cannot safely claim legacy posts from participant IDs alone. | Not selected; it adds ownership transfer and recovery complexity without cross-device requirements. |
| HttpOnly board cookie | Reduces script access to the raw token but is ambient on every matching request and requires a new anonymous session, cookie scope, CSRF, origin, revocation, and embedded-webview compatibility contract. | Not selected; it would be a broader public-session change than the verified per-post proof.

The current behavior intentionally differs from durable account-based ownership: a new tab may not inherit edit rights, tab closure may end them, and cross-device editing is unavailable. The client never promotes other posts with the same participant ID. Historical posts without a verifiable credential remain read-only to attendees.

Deploy compatible server and client code together. A pre-change client will ignore the returned credential and cannot edit a new post through the protected API. A post made before this change has no proof that can be trusted; it is read-only to its attendee. Communicate this expected behavior and verify current board controller/moderator workflows before rollout.

## Remaining gaps

- `BoardSyncContext` still replicates the board database directly through PouchDB. The board router does not constrain that independent CouchDB connection. F-01's tenant-scoped Couch authorization chain must cover board databases before this finding can close.
- The 90-day expiry is enforced logically. Automatic Firestore TTL cleanup for expired credential documents is not configured here. Hard-reset records may remain physically stored until cleanup, though the board-ID check denies use.
- The rate limiter is process-local and not globally coordinated across server instances. Deployment proxy/IP behavior and thresholds under shared NAT require validation; production-wide abuse protection needs a durable/shared limit strategy if this process-local cap is insufficient.
- Firestore owner-record creation and Pouch write cannot share a transaction. If Couch write fails, cleanup is attempted; if cleanup also fails, an unusable orphan hash record can remain until cleanup/expiry. It does not reveal the raw credential.
- No cross-tab, browser, Electron, live CouchDB or deployment test was run.

## Verification

`server/boardPostRoutes.test.js` mounts the production router in Express and verifies hidden-post filtering, field projection, participant-ID denial, wrong alias/session credential denial, valid owner edit/delete, moderator access and cross-church rejection, display filtering, rate-limit invocation, and one-time credential return/hash storage. `server/boardPostOwnerCredentialStore.test.js` exercises the Firestore collection helper with isolated test support. Client tests cover tab credential storage and BoardPage ownership flows. Results are recorded in [Phase 0 status](phase-0-status.md).
