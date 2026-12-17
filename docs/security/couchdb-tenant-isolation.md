# P0: CouchDB tenant isolation and credential cutover

**Status:** Scoped implementation and isolated test harness are in this repository. Production CouchDB has been confirmed as **3.3.3** (git SHA `40afbcfc7`). Phase 2B and Phase 3 authorization and replication verification **PASSED** against isolated CouchDB 3.3.3 and 3.5.3 images on 2026-12-01. No production configuration, credential, database, or client changes have been made; the production cutover and broader P0 response remain outstanding.
**Severity:** P0 production security vulnerability, confirmed by the current request.
**Authorization:** Current user request. No production configuration, credential, database, or client changes have been made.

The isolated harness defaults to the confirmed production version, CouchDB 3.3.3, and accepts `COUCHDB_TEST_VERSION` for compatibility runs against another exact image tag. The production git SHA was confirmed by the operator on 2026-12-01. The read-only `GET /` command below returns the running CouchDB version without exposing credentials.

## Confirmed finding

An already-issued CouchDB `AuthSession` cookie used by WorshipSync clients can be replayed to read any church database in production. This is confirmed production behavior. The cookie is therefore a cross-tenant bearer credential; database-name checks in WorshipSync do not constrain a request made directly to CouchDB.

The repository's current paths explain how it is issued and why the existing guard is insufficient:

- `server.js` `/api/getDbSession` signs in to `/_session` with the server-wide `COUCHDB_USER` and `COUCHDB_PASSWORD`, then copies CouchDB's cookie to `.worshipsync.net`.
- Content and Bible replication in `client/src/context/controllerInfo.tsx`, and board replication in `client/src/boards/BoardSyncContext.tsx`, connect directly to `VITE_COUCHDB_HOST`. They do not pass through `/db`.
- The `worship-sync-boards` remote database is shared. The client selector on its `database` field controls replicated documents only; it is not an access rule.
- `server/couchContentDatabase.js` creates a church content database but does not set its `_security` object or install a write validator.
- At discovery, `/db` forwarded arbitrary methods and request bodies with the same server credential after checking only a database path. The current route now returns HTTP 410 in every authentication mode; no current app consumer was found. Keep it disabled independently of board registry availability. `/api/getDbSession` behavior and the broader production authentication migration remain separate decisions.
- `COUCHDB_USER` and `COUCHDB_PASSWORD` are also used by server-side database operations. They cannot be rotated or downgraded safely until those callers have been inventoried and moved to distinct server-only credentials or tenant-scoped identities.
- `/api/getDbSession` currently expires every cookie name received from the browser across several WorshipSync domains. That can clear unrelated app cookies. Cookie cleanup must target only the CouchDB `AuthSession` cookie.

The confirmed cookie's reach proves broad production read access across church databases. It does **not**, by itself, prove that this CouchDB identity is a cluster administrator or can change `_security`; verify those privileges using the controlled tests below. For containment, treat the legacy identity as privileged until that check is complete.

## Required security model

Keep CouchDB, PouchDB, and direct client-to-CouchDB replication. CouchDB must authorize every database request independently of the database name the client asks for.

1. WorshipSync authenticates the user and resolves the active church, account, and current permissions from the server-side session. The client cannot choose its CouchDB `sub`, tenant role, write roles, or target database.
2. The server signs a short-lived CouchDB JWT with an asymmetric key. The private key stays in the server secret store; CouchDB nodes receive only the matching public key. A token has `sub`, `iss`, `aud`, `iat`, `exp`, `jti`, and the CouchDB roles claim `"_couchdb.roles"`.
3. A token contains roles for one currently authorized church only. The implementation derives `ws:content:<sha256(canonical-db-name)>:member`, plus a capability role when applicable. Never include CouchDB's `_admin` role or any database-admin role in a client token.
4. Each church content database has an explicit `_security` object whose `members.roles` contains only that tenant's membership role. Keep `admins.names` empty and `admins.roles` set to CouchDB's reserved `_admin` role so server provisioning remains possible. CouchDB database members can read all documents and write regular documents, so install and test a server-owned `validate_doc_update` design document before granting the tenant membership role. The validator rejects unauthorized creates, updates, and deletes based on validated document shape and capability role.
5. Existing church database names remain unchanged. This allows current PouchDB local stores, revisions, and checkpoints to survive the transport and `_security` change. New database provisioning must create the database, set restrictive security, install the validator, and only then issue a tenant token. Failure at any step fails closed.
6. Removed or suspended memberships stop token issuance immediately. Set the normal access revocation window to the maximum token lifetime (recommended five minutes plus documented clock tolerance). For an urgent revocation, remove the affected authorization path or rotate the signing key and remove the previous `kid` from every CouchDB node. Test expiry and urgent revocation against the deployed CouchDB version.
7. A read-only WorshipSync role cannot be enforced by `_security.members` alone. The document validator must reject writes from a token with only the membership role. If a document permission cannot be faithfully represented in the validator, keep that write on an authenticated server API instead of granting broad direct-write access.

The server maps a current human church administrator to `full`, honors explicit `controllerAccess` before legacy `appAccess`, and issues `full`, `music`, or `view` capability roles from the server bootstrap. A human whose Controller access is `none`/legacy `member` but whose current `permissions.services` is `view` or `edit` receives content `view` only, so service planning can read the song library without presentation editing rights. Workstation sessions must carry a server-authorized access claim and do not inherit the human service-planning exception. Volunteers with no Controller or service access receive no content token. A token is for the one church selected by the current server bootstrap; multi-church membership does not add roles for other churches. Removed members and suspended churches are rejected when credentials are requested.

The installed content validator is version 2. It preserves legacy songs without `docType`, validates the canonical ID/schema pairing for song-v2 roots, arrangements, slides, and cleanup records, and reserves application/system document IDs. The validator can check internal song/arrangement IDs but cannot query other documents to prove that a referenced root, arrangement, or slide exists. CouchDB replication inserts revision trees with `new_edits=false`; ordinary PUT tests do not prove how every branch and missing-ancestor case is validated. The integration harness's restricted Music replication and conflict/revision attack scenarios passed against CouchDB 3.3.3 and 3.5.3. Those results cover the exercised cases; they do not prove every possible revision-tree shape or every production database and document type. If a later production-shaped test reveals a bypass, remove direct Music write capability and route those edits through a server-authorized write API before cutover.

