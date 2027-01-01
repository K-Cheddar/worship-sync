# Discussion-board aggregate capacity and compatibility evidence

Status: local synthetic benchmark and repository review, 2026-12-17. No production CouchDB, Firestore registry, app configuration, or release was accessed or changed.

## Synthetic benchmark

Run with `node --expose-gc scripts/benchmark-discussion-board-aggregate.mjs`. The script builds aliases with the production `boardService.js` constructors and transformations. Each weekly session is retained. Posts include author and participant identifiers, timestamps, hidden/highlighted/deleted flags, and `editedAt` on a sample of posts. Five local operation samples are reduced to their median. The measured operation includes the aggregate transform and `JSON.stringify` of the complete document sent by an alias PUT.

Representative text is 103 characters; the maximum is the enforced 800 characters. JSON bytes are the uncompressed request-body size. The same figure is only a rough proxy for a full-revision replication payload; no replication traffic was captured. The retained heap column is a forced-GC Node heap delta for the aggregate object, not browser heap or SQLite storage. Timings exclude HTTP, CouchDB serialization and disk work, replication, compression, and concurrent writers.

Environment: Node v24.12.0, Windows x64, desktop development host. These results do not establish Android tablet readiness.

| Synthetic board | Sessions / posts | Text | JSON body | Retained Node heap delta | Create + serialize | Moderate + serialize | Rotate + serialize |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| New board | 1 / 0 | 103 chars | 552 B | <0.01 MiB | 0.01 ms | — | 0.01 ms |
| Normal single service | 1 / 40 | 103 chars | 17,598 B | 0.04 MiB | 0.04 ms | 0.04 ms | 0.05 ms |
| 50 posts/week × 1 year | 52 / 2,600 | 103 chars | 1,120,247 B | 1.72 MiB | 2.49 ms | 2.56 ms | 2.81 ms |
| 100 posts/week × 1 year | 52 / 5,200 | 103 chars | 2,228,140 B | 3.40 MiB | 4.71 ms | 4.89 ms | 5.16 ms |
| 100 posts/week × 3 years | 156 / 15,600 | 103 chars | 6,683,805 B | 10.12 MiB | 14.73 ms | 14.12 ms | 13.41 ms |
| Large: 250 posts/week × 3 years | 156 / 39,000 | 103 chars | 16,654,942 B | 25.60 MiB | 32.41 ms | 33.91 ms | 33.03 ms |
| 100 posts/week × 1 year | 52 / 5,200 | 800 chars | 5,852,540 B | 4.11 MiB | 7.90 ms | 8.11 ms | 8.04 ms |
| 100 posts/week × 3 years | 156 / 15,600 | 800 chars | 17,557,005 B | 12.17 MiB | 24.72 ms | 25.26 ms | 27.36 ms |

The sample shows ordinary one-service and one-year representative boards remain small in this local transform/serialization benchmark. Growth is linear in retained post text and history. The three-year, 100-post weekly case is already 6.68 MB of JSON before CouchDB's own document-size accounting; maximum-length three-year content and the large scenario exceed 16 MB of JSON. These are capacity scenarios, not proposed product limits.

The 250-post weekly case is a deliberately high-volume scenario, not a usage forecast. Weekly sessions and post counts are assumptions only.

Apache CouchDB 3.5 documents a default `couchdb/max_document_size` of 8,000,000 bytes, measured using its serialized Erlang representation rather than JSON wire bytes; an oversized document write returns HTTP 413. Its separate default HTTP body limit is 4 GiB, so the document limit is the relevant constraint here. The repository contains no override for either setting. The live provider's effective config was not accessible, and JSON size cannot be treated as an exact comparison with CouchDB's Erlang size. Therefore the 6.68 MB case needs a production-matched CouchDB write test before a safe retained-history envelope can be stated. The 16.65–17.56 MB cases exceed the documented default by JSON size alone.

The Docker daemon is unavailable in this environment, so this run did not measure CouchDB latency, actual 413 thresholds, conflict/retry frequency, database file growth or compaction, PouchDB replication, wire bytes, browser heap, client rendering, or native SQLite. No board-level concurrency simulation was treated as real conflict evidence. Historical CouchDB 3.3.3/3.5.3 integration evidence in the migration runbook covers tenant migration/security and is not a benchmark or integration test for this aggregate document shape.

## Query finding and optimization

Board moderation previously read all alias rows and then fetched alias bodies one by one when locating an aggregate post. Current controller clients now send the selected alias ID with hide/highlight requests. The server verifies that alias resolves in the authenticated database and looks up the post in that one aggregate. The old request shape remains supported for compatibility and still uses its prior fallback scan. The aggregate post lookup itself scans sessions/posts in the selected alias; this benchmark's last-post lookup remained below 1 ms locally, excluding network and CouchDB time.

The public attendee pages already use the stable `/api/boards/:aliasId/posts` API and do not use this alias-wide moderation lookup.

Board listing was not benchmarked across a synthetic set of many large aliases. The server currently reads alias bodies with `_all_docs?include_docs=true` before projecting small summaries, and the controller's local PouchDB list reads full alias docs to sort titles. Thus summary response bytes are small, but CouchDB-to-server/local document materialization still scales with aggregate size. A capacity/size monitor or administrator-facing indicator would be useful because there is no aggregate post-count limit and a rejected over-size write would otherwise surface only as a failed mutation. Neither is implemented; actual CouchDB size configuration must be known before choosing an alert threshold.

## Client/server compatibility findings

