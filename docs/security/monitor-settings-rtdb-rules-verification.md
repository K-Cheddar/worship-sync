# Monitor settings Realtime Database rules verification

**Status: Incomplete.** The production Realtime Database rules and the production
authorization model for this path were not available in this repository, so the
metadata fields and controller authorization have not been verified against
production.

## Evidence in this repository

- `.firebaserc` names `worshipsync-d8e28` as the default project.
- `firebase.json` configures Firestore rules only. It does not point to
  production Realtime Database rules.
- `client/firebase.database.emulator.json` loads
  `client/database.emulator.rules.json`, which permits every read and write.
  These emulator rules are test scaffolding and provide no evidence about
  production access control.
- The client gates monitor settings publication on its current church, database
  session, connection, and `writeCapabilities.presentation` state. Those
  client checks do not establish what production Realtime Database rules allow.

## Required production checks

Before claiming production compatibility, obtain the deployed Realtime Database
rules for `worshipsync-d8e28` from their authoritative source and verify the
following at
`churches/{churchId}/data/monitorSettings`:

1. An authorized presentation controller for that church can read and write the
   object. The client uses `runTransaction`, which reads the current value
   before committing an update, so the rules must authorize both operations at
   this location.
2. An authenticated user with no membership in that church is denied access.
3. A display-only identity/session is denied writes, even if it can read the
   presentation.
4. An authorized controller for another church cannot read or write this
   church's settings.
5. Rule validation accepts the transaction's publication metadata:
   - `__worshipSyncPublicationSequence`: a safe positive integer reservation;
   - `__worshipSyncPublishedSequence`: a safe positive integer that does not
     advance past the active reservation;
   - `__worshipSyncPouchRevision`: the saved PouchDB revision string, or an
     absent/null value when the saved revision is null.
6. Existing settings and unrelated fields remain valid when a controller
   transaction adds or updates those metadata fields. RTDB removes null-valued
   children, so validation must accept the resulting missing revision field.

Use the application's real authenticated identities, claims, and membership
records for these checks; do not assume the client-side capability flag is a
server authorization claim. Once the deployed rules are available, add an
emulator test configuration using those rules and representative auth tokens.
The minimum proof is one successful authorized transaction plus denied read or
write attempts for each of the three unauthorized cases above. Keep the
permissive rules confined to the existing isolated demo emulator job.

## Current coverage boundary

The required demo-project RTDB emulator job exercises transaction ordering,
stale-ticket rejection, metadata persistence, field-scoped updates, and null
timer behavior using permissive emulator-only rules. It does not test
production rules or authenticated role boundaries. Production compatibility
and authorization therefore remain an explicit release verification gap.
