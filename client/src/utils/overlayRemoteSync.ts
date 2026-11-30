import _ from "lodash";
import type { AnyAction, Dispatch } from "redux";
import { DBOverlay, OverlayInfo } from "../types";
import { overlaySlice, OverlayState } from "../store/overlaySlice";
import { overlaysSlice } from "../store/overlaysSlice";
import { normalizeOverlayForSync } from "./overlayUtils";

/** Minimal root slice shape for overlay remote sync (avoids importing `store` → circular deps). */
export type OverlaySyncRootSlice = {
  undoable: { present: { overlay: OverlayState } };
};

const auditFields = new Set(["createdAt", "updatedAt", "createdBy", "updatedBy"]);
const authoredValues = (overlay: OverlayInfo) => Object.fromEntries(
  Object.entries(normalizeOverlayForSync(overlay)).filter(([key]) => !auditFields.has(key)),
);

const changedOverlayFields = (base: OverlayInfo, current: OverlayInfo) => {
  const before = authoredValues(base);
  const after = authoredValues(current);
  return new Set(Object.keys(after).filter((key) => !_.isEqual(before[key], after[key])));
};

function hasInterferingOverlayChanges(
  state: OverlayState,
  remote: OverlayInfo,
): boolean {
  const current = state.selectedOverlay;
  if (!current) return false;
  const base = state.baseOverlay;
  if (!base) return true;
  const remoteValues = authoredValues(remote);
  const baseValues = authoredValues(base);
  const dirtyFields = changedOverlayFields(base, current);
  const draftFields = new Set(state.pendingDraftFields ?? []);
  const hasDraft = state.pendingDraftOverlayId === current.id;
  const unknownDraftFields = hasDraft && draftFields.size === 0;
  const remotelyChanged = Object.keys(remoteValues).filter((key) =>
    !_.isEqual(baseValues[key], remoteValues[key]),
  );
  if (!remotelyChanged.length) return false;
  if (unknownDraftFields) return true;
  return remotelyChanged.some((key) => {
    if (draftFields.has(key)) return true;
    if (!dirtyFields.has(key)) return false;
    return !_.isEqual(
      remoteValues[key],
      authoredValues(current)[key],
    );
  });
}

/**
 * When we buffer remote (local has pending edits), the sidebar list must not show the remote row
 * while the editor shows local — keep the last local list row for this id.
 * Aligns with `syncSelectedOverlayFromRemote`: once `hasRemoteUpdate` + `pendingRemoteOverlay`
 * is set, keep the list row as Redux `selectedOverlay` until the user resolves the conflict,
 * including when a duplicate replication event re-sends the same remote doc as `pendingRemoteOverlay`.
 */
export function shouldKeepLocalListRowForRemoteOverlay(
  getState: () => OverlaySyncRootSlice,
  remoteNormalized: OverlayInfo,
): boolean {
  const overlayState = getState().undoable.present.overlay;
  const { selectedOverlay, pendingRemoteOverlay, hasRemoteUpdate } = overlayState;

  if (!selectedOverlay?.id || selectedOverlay.id !== remoteNormalized.id) {
    return false;
  }
  if (hasRemoteUpdate && pendingRemoteOverlay) {
    return true;
  }
  const hasPendingLocalEdit =
    overlayState.hasPendingUpdate || overlayState.pendingDraftOverlayId === selectedOverlay.id;
  return hasPendingLocalEdit && hasInterferingOverlayChanges(overlayState, remoteNormalized);
}

/** After refetching all overlay docs, keep the selected row as local Redux overlay when buffering. */
export function mergeRemoteOverlayListWithLocalBuffer(
  remoteList: OverlayInfo[],
  getState: () => OverlaySyncRootSlice,
): OverlayInfo[] {
  const { selectedOverlay } = getState().undoable.present.overlay;
  if (!selectedOverlay?.id) return remoteList;

  const match = remoteList.find((o) => o.id === selectedOverlay.id);
  if (!match) return remoteList;

  const normalized = normalizeOverlayForSync(match);
  if (!shouldKeepLocalListRowForRemoteOverlay(getState, normalized)) {
    return remoteList;
  }

  return remoteList.map((o) =>
    o.id === selectedOverlay.id ? selectedOverlay : o,
  );
}

/**
 * When the overlays list was updated from remote, keep `selectedOverlay` in sync
 * (mirrors items + allDocs listener: buffer while local edits pending, else apply).
 */
export function syncSelectedOverlayFromRemote(
  dispatch: Dispatch<AnyAction>,
  getState: () => OverlaySyncRootSlice,
  remoteOverlay: DBOverlay | OverlayInfo,
): void {
  const normalized = normalizeOverlayForSync(remoteOverlay);
  const overlayState = getState().undoable.present.overlay;
  const {
    selectedOverlay,
    hasPendingUpdate,
    pendingDraftOverlayId,
    pendingRemoteOverlay,
    hasRemoteUpdate,
  } = overlayState;

  if (!selectedOverlay?.id || selectedOverlay.id !== normalized.id) {
    return;
  }

  if (pendingRemoteOverlay && _.isEqual(authoredValues(normalized), authoredValues(pendingRemoteOverlay))) {
    return;
  }

  const hasPendingLocalEdit = hasPendingUpdate || pendingDraftOverlayId === selectedOverlay.id;
  const conflicts = hasPendingLocalEdit && hasInterferingOverlayChanges(overlayState, normalized);
  if (conflicts) {
    dispatch(overlaySlice.actions.bufferRemoteOverlayUpdate(normalized));
    return;
  }

  if (hasPendingLocalEdit && overlayState.baseOverlay) {
    const dirtyFields = changedOverlayFields(overlayState.baseOverlay, selectedOverlay);
    const currentValues = authoredValues(selectedOverlay);
    const merged = {
      ...normalizeOverlayForSync(normalized),
      ...Object.fromEntries([...dirtyFields].map((key) => [key, currentValues[key]])),
    } as OverlayInfo;
    if (_.isEqual(authoredValues(merged), authoredValues(selectedOverlay))) return;
    dispatch(overlaySlice.actions.rebaseOverlayFromRemote({ remote: normalized, selected: merged }));
    dispatch(overlaysSlice.actions.updateOverlaysByIdFromRemote([merged]));
    return;
  }

  if (_.isEqual(authoredValues(normalized), authoredValues(selectedOverlay)) && !hasRemoteUpdate) return;
  dispatch(overlaySlice.actions.selectOverlay(normalized));
}
