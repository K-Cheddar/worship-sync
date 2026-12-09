# Local content database recovery

**Contract status:** Permanent offline resilience infrastructure behind a build-time tenant allowlist. Broad activation remains disabled until the affected Chrome profile, Android PWA, and Electron installation complete real-device recovery checks.

## Startup and health checks

When the allowlist is empty, controller startup honors an already completed database-generation selection, then uses the existing local PouchDB synchronization flow. On the first enabled startup for a tenant and local database generation, a module worker scans PouchDB IndexedDB `document-store` metadata with a readonly cursor before cache hydration or remote content replication. A small IndexedDB record stores only state and metrics; it does not contain bodies, document IDs, or revision IDs.

Healthy generations remain eligible for another inspection once every 30 days on startup by default. `VITE_CONTENT_DB_HEALTH_CHECK_INTERVAL_MS` can set a build-time interval from one day to one year; this does not require a recovery-mechanism version change. Two consecutive failed content-write batches with high incoming leaf, history-depth, or estimated-metadata complexity can also request a one-shot inspection at the next startup. Ordinary network/authentication failures and isolated slow/large batches do not trigger it. Interrupted and incomplete inspections are never recorded as healthy.

Recovery eligibility requires unusual repeated revision-tree nodes: at least 1,000 nodes, at least 256 duplicates, and at least 20% duplication; or at least 2 MiB of metadata, at least 128 duplicates, and at least 5% duplication. Ordinary conflict leaves, tombstones, network errors, authentication errors, and slow connections do not qualify by themselves. Inspection bounds are 100,000 documents, 1,000,000 nodes, 50,000 unique leaves, 256 MiB of total metadata, 16 MiB for one metadata record, and 1,000 local control documents. Exceeding a bound or encountering an unsupported row is incomplete inspection, never a healthy result.

## Coordination, verification, and retention

An eligible recovery holds an origin-wide exclusive Web Lock for the tenant's local content storage. Other computers, tablets, profiles, and Electron installations have separate replicas and locks, so they continue normal operation and synchronization. Contexts sharing one browser storage area coordinate through shared and exclusive Web Locks. Recovery flushes the recovering app's registered mutation queues, removes its source database as a write target, and pauses that app's cache hydration and ordinary content sync until cutover or deferral.

Older same-profile app instances do not participate in the Web Lock protocol. Source update-sequence checks detect writes observed before the final check, but cannot close the race between that check and selection. For the initial rollout, save drafts and close other WorshipSync tabs/windows in the affected installation before recovery. Do not claim old same-profile clients are fully protected until a local legacy-client coordination mechanism is added and tested.

Using the existing authenticated CouchDB connection, recovery checks each unique local content leaf revision in bounded `_revs_diff` requests of at most 100 revisions and 64 KiB. The non-replicated `media` document is excluded from the server audit and copied with standard local PouchDB replication. Unknown local control documents, missing revisions, authentication/network errors, a changed source sequence, or any incomplete check leave the source selected and suppress content sync in the recovering app until retry. Missing revisions are not pushed automatically because the affected document may be pathological.

The replacement is a uniquely named local PouchDB generation at the existing default revision limit. It is rebuilt through normal authenticated remote-to-local replication with new PouchDB checkpoints. Before selection, recovery checks successful replication, all original leaf IDs and deletion flags, retrievable bodies, attachment digests and bytes, source sequence stability, elimination of pathological trees, and substantial reduction in duplicate nodes. Total metadata size is a diagnostic measurement, not a mandatory percentage reduction. Pathological documents are body-verified one leaf at a time to bound temporary memory; other documents use batches of 25. Attachment lengths are checked before attachment bodies are loaded. The original remains intact until these checks pass.

On December 9, 2026, the existing private production-shaped metadata fixture completed this recovery in headless Chromium with PouchDB 9 and real IndexedDB: 136,916 source node entries, 134,498 duplicates, 180 unique leaves, 8,322,999 serialized metadata bytes, and about 15 seconds recovery time. Chrome's sampled JavaScript heap was 42.1 MB before, at the sampled peak, and after recovery (20 ms sampling). The fixture contains metadata only; its revision bodies and attachment bytes were synthetic. This is a Chromium heap sample, not a browser-process or real-device peak-memory guarantee. Real-device memory and body verification remain part of rollout testing.