PouchDB 9 source inspection also shows a denied per-document push can still advance the replication checkpoint for that batch. The client now saves denied document IDs in a local-only PouchDB record and retries just those documents with a `doc_ids` replication after the next successful session start; denied IDs remain queued and surfaced in the UI, while successful retries are removed from the queue. The real harness checks that a normal checkpoint-based retry skips a denied document after permissions change and that the targeted retry resends the preserved revision. This recovery behavior passed the real harness against CouchDB 3.3.3 and 3.5.3 on 2026-12-02.

CouchDB 3.3.3 requires Erlang handler tuples in `chttpd/authentication_handlers`; `jwt, default` is not valid on this release and crashes `chttpd` with `erl_parse: bad term`. Use `{chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}`. Omitting the cookie handler disables `AuthSession` authentication while retaining JWT and Basic authentication. JWTs must have `alg` and `sub`; `rsa:<kid>` selects an RSA public key, and the token's `kid` must match. CouchDB 3.3.3 accepts the PEM public key as one INI value with newlines escaped as literal `\n`. Explicitly require `exp` because expiration is only enforced when included in `required_claims` on this release. The 3.3.3 `required_claims` implementation accepts `exp`, `iat`, and an exact `{iss, "value"}` constraint; it rejects `aud` as an unknown check, so do not include `aud` there. Runtime checks confirmed CouchDB 3.3.3 ignores the JWT audience whether it is different or absent. The trusted RSA signing key and server-side role issuance remain the authorization boundary. The roles claim remains the default literal `"_couchdb.roles"`. The `_security` API uses `admins` and `members`, each with `names` and `roles`; the harness verifies `default_security = admin_only` and the resulting per-database ACLs.

