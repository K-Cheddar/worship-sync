# Repository Owner Operations Checklist

This checklist is for the authorized repository/CouchDB operations owner. It is a production evidence and migration plan; no production systems were accessed or changed during Phase 0 closeout.

## SEC-001: CouchDB tenant isolation

- [ ] Review the existing scoped remediation chain on `in-progress-2`: `33dd9c7f1`, `e67c09929`, and `b056bc250`. Map every changed client/server file and dependency in order. Carry the independent Board Moderation grant through the compatible chain; do not cherry-pick token issuance alone.
- [ ] Record deployed CouchDB version, topology, `require_valid_user`, every relevant database `_security` object, validators, role assignments, CORS, JWT issuer/audience/expiry, and key custody. Redact secrets from evidence.
- [ ] Identify where the shared CouchDB credential is stored, issued, logged, cached, or exposed. Test direct requests with synthetic accounts from two churches and a board-only moderator; verify tenant-crossing access and writes are rejected by CouchDB itself.
- [ ] Confirm backups include documents and attachments, record retention, and complete a restoration rehearsal in an isolated environment before planning cutover.
- [ ] Preserve read-only board replication for an authorized moderator of that church's private board database. Verify attendee/display clients cannot replicate private data, and send hide/highlight/admin mutations through authenticated server APIs.
- [ ] Prepare a compatible client/server migration matrix with supported versions, database provisioning, replication checkpoints, coexistence window, rollback conditions, and a two-church plus board and shared-Bible fixture. Do not cut over while old clients would require broader shared credentials.
- [ ] After migration has removed shared-credential dependencies, schedule credential rotation and session/token invalidation with an approved rollback and monitoring plan. Rotation is an owner action; this checklist does not authorize it now.
- [ ] Review historical access logs for cross-church database access, shared credential use, unusual replication, and relevant administrative changes. Record time range, coverage gaps, and reviewed evidence.

## SEC-008: Firebase and storage evidence

- [ ] Review deployed Firebase Auth/session configuration, Firestore/RTDB rules and claims, relevant Cloud Storage rules, and each configured external storage provider's bucket/container policies.
- [ ] Confirm policies correspond to deployed client/server versions and test tenant/resource ownership using isolated fixtures. Preserve redacted exports and test results.
- [ ] Keep SEC-008 classified as an evidence gap until the review is complete; missing evidence alone does not establish a vulnerability.

## SEC-001 accountability

- [ ] Assign one accountable owner and a target remediation or decision date in `implementation-tracker.md`. Do not infer either from commit authorship.
