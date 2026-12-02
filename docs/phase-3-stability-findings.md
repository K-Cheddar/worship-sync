# Phase 3 stability findings

## Phase 3A: settings and credits publication

### Confirmed findings

- Credits publication trusted a session-level `liveReplicationComplete` flag after it had become stale. A replication error, disconnect, identity change, or outline switch could occur while a Firebase transaction was queued or retried. The transaction only compared the remote list value, so an old projection could overwrite a newer publication.
- Preference projection treated differences between a prior Redux baseline and current Redux state as pending authored intent. Once a saved projection changed the baseline, that could preserve a committed value over later PouchDB winners and prevent projection convergence.
- The split-preference listener removed queued intentions before all owned documents had persisted. A failure in one document therefore discarded that part of the user's intended update.
- The repository configures Firestore rules, but contains no Realtime Database rules file. App-side publication guards and controller permissions can be reviewed here; the RTDB rules cannot be verified from this checkout.

### Corrections

- Credits publication now reads the local and remote winning snapshots for the active outline, verifies the local snapshot stayed stable during the read, and checks that the projected visible list matches the remote winner before starting a Firebase transaction. Every transaction callback also checks the active session, outline, remote database, write-authority revision, connectivity, and live-replication fence. Identical content returns no transaction update.
- A live-replication fence is invalidated on errors, denied replication, disconnects, and session/outline changes. A successful current live sync establishes a new fence. Reconnection requests a fresh publication after current content is verified.
- Preference projection now overlays only explicit uncommitted preference mutations on the saved PouchDB winner. It no longer infers user intent by comparing unrelated Redux snapshots.
- Queued preference intentions are scoped to database, session, and church. Each split document acknowledges its own completed mutations; failed sections remain pending for the next authored save, while newer edits remain queued.

### Preserved behavior

- The credits publication shape and Firebase path, visible-credit filtering, active-outline rules, and controller write permission model remain unchanged.
- Split preference document ownership, local-only device settings, authored preference actions, and the existing bounded CouchDB conflict retry policy remain unchanged.
- Song V2 persistence and reconciliation were not modified in Phase 3A.

### Verification

- Focused PouchDB replica/projection and replication-fence tests passed during Phase 3A development, along with preference persistence failure/order and controller replication-lifecycle checks.
- The final combined regression run passed 18 suites and 582 tests. It included credits publication/projection/persistence, preference projection and slice, overlays, item store/slice/cache replicas, Song V2 library refresh, controller lifecycle/bootstrap, and the Controller item editor.
- Client TypeScript check passed. ESLint on all changed TypeScript and TSX files passed with zero warnings. `git diff --check` passed (Git reported expected line-ending conversion warnings for five existing files).

## Phase 3B: custom item persistence

### Confirmed findings

- The generic custom-item save path read `_conflicts` and paused before comparing the user's changed fields with PouchDB's winning document. The active-item refresh path repeated that policy. Any retained losing leaf could therefore create a warning and block a solo edit even when the current saved content did not overlap that edit.
- A real PouchDB reproduction with two audit-only branches confirmed the false warning. Before the change, a clean editor got one generic remote-conflict state; its subsequent ordinary rename performed no item write. The save path did a normal winning read followed by a second conflict-list read, then returned.
- The shared `itemCacheSync` feed already projects PouchDB's winning document. A real two-replica test now verifies that the cache's revision matches the database winner while a losing leaf remains present. Custom item broadcasts are not applied to the active-item cache; the existing compatibility broadcasts remain in place.
- Normal custom saves already captured the authored fields, checked actual field overlap, preserved unrelated current fields, skipped unchanged mutations, retried local 409s up to three times, and retained failed drafts for explicit retry. The extra conflict-list gate was the part that contradicted that policy.
- A clean editor could keep an older revision baseline after a winner changed only synchronization metadata. That did not create a write by itself, but left the editor baseline behind PouchDB.

### Before and after

| Stage | Before | After |
| --- | --- | --- |
| Open an item with historical leaves | Normal load, then conflict-aware refresh could mark the item as remotely conflicted. | Read and validate the current winning document; losing leaves do not gate opening or editing. |
| Save a custom edit | Read the current winner, read `_conflicts` again, and stop if any unreviewed leaf existed. | Read the current winner once, compare only authored fields, patch those fields onto the winner, and save against its `_rev`. |
| Receive an update | A nonempty `_conflicts` list could set generic conflict state before content was compared. | The shared Pouch feed supplies the winner; a clean editor adopts it, unrelated fields merge through the existing field-delta path, and actual overlap remains reviewable. |
| A peer already saved the exact draft | The pending local save could write another revision. | The save acknowledges matching saved content and clears the pending draft without a second item write. |
| Save unchanged content | Existing code skipped unchanged authored fields. | Still skips the write; a real Pouch test verifies the document revision and update sequence stay unchanged. |
| Undo/redo and navigation | Existing authored-snapshot and owner-scoped debounce handling. | Preserved. The original item's pending debounce/write remains bound to that item and database when the user switches items. |

