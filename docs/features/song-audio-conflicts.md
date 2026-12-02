# Song audio and editor draft recovery

## Current contract

This document reflects the Phase 7 policy authorized on November 30, 2026. It
replaces the older Song V2 saved-revision review and automatic merge behavior.

- Audio attach/remove writes the audio pointer and audit fields while preserving
  other current fields and pending lyric drafts. Async work remains bound to its
  original database, church, item, and mutation owner.
- A completed audio write is acknowledged only with the exact saved revision.
  Delayed autosaves cannot restore older audio metadata.
- Dirty authored drafts remain protected when newer saved content arrives.
  Actual overlap offers the editor's focused **Keep Editing Mine** and
  **Use Their Changes** choices. The choice does not apply to historical leaves
  that are unrelated to the active draft.
- Song V2 ordinarily reads PouchDB's winning root and only the arrangement and
  slide documents referenced by its manifests. A structurally valid winner
  opens and edits normally with retained losing leaves. Ordinary load, select,
  refresh, and save do not fetch historical revision bodies, merge branches,
  prompt for branch review, or retire leaves.
- Separate slide documents can save and replicate independently. Competing
  offline edits to the same physical document follow PouchDB's winner; the
  losing leaf remains available. Edits spanning several documents are not an
  atomic transaction, so independent offline branches are not automatically
  merged into a synthetic song.
- The writer checks baseline-to-draft authored intent per document, preserves
  untouched documents, skips already-applied intentions, rejects incompatible
  same-document changes, and uses bounded retries for local 409 races.
- While a Song V2 root is live, normal authored edits update arrangement and
  slide references but retain removed child documents as unreferenced data.
  An offline replica can still win with a manifest that references an old
  child; retaining that child keeps the selected snapshot readable. Hydration
  continues to follow only current winning references. Active-song cleanup
  tokens are retired without deleting their child documents. Whole-song
  deletion remains a separate operation.
- Song V2 autosave recovery remains durable and owner-scoped. It checkpoints
  intent and baseline in IndexedDB before the first physical write, serializes
  writes for the same song across same-origin windows, retries after the
  original database's successful initial pull, and preserves partial progress
  across renderer restart. A genuine same-document recovery conflict remains
  available to the editor; a retained historical leaf alone does not mark it.
- Receiving a saved song update only refreshes the local cache/editor state. It
  never authorizes a receiver-side authored write. Duplicate document events
  coalesce through the shared item cache and Song V2 notification path.

## Song editing and synchronization

The editor protects accepted box and section input during formatting debounce,
replication refresh, and save acknowledgment. Formatting preserves stable slide
and box identities where possible and creates or removes pages only when
pagination changes. Current dirty-draft overlap checks still use the active
baseline and the focused editor choices.

Song V2 assigns metadata and ordered arrangement IDs to the root, lyrics,
arrangement order and slide IDs to arrangement documents, and formatted boxes,
backgrounds and media to individual slide documents. Adds write children before
publishing references; creates publish the root last. Reads validate the current
root manifest, each referenced arrangement, and every referenced slide. Missing
or malformed referenced children fail hydration rather than yielding an
incomplete song.

The schema does not contain a multi-document generation marker or transaction.
The reader checks structural references but cannot make independent child and
manifest writes atomic. Root-last ordering and the durable local recovery record
remain necessary for interrupted authored saves; neither promises an atomic
remote snapshot during arbitrary replication timing.

### Confirmed Phase 7 persistence decision

- **Problem:** A disposable two-replica test reproduced a winning arrangement
  that still referenced a slide whose independently replicated winner was a
  tombstone. The final hydrated song failed validation after both peers had
  committed offline edits.
- **Approved behavior:** Normal saves keep removed arrangement and slide
  documents while the root remains live. The active winning root and
  arrangement manifests continue to define visible content. No branch merge or
  historical conflict inspection is added.
- **Reason:** A local multi-document write order cannot make independent remote
  revisions atomic, and the winning reference graph must remain resolvable
  under native PouchDB winner selection.
- **Tradeoff:** Unreferenced children increase stored document count and future
  replication volume until whole-song deletion. Safe active-song collection
  would require knowing that no offline replica can still publish an older
  manifest.
- **Authorization:** Current Phase 7 request, November 30, 2026, to correct a
  reproduced structural data-integrity defect using the smallest approach
  consistent with the existing storage contract and without a new generation
  schema or branch reconciliation engine.

## Verification pointers

- Legacy and Song V2 persistence: `client/src/utils/songPersistence.test.ts`,
  `client/src/utils/songV2Writer.test.ts`, and
  `client/src/utils/songV2Writer.indexedDb.test.ts`.
- Real replicas and retained leaves:
  `client/src/utils/songV2ConcurrentEditing.test.ts`.
- Autosave recovery, session ownership, and incoming refreshes:
  `client/src/store/store.test.ts` and
  `client/src/utils/songV2AutosaveRecovery.test.ts`.
- Audio-only persistence and owner guards:
  `client/src/utils/persistSongAudioAttachment.test.ts`,
  `client/src/store/store.test.ts`, and
  `client/src/components/SongSections/ViewSongSectionsDrawer.test.tsx`.

The Phase 6 operation counts and earlier verification gaps are in
[`phase-6-implementation-report.md`](../phase-6-implementation-report.md). The
Phase 7 replication and recovery evidence is in
[`phase-7-release-readiness-report.md`](../phase-7-release-readiness-report.md).
