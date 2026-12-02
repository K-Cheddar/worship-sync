# Outline conflict safety and session isolation

## Saved outline authority

PouchDB's normal winning document is the authoritative saved outline. Ordinary loading and saving use `db.get(id)` and do not inspect `_conflicts`, revision trees, or historical bodies. PouchDB retains losing leaves; the Controller does not merge or delete them during ordinary editing.

Independent commits made while replicas are disconnected follow PouchDB's native winner selection when replication converges. WorshipSync does not promise to merge those committed branches. The losing leaf remains available for separate maintenance or recovery. Phase 4 does not add a historical revision browser to the Controller.

## Current authored intentions

The Controller keeps an outline's last displayed baseline, pending row snapshot, stable `listId` occurrences, and anchor-based move intents. A save reads the current winner, replays the still-pending authored intention with `reconcileOutlineItems`, preserves unrelated document fields and compatible remote changes, and skips the put when authored content already matches. A stale-revision `409` is retried against the current winner with a fixed four-attempt limit. Overlay order is persisted as its own field and preserves concurrent item-field changes by reading the latest document before saving.

The rebase behavior is scoped to an intention that is still pending locally. It is not an automatic merge of two independently committed offline branches. Row deletion remains intentional. A stale move filters against the remote rows and cannot silently restore a peer-deleted row. A move-versus-delete collision or incompatible same-field edits keep the local draft and open the focused current-edit review.

## Incoming saved changes

Replication and outbound compatibility broadcasts are invalidation notifications. The selected Controller rereads the current PouchDB winner and applies that projection only if the database session, selected outline, and read generation are still current. Outline invalidations subscribe to the shared application content feed; they do not open another PouchDB changes feed. Duplicate revisions are deduplicated after the winning read. If the selected document was deleted, the saved projection is cleared when there is no local draft, and no replacement document is written. If local authored work is pending, it remains visible with a deletion error so it can be recovered into another outline. Other read errors remain load errors and do not initialize empty content.

Received updates, hydration, selection, and save acknowledgments do not create authored writes. Only explicit item edits, moves, deletions, overlay edits, undo/redo, retained local intentions, or a user retry can authorize persistence. A no-op acknowledgment updates the local baseline without writing or broadcasting a document.

## Review and recovery

Historical branches do not trigger user-facing warnings. Focused review is reserved for incompatible current unsaved work and does not inspect or retire losing revisions. `Keep my edit` and `Use saved change` resolve only the current collision; stale review inputs are rejected. If a save fails, the draft remains in the editor and the operator can retry.

Losing historical leaves remain in PouchDB for a separate maintenance/recovery workflow. There is no Phase 4 Controller UI for browsing them. A pending Redux draft is session-local: once a PouchDB write succeeds it survives offline and later replicates, but a draft whose local save failed can be lost if the application process exits before retry. Phase 4 does not introduce a second durable draft store.

## Session and presentation boundaries

Pending drafts remain scoped to their owning outline, content database, church, and account session. Navigation, Controller teardown, or profile changes cannot redirect a delayed save to the newly selected outline. A full `RESET` clears retained local draft and retry state and invalidates late continuations so another account cannot inherit them.

Saved-content projection remains separate from live presentation state. Receiving a different selected outline document does not activate another outline or change the live slide. Service-plan bindings, item occurrence IDs, overlays, undo/redo, Bible cleanup gates, and existing presentation flows remain in their existing ownership paths.

## Deployment note

Credits publication ordering added in Phase 4 uses a Firebase transaction at the church's `credits` parent so the publication sequence and `publishedList` update are atomic across controllers. The repository contains no Realtime Database rules file. Before deployment, verify that the existing presentation-write rule permits the client to read and transact at this parent while preserving the same presentation capability boundary.

## Product decision

Confirmed on November 30, 2026: use PouchDB's current winner for saved outlines; leave historical leaves for separate recovery; do not promise automatic merging of independently committed offline branches; preserve safe replay of still-unsaved authored intentions; and reserve user review for incompatible current edits.