The implementation removed generic `pendingItemRevisionConflict` state, its Redux action, the per-session reviewed-leaf fingerprint map, and the two generic `_conflicts` gates. It did not add a merge framework, a second item subscription, or conflict-leaf cleanup. `bufferRemoteItemUpdate` still protects real content overlap. The specialized Song V2 conflict and recovery paths remain intact; legacy songs keep their existing conflict-aware read.

### Historical conflict policy

- PouchDB's current winning revision is the normal saved-content source.
- Ordinary edits patch only the authored fields onto the current winner and preserve unrelated stored fields.
- A historical losing branch does not trigger a dialog, get resolved, or get deleted during ordinary editing.
- Two offline replicas can each save independently before receiving the other's work. After replication, both converge to PouchDB's winner and retain the losing branch. No automatic reconciliation revision is created.
- If the writer has received the peer's update before committing, the existing field-level check preserves unrelated changes and asks for review only when the actual changed field overlaps unsaved work.

### Disposable measurements

These counts are from real PouchDB documents and replicas. They exclude fixture seeding and Couch replication checkpoint documents.

| Scenario | Authored intent | Local item writes | Replicated item revisions | Live leaves | Conflict prompts | Item-document reads |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Audit-only historical leaf, before | 1 | 0 | 0 | 2 | 1 false prompt | 3; 2 requested conflict metadata |
| Audit-only historical leaf, after | 1 | 1 | Not replicated in this fixture | 2; losing leaf retained | 0 | 3 across refresh, save, and save echo; 1 writer read |
| Force save with unchanged content, after the authored save | 0 | 0 | 0 | 2 | 0 | No item revision or update-sequence increase |
| Two offline controllers edit independently, then sync | 2 | 2 | 2 total across replicas | 2 leaves, 1 losing leaf per winner | 0 after sync | Not separately counted in this scenario |
| Peer saves the same pending draft first | 2 (one editor intent, one peer save) | 1 peer write; 0 duplicate writes on the editing replica | 1 item revision received by the editing replica | 1 | 0 | The editing replica acknowledges without writing |

The old false-conflict reproduction emitted the same branch warning during cache refresh and the blocked save attempt, but the editor exposed one conflict state. After the change, the comparable cache refresh, successful save, and local save echo made three ordinary winner reads total; the save itself made one. The replica test's wall time includes the existing 1.5 second debounce, IndexedDB work, and test polling, so it is not a standalone CPU-latency benchmark. No new subscription or per-item polling was added.

### Verification

- Final combined regression: 18 suites, 582 tests passed. Coverage included the full generic item store suite (including the peer-already-saved-draft and remote-deletion cases), Song V2 library refresh, item slice/cache unit and replica tests, credits publication/projection/persistence, preference projection/slice, overlays, controller replication lifecycle/bootstrap, and the Controller item editor.
- Client TypeScript check passed. ESLint on all changed TypeScript and TSX files passed with zero warnings. `git diff --check` passed (Git reported expected line-ending conversion warnings for five existing files).

### Preserved behavior and remaining risks

- The credits pilot, preference convergence, overlay behavior, item-cache batching, Electron/local-window communication, existing schemas, presentation output, permissions, and write-owner fences remain in scope and their covered suites pass.
- Song V2 conflict comparison, multi-document writer ordering, autosave recovery records, and reconciliation were not simplified. Legacy song reads retain their prior conflict-aware option. The complete store and Song V2 regression suites are part of final verification.
- Custom drafts and failed custom saves remain in the active application session and can be retried. They do not have the durable crash checkpoint used by Song V2, so a full page reload or process exit before the Pouch write completes can still discard an in-memory draft. In-app item/database navigation keeps pending saves bound to their original item and authorized database.
- Genuine same-field overlaps still need focused user recovery. Historical leaves remain available for separate maintenance.
- No production database, deployed PWA profile, independent physical device, or production Electron user-data directory was modified or tested. Realtime Database rules are absent from this checkout. A separate CPU-only processing benchmark was not run.

### Phase 4 recommendation: service outlines

Trace the outline updater and compatibility-broadcast paths to ensure consumers load the winning saved outline. Measure authored mutations, local writes, replicated revisions, retained leaves, conflict prompts, database reads, and processing time before removing any path. Reduce `persistServiceListField` graph review to meaningful overlap with an active draft while preserving stable row IDs, anchor-based operation replay, service-plan ownership, ordered removal, and resumable multi-document saves.
