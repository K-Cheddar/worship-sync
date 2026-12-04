# Immediate security finding: CouchDB credential proxy

## Current Phase 0 status (2026-12-03)

This finding was first recorded against the baseline revision cited below. In the current checkout, `server/legacyCouchRoutes.js` retires arbitrary `/db` requests with HTTP 410 and gates `/api/getDbSession` behind an application session. This is partial containment only: the gated route still issues a shared CouchDB session, and current clients continue direct PouchDB replication. A signed-in user can still receive the shared identity, and the independent CouchDB ACL/validator boundary is not verified. F-01 therefore remains **partially remediated, Critical/High as conditioned on the deployed credential grants, and not production verified**.

The current regression tests verify route registration, `/db` denial, and anonymous session denial; they do not exercise a live CouchDB tenant ACL or prove cross-tenant isolation. See [Phase 0 status](phase-0-status.md), [branch compatibility](couchdb-branch-compatibility.md), and the [deployment evidence checklist](deployment-evidence-checklist.md).

The detailed behavior below is the historical baseline description. Do not read its pre-remediation route line references as current route behavior.

**Severity:** Critical if the configured CouchDB account can access multiple church databases; otherwise High for the databases it can access.  
**Verification:** Confirmed unsafe production code path; production reachability and the deployed CouchDB account's exact database grants were not tested.  
**Audited revision:** `in-progress-4` at `95455795c33008b940f21a064c1dbda8366815e2` (2026-12-02).

## Finding

The Express application exposes a general CouchDB proxy at `app.use("/db", ...)`. It takes the incoming URL suffix, forwards the caller's HTTP method and request body, and supplies `COUCHDB_USER` / `COUCHDB_PASSWORD` as Basic authentication. The route has no app-session, church-membership, database allowlist, resource-ownership, or method guard. See [`server.js:3794`](../../server.js#L3794)–[`server.js:3817`](../../server.js#L3817).

The separate `GET /api/getDbSession` handler also logs into CouchDB using those same server credentials and returns the resulting CouchDB `Set-Cookie` session to the caller. It attempts to resolve a request bootstrap only to provision a content database; resolution failure is caught and does not stop the login. No authenticated-session or membership guard precedes the handler. See [`server.js:4049`](../../server.js#L4049)–[`server.js:4085`](../../server.js#L4085) and [`server.js:4125`](../../server.js#L4125)–[`server.js:4138`](../../server.js#L4138). The cookie is given the `.worshipsync.net` domain at [`server.js:4114`](../../server.js#L4114)–[`server.js:4122`](../../server.js#L4122).

Together, these paths allow an unauthenticated caller to ask the application to perform arbitrary CouchDB operations using its shared server credential and to obtain the corresponding CouchDB session cookie. The `in-progress-4` code contains no tenant-scoped CouchDB user/token issuer or CouchDB database validator to constrain that authority. Church-separated database names therefore do not establish isolation while the shared credential can reach them.

## Affected environments and impact

The issue affects any deployment of this server where `COUCHDB_HOST`, `COUCHDB_USER`, and `COUCHDB_PASSWORD` are configured and the routes are reachable. The repository's startup configuration requires these variables (see [`server.js:139`](../../server.js#L139)–[`server.js:153`](../../server.js#L153)); local secret values and live deployment settings were deliberately not read. Production cross-tenant confidentiality and integrity impact depends on the configured account's grants. If it is an all-database account, unauthorized callers can potentially read, alter, or delete church content across tenants; at minimum, all databases reachable to that account are exposed to unauthenticated operations.

No request was sent to a production or staging system. This conclusion is based on the route implementation and middleware ordering in the audited checkout. The exact deployed database privilege scope remains a verification item for the independently authorized hotfix.

## Recommended independent hotfix

Treat this as a Phase 0 security hotfix, separate from the permissions initiative:

1. Disable or remove the unrestricted `/db` proxy. If compatibility requires a proxy, accept only an authenticated request, derive the tenant database from the server-validated membership/session context, allowlist the exact operations needed by the content client, and reject all other paths, databases, and methods.
2. Require a current authenticated human or explicitly authorized device session before issuing content-database access from `/api/getDbSession`; verify church membership and content-access eligibility on every issuance.
3. Replace shared browser-facing CouchDB authentication with per-tenant, least-privilege, revocable credentials or a server-mediated content API. Never return a credential whose authorization spans churches.
4. Review CouchDB audit/access logs for unauthenticated proxy use and inspect actual database grants. Rotate/revoke shared credentials and cookies if logs or deployed grants show exposure; preserve the investigation evidence.
5. Add adversarial tests proving anonymous requests, wrong-church sessions, display-only sessions, and valid members of another church cannot read or write a target tenant database, while supported same-tenant content replication continues to work.

The route-level containment described above is implemented locally under the Phase 0 request. The original production operations (credential rotation, CouchDB grant inspection, cookie invalidation, incident-log review, and deployment) remain unperformed and require the authorized operations process. Do not mark this finding resolved until the tenant-scoped credential/ACL chain is deployed and verified.

## Branch comparison

The follow-on branch `in-progress-2` contains the security work in commits `33dd9c7f1` (tenant-scoped CouchDB authentication), `e67c09929` (hardening), and `b056bc250` (shared Bible DB authorization). These commits are not ancestors of `in-progress-4`; their changed server and CouchDB-auth files are absent from this audited checkout. They are evidence for a candidate remediation design, not a fix present in the target branch, and were not merged.

