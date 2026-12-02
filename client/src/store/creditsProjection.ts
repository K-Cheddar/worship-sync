import type { Dispatch } from "@reduxjs/toolkit";
import isEqual from "lodash/isEqual";
import {
  CREDIT_HISTORY_ID_PREFIX, getCreditDocId, getCreditsDocId,
  type CreditsInfo, type DBCredit, type DBCredits,
} from "../types";
import { creditInfoFromDoc, getAllCreditsHistory } from "../utils/dbUtils";
import {
  initiateCreditsHistory, initiateCreditsList, setIsInitialized, setIsLoading,
  updateCreditsListFromRemote,
} from "./creditsSlice";
import type { RootState } from "./store";

type CreditsStore = {
  dispatch: Dispatch;
  getState: () => RootState;
  subscribe: (callback: () => void) => () => void;
};

type Snapshot = {
  list: CreditsInfo[];
  order: string[];
  revisions: Map<string, string | undefined>;
  missingIndex: boolean;
  sequence: number | undefined;
};

export type CreditsPublicationSource = Pick<Snapshot, "list" | "order" | "revisions" | "missingIndex">;

type Change = { id: string; seq: string | number; doc?: unknown; deleted?: boolean };
type PublicationResult = boolean | void | "retry" | "deferred" | Promise<boolean | void | "retry" | "deferred">;

async function readCredits(db: PouchDB.Database, outlineId: string): Promise<Snapshot> {
  const id = getCreditsDocId(outlineId);
  let keys = [id];
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows, update_seq } = await db.allDocs<DBCredits | DBCredit>({ keys, include_docs: true, update_seq: true });
    const indexRow = rows[0];
    const index = indexRow && "doc" in indexRow ? indexRow.doc as DBCredits | undefined : undefined;
    const revision = indexRow && "value" in indexRow ? indexRow.value.rev : undefined;
    const order = index?.creditIds ?? [];
    const available = new Map(rows.map(row => [row.key, row]));
    const rowKeys = order.map(creditId => getCreditDocId(outlineId, creditId));
    if (!rowKeys.every(key => available.has(key))) {
      keys = [id, ...rowKeys];
      continue;
    }
    const list: CreditsInfo[] = [];
    const revisions = new Map<string, string | undefined>([[id, revision]]);
    rowKeys.forEach((key, position) => {
      const row = available.get(key);
      const doc = row && "doc" in row ? row.doc as DBCredit | undefined : undefined;
      revisions.set(key, row && "value" in row ? row.value.rev : undefined);
      if (doc?.id === order[position]) list.push(creditInfoFromDoc(doc));
    });
    return { list, order, revisions, missingIndex: !revision, sequence: typeof update_seq === "number" ? update_seq : undefined };
  }
  throw new Error("Credits membership changed while loading");
}

export async function readCreditsPublicationSnapshot(
  db: PouchDB.Database,
  outlineId: string,
): Promise<CreditsPublicationSource> {
  const snapshot = await readCredits(db, outlineId);
  return {
    list: snapshot.list,
    order: snapshot.order,
    revisions: snapshot.revisions,
    missingIndex: snapshot.missingIndex,
  };
}

