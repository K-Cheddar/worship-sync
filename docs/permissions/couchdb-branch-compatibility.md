# CouchDB Remediation and Branch Compatibility

## Current checkout containment

In `in-progress-4`, arbitrary `/db` proxy traffic is retired with HTTP 410. `/api/getDbSession` is now behind an application-session guard, but it still authenticates CouchDB with the shared server credential and returns that shared CouchDB session to a signed-in user. Authenticated users from different churches are not isolated by that gate. The Controller client in `client/src/context/controllerInfo.tsx` still uses this route for remote PouchDB synchronization; guest mode skips remote session creation. Current clients also connect directly to the CouchDB host for replication.

Therefore the changes reduce unauthenticated exposure but **do not resolve F-01**. The configured CouchDB user's grant set, `_security` documents, validators, node configuration, and deployed client versions were not inspected. No CouchDB service was reachable in this workspace.

The `/api/getDbSession` application-session guard contains anonymous credential issuance, but the route still issues the shared server CouchDB session to authenticated callers. Existing Controller and Board replication clients depend on that route. Disabling it without a compatible credential/migration path would break those sync workflows and would not by itself provide enforceable read-only board access, so the shared-session route remains a Critical blocker pending the scoped integration.

## Approved long-term board architecture

The approved direction is to preserve board replication for authorized moderators, with these boundaries:

- Each church has a private board database, and credentials are limited to the caller's church and required board capability.
- Authorized board moderators may read hidden posts in their own church through read-only replication.
- Non-moderators do not receive private board replication credentials.
- Moderation edits and all destructive board administration go through server APIs with current authorization and CSRF/origin checks.
- Attendee access uses restricted public APIs; display clients use restricted public projections.
- Client-side selectors, PouchDB replication filters, and UI hiding are not confidentiality controls.

This is the target architecture, not a verified property of the current deployment. The integration must prove tenant and board boundaries on the exact supported CouchDB version before any credential cutover.

## Candidate work on `in-progress-2`

The following commits are present on the sibling branch and are not ancestors of the target branch:

| Commit | Candidate content reviewed from branch source | Compatibility implication |
|---|---|---|
| `33dd9c7f1` | Tenant-scoped CouchDB JWT issuance, database role helpers, database security/validator provisioning and migration support, plus client synchronization changes and integration coverage. | Requires CouchDB JWT configuration and tenant database ACL/validator state. A working server route alone cannot provide isolation if `_security` or validators are missing. |
| `e67c09929` | Explicit `legacy`/`scoped` server and client auth modes, deployment/build preflight checks, safer credential transport, and denied-content replication hardening. | Server `COUCHDB_AUTH_MODE` and client `VITE_COUCHDB_AUTH_MODE` must match. A mismatched or missing mode is intended to fail validation. Scoped operation requires additional provisioner and JWT settings. |
| `b056bc250` | Shared Bible database authorization and client access changes. | This is a dependent part of the same credential and client lifecycle, not an isolated cherry-pick. |

The branch source indicates a scoped credential response binds the resolved content database and an explicit authorized-database list, with optional Bible/board access after corresponding security checks. It derives capabilities from server bootstrap state and issues short-lived tokens. This review only inspected source and commit contents; it did not execute those branch tests or verify a compatible CouchDB build/configuration in this checkout.

## Why the candidate chain is not a safe partial merge

The chain spans server auth mode and JWT configuration, client build-time mode, token refresh and replication lifecycle, content database security/validators, board database access, shared Bible access, database provisioning and migration, and test/CI configuration. The current target's Controller and Board sync paths still rely on shared Couch session behavior. Cherry-picking only token issuance or the router would leave an incomplete enforcement chain. Mixing the target's new `/db` 410 with an old or mismatched client can also stop remote sync; retaining the shared credential as an undocumented fallback would preserve the cross-tenant risk.

Before integration, produce a file-level dependency map for all three commits, review every server-side CouchDB helper still using the shared credential, and validate the complete chain in an isolated environment. Do not merge whole branches or cherry-pick only the convenient commits.

## Required compatibility and cutover evidence

1. Identify deployed web/PWA/Electron versions and their use of `/db`, `/api/getDbSession`, direct Pouch URLs, remote `fetch`, board sync, Bible sync, and local replication checkpoints.
2. Test both matching legacy and matching scoped modes, plus missing/mismatched mode rejection. Do not assume legacy clients can use scoped credentials.
3. For scoped mode, validate JWT key/issuer/audience/expiry behavior and tenant role derivation; prove client inputs cannot select church, database, role, or capability.
4. On the exact supported CouchDB version, verify every node's auth handlers, `require_valid_user`, default security, database `_security`, document validators, CORS allowlist, and secret ownership.
5. Test two synthetic churches, board databases, and Bible database. Prove cross-tenant reads, writes, attachments, tombstones, design-document changes, database administration, and unauthorized `_all_dbs` access deny.
6. Verify existing local PouchDB stores and replication checkpoints survive authentication failure, church switch, account switch, logout, token refresh, and server restart without deleting local service content.
7. Roll out a compatible client and server as a coordinated versioned change. Define the supported-client floor, migration sequencing, monitoring, operator workflow, and rollback that never restores the unrestricted proxy or broad shared cookie.
8. Keep server-only provisioning credentials out of request-serving runtime where possible. Rotate/revoke broad credentials only after all server helper call sites have scoped alternatives and cutover evidence exists.

See the [deployment evidence checklist](deployment-evidence-checklist.md) for redacted evidence ownership and sign-off. Until those checks pass, F-01 is **partially remediated and deployment verification pending**.
