# Invitation Defaults and Administrator Protection

## Invitation creation

`createInvite` now requires an explicit `role` of `admin` or `member`; omitted or invalid role returns a client error. Omitted access is normalized by the explicit role: an explicitly selected admin receives the established full-access default, while a member defaults to no Controller, app, Teams, or Services access. An explicit admin selection follows the existing admin/full-access behavior intentionally; the handler does not infer admin from missing fields. Explicitly supplied invalid permission data is normalized/validated rather than silently granting authority.

This changes the unsafe implicit-admin default into an explicit admin choice. Current UI call sites and older API clients must be checked before rollout. A caller that previously omitted role will now be rejected and should send the intended role.

## Last-admin invariant

The Firestore demotion path performs target membership/role validation, queries active admins, rejects removing the final active admin, updates the membership, and writes the `admin_removed` security event inside the same Firestore transaction. This makes the database commit the linearization boundary for concurrent demotions. Membership removal of an admin also records `admin_removed` within its Firestore transaction alongside the membership removal event.

The non-Firestore in-memory fallback serializes admin reductions with a per-church process-local lock and records the event after the in-memory mutation. That is useful for deterministic tests/development but is not a multi-instance distributed invariant. Production should use the Firestore transaction path; if a supported deployment can use the fallback, fail closed or provide a shared transactional lock/audit store before claiming protection across instances.

## Audit integrity

Firestore-path admin-removal audit data is committed atomically with the protected membership change. Admin recovery promotion now commits the recovery-request status, membership/admin count, and `admin_recovery_approved` event together as well. Logging after commit is treated as observability only and cannot turn a successful committed mutation into a false failure response. Non-Firestore fallback audit is not atomic; a failed secondary audit write is logged best-effort while the committed promotion stays successful. This change does not create a general-purpose audit framework or alter every permission mutation path.

## Verification and remaining gates

`server/accountTeamLeads.test.js` and invitation lifecycle tests were run under Node 24 in the focused server batch; explicit Board Moderation persistence through invite edits and acceptance is covered. The in-memory concurrency and recovery tests are not a Firestore emulator test. Emulator transaction tests were added for demotion/removal races, atomic audit behavior, and existing recovery promotion/count behavior, but could not start because Java is unavailable in the environment. Before release, run those tests against an isolated emulator, inspect all supported invitation API callers, and verify transaction retry and audit failure behavior on that path.
