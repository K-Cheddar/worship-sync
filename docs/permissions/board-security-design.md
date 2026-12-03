# Public Board Security Design and Compatibility

## Security boundary

An alias identifies a public board session; it is not proof that a caller owns a post. A participant ID remains display/session identity only. Public callers may read active visible posts and public display projections. Only authenticated church administrators with full access and ownership of the board database may read or manage hidden posts.

## Implemented behavior

- `server/boardPostRoutes.js` owns public post list/create/update/delete, public display projection, and guarded hidden/moderation endpoints. Public list ignores `includeHidden`, filters hidden and deleted posts, and returns a restricted serializer. Public display projection also excludes hidden/deleted posts.
- Create generates a cryptographically random `bpo_` credential. The raw value is returned once on successful creation with `Cache-Control: no-store`. It is not written to the Pouch/Couch post, public serializer, SSE payload, or application log.
- `authService.js` stores an SHA-256 hash in the server-only Firestore `boardPostOwnerCredentials` collection, bound to alias, board session, post document, normalized participant ID, and a 90-day expiry. Verification checks the binding, expiry, hash length, and constant-time digest equality. The collection is protected by the existing deny-all client Firestore rules.
- The client stores the raw credential in tab-scoped `sessionStorage`, keyed by alias and post and checked against board ID and expiry. It is not placed in `localStorage`. A new tab/device does not inherit edit authority.
- Update/delete require the owner credential and current alias/board/post/participant binding. The route removes the credential from the parsed request body before subsequent validation or write errors can reach error reporting. Old posts without credentials cannot be edited/deleted by participant ID; the UI directs the attendee to a moderator. Delete remains idempotent while the valid credential record remains available.
- Hidden-post read and moderation writes require a human church-admin session, full app access, and ownership of the board database. The admin route mount also applies session/full-access guards.
- Public create/update/delete calls use the existing in-process rate limiter with alias/post/IP-oriented keys and conservative thresholds.
- Soft reset and alias deletion attempt to remove associated owner-credential records. Failure is logged without including credential material. Hard reset invalidates credentials through board-ID mismatch.

## Lifecycle and compatibility decisions

The owner capability expires after 90 days and is only recoverable from the tab session that created the post. Closing the tab/browser or switching to another device can remove the attendee's edit capability; moderators retain the recovery path. This is deliberate capability minimization. `sessionStorage` behavior varies with tab duplication and browser lifecycle, so supported browser behavior still needs user-flow testing.

Deploy compatible server and client code together. A pre-change client will ignore the returned credential and cannot edit a new post through the protected API. A post made before this change has no proof that can be trusted; it is read-only to its attendee. Communicate this expected behavior and verify current board controller/moderator workflows before rollout.

## Remaining gaps

- `BoardSyncContext` still replicates the board database directly through PouchDB. The board router does not constrain that independent CouchDB connection. F-01's tenant-scoped Couch authorization chain must cover board databases before this finding can close.
- The 90-day expiry is enforced logically. Automatic Firestore TTL cleanup for expired credential documents is not configured here. Hard-reset records may remain physically stored until cleanup, though the board-ID check denies use.
- The rate limiter is process-local and not globally coordinated across server instances. Deployment proxy/IP behavior and thresholds under shared NAT require validation; production-wide abuse protection needs a durable/shared limit strategy if this process-local cap is insufficient.
- Firestore owner-record creation and Pouch write cannot share a transaction. If Couch write fails, cleanup is attempted; if cleanup also fails, an unusable orphan hash record can remain until cleanup/expiry. It does not reveal the raw credential.
- No cross-tab, browser, Electron, live CouchDB or deployment test was run.

## Verification

`server/boardPostRoutes.test.js` mounts the production router in Express and verifies hidden-post filtering, field projection, participant-ID denial, wrong alias/session credential denial, valid owner edit/delete, moderator access and cross-church rejection, display filtering, rate-limit invocation, and one-time credential return/hash storage. `server/boardPostOwnerCredentialStore.test.js` exercises the Firestore collection helper with isolated test support. Client tests cover tab credential storage and BoardPage ownership flows. Results are recorded in [Phase 0 status](phase-0-status.md).
