# Invitation Defaults and Administrator Protection

## Invitation creation

`createInvite` now requires an explicit `role` of `admin` or `member`; omitted or invalid role returns a client error. Omitted access is normalized by the explicit role: an explicitly selected admin receives the established full-access default, while a member defaults to no Controller, app, Teams, or Services access. An explicit admin selection follows the existing admin/full-access behavior intentionally; the handler does not infer admin from missing fields. Explicitly supplied invalid permission data is normalized/validated rather than silently granting authority.

This changes the unsafe implicit-admin default into an explicit admin choice. Current UI call sites and older API clients must be checked before rollout. A caller that previously omitted role will now be rejected and should send the intended role.

## Last-admin invariant

The Firestore demotion path performs target membership/role validation, queries active admins, rejects removing the final active admin, updates the membership, and writes the `admin_removed` security event inside the same Firestore transaction. This makes the database commit the linearization boundary for concurrent demotions. Membership removal of an admin also records `admin_removed` within its Firestore transaction alongside the membership removal event.

The non-Firestore in-memory fallback serializes admin reductions with a per-church process-local lock and records the event after the in-memory mutation. That is useful for deterministic tests/development but is not a multi-instance distributed invariant. Production should use the Firestore transaction path; if a supported deployment can use the fallback, fail closed or provide a shared transactional lock/audit store before claiming protection across instances.

## Audit integrity

Firestore-path admin-removal audit data is committed atomically with the protected membership change. Logging after commit is treated as observability only and cannot turn a successful committed mutation into a false failure response. Non-Firestore fallback audit is not atomic and is documented as a remaining limitation. This change does not create a general-purpose audit framework or alter every permission mutation path.

## Verification and remaining gates

`server/accountTeamLeads.test.js` covers omitted/invalid role rejection, safe member defaults, explicit admin defaults, non-admin inability to invite an admin, and concurrent demotion/removal behavior using the existing in-memory test adapter. Invitation lifecycle suites were run as documented in [Phase 0 status](phase-0-status.md). They were run under Node 22, and the concurrent test is not a Firestore emulator test. Before release, run Node 24 suites and Firestore transaction/race tests against an isolated emulator, inspect all invitation API callers, and test audit-write failure behavior on the real transaction path.
