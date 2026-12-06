# Phase 0 Deployment Evidence Checklist

This checklist is for the authorized deployment and data owners. It is not permission to change production. Do not put secrets, raw tokens, volunteer records, or unredacted customer content in the evidence package.

For each item record: owner, date, environment, application/source revision, configuration or policy version/hash, redacted command/tool version, synthetic test fixture, expected result, observed result, reviewer, and follow-up. Redact credential values and personal data.

## CouchDB and client cutover

- [ ] Confirm deployed CouchDB version, cluster nodes, auth handlers, JWT support, CORS origins/headers, `require_valid_user`, and default security.
- [ ] Inventory content, board, Bible and system databases; capture redacted database names, `_security` role shape, validators/design-doc revisions, document/attachment counts, and replication status.
- [ ] Identify actual server credential scope and all request-serving call sites. Rotate/revoke broad credentials only after replacements are validated.
- [ ] Confirm `/db` returns 410 from deployed server and `/api/getDbSession` requires app authentication; confirm that shared session cannot be used cross-tenant. Current source does not yet meet the latter assertion.
- [ ] Test anonymous, wrong-church human, member, workstation, display, revoked/expired principal and client-supplied tenant/database/role values on synthetic tenants A and B.
- [ ] Test reads, writes, bulk docs, attachments, tombstones, design docs, `_security`, database administration, `_all_dbs`, and unauthorized board/Bible access.
- [ ] Confirm deployed web/PWA/Electron version support, exact client/server auth mode match, local Pouch data preservation, church/account switching, retry and rollback behavior.

## Firebase and storage

- [ ] Compare deployed Firestore rules to `firestore.rules`; run emulator denial tests for client reads/writes and verify every supported client flow remains server-mediated.
- [ ] Obtain exact deployed RTDB rules and custom-token claims/provider config. Map all direct client paths, read/write operations, device kinds and revocation behavior. Run stale-claim and cross-tenant emulator tests.
- [ ] Confirm whether Firebase Storage has any live workflow; inspect bucket policy only if it does.
- [ ] Review R2 IAM, bucket policy, CORS, signed URL TTL, upload/read authorization, quota and lifecycle configuration.
- [ ] Review Cloudinary signing preset/folder/format/size restrictions, public CDN expectations, owner checks and quota behavior.
- [ ] Review Mux upload URL lifecycle, CORS, playback policy, asset limits and intended public accessibility.

## Sessions, streams, audit, and admin controls

- [ ] Record production instance/dyno topology, session affinity, restart/release behavior and session store. Do not assume source defaults match deployment overrides.
- [ ] Verify session loss/recovery, persistent credential revocation, OAuth, trusted-device, workstation/display, logout, CSRF, account switching and Controller recovery.
- [ ] Test admin invite role required, member safe defaults, final-admin demotion/removal, concurrent transaction race, and durable audit on Firestore emulator/staging fixtures.
- [ ] Capture Teams SSE behavior before/after revoke, session expiry, device revoke and multi-instance mutation. Source now revalidates on event delivery and heartbeat and bridges cross-instance revisions; verify those behaviors in the Firestore emulator and deployed topology.
- [ ] Verify the stream emits only generic scoped invalidations and that each REST refresh uses current authorization; source route/transport tests cover payload omission and revocation, while live deployment evidence remains outstanding.

## Release and incident evidence

- [ ] Run supported Node 24 test suites, client lint/typecheck/build, relevant browser/Electron flows, and isolated CouchDB/Firebase emulator suites.
- [ ] Record supported-client floor and user-facing compatibility notice for legacy attendee board posts and older board clients.
- [ ] Review access logs for historical `/db` and shared Couch session use through an authorized incident process. Preserve redacted findings and rotate secrets only under the approved operational runbook.
- [ ] Demonstrate rollback that preserves local Pouch data and never restores unrestricted `/db`, broad shared cookies, or permissive database rules.
- [ ] Obtain independent security and product-owner sign-off for unresolved operational tradeoffs before release.

## Current evidence status

No production evidence above was collected in this task. The local source and test evidence is summarized in [Phase 0 status](phase-0-status.md). F-01, F-05, F-10 and deployment verification remain open or partial.