Interrupted replication remains in the unselected replacement and resumes from PouchDB's checkpoint with bounded retry backoff. Each later generation points to its predecessor, so disabling new attempts does not select an older generation. A selected replacement is kept across logout and tenant teardown. If it disappears while a retained predecessor exists, startup defers for support rather than reverting. Each predecessor is retained for 30 days. Cleanup requires the local exclusive Web Lock and an unchanged predecessor update sequence. If that sequence changes after cutover, the predecessor is retained as possible unsynchronized work.

If recovery is deferred, previously available local content remains available for offline reads where its existing initialization marker permits it. The UI explains deferral and offers retry after backoff. Ordinary and manual content sync remain paused in the recovering app until retry. A failed or incomplete recovery never deletes the selected source.

## Rollout configuration

Set the client build variable `VITE_CONTENT_DB_RECOVERY_TENANTS=eliathah` to enable the first incident tenant. Values match normalized content database keys; an empty or missing value disables new attempts. Keep this allowlist narrow and do not use a wildcard. `VITE_CONTENT_DB_HEALTH_CHECK_INTERVAL_MS` optionally adjusts the reinspection interval within the supported bounds. Runtime tenant configuration is not currently wired to the recovery decision; the build-time allowlist remains the initial rollout control. Completed generation selections are honored after the allowlist changes. Keep the allowlist enabled to retry a deferred incident recovery.

## Real-device procedure

The affected Chrome IndexedDB database belongs to the production website origin. A staging hostname or `localhost` cannot access it. The reviewed client build must be published to the production origin through the normal manually approved release process; this procedure does not change CouchDB or the local database directly. The feature remains enabled only for the `eliathah` database key.

### Affected Chrome profile

1. Save all editor drafts, wait for pending saves and replication to settle, then close Chrome completely. Copy the entire Chrome profile directory to a separate backup location. Keep that backup unchanged for rollback.
2. Reopen the affected profile at the production website origin and confirm its existing local database is still present. Do not clear site data, delete IndexedDB, or run a manual structural repair.
3. Disable the previously enabled `replication-only` startup diagnostic mode for this profile. Close every other WorshipSync tab/window in this same Chrome profile. Other devices and browser profiles for the church may remain active; their replicas are independent.
4. Connect the affected profile to the internet, sign in to Eliathah, and wait for **Optimizing offline content** to finish. If recovery defers, preserve the whole profile and both databases, record the displayed reason, and use the in-app retry after resolving the stated issue. Missing remote revisions must be synchronized or separately preserved before retrying.
5. Verify the previously affected content, representative saved outlines, conflicts, tombstones, and offline reads. Make an ordinary edit, wait for normal sync, reload, and verify the edit remains and syncs. Close and reopen once. Rerun the read-only revision-tree diagnostic against the selected generation and confirm the pathological tree is gone.

### Android PWA

1. Update the installed PWA from the production origin with the same `eliathah`-only build. Save drafts, disable `replication-only` mode if configured, and close other WorshipSync windows in that Android installation.
2. Run recovery online. Verify representative content and make an ordinary edit. Confirm it syncs, restart the PWA, verify the selected generation persists, then read saved content offline and sync after reconnecting.
3. Keep independent church devices online during this test.

### Electron

1. Install the reviewed Electron build with `VITE_CONTENT_DB_RECOVERY_TENANTS=eliathah`. Save drafts and close all WorshipSync windows in that installation.
2. Run recovery online, verify representative content, make and sync an ordinary edit, then restart the application and confirm the edit and selected generation remain.
3. Relaunch offline to verify saved content remains readable; reconnect and confirm normal synchronization. Keep independent church devices online.

Also test two contexts that share one browser storage area: recovery must wait or defer on the shared local Web Lock. Test an independent device at the same time: its normal synchronization must continue. Close older same-profile app instances before the initial recovery because they do not yet participate in lock coordination.

Disposable Chromium results validate the implementation path but do not resolve the incident. Do not declare the incident resolved until the actual affected Chrome, Android PWA, and Electron installations recover and demonstrate normal subsequent synchronization.
