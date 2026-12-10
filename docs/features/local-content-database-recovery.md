# Local content database recovery

**Contract status:** Permanent local database resilience for all supported installations. Startup inspection and recovery are automatic when verified local health conditions qualify; no tenant activation or separate build configuration is required.

## Startup and health checks

Controller startup first honors the persisted database-generation selection, then uses the existing local PouchDB synchronization flow. On the first startup for a local database generation, a module worker scans PouchDB IndexedDB `document-store` metadata with a readonly cursor before cache hydration or remote content replication. A small IndexedDB record stores only state and metrics; it does not contain bodies, document IDs, or revision IDs.

Healthy generations remain eligible for another inspection once every 30 days on startup by default. Two consecutive failed content-write batches with high incoming leaf, history-depth, or estimated-metadata complexity can also request a one-shot inspection at the next startup. Ordinary network/authentication failures and isolated slow/large batches do not trigger it. An unsupported or incomplete health inspection records health as unknown, allows normal database use and sync, and suppresses repeated scans for the normal inspection interval. It does not turn an otherwise usable installation into a maintenance screen. Only complete inspection can establish pathology or healthy status.

Recovery eligibility requires unusual repeated revision-tree nodes: at least 1,000 nodes, at least 256 duplicates, and at least 20% duplication; or at least 2 MiB of metadata, at least 128 duplicates, and at least 5% duplication. Ordinary conflict leaves, tombstones, network errors, authentication errors, and slow connections do not qualify by themselves. Inspection bounds are 100,000 documents, 1,000,000 nodes, 50,000 unique leaves, 256 MiB of total metadata, 16 MiB for one metadata record, and 1,000 local control documents. Exceeding a bound or encountering an unsupported row is incomplete inspection, never a healthy result.

## Coordination, verification, and retention

An eligible recovery holds an origin-wide exclusive Web Lock for the tenant's local content storage. Other computers, tablets, profiles, and Electron installations have separate replicas and locks, so they continue normal operation and synchronization. Contexts sharing one browser storage area coordinate through shared and exclusive Web Locks. Recovery flushes the recovering app's registered mutation queues, removes its source database as a write target, and pauses that app's cache hydration and ordinary content sync until cutover or deferral.

Older same-profile app instances do not participate in the Web Lock protocol. Source update-sequence checks detect writes observed before the final check, but cannot close the race between that check and selection. For every recovery attempt, the current app pauses for an explicit operator prerequisite: save drafts, close every other WorshipSync tab/window in the same browser profile or Electron installation, reopen the updated app, then acknowledge and retry. The retry asks before reloading. This is an operational prerequisite, not a machine-enforced guarantee: an older same-storage client left open can still write during or after cutover. Do not begin recovery when the operator cannot establish the single-context condition. Independent devices and profiles remain unaffected.

Using the existing authenticated CouchDB connection, recovery checks each unique local content leaf revision in bounded `_revs_diff` requests of at most 100 revisions and 64 KiB. The non-replicated `media` document is excluded from the server audit and copied with standard local PouchDB replication. Unknown local control documents, missing revisions, authentication/network errors, a changed source sequence, or any incomplete check leave the source selected and suppress content sync in the recovering app until retry. Missing revisions are not pushed automatically because the affected document may be pathological.

The replacement is a uniquely named local PouchDB generation at the existing default revision limit. It is rebuilt through normal authenticated remote-to-local replication with new PouchDB checkpoints. Before selection, recovery checks successful replication, all original leaf IDs and deletion flags, retrievable bodies, attachment digests and bytes, source sequence stability, elimination of pathological trees, and substantial reduction in duplicate nodes. Total metadata size is a diagnostic measurement, not a mandatory percentage reduction. Pathological documents are body-verified one leaf at a time to bound temporary memory; other documents use batches of 25. Attachment lengths are checked before attachment bodies are loaded. The original remains intact until these checks pass.

On December 9, 2026, the existing private production-shaped metadata fixture completed this recovery in headless Chromium with PouchDB 9 and real IndexedDB: 136,916 source node entries, 134,498 duplicates, 180 unique leaves, 8,322,999 serialized metadata bytes, and about 15 seconds recovery time. Chrome's sampled JavaScript heap was 42.1 MB before, at the sampled peak, and after recovery (20 ms sampling). The fixture contains metadata only; its revision bodies and attachment bytes were synthetic. This is a Chromium heap sample, not a browser-process or real-device peak-memory guarantee. Real-device memory and body verification remain part of rollout testing.