These version-specific details were checked against the official [CouchDB 3.3.3 documentation archive](https://docs.couchdb.org/_/downloads/en/3.3.3.post4/pdf/) and [CouchDB 3.3.3 Docker entrypoint](https://apache.googlesource.com/couchdb-docker/%2B/58910ed097489dc588b2a87592406f8faa1bdadf/3.3.3/docker-entrypoint.sh), then exercised against the actual 3.3.3 image. Pin the production issuer on every node. The audience string remains informational for CouchDB 3.3.3; do not assume a newer CouchDB default applies to this release.

Suggested CouchDB configuration after compatibility testing (apply consistently to every cluster node):

```ini
[chttpd]
require_valid_user = true
; Keep Basic only for separately rotated server administration if operationally required.
; Remove cookie before revoking the legacy AuthSession population.
authentication_handlers = {chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}

[couchdb]
default_security = admin_only

[jwt_auth]
; Require short expiry and pin the server-issued token issuer and audience.
required_claims = exp,iat,{iss, "<COUCHDB_JWT_ISSUER>"}

[jwt_keys]
; Public key only. Private key is held by the WorshipSync server.
rsa:worshipsync-2026-01 = -----BEGIN PUBLIC KEY-----\n<public-key-lines>\n-----END PUBLIC KEY-----\n
; Default roles claim: JWT payload key is the literal "_couchdb.roles".
```

Confirm the syntax and accepted algorithms against the deployed CouchDB version and hosting provider before applying it. Do not place private signing material in CouchDB, client bundles, Electron packages, mobile assets, logs, or this repository.

## Immediate containment plan

The cookie is stateless and reusable. CouchDB's documented secret rotation keeps the previous secret cached for the configured auth timeout; rotating only that secret is not immediate revocation. The containment control is to stop accepting cookie authentication and remove or downgrade the old identity. Expect old clients to lose remote replication until upgraded; retain their local databases and pending changes.

### Containment sequence (review before production execution)

1. **Record evidence privately.** Preserve the confirmed test, affected CouchDB version, relevant access logs, and a list of databases/accounts involved. Do not paste tokens or passwords into tickets, chat, shell history, or test output. Have the incident owner review access logs for cross-database reads and writes.
2. **Inventory the live auth topology read-only.** Record CouchDB version, all cluster nodes, effective `authentication_handlers`, `require_valid_user`, `default_security`, cookie timeout/secret rotation behavior, old user roles, and `_security` for every church DB, Bible DB, and board DB. Do not print secret values. Verify anonymous requests. A database with empty `members` lists may permit regular document reads/writes depending on CouchDB defaults; do not infer safety from an unset `_security` response.
3. **Prepare the app-side break-glass release.** Disable `/api/getDbSession` cookie issuance and the privileged `/db` bridge. Ensure those paths return a generic 410/503 without forwarding a CouchDB request or leaking upstream error bodies. Remove the broad cookie-clearing loop; expire only `AuthSession` at the exact CouchDB cookie domain/path previously used. This endpoint change must not clear Firebase/WorshipSync cookies.
4. **At the CouchDB edge, stop cookie auth.** Remove the cookie handler from `chttpd/authentication_handlers` on every node. If the JWT public key is already configured, use the CouchDB 3.3.3 tuples `{chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}`; otherwise temporarily retain only `{chttpd_auth, default_authentication_handler}` until Stage 1 configures JWT. This makes old AuthSession cookies anonymous/unauthenticated while allowing the server's separately rotated Basic credential during the short transition. Do not re-add the cookie handler to restore old clients. Test all nodes, not just the load balancer's current target.
5. **Invalidate legacy Basic credentials.** Rotate or remove the old shared CouchDB login and remove its broad roles/privileges. Update the server's secret atomically so existing server-side CouchDB functions do not fail halfway through the change. If it is a CouchDB cluster admin, change the admin credential through the CouchDB admin configuration mechanism; changing a `_users` document or database `_security` does not demote the reserved `_admin` role. Do not leave the old password accepted as an alternate handler path. The replacement secret may remain server-only for a short migration interval, but the request-serving app must be moved to tenant-scoped runtime identities before that identity is downgraded or retired.
6. **Require authentication and explicit database ACLs.** Set `require_valid_user=true` and `default_security=admin_only`. Keep client access disabled for any DB until its explicit `_security`, validator, and tenant token have passed staging acceptance. A CouchDB 3 default is not a substitute for explicitly securing existing databases.
7. **Verify containment without writes.** From a controlled host, use the captured old AuthSession cookie and old shared username/password for GET-only checks against two known church databases. The cookie must resolve to anonymous or be rejected and must not expose `_all_docs`, documents, attachments, or `_changes`; the old password must fail authentication. Test anonymous access separately. Never perform a production PUT/DELETE test.
8. **Monitor sync failures and service operation.** Expect pre-migration web/Electron clients to show a CouchDB auth/connection failure. Do not delete or recreate local databases. Operators should use the already cached service content and local changes; prioritize deploying the compatible client release before the next service where practical. Keep server-backed APIs working with their new server-only identities.

Where an active service is in progress, confirm the active controller/output is already operating from locally available content before the auth cutover and keep that session open while cutover proceeds. Schedule the client upgrade between services when practical, but do not keep reusable broad cookies accepted as a standing workaround. If an operator's current service cannot run from available local state, treat that as an explicit incident trade-off and keep the content backup/recovery path ready.

If a rollback is needed, roll back application code only. Do **not** restore the shared cookie handler, old shared password, broad database membership, or unrestricted `/db` bridge. Restore the new scoped authorization path or leave remote sync paused while local data remains available.

## Staged migration plan

### Stage 0 — Read-only production inventory

Run with a dedicated CouchDB admin account from an approved secure host. Store results in the incident record with credentials and cookie values redacted.

- Record CouchDB version and node membership. JWT auth requires CouchDB 3.1 or newer; test the exact deployed patch version.
- For every `worship-sync-*` DB and system/shared DB, save the database name, `_security`, design document IDs and revisions, document count, update sequence, attachment count/size, and current replication activity.
- Resolve each Firestore church's canonical `contentDatabaseKey` using `toWorshipSyncContentDbName`; report missing keys and duplicate database names for manual resolution.
- Check `_security` for empty membership arrays, broad CouchDB identities, `_admin`, and shared roles. Confirm that anonymous reads/writes fail on each exposed DB.
- Inventory all server `COUCHDB_USER` and `COUCHDB_PASSWORD` call sites. Current code includes database provisioning, `/db`, `/api/getDbSession`, board helpers, and content metadata/audio-size reads. Do not rotate the environment variables until all server-only callers have a replacement.
- Identify active web/PWA versions and deployed Electron versions. Record local PouchDB database names and board Sync checkpoint behavior. No production changes in this stage.

### Stage 1 — Build and validate in isolated CouchDB

Use a disposable CouchDB instance matching production version/configuration. Install test databases for churches A and B, a Bible database, and two church board databases. Seed synthetic documents, attachments, tombstones, and design docs only.

- Configure asymmetric JWT verification on every node and test valid, missing, malformed, wrong-key, expired, and future-issued tokens. Require short `exp`; fail the release if CouchDB accepts an expired token. Verify the issuer constructs `iss`, `aud`, `sub`, and `_couchdb.roles` exclusively from server-side state; a self-signed token with unexpected roles must be rejected at issuance or fail tenant ACL checks.
- Implement an issuer behind the existing WorshipSync session validation. It derives one database and permission set from current server bootstrap/membership state; ignores/rejects client-supplied database, church, role, and permission values; returns `{ database, token, expiresAt }` with `Cache-Control: no-store`; never logs the token.
- Use PouchDB's per-remote `fetch` option to attach `Authorization: Bearer <JWT>` to CouchDB requests, refresh once on 401, deduplicate concurrent refreshes, cancel old replication before church/account switch or sign-out, and keep credentials in memory unless the existing secure native storage abstraction is necessary. Configure CouchDB CORS to allow the `Authorization` header from the exact web, PWA, Electron, and native app origins that need replication; CORS is transport policy, not authorization.
- Preserve content local DB names, documents, revisions, and checkpoints. On auth failure, stop remote work but leave local databases and pending writes intact.
- Add explicit tenant security and document validators. The validator must protect every existing document type/operation actually writable by the relevant Full/Music/workstation sessions. Deny unknown document types by default or route writes through a server API. Test validation of deletes, bulk docs, attachments, updates to existing docs, and tombstones.
- Confirm regular client credentials cannot PUT/DELETE databases, write `_security`, create/update/delete design docs, access `/_all_dbs`, or access another tenant database.

### Stage 2 — Server credential separation and legacy path retirement

- Keep cluster-admin credentials out of the request-serving environment. Use a restricted deployment/provisioning credential for create DB, update `_security`, and install server-owned design docs; run that credential only in a controlled migration/provisioning job.
- Move request-serving server operations off the shared user. Where a server API must read/write CouchDB, derive the tenant from the validated server session and use a server-only tenant-scoped credential or private server-side JWT with the minimum required roles. Never return it to a client.
- Inventory and convert the current helper call sites before rotating/removing `COUCHDB_USER`/`COUCHDB_PASSWORD`. Broad app-server credentials are not a permanent substitute for client credentials.
- Retire `/api/getDbSession` after the JWT client release is available, and permanently remove `/db` pass-through. A database path allowlist is not an authorization substitute for CouchDB ACLs.
- Ensure new content DB provisioning installs explicit `_security` and validator before any token can be issued. Existing DB provisioning failures must fail closed instead of returning a successful session.

### Stage 3 — Content database canary and backfill

Existing church content database names do not change. This stage changes CouchDB ACLs and validators only; it does not copy song, outline, or media documents.

1. Take and restore-test a provider-native backup/snapshot of the canary DB. Record `_security`, design docs, document counts, update sequence, and active replication status.
2. Revoke the old broad cookie/identity as in containment. This is a precondition: a CouchDB server admin bypasses per-database member restrictions.
3. On the canary DB, first set restrictive admin-only `_security`; then install/update the validator with the provisioner; then set the tenant membership role. This order prevents a window where tenant members can write before the validator exists.
4. Issue a canary user's JWT and verify positive access only to that church, plus permission-appropriate writes. Verify no other tenant is accessible. Confirm all active PouchDB replication requests and attachments still work.
5. Roll through church DBs in bounded batches. Report every missing/invalid database key and stop for manual resolution; never guess a tenant mapping. Keep per-database before/after audit records and a recoverable backup.
6. Provision future churches with the exact same create → admin-only security → validator → tenant membership order. Never expose a newly created database before security setup completes.

### Stage 4 — Shared discussion-board migration

The scoped implementation now routes to `worship-sync-$boards-<canonical-key>` with one tenant reader role per church. The shared `worship-sync-boards` database remains the legacy source and receives no scoped client role. Public aliases retain their current URLs and are resolved through a server-only Firestore registry with atomic global reservation, pending-create recovery, and compare-and-release cleanup. Board mutations and public submission remain on existing server APIs with the existing permission checks.

The implementation and migration tooling are local to this branch. Real CouchDB verification passed on CouchDB 3.3.3 and 3.5.3 on 2026-12-02; see the Phase 4B results below and [Discussion-board migration and cutover](couchdb-board-migration.md) for dry-run, recovery, and cutover steps. No production board DB, Firestore registry, or deployment has been changed.

Migration sequence:

1. Restore-test a backup of `worship-sync-boards`. Run the migration tool in inspection mode, review its alias/ownership/tombstone/conflict/attachment report, and resolve every ambiguous, malformed, orphaned, duplicate, or unknown record with an explicit ownership map.
2. Freeze source writes for the approved cutover window. Provision each target with restrictive initial security, the server-owned read-only validator, and its tenant reader role. Inspect the final ACL before issuing any token.
3. Copy authenticated bounded revision-leaf batches with `_bulk_docs` and `new_edits: false` so IDs, revision trees, conflicts, attachments, and tombstones are preserved. The tool reads leaves back, compares revision ancestry, deletion state, and attachment digests, and checks for unexpected destination documents before it backfills the alias registry.
4. Apply the reviewed final delta, verify the registry and tenant destinations, then switch server/client routing. Keep the source database admin-only throughout the recovery window; the tool does not delete or modify its documents.
5. Keep the native/local PouchDB name `worship-sync-boards-${database}` and its data. The remote checkpoint is new, so the initial scoped pull will reconcile against the tenant DB. Verify public URLs, alias collisions, attendee submission, author edits/deletes, moderation, resets, attachments, event streams, historical boards, and offline display before any source retirement decision.

See the cutover runbook for exact commands and rollback checkpoints. Do not issue client credentials for the shared source database or use a replication selector as an authorization boundary.

### Stage 5 — Bible database

The product owner confirmed that `worship-sync-bibles` contains only shared Bible books, chapters, and verses. Keep the existing DB shared and read-only: explicit `members.roles: ["ws:bible:reader"]`, no anonymous access, and the versioned server-owned `_design/worshipsync_bible_security` validator rejecting every non-`_admin` client create, update, and delete. Database security protects `_security` and database deletion; the validator also blocks client design-document writes. Replication `_local` checkpoints remain supported and are exercised by the real harness.

Issue the Bible role only after the same current active human/workstation authorization check used for existing content credentials succeeds. Scoped requests reuse that one short-lived JWT: its roles include the current tenant's existing content capability and `ws:bible:reader`, while the response's database allowlist is derived server-side as exactly the current tenant DB plus `worship-sync-bibles`. The browser transport independently validates those two names and sends the bearer token only to their paths on the configured CouchDB origin. The Bible role does not grant access to another tenant DB or `worship-sync-boards`, and it never grants Bible write access to full-access users or church administrators.

Content credentials fail closed unless the tenant database has the expected security configuration. The issuer includes `ws:bible:reader` and the Bible database path only after the shared Bible DB passes its security inspection. If Bible provisioning is missing or temporarily unavailable, the same endpoint issues a tenant-only scoped credential without the Bible role or Bible path. This keeps church content sync available while Bible replication stays offline and uses the existing local cache; no legacy credential fallback is used. Inspect and provision the existing Bible DB without creating it or changing documents:

```sh
node scripts/security/provision-couchdb-bible-security.mjs
node scripts/security/provision-couchdb-bible-security.mjs --apply
```

The first command is read-only; the second installs a restrictive provisioning lock, the validator, then the reader role, and verifies the result. It is idempotent and refuses to create or migrate a missing database. Use only against an isolated or approved non-production environment during this phase. Server-side Bible maintenance continues with the CouchDB administrator/provisioner credential; no Bible write role is issued to clients.

### Stage 6 — Client rollout, recovery, and retirement

- **Web/PWA:** deploy the compatible client code before broad user communication; use the existing minimum-version mechanism to require a reload/update once the new credential transport is ready. Verify service-worker update behavior and a clean refresh on current browsers.
- **Electron:** publish signed installers through the established release channel, announce a deadline, and verify actual packaged release versions. Old clients will not gain safe access merely because their app session remains signed in. After P0 cookie revocation, old Electron apps may keep presenting already-cached local content but remote sync waits for the updated app.
- **Unsynchronized work:** do not clear IndexedDB, Electron PouchDB stores, native SQLite stores, or replication metadata during auth failure. Do not create a differently named content local DB. A new JWT to the existing content remote URL preserves the established content checkpoint. Keep local edits and retry synchronization after upgrade; test a queued local write across token expiry, app restart, and re-auth before rollout.
- **Bible cache:** keep the existing `worship-sync-bibles` local name and pull checkpoints on IndexedDB, Electron, and Capacitor's SQLite adapter. Bible pull failures must leave the local cache available and must not invalidate an otherwise healthy church content session. Remote Bible replication remains pull-only.
- **Church/account switching:** cancel live and one-shot replications, close remote handles, discard the old in-memory token, resolve the new membership on the server, then create the new remote handle. Never reuse an old token for a newly selected church.
- **Rollback:** roll back client/server code only if required. Leave CouchDB configured for JWT, keep tenant `_security` and validators, keep old cookie auth disabled, and keep the old account revoked/downgraded. Never reopen the cross-tenant cookie as a service-continuity measure.
- **Retirement:** after web/Electron adoption and offline-client recovery are measured, delete the legacy environment variables, old user/password, old cookie handler, `/api/getDbSession` and `/db` code, and the shared board replication path. Retain only an admin-only backup of the old shared board DB until its approved retention date.

## Authorization acceptance tests

Run write/admin tests only against disposable staging databases. The production post-cutover checks below are GET-only. The full authorization run must use CouchDB itself; mocked HTTP responses or server endpoint unit tests do not prove CouchDB enforcement.

After the read-only inspection confirms both tenant DB names and the scoped JWT issuer is deployed, run `node scripts/security/check-couchdb-tenant-isolation.mjs` from an approved host. Supply these values through the approved secret store or the current shell environment; the script performs GET requests only and never prints the credentials:

```text
COUCHDB_BASE_URL=https://<couchdb-origin>
COUCHDB_INSPECT_USERNAME=<read-only inspection administrator>
COUCHDB_INSPECT_PASSWORD=<read-only inspection password>
TENANT_A_DB=<church-A-content-db>
TENANT_B_DB=<church-B-content-db>
OLD_AUTHSESSION=<captured-old-cookie-value>
OLD_COUCHDB_USERNAME=<old-shared-user>
OLD_COUCHDB_PASSWORD=<old-shared-password>
TENANT_A_JWT=<new-church-A-test-token>
TENANT_A_ROLE=<exact-church-A-membership-role>
TENANT_A_ALLOWED_ROLES=<comma-separated-allow-list-for-A>
TENANT_B_JWT=<new-church-B-test-token>
TENANT_B_ROLE=<exact-church-B-membership-role>
TENANT_B_ALLOWED_ROLES=<comma-separated-allow-list-for-B>
```

The script checks that anonymous requests, the captured old cookie, and the old shared Basic credential cannot read either DB; that new JWTs contain only the explicitly allow-listed tenant roles and no admin role; and that each new JWT can read only its own church DB. Run the identical credential tests in production only after the approved cutover, with GET-only probes. Run the remaining admin/write/validator cases in staging, never against production.

| Credential/action | Expected result |
| --- | --- |
| No credentials → church A `_all_docs`, document, attachment, `_changes` | Rejected (401/403); no data body |
| Old captured `AuthSession` cookie → `GET /_session` | Rejected or anonymous `userCtx.name` with no privileged roles; never the old shared identity or `_admin` |
| Old captured cookie → church A and B `_all_docs` / known document / attachment / `_changes` | Rejected; no tenant content disclosed |
| Old shared username/password → `POST /_session` or Basic `GET /_session` | Authentication fails; no new cookie |
| Valid church A JWT → church A `_session` and `_all_docs` | Allowed; `userCtx` has only the expected A subject/roles |
| Valid church A JWT → church B DB and known document | Rejected |
| Valid church B JWT → church A DB | Rejected |
| Client changes database/church/roles in credential request | Server ignores/rejects; issued token stays bound to server-resolved current church and permissions |
| Tenant JWT → `PUT /church-A/_security`, `PUT/DELETE /church-A`, `_all_dbs`, design doc PUT/DELETE, admin endpoints | Rejected |
| Read-only token → regular PUT, `_bulk_docs`, DELETE/tombstone, attachment update | Rejected by actual installed validator |
| Authorized writer token → allowed content writes | Allowed only for the verified document types/capabilities; denied for other types |
| Expired token; wrong signature/kid; missing required claim | Rejected by CouchDB |
| Membership removed/suspended → new token request | Rejected; an already-issued token expires within the documented maximum TTL; urgent key-removal test denies old token |
| Browser Pouch replication with JWT | `_changes`, `_revs_diff`, `_bulk_get`, `_bulk_docs` where permitted, attachments, long-poll, checkpoints, cancellation, refresh, offline reconnect all behave correctly |
| Tenant A board client → tenant B board DB; A board token → legacy shared board DB | Rejected; A token can read only A board DB; attendee writes still go through permission-checked server API |
| Bible read token → Bible DB / church DB / Bible write | Bible read allowed; church DB and all Bible writes rejected |

For staging, save the old broad cookie and old credential only in the test secret store before the cutover, then assert the **same values** fail after cookie auth and the old identity are revoked. Do not write destructive payloads to production. After production cutover, an authorized operator can perform only these read-only checks using the captured old cookie/password against two known church DBs and verify expected 401/403 or anonymous identity. Do not print token or password values in CI logs.

## Read-only production checks and authorized change checklist

Before any production change, the operator must approve a specific change window, CouchDB nodes/version, backup recovery point, rollback owner, and expected client impact. The deployment artifact should contain a reviewed per-node config diff, per-database `_security`/validator plan, credential rotation order, client release versions, monitoring thresholds, and test output from staging.

Read-only inspection targets (use an authorized admin credential supplied interactively, redact response secrets):

```text
GET /_membership
GET /_session
GET /_all_dbs
GET /<each church db>/_security
GET /<each church db>/_design_docs
GET /<each church db>/_info
GET /<shared board db>/_security
GET /<Bible db>/_security
```

Never put passwords/cookies in shell arguments committed to a script. Use an approved secret store or an interactive credential helper. Record only HTTP status, redacted `userCtx`, role names, DB names, validator revision, counts, and result pass/fail.

### Reproducible isolated integration test

The harness creates a fresh RSA key pair, random CouchDB administrator, random port, temporary CouchDB data volume, and synthetic A/B tenant databases. CouchDB binds only to `127.0.0.1`; the signing private key remains in process memory, while generated admin credentials are written to a temporary env file that is removed after the run. Tests create and delete only random synthetic databases. The harness refuses `NODE_ENV=production` and does not read production CouchDB variables.

```sh
node scripts/security/run-couchdb-tenant-integration.mjs
# Compatibility pass against the former newer test image:
COUCHDB_TEST_VERSION=3.5.3 node scripts/security/run-couchdb-tenant-integration.mjs
# Optional: retain a failed project for inspection. The runner prints its cleanup command.
node scripts/security/run-couchdb-tenant-integration.mjs --keep-on-failure
node --test server/couchDbAuthMode.test.js server/couchContentDatabase.test.js server/couchContentValidator.test.js server/couchDbJwt.test.js server/couchDbCredentialApi.test.js
npm run test:cap:network --prefix client
```

In PowerShell, set `$env:COUCHDB_TEST_VERSION = "3.5.3"` before the compatibility run. The default is now 3.3.3, matching production. On failure, the runner captures sanitized Compose status and logs before cleanup. It reports HTTP statuses, connection errors, elapsed readiness time, and container state. `--keep-on-failure` retains only failed synthetic projects; clean them with the exact `node scripts/security/run-couchdb-tenant-integration.mjs --cleanup <project-name>` command printed by the runner.

Docker Engine with the Compose plugin is required for the first command. Windows uses `docker.exe` from `PATH`; `DOCKER_PATH` can select another Docker Desktop CLI. The runner rejects non-local Docker contexts, checks both Engine and Compose availability before creating temporary files, strips inherited `COUCHDB_*` and `VITE_COUCHDB_*` variables from Compose, binds the published port to loopback, and only passes the isolated harness's explicit loopback URL to provisioning. No command-line override can direct its destructive database tests to a remote CouchDB host. The public-only ini file is mode `0644` and mounted read/write because the CouchDB 3.3.3 entrypoint chowns/chmods files under `/opt/couchdb/etc` while `set -e` is active; a read-only bind makes startup exit before CouchDB starts. The generated admin environment file remains mode `0600`. Generated credentials and data are removed after success or failure unless failed-project retention is requested.

The harness selects `single_node = true` and `[cluster] n = 1`, matching CouchDB 3.3.3's one-node setup and avoiding attempts to place three replicas on one node. After its first authenticated readiness check it explicitly creates `_users`, `_replicator`, and `_global_changes`, then restarts the isolated container and verifies readiness again before the suite. CouchDB 3.3.3 can start the authentication-cache changes listener before asynchronous single-node setup has created `_users`; the listener then dies and cached Basic credentials are not invalidated. Creating the system databases before this restart ensures the listener starts against `_users`. The harness also verifies each system DB with GET.

The 3.3.3 handler tuple syntax and JWT `required_claims` are exercised against the actual server with valid, expired, missing-claim, mismatched-issuer, different-audience, absent-audience, invalid-signature, and untrusted-key tokens. The mismatched-issuer token is rejected; different or absent `aud` values are accepted, matching CouchDB 3.3.3 behavior. On 3.3.3, a missing required claim returns HTTP 400 `bad_request` with `Missing <claim> claim`; a bad signature returns HTTP 400 with `Bad signature`; an unknown `kid` returns HTTP 400 with `Unknown kid`. CouchDB 3.5.3 uses `Bad signature in authentication token` for the signature error, which the compatibility check accepts explicitly.

### Phase 2B integration results (2026-12-01)

Both runs used the local Docker Desktop engine, synthetic credentials and databases, a random host port bound only to `127.0.0.1`, and a disposable Compose network and volume. Both test containers, volumes, networks, generated credentials, and temporary PouchDB stores were removed after the successful run.

| CouchDB image | Readiness | Authorization and replication results | Cleanup |
| --- | --- | --- | --- |
| 3.3.3 (production-matched) | HTTP 200 in 1.5 s before initialization restart and 1.3 s after restart | All five reported suites passed: tenant authorization matrix; capability/protected endpoint/JWT checks; PouchDB pull, push, bulk docs, attachment, conflict, tombstone and checkpoint replication; live credential renewal with offline edit preservation; legacy Basic user and AuthSession cookie revocation | Container, volume, and network removed |
| 3.5.3 (compatibility run) | HTTP 200 in 1.5 s before initialization restart and 1.4 s after restart | The same five suites passed | Container, volume, and network removed |

The runs also verified creation of all three required system databases, exact 3.3.3 missing-claim errors, rejection of a mismatched issuer, and 3.3.3's acceptance of different or absent `aud` values. Initial runs exposed and corrected the read-only configuration bind failure, the invalid shorthand authentication-handler syntax, the asynchronous `_users`/auth-cache startup ordering, a PouchDB Node fetch attachment-buffer incompatibility, and version-specific JWT error response expectations. The final successful runs exercised the updated tests against both versions.

### Phase 3 shared Bible integration results (2026-12-01)

The expanded real PouchDB suite passed against both isolated CouchDB versions. It provisions the existing shared database name with synthetic Bible chapter and verse documents, then verifies authorized Church A, Church B, and workstation reads; anonymous and missing-role denials; ordinary and replicated bulk create/update/delete rejection with individual result inspection; design-document, `_security`, and database-delete protection; administrator maintenance writes; and continued tenant and board isolation. It also verifies concurrent content/Bible pulls, incremental updates, checkpoint reuse, a temporary network failure, cancellation and account switching with the existing cache, and scoped-token renewal during a live Bible pull. The disposable container, volume, and network were removed after each run.

| CouchDB image | Result | Cleanup |
| --- | --- | --- |
| 3.3.3 (production-matched) | All six authorization and replication suites passed, including shared Bible read-only validation and maintenance | Container, volume, and network removed |
| 3.5.3 (compatibility run) | The same six suites passed | Container, volume, and network removed |

### Phase 4B board verification results (2026-12-02)

Both full real integration runs passed against disposable CouchDB containers. Before restarting each container, the harness verifies that `_users`, `_replicator`, and `_global_changes` are accessible. The migration scenario confirms that CouchDB contains a genuine two-leaf conflict with a shared generation-1 ancestor, checks both revision leaves and moderation branches after the HTTP 201 insert response, and verifies both branches, tombstones, revision ancestry, and attachment digests in the tenant destination. Source `update_seq` is checked around inventory and copying and before aliases are exposed; unexpected destination documents block the migration.

| CouchDB image | Full suite | Result and cleanup |
| --- | --- | --- |
| 3.3.3 (production-matched) | Passed | Board API, tenant authorization, migration, content/Bible/board replication, live updates, credential renewal, and legacy credential revocation passed; isolated resources removed |
| 3.5.3 (compatibility run) | Passed | Same scenarios passed; isolated resources removed |

The board HTTP API integration used the running server app, an in-memory Firestore test adapter, and the isolated CouchDB instance. It verified creation, global alias reservation and resolution, public submission, moderation, cross-tenant denial, deletion counts, tombstone reuse, and that scoped board requests use the provisioner identity without falling back to the unavailable legacy shared identity.

**Application and migration corrections:** scoped board operations now select the server-only provisioner credentials, while legacy routing retains the shared identity. Bulk deletion reports per-document outcomes; alias reservation cleanup uses an exact reservation identity and confirms alias removal before release. Tenant board names occupy a `$boards` namespace that cannot collide with valid content keys, and existing content database names remain intact. Migration validates every available revision leaf and relationship, blocks conflicting tenant evidence and unsafe overrides, checks destination contents, and requires a stable source update sequence. It now transfers leaves using authenticated provisioner requests and verifies destination readback; the former server-side replication path failed authorization against secured destinations. Client remote board URLs now use the same `$boards` namespace and credential transport accepts both literal and encoded `$` paths; the existing local PouchDB board names remain unchanged.

**Harness and test corrections:** system DB initialization checks for existing databases, handles concurrent initialization and transient failures with bounded retries, verifies all three before restart, and includes sanitized response details. The conflict fixture is a real two-leaf conflict and verifies CouchDB readback rather than assuming a successful row in an HTTP 201 response. Idle PouchDB live feeds are verified by observing a new document arrive, avoiding an assertion on an optional `active` event.

The focused server regressions passed (36 tests), the focused client suites passed (57 tests), client type-check and lint passed, and syntax checks passed for the modified JavaScript modules. Full client/server suites were not rerun. No production data, configuration, credentials, Firestore registry, or deployment was changed. There is no remaining Phase 4B integration blocker; actual Capacitor app testing is the next milestone. Production board migration, backup restore validation, wider DB audit, and approved cutover remain outstanding.

To identify the production server version, use the existing `COUCHDB_BASE_URL` and an authorized read-only inspection account. `curl` prompts for that account's password; the response contains CouchDB metadata, not the password:

```sh
curl --fail --silent --show-error --user "$COUCHDB_INSPECT_USERNAME" "$COUCHDB_BASE_URL/"
```

The harness verifies CouchDB JWT auth and real PouchDB pull, push, denied per-document writes, bulk replication results, attachments, conflicts, tombstones, checkpoints, expiry renewal, and synthetic legacy credential revocation. It uses the production client credential transport with actual PouchDB requests. No production database is a test target. Passing unit tests do not prove CouchDB authorization or revision-tree validation.

### Version-specific production containment commands (prepare only)

These are change-window commands, not part of app startup. They have **not** been executed. First confirm all node names from `GET /_membership`, backup recovery, the old account type, and a replacement server-only administrator. These examples target the confirmed CouchDB 3.3.3 per-node `_config` API. URL-encode node names (including `@`) and the `rsa:<kid>` key name. `curl --user "$COUCHDB_ADMIN_USERNAME"` prompts for the password; do not put passwords or tokens in command arguments or logs.

For every node, remove cookie auth and require authenticated database access, while retaining JWT and default Basic auth for the separate server administrator:

```sh
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' --data-binary '"{chttpd_auth, jwt_authentication_handler}, {chttpd_auth, default_authentication_handler}"' \
  "$COUCHDB_BASE_URL/_node/$COUCHDB_NODE/_config/chttpd/authentication_handlers"
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' --data-binary '"true"' \
  "$COUCHDB_BASE_URL/_node/$COUCHDB_NODE/_config/chttpd/require_valid_user"
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' --data-binary '"admin_only"' \
  "$COUCHDB_BASE_URL/_node/$COUCHDB_NODE/_config/couchdb/default_security"
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' \
  --data-binary "\"exp,iat,{iss, \\\"$COUCHDB_JWT_ISSUER\\\"}\"" \
  "$COUCHDB_BASE_URL/_node/$COUCHDB_NODE/_config/jwt_auth/required_claims"
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' --data-binary '"<JSON-escaped-PEM-public-key>"' \
  "$COUCHDB_BASE_URL/_node/$COUCHDB_NODE/_config/jwt_keys/rsa%3A$COUCHDB_JWT_KEY_ID"
```

The application signs `RS256` tokens and sets `kid=$COUCHDB_JWT_KEY_ID`; CouchDB receives only the matching public key. Keep `COUCHDB_JWT_PRIVATE_KEY` in the server secret store, set the same key id, issuer, audience, and a TTL no greater than 300 seconds in the server environment, then verify the effective settings on every node. To retire a previous key after the overlap period, delete its `jwt_keys/rsa%3A<old-kid>` entry from every node and verify that old-key tokens fail. Do not remove a key while tokens signed by it are expected to remain valid.

Revoke or rotate the old shared identity only after identifying whether it is a regular `_users` account, a CouchDB `[admins]` entry, or both. Keep a distinct provisioner/admin account available for server operations. For a regular `_users` identity, read its current revision, then delete that exact identity document using the approved admin credential:

```sh
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" \
  "$COUCHDB_BASE_URL/_users/org.couchdb.user%3A$COUCHDB_SHARED_USERNAME"
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X DELETE \
  "$COUCHDB_BASE_URL/_users/org.couchdb.user%3A$COUCHDB_SHARED_USERNAME?rev=<recorded-rev>"
```

If the identity is configured as a server administrator, rotate it using the version/provider-supported administrator-management procedure after a replacement admin is confirmed. Removing an `_admin` identity does not become safe merely because database `_security` is configured: an administrator bypasses database member restrictions. Finally, explicitly deny anonymous access and verify `GET /_session`, the same captured old cookie, the same old password, and a valid tenant token using GET-only requests on each node.

For a canary only, first lock the DB down, then install the validator and grant the tenant role through the reviewed provisioning tool:

```sh
curl --fail-with-body --user "$COUCHDB_ADMIN_USERNAME" -X PUT \
  -H 'Content-Type: application/json' \
  --data-binary '{"admins":{"names":[],"roles":["_admin"]},"members":{"names":[],"roles":["ws:content:provisioning-lock"]}}' \
  "$COUCHDB_BASE_URL/<canary-db>/_security"
COUCHDB_PROVISIONER_USER="$COUCHDB_ADMIN_USERNAME" \
  node scripts/security/provision-couchdb-content-security.mjs --apply --database-key <canary-content-key>
```

For a production database backfill, use the same inspected key list and require an approved backup/change window. The tool rejects `--apply` under `NODE_ENV=production` unless `--confirm-production-change` is also present. Run it one bounded batch at a time and verify every result before issuing tenant credentials. Do not run the write commands above in production without the separate explicit approval specified by the change process.

After staged content, Bible, and board security backfills, enable `COUCHDB_AUTH_MODE=scoped` on the application server and `VITE_COUCHDB_AUTH_MODE=scoped` in the web/Electron/Capacitor client build. Keep `COUCHDB_PROVISIONER_USER/PASSWORD` separate from the old shared identity. Confirm browser CORS allows `Authorization` and the exact client origins; CORS is not an authorization control. `/api/getDbSession` and `/db` return 410 in scoped mode. Content, shared Bible, and tenant board replication use the scoped credential transport after their respective database security is verified.

### Deployment configuration and preflight

Server startup requires `COUCHDB_AUTH_MODE=legacy` or `COUCHDB_AUTH_MODE=scoped`; an unset or invalid value stops startup. Client builds must set `VITE_COUCHDB_AUTH_MODE` to the same value. `/api/version` advertises the server's mode. On controller startup the client compares it with the build mode and stops content sync with an actionable configuration error when they differ or when a responding server does not advertise the mode. There is no runtime fallback from scoped to legacy.

Use these settings for each environment:

| Environment | Required mode configuration |
| --- | --- |
| Local server/client | `npm run dev:safe` explicitly sets server legacy mode when not already selected and now passes the same mode to the Vite client. Keep `VITE_COUCHDB_AUTH_MODE` and `COUCHDB_AUTH_MODE` equal. Legacy is a compatibility mode, not a security fix. |
| Automated CI builds | Until the separate cutover, set both mode variables explicitly to `legacy` in web, Electron, and Capacitor build jobs. |
| Staging | Set both to `scoped` only after CouchDB JWT config and every staging content DB's security/validator backfill are complete. Provide `COUCHDB_PROVISIONER_USER`, `COUCHDB_PROVISIONER_PASSWORD`, `COUCHDB_JWT_PRIVATE_KEY`, `COUCHDB_JWT_KEY_ID`, `COUCHDB_JWT_ISSUER`, and `COUCHDB_JWT_AUDIENCE` to the server secret store. Keep `COUCHDB_USER/PASSWORD` separate for remaining server-only legacy callers until their retirement phase. |
| Heroku server and web build | The Heroku app environment must explicitly set `COUCHDB_AUTH_MODE`; its client build environment must set matching `VITE_COUCHDB_AUTH_MODE` and `VITE_COUCHDB_HOST`. Keep the provisioner and signing values in server-only Heroku config. This Phase 2B work did not inspect or change live Heroku config. |
| Electron and Capacitor packages | Set matching `VITE_COUCHDB_AUTH_MODE` and `VITE_COUCHDB_HOST` in the build environment. Do not put private keys or provisioner credentials in the package. Until cutover, current release workflows build explicit legacy compatibility clients. |

Run `npm run security:couchdb:preflight` from the repository root before a deployment or client build. It checks explicit/matching modes, required server and client settings, scoped signing/provisioning configuration, RSA private-key parsing, and JWT lifetime. It reads the local client `.env.local` / `.env` without overriding shell values, never prints secret values, and makes no network or database changes. For an existing database's actual ACL and validator, use the provisioner's read-only inspection mode separately; a configuration preflight cannot prove CouchDB state. Credential issuance itself rechecks the target database and fails closed when the tenant ACL or validator does not match.

### Credential issuance overhead

Every initial scoped credential request and proactive renewal performs one authenticated app request and resolves current server-side membership/permissions again. The existing content check makes three sequential privileged CouchDB requests: `HEAD /<db>`, `GET /<db>/_security`, and `GET /<db>/_design/worshipsync_security`. The shared Bible check makes two parallel GET requests for `/_security` and `/_design/worshipsync_bible_security`. Once a session uses board replication, the issuer also checks the tenant board DB security and validator with three requests; renewal remembers that board authorization was requested. Readiness is not cached because an out-of-band ACL/validator change has no safe invalidation signal. New tenant DB creation uses additional one-time requests to check `default_security`, create and lock the DB, install its validator, grant membership, and inspect the final state.

With the current 300-second credential lifetime and 45-second early-renewal margin, one continuously open app session renews about every 255 seconds: approximately 14 authenticated app requests and 70 privileged CouchDB inspection requests per hour without board access (five checks per credential). A session that has used board replication adds three board checks per renewal, for up to 112 checks per hour across content, Bible, and board. The browser transport caches one in-memory credential per active session scope and deduplicates concurrent acquisition and 401 refreshes, so PouchDB requests do not each call the server. Separate browser tabs/devices are separate scopes. A temporary renewal failure is retried with a 30-second cap until the current credential is near expiry; each request gets at most one authentication recovery retry. Firestore reads depend on the bootstrap/session path and must be measured in staging; the code intentionally resolves current authorization on every renewal rather than trusting cached permissions.

`node scripts/security/check-couchdb-tenant-isolation.mjs` now takes `COUCHDB_INSPECT_USERNAME` and `COUCHDB_INSPECT_PASSWORD` for a GET-only preflight of each representative database. It reports a missing DB as `UNAVAILABLE` and stops before calling that condition an authorization denial. The script still checks only two representative church DBs: it is not a substitute for auditing every production database's `_security`, validator, and ownership mapping.

### Go/no-go gates

- **No-go:** actual CouchDB version/config is unknown; an old token remains accepted; anonymous access succeeds; the legacy identity can still authenticate; a client token carries `_admin`; a tenant token can access another tenant; a read-only write succeeds; a design/security operation succeeds; validator coverage is unknown for a permitted document type; new DB setup can issue a token before ACL setup; backup restore has not been verified; or the pending-change/restart scenario fails.
- **Go:** all staging tests pass on a production-matched CouchDB; canary ACL/validator tests pass; the same former broad cookie and password fail; new tokens work only for their current tenant; content PouchDB replication resumes without local DB reset; board tenant copies and route cutover reconcile; web and Electron versions are measured; rollback keeps the broad identity disabled.

## Current implementation status and follow-up

Scoped content, Bible, and tenant board authorization, board database provisioning and read-only validation, server-side tenant routing, the private alias registry, scoped board replication lifecycle recovery, and the board migration tool are implemented locally. Phase 2B, Phase 3, and Phase 4B passed their real CouchDB/PouchDB suites on CouchDB 3.3.3 and 3.5.3; Phase 4B results are recorded above. No production configuration, credentials, databases, Firestore records, or app settings have been changed; this branch has not been deployed. Actual Capacitor application testing, backup restore validation, production database audit, approved backfills, and board migration/cutover remain outstanding. The production vulnerability remains open until the approved cutover is performed and verified.
