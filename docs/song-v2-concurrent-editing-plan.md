# Song V2 concurrency: implemented contract

This document summarizes the current Song V2 write and synchronization behavior.
The previous November 2026 plan to merge disjoint offline lyric branches was
superseded by Phase 6; see [`features/song-audio-conflicts.md`](features/song-audio-conflicts.md)
and [`phase-6-implementation-report.md`](phase-6-implementation-report.md).

## Persisted model

A song is stored as a root, ordered arrangement documents, and individual slide
documents. The root owns metadata and `arrangementIds`; an arrangement owns
lyrics, order, monitor layout, and `slideIds`; a slide owns its authored boxes,
background, and media. Stable song, arrangement, and slide IDs determine
physical document IDs.

A root is published after its new arrangement and slide children. Adds publish
children before parent references; removals remove references before queued
child cleanup. `loadSongV2Snapshot` reads the winning root and follows only its
current child manifests. It validates root identity, unique references,
arrangement and slide ownership, IDs, and the presence of each referenced
child. Missing or malformed children fail hydration.

## Ordinary conflict and save policy

PouchDB selects each physical document's current winner and retains losing
leaves. A structurally valid current winning snapshot opens and edits normally
with those leaves present. Ordinary reads, selection, refresh, and saves do not
request `_conflicts`, fetch historical revision bodies, merge losing branches,
show a saved-version review dialog, or remove branch leaves.

The writer derives explicit baseline-to-draft intent. It writes only changed
physical documents, preserves untouched documents, skips already-applied
intentions, checks same-document changes, and retries a local 409 a bounded
number of times against the original authored baseline. Separate slide docs
can save independently. Edits to one slide and its arrangement are still a
multi-document operation; no atomic merge is promised for competing offline
commits.

A current winning snapshot is not guaranteed to represent an atomic
multi-document transaction. Hydration validates manifest references but the
schema has no commit generation marker. Same-document offline branches retain
the losing body in PouchDB while the application displays the winner. An unsaved
editor draft that overlaps newer winning content remains protected through the
focused **Keep Editing Mine** / **Use Their Changes** recovery path.

## Recovery and ownership retained

The store writes the exact Song V2 authored draft and baseline to a separate
owner-scoped IndexedDB recovery store before the first physical write. It
serializes writes for one song/database across same-origin windows, waits for
the owning database's successful initial replication before resuming, classifies
already-applied documents, and retains partial work across renderer reloads.
Permission, account, church, database-session, and item-owner checks guard each
write. Explicit **Use Their Changes** durably discards the checkpoint before it
adopts saved content. No historical leaf retirement is part of either path.

The low-level writer's explicit resume retains captured payloads/revisions for
its acknowledged steps. The store's durable checkpoint is the restart source for
interactive autosaves. Song V2 deletion remains deferred by the existing
migration validation policy; tombstone and exact-revision child cleanup code is
unchanged.

## Editor and notification path

Accepted input becomes dirty before formatting debounce completes. The shared
`itemCacheSync` feed and coalesced Song V2 document notifications invalidate
relevant library projections and exact-load active songs. Incoming document
bodies are not applied as winners directly; reads resolve the current winner
and current manifest references. Owner/session/request guards suppress delayed
loads after item, account, church, or database changes. Receiver hydration does
not write authored content.

Formatting retains stable section/page/box identities where possible. Lyrics,
arrangement operations, audio, and display state continue to use their existing
storage and live-presentation ownership boundaries.

## Verification pointers

- Writer, recovery, and migration boundaries: `songV2Writer.test.ts`,
  `songV2Writer.indexedDb.test.ts`, `store.test.ts`, and the Song V2 migration
  tests.
- Real independent PouchDB replicas: `songV2ConcurrentEditing.test.ts`.
- Operation counts, removed functionality, and Phase 6 coverage gaps:
  [`phase-6-implementation-report.md`](phase-6-implementation-report.md).