| Surface | Update behavior found in this checkout | Consequence for a v2 alias |
| --- | --- | --- |
| Browser | New web assets are deployed with the server. An already-open tab continues its loaded JavaScript until reload. | A stale controller can keep reading the old standalone-document shape. |
| Installed PWA | Service worker checks periodically and waits for an explicit operator refresh; it does not automatically take control of open pages. Offline or long-running installs can remain on old assets. | Treat as a potentially stale controller until visibly updated and restarted. |
| Electron | Loads bundled `file://` assets. Most production builds download updates in the background and install on app quit; macOS can use the manual release path. | An open desktop controller can remain on the old schema indefinitely. |
| Android Capacitor | Uses bundled `dist-capacitor` assets. About can discover and open a signed APK download; installation is user initiated. The bundle uses local PouchDB/SQLite. | Existing installs do not receive the new controller code through a web refresh; an old controller can fail to display migrated posts. |
| iOS Capacitor | The repository has an iOS project and a `cap:sync:ios` build step; no iOS release/update workflow or in-app updater was found. Distribution state is unknown. | If distributed, update requires the applicable native distribution process; it cannot be assumed current. |
| Shared workstations / presentation displays | These are browser, PWA, or Electron sessions and can stay open for long periods. | Operator confirmation/restart is required to know the session runs current code. |
| Public attendee page | Uses server APIs whose URL and response shape remain stable. | Old attendee pages can continue to read/post through the API, subject to current endpoint behavior. |
| Server | `.github/workflows/auto-release.yml` deploys a published release to Heroku from `master`. It has no board-write freeze, client-version gate, or drain verification step. | Old/new server code cannot be assumed absent at the moment the first alias migrates. |

The new controller understands v1 and v2 data. An older controller expects standalone `board:` and `post:` documents in its local PouchDB view. Once lazy migration has persisted the aggregate and deleted those child documents, an old controller can display an empty/incomplete board. A public attendee client is different because it reads the stable HTTP API.

Registry review found no safe automatic repair for a Firestore alias record whose church/database ownership disagrees with the verified CouchDB alias. Registration/recovery rejects the mismatch, and the migration tool blocks. There is no supported admin endpoint to reassign such a record; resolution requires an audited comparison of all CouchDB branches and the registry record. No production registry records were inspected or repaired here.

Heroku Preboot is a per-app feature and the repository does not state whether it is enabled on the current app. Heroku documents that, when enabled, old and new web dynos overlap during release and there can be a short routing overlap. Heroku sends `SIGTERM` on shutdown, allows 30 seconds, and starts replacements as old dynos receive the signal; graceful connection draining alone does not prove all old board requests have finished before a new writer starts. The current GitHub workflow does not check Preboot or hold a release for a board cutover.

## Release and rollback gate

Do not allow the first production v2 mutation until the owner chooses and approves the client-update, downtime, and rollback policy. The current workflow cannot enforce a coordinated client update or prove old board writers have stopped. A simple instruction to drain old workers is not sufficient evidence for this deployment configuration.

Smallest operational path to validate after approval:

1. Build and test an isolated copy using the production-matched CouchDB version/config and representative legacy fixtures. Verify document sizes, all posts/session metadata, conflict branches, retry behavior, and client replication on a low-powered Android device.
2. Before a production release, inspect the actual Heroku app's Preboot setting and dyno formation. Change the deployment workflow to require a deliberate release window and to prevent automatic release while the cutover gate is closed. The current `master` push workflow does not do this.
3. Schedule the approved client update and any downtime. Identify the supported browser/PWA/Electron/native clients and shared displays; verify the required versions are installed and all long-running controller/display sessions have restarted. A deployment alone cannot force native APK or existing Electron sessions to update.
4. Freeze board writes using an explicitly tested server-side mechanism and verify old server processes and in-flight board requests are gone before opening aggregate writes. Heroku maintenance mode alone has not been verified to fence direct CouchDB replication, so it must not be treated as that mechanism.
5. Back up and record the restore point, enable the approved release, then verify one migrated board end to end: current/historical sessions, post counts/metadata, attendee API, moderation, display, replication to each supported client, and deletion. Monitor 409s, 413s, migration failures, and aggregate JSON sizes before resuming normal writes.

Rollback boundary:

- Before the first alias is converted, stop the release, restore the previous app version if needed, and leave board data untouched.
- After any alias conversion, do not roll back only the server/client to a pre-v2 release: that version does not read embedded posts. No tested v2-to-v1 reverse converter exists. The safe engineering response is to keep the v2 reader/writer active, stop further migrations/writes as appropriate, and forward-fix. Restoring a backup may lose posts created after its restore point; that recovery tradeoff needs an explicit retention/rollback decision.
- A rollback that restores the old representation requires a reviewed reverse conversion that recreates standalone docs without discarding current v2 changes, plus an isolated test and verified backup. It is not implemented here.

## Decisions and remaining evidence

- Approve either a coordinated update window with temporary board-write downtime, or a separately scoped compatibility mechanism that makes mixed clients/writers safe. No such policy or mechanism is implemented by this report.
- Confirm the production CouchDB document-size setting and choose an operator response for boards approaching it. No retention limit, truncation, or architecture change is proposed here.
- Decide whether to add aggregate-size monitoring or an administrator-facing capacity indicator after the provider limit is confirmed.
- Decide whether post-migration recovery is forward-fix only or requires a tested reverse converter before release.
- Run the production-matched CouchDB aggregate/tombstone/conflict/size integration, mobile replication/rendering/storage checks, concurrent-participant conflict measurements, and database compaction measurements in an isolated environment with Docker/device access.