Interrupted replication remains in the unselected replacement and resumes from PouchDB's checkpoint with bounded retry backoff. Each later generation points to its predecessor, so pausing a recovery attempt does not select an older generation. A selected replacement is kept across logout and tenant teardown. If it disappears while a retained predecessor exists, startup defers for support rather than reverting. Each predecessor is retained for 30 days. Cleanup requires the local exclusive Web Lock, an unchanged predecessor update sequence, and an operator confirmation to save drafts and close other same-storage windows. Cancel keeps the retained database. If the sequence changes after cutover, the predecessor is retained as possible unsynchronized work.

If recovery is deferred after pathology is confirmed, previously available local content remains available for offline reads where its existing initialization marker permits it. The UI explains deferral and offers retry after backoff. Ordinary and manual content sync remain paused in that recovering app until retry. A failed or incomplete recovery never deletes the selected source. An incomplete health inspection alone does not defer startup or pause sync.

## Availability

Recovery is enabled by default across supported web, installed PWA, and Electron builds. Health thresholds, inspection bounds, authenticated remote checks, same-storage coordination, local update prerequisites, verification, and retention govern whether a particular local database may be replaced. Healthy and unknown-health installations continue normal startup and synchronization. No church-specific configuration or activation release is required.

## Real-device procedure

The affected Chrome IndexedDB database belongs to `https://www.worshipsync.net`. A staging hostname or `localhost` cannot access it. Install the ordinary production client update through the app's existing PWA update/reload flow; no tenant activation setting is involved. This procedure does not change CouchDB or the local database directly. The PWA checks `/api/version` every five minutes and asks the service worker to check for an update when the server version changes; it activates a waiting worker only through the app's explicit update/reload action. Operators must complete that update before acknowledging the single-context recovery prerequisite.

### Affected Chrome profile

1. Save editor drafts and wait for pending saves and replication to settle, then close all WorshipSync tabs in this Chrome profile.
2. Reopen the affected profile at the production website origin and confirm the installed app is updated. Do not clear site data, delete IndexedDB, or run a manual structural repair.
3. Disable the previously enabled `replication-only` startup diagnostic mode for this profile. Other devices and browser profiles for the church may remain active; their replicas are independent.
4. Connect the affected profile to the internet and sign in. If this local database is confirmed pathological, follow the in-app **Recovery paused** prerequisite: save drafts, close every other same-profile WorshipSync tab/window, then use **Retry recovery** and confirm the reload prompt. If health is unknown, normal startup and sync continue without a recovery screen. If a verified recovery defers, use the in-app retry after its displayed condition is resolved; do not clear or edit either local generation manually.
5. Verify the previously affected content, representative saved outlines, conflicts, tombstones, and offline reads. Make an ordinary edit, wait for normal sync, reload, and verify the edit remains and syncs. Close and reopen once. Rerun the read-only revision-tree diagnostic against the selected generation and confirm the pathological tree is gone.

### Android PWA

1. Update the installed PWA from the production origin and save drafts. Disable `replication-only` mode if configured.
2. If recovery is required, close every other WorshipSync window in that Android installation, return to the updated PWA, and acknowledge the prerequisite. Run recovery online. Verify representative content and make an ordinary edit. Confirm it syncs, restart the PWA, verify the selected generation persists, then read saved content offline and sync after reconnecting.
3. Keep independent church devices online during this test.

### Electron

1. Install the ordinary updated Electron build and save drafts.
2. If recovery is required, close every other WorshipSync window in that installation, return to the updated app, and acknowledge the prerequisite. Run recovery online, verify representative content, make and sync an ordinary edit, then restart the application and confirm the edit and selected generation remain.
3. Relaunch offline to verify saved content remains readable; reconnect and confirm normal synchronization. Keep independent church devices online.

Also test two updated contexts that share one browser storage area: recovery must wait or defer on the shared local Web Lock. Test an independent device at the same time: its normal synchronization must continue. The prerequisite prompt and operator procedure cannot identify stale PWA bundles or older Electron windows; the operator must close them before acknowledging. This remains an explicit operator prerequisite, not a claim of machine-enforced legacy-client safety.

Disposable Chromium results validate the implementation path but do not resolve the incident. Do not declare the incident resolved until the actual affected Chrome, Android PWA, and Electron installations recover and demonstrate normal subsequent synchronization.