export function creditsPublicationSnapshotsEqual(
  left: CreditsPublicationSource,
  right: CreditsPublicationSource,
): boolean {
  return left.missingIndex === right.missingIndex &&
    isEqual(left.list, right.list) &&
    isEqual(left.order, right.order) &&
    isEqual([...left.revisions.entries()].sort(([a], [b]) => a.localeCompare(b)),
      [...right.revisions.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

// An atomic keyed read provides a local sequence. Only feed events after that
// snapshot can replace its rows. Index changes require an atomic membership read.
function applyRowChanges(snapshot: Snapshot, outline: string, changes: readonly Change[]): Snapshot | undefined {
  if (snapshot.sequence === undefined) return;
  const indexId = getCreditsDocId(outline);
  const rows = new Map(snapshot.list.map(credit => [credit.id, credit]));
  const revisions = new Map(snapshot.revisions);
  let sequence = snapshot.sequence;
  for (const change of changes) {
    if (typeof change.seq !== "number" || change.id === indexId) return;
    if (change.seq <= sequence) continue;
    const doc = change.doc as DBCredit | undefined;
    if (!doc?._rev) return;
    sequence = change.seq;
    revisions.set(change.id, doc._rev);
    if (change.deleted) {
      rows.delete(change.id.slice(getCreditDocId(outline, "").length));
    } else {
      if (getCreditDocId(outline, doc.id) !== change.id) return;
      rows.set(doc.id, creditInfoFromDoc(doc));
    }
  }
  return {
    ...snapshot, sequence, revisions,
    list: snapshot.order.flatMap(id => {
      const row = rows.get(id);
      return row ? [row] : [];
    }),
  };
}

/** Read-side consumer of the controller's existing local PouchDB changes feed. */
export function startCreditsProjection(
  db: PouchDB.Database,
  store: CreditsStore,
  isCurrentSession: () => boolean,
  publishActive: (credits: CreditsInfo[]) => PublicationResult,
) {
  const { dispatch, getState, subscribe } = store;
  let stopped = false;
  let selected: string | undefined;
  let active: string | undefined;
  let selectedApplied: Snapshot | undefined;
  let activeApplied: Snapshot | undefined;
  let historyDirty = false;
  let historyLoaded = false;
  let selectedDirty = false;
  let activeDirty = false;
  let activePublishRequired = false;
  let epoch = 0;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let publicationRetryCount = 0;
  let publicationRetryDelay = 0;
  const publicationRetryDelays = [1000, 3000, 10000];
  const current = () => !stopped && isCurrentSession();

  const resetPublicationRetries = () => {
    publicationRetryCount = 0;
    publicationRetryDelay = 0;
  };

  const retryActivePublication = () => {
    if (publicationRetryCount >= publicationRetryDelays.length) {
      activeDirty = false;
      return;
    }
    publicationRetryDelay = publicationRetryDelays[publicationRetryCount++];
    activeDirty = true;
    if (!reading) schedule(publicationRetryDelay);
  };

  const schedule = (delay = 0) => {
    if (!current() || reading || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, delay);
  };

  const applySelected = (snapshot: Snapshot, outline: string) => {
    const previous = selectedApplied;
    selectedApplied = snapshot;
    if (!previous) {
      dispatch(initiateCreditsList(snapshot.list, { database: db.name, outlineId: outline }, snapshot.missingIndex));
      dispatch(setIsLoading(false));
    } else if (!isEqual(previous.list, snapshot.list) || previous.missingIndex !== snapshot.missingIndex) {
      dispatch(updateCreditsListFromRemote(snapshot.list));
    }
  };

  const applyActive = (snapshot: Snapshot) => {
    const previous = activeApplied;
    activeApplied = snapshot;
    const visible = snapshot.list.filter(credit => !credit.hidden);
    if (!activePublishRequired && previous &&
        isEqual(previous.list.filter(credit => !credit.hidden), visible)) return;

    // Keep the publication requirement until this exact snapshot is accepted.
    activePublishRequired = true;
    const publicationEpoch = epoch;
    const acknowledge = (result: boolean | void | "retry" | "deferred") => {
      if (!current() || publicationEpoch !== epoch) return;
      if (result === true || result === undefined) {
        activePublishRequired = false;
        resetPublicationRetries();
      } else {
        activePublishRequired = true;
        if (result === "retry") retryActivePublication();
        else activeDirty = false;
      }
    };
    try {
      const result = publishActive(visible);
      if (result && typeof result === "object" && "then" in result) {
        void Promise.resolve(result).then(acknowledge, () => acknowledge("retry"));
      } else {
        acknowledge(result);
      }
    } catch {
      acknowledge("retry");
    }
  };

  const refresh = async () => {
    if (!current()) return;
    reading = true;
    const version = epoch;
    const selection = selected;
    const live = active;
    const readSelected = selectedDirty && selection ? readCredits(db, selection) : undefined;
    let retry = 0;
    try {
      const [nextSelected, nextActive, history] = await Promise.allSettled([
        readSelected,
        activeDirty && live ? (live === selection && readSelected ? readSelected : readCredits(db, live)) : undefined,
        historyDirty ? getAllCreditsHistory(db) : undefined,
      ]);
      if (!current() || version !== epoch) return;
      if (nextSelected.status === "fulfilled") {
        selectedDirty = false;
        if (nextSelected.value && selection) applySelected(nextSelected.value, selection);
      }
      if (nextActive.status === "fulfilled") {
        activeDirty = false;
        if (nextActive.value && current() && version === epoch) applyActive(nextActive.value);
      }
      if (history.status === "fulfilled") {
        historyDirty = false;
        if (history.value) historyLoaded = true;
        if (history.value && current() && version === epoch &&
            !isEqual(getState().undoable.present.credits.creditsHistory, history.value)) {
          dispatch(initiateCreditsHistory(history.value));
        }
      }
      for (const result of [nextSelected, nextActive, history]) {
        if (result.status === "rejected") {
          console.error("Could not read saved credits", result.reason);
          retry = 1000;
        }
      }
    } finally {
      reading = false;
      if (selectedDirty || activeDirty || historyDirty) {
        schedule(Math.max(retry, publicationRetryDelay));
        publicationRetryDelay = 0;
      }
    }
  };

  const updateScope = () => {
    if (!current()) return;
    const outlines = getState().undoable.present.itemLists;
    const nextActive = outlines.activeList?._id;
    const nextSelected = outlines.selectedList?._id ?? nextActive;
    if (nextActive === active && nextSelected === selected) return;
    epoch++;
    if (nextActive !== active) {
      resetPublicationRetries();
      active = nextActive;
      activeApplied = undefined;
      activeDirty = !!active;
    } else if (selected !== nextSelected && activePublishRequired) {
      // Selection reads share an epoch with the active publication. Re-read
      // the active winner if a selection change invalidates an outstanding
      // publication acknowledgement.
      activeDirty ||= !!active;
    }
    if (nextSelected !== selected) {
      selected = nextSelected;
      selectedApplied = undefined;
      selectedDirty = !!selected;
      historyDirty ||= !!selected && !historyLoaded;
      dispatch(setIsInitialized(false));
      dispatch(setIsLoading(true));
    }
    schedule();
  };

  const unsubscribe = subscribe(updateScope);
  updateScope();
  return {
    republishActive() {
      if (!current() || !active) return;
      // Re-read the winner before publishing after replication settles. The
      // prior snapshot may predate the pull that just completed.
      // Supersede any read that began before this refresh request, even when
      // activeDirty was already true for that older read.
      epoch++;
      resetPublicationRetries();
      activeDirty = true;
      activePublishRequired = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule();
    },
    onDocumentChanges(changes: readonly Change[]) {
      if (!current()) return;
      const relevant = (outline: string | undefined, applied: Snapshot | undefined) => {
        if (!outline) return [];
        const indexId = getCreditsDocId(outline);
        const prefix = getCreditDocId(outline, "");
        return changes.filter(change => {
          if (applied?.sequence !== undefined && typeof change.seq === "number" && change.seq <= applied.sequence) return false;
          if (!applied) return change.id === indexId || change.id.startsWith(prefix);
          const revision = (change.doc as { _rev?: string } | undefined)?._rev;
          return applied.revisions.has(change.id) && (revision === undefined || revision !== applied.revisions.get(change.id));
        });
      };
      const selectionChanges = relevant(selected, selectedApplied);
      const liveChanges = relevant(active, activeApplied);
      const historyChanged = !!selected && changes.some(change => change.id.startsWith(CREDIT_HISTORY_ID_PREFIX));
      if (!selectionChanges.length && !liveChanges.length && !historyChanged) return;
      epoch++;
      if (!liveChanges.length && activePublishRequired) activeDirty ||= !!active;
      if (liveChanges.length) resetPublicationRetries();
      if (selectionChanges.length) {
        const next = !selectedDirty && selected && selectedApplied && applyRowChanges(selectedApplied, selected, selectionChanges);
        if (next && selected) applySelected(next, selected);
        else selectedDirty = true;
      }
      if (liveChanges.length) {
        const next = !activeDirty && active && activeApplied && applyRowChanges(activeApplied, active, liveChanges);
        if (next && current()) applyActive(next);
        else activeDirty = true;
      }
      historyDirty ||= historyChanged;
      if (selectedDirty || activeDirty || historyDirty) schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    },
  };
}
