# Media preparation readiness Realtime Database rules

This checkout does not define or deploy Realtime Database rules. The root
`firebase.json` only names Firestore rules and indexes. The readiness publisher
therefore requires a separate Realtime Database rules update in the Firebase
project before remote telemetry can be considered authorized or production
verified.

## Required authorization

The checked-in client keeps the legacy path as its default until a coordinated
client/rules cutover is enabled:

```text
legacy default: churches/{churchId}/data/presentation/mediaPreparationReadiness/{outputId}/{deviceId}/{sessionId}
cutover opt-in: churches/{churchId}/data/presentationReadiness/{outputId}/{deviceId}/{sessionId}
```

`VITE_MEDIA_PREPARATION_READINESS_PATH_VERSION=sibling` selects the new path
for a build. The hook reads and writes only the selected version; it does not
dual-read or dual-write. Do not enable the sibling path on only some clients,
because controller diagnostics and display reports would then use different
trees. The strict candidate rules allow display-owned writes only on the sibling
path, so supported controller, projector, monitor, stream, auxiliary, and
remote-display clients must be upgraded with the opt-in before candidate rules
are activated. The legacy path remains the deployed-baseline behavior until
that staged cutover. No production rule or client flag was changed here.

Readiness data is transient and output scoped. The rules below describe the
sibling path used after cutover.

Configure the project's existing authorization claims and role model so that:

- A signed-in controller authorized for `{churchId}` can read readiness below
  that church's presentation path, including the sibling readiness node after
  cutover.
- A paired display authorized for `{churchId}` and `{outputId}` can write and
  remove only its own `{deviceId}/{sessionId}` leaf. It cannot write another
  output, device, session, church, or the parent collection.
- A user without the required session authorization, and a session authorized
  for another church or output, is denied.
- Validation requires the readiness contract `worshipsync.media-preparation-readiness`,
  version `1`, path-matching output/device/session IDs, finite timestamps,
  nonnegative integer counts no greater than `50000`, category totals that do
  not exceed `candidateCount`, and at most eight error strings of at most 180
  characters each. Legacy v1 reports may omit selected-pool fields. When present,
  require all selected fields together: selected finite + pending + excluded
  equals `selectedCandidateCount`; selected finite inventory + deferred finite
  equals inventory `finiteCandidateCount`; mounted surfaces do not exceed
  selected candidates; and selected ready + preparing + failed do not exceed
  `selectedFiniteCandidateCount`. Protected current/transition candidates can
  make selected counts exceed inventory counts, so do not require selected
  candidates to be a subset of inventory.
- `onDisconnect().remove()` and explicit removal are allowed only at the
  authorized session leaf. Session data must not be writable by other display
  sessions.

Do not copy a guessed claim name into production rules. Bind these checks to the
same verified church and paired-output claims already used by the deployed
presentation and manifest rules. Keep the readiness rule separate from the
manifest write rule: displays report only their own readiness, while controllers
own manifest publication.

## Verification procedure

1. In Firebase Console, select the same project and Realtime Database instance
   used by WorshipSync (not Firestore). Open **Realtime Database → Rules** and
   inspect the deployed rules for the path above.
2. In the Rules Playground or the project's Realtime Database emulator, test a
   signed-in authorized controller reading one church's readiness subtree; it
   must succeed.
3. Test a paired display writing a valid report to its claimed church, output,
   device, and session leaf, then removing that leaf; both operations must
   succeed.
4. Repeat the write with a different church ID, output ID, device ID, and
   session ID; each must be denied. Test an unauthenticated user and a user
   lacking the paired-display/controller role; each must be denied.
5. Submit invalid version/contract values, mismatched path IDs, negative or
   fractional counts, category sums above `candidateCount`, finite readiness
   sums above `finiteCandidateCount`, more than eight errors, and an error over
   180 characters; each must be denied.
6. Verify that a display cannot write to the manifest path and that a controller
   cannot use readiness rules to write another church's data.
7. Reconnect an authorized display and confirm its bounded readiness writes
   resume without creating a second active session entry. Leave the display
   disconnected and confirm `onDisconnect` removes its session leaf.

Until these steps pass against the deployed rules or the configured emulator,
the UI's receipt/readiness feedback is best-effort and must not be treated as a
security or delivery guarantee.

## Repository configuration checked

`firebase.json` configures only Firestore (`firestore.rules` and
`firestore.indexes.json`); this checkout has no `database.rules.json`, RTDB
emulator configuration, or RTDB deployment target. The client builds the
church/output path with `getChurchDataPath` in
`client/src/hooks/useMediaPreparationManifest.ts` and uses the existing
authenticated Firebase Realtime Database instance from `GlobalInfoContext`.
No verified RTDB custom-claim names or deployed rule source are available in
this repository. The deployed project must be inspected by its Firebase
administrator and these rules must be written against the project's existing
controller authorization and paired-display identity model. Do not copy claim
names from an example or infer authorization from the client path. Deployment,
emulator validation, and live allow/deny checks are not verified here.
