# Native background sync feasibility gate

## Decision

Phase A is independently shippable. Foreground recovery now waits through a
short grace period and checks the current replication state before replacing a
handle. Initial content pulls retain their observed pending baseline across
credential renewal and display an indeterminate resuming state when the saved
data makes a percentage unreliable.

Phase B has not been run on physical devices. This workspace has an unauthorized
Android emulator (`emulator-5554`); no iOS device tooling is available. These
results do not establish that background synchronization works or fails.

| Platform | Phase B result | Phase C decision |
| --- | --- | --- |
| Android | Not evaluated on a physical device | No-go pending the test below |
| iOS | Not evaluated on a physical device | No-go pending the test below |

Do not claim native background feasibility from a build, emulator run, mocked
test, foreground return, or service/assertion lifetime alone.

## Required test setup

Use a debug-signed native build, an isolated test tenant, and a dedicated test
account. Never use a production church database. Keep the phone unplugged from
power throughout each run. Enable wireless device debugging before unplugging
so the database can be observed without waking the app by reconnecting a cable.

Seed the tenant with enough documents and attachments for the initial pull to
run for several minutes while foregrounded. Record the source document count,
the local PouchDB name, the authorized source/target pair, and the starting
replication checkpoint. Add a small set of uniquely named marker documents so
each saved batch can be counted after the run.

The test build needs a temporary native SQLite transaction probe at the
Cordova SQLite boundary. After a transaction commits successfully, record its
timestamp, local PouchDB name, and any changed `_local/` document id. Do not log
document contents, credentials, or tenant data. Capture native logs while the
app is backgrounded. On resume, read those same checkpoint rows through PouchDB
and confirm their `rev` and sequence values match the native commit log.

The Cordova SQLite adapter stores PouchDB local documents in `local-store`.
When inspecting a copied database, compare the `_local/` rows before and during
the background interval with:

```sql
SELECT id, rev, json
FROM "local-store"
WHERE id LIKE '_local/%'
ORDER BY id;
```

Keep the database, `-wal`, and `-shm` files together for each snapshot. A
checkpoint event observed only after foreground return does not prove that the
checkpoint committed while backgrounded.

## Common procedure

1. Install the instrumented build and sign in to the isolated test account.
   Confirm the intended church and database names before starting the pull.
2. Start a substantial initial content pull and wait for at least two batches
   to commit in the foreground. Record their marker ids and `_local/` checkpoint
   rows.
3. Switch to another app while the pull is active. Capture replication change
   events and native SQLite transaction commits without bringing WorshipSync to
   the foreground.
4. Repeat with the screen locked. Keep it locked long enough to cover multiple
   expected PouchDB batches.
5. In separate runs, return before the pull finishes and after it finishes.
   Compare marker documents, checkpoint rows, and completion readiness.
6. Repeat with the network disconnected while backgrounded, then restore the
   network before returning. Verify the same replication id and that only work
   after the last durable checkpoint is fetched again.
7. Renew authentication for the same account and church, then repeat the pull.
   Confirm that the authorized source/target pair and checkpoint id are stable.
8. Force-stop the app after a captured checkpoint, relaunch it, and verify the
   saved documents, local changes, and checkpoint remain. Confirm replication
   resumes from that checkpoint.
9. Repeat each scenario at least three times per supported OS version. Keep a
   screen recording, native log, database snapshots, and a short result table.

Each run passes only when native commit evidence shows the PouchDB checkpoint
advancing during the background interval, the checkpoint row is still readable
after return, downloaded documents remain available, and a restart does not
redownload batches already covered by the durable checkpoint. A notification,
foreground-service state, background assertion, or completed build is not a
substitute for those observations.

## Android-specific procedure

For the disposable test build, start a temporary `dataSync` foreground service
while the app is visible and an eligible replication is already active. Keep
the service non-exported and non-sticky, and use only the required low-importance
system notification. Do not add scheduled work, a battery exemption, or an
idle/live-listener lease to the test.

Use wireless ADB on a physical Android device. Verify the device is authorized
with `adb devices -l`, then use Android Studio Device Explorer to capture the
test tenant's SQLite database and its WAL files while WorshipSync remains
backgrounded. Record the native SQLite commit probe output at the same time.
`dumpsys` showing a running service is context only; it is not evidence that
PouchDB advanced a checkpoint.

Record device model, Android version, app build, network state, service start
result, notification visibility, checkpoint commits, return time, and final
database counts. Include a run where the OS denies the service start and verify
that foreground synchronization remains recoverable without a crash or orphaned
service.

## iOS-specific procedure

For the disposable test build, request `UIApplication.beginBackgroundTask` only
around an already-started initial pull, finite manual pull/push, and its
checkpoint/finalization work. Log acquisition, expiration, and release from the
native side. Do not infer a fixed execution allowance or extend the assertion
for continuous live replication.

Use a physical iPhone with a development-signed build and capture native SQLite
commit probe output through the device console while the app is backgrounded
and while the screen is locked. Capture the SQLite database and WAL state before
returning when the device tooling permits it; after return, query the same
checkpoint row and verify it matches the native commit record. A task assertion
that remains active without a checkpoint commit does not pass.

Record iPhone model, iOS version, build, background duration, assertion expiry
behavior, native commit records, checkpoint values, return time, and final
database counts. Repeat with connectivity loss and process termination.

## Phase C release gate

Make a separate go/no-go decision for each platform from the physical-device
results. If an existing WebView replication and Cordova SQLite bridge cannot
reliably finish already-started work, stop and document that limit before
considering a different architecture.

If Android passes, production work must use the non-exported, non-sticky
`dataSync` foreground service, honor start restrictions and the six-hour limit,
handle `Service.onTimeout` and denied starts, and prove deterministic lease
cleanup. Keep resources scoped to account, church, database session, and
replication generation. Before Google Play release, complete its foreground
service declaration and provide the required demonstration video.

If iOS passes, production work must acquire assertions before eligible work,
release them immediately on completion or expiry, and resume from durable
checkpoints. Treat `beginBackgroundTask` as best-effort completion; the system
may expire it before a substantial initial sync finishes.

Neither platform may add periodic/scheduled sync, notification onboarding,
battery optimization exemptions, a second replication engine, or unsupported
WebView keep-alive behavior.
