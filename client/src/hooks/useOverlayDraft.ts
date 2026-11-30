import _ from "lodash";
import { useCallback, useEffect, useRef, useState } from "react";
import { OverlayInfo } from "../types";
import { normalizeOverlayForSync } from "../utils/overlayUtils";

export const OVERLAY_DRAFT_DEBOUNCE_MS = 300;
let nextOverlayDraftId = 0;
const createOverlayDraftId = () => `overlay-draft-${++nextOverlayDraftId}`;

/** Merge draft over latest Redux overlay so commits never drop fields (fixes stream / quick-link gaps). */
function buildCommitPayload(
  fromRedux: OverlayInfo,
  draft: OverlayInfo,
  dirtyFields: readonly (keyof OverlayInfo)[],
): OverlayInfo {
  const patch = Object.fromEntries(
    dirtyFields.map((field) => [field, draft[field]]),
  ) as Partial<OverlayInfo>;
  const merged: OverlayInfo = {
    ...fromRedux,
    ...patch,
    id: draft.id || fromRedux.id,
  };
  const d = Number(merged.duration);
  if (merged.duration != null && !Number.isFinite(d)) {
    merged.duration = fromRedux.duration;
  }
  return normalizeOverlayForSync(merged);
}

/**
 * Local overlay draft + debounced commit to Redux so typing does not dispatch on every keystroke.
 * Mirrors QuickLink label pattern (merge formatting from Redux while text is dirty).
 */
export function useOverlayDraft(
  selectedOverlay: OverlayInfo,
  onCommit: (overlay: OverlayInfo, changedFields?: Partial<OverlayInfo>) => void,
  onDraftPendingChange?: (overlayId: string, isPending: boolean, draftId: string, fields?: string[]) => void,
  owner?: unknown,
) {
  const [draft, setDraft] = useState<OverlayInfo>(selectedOverlay);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const isDirtyRef = useRef(false);
  const dirtyFieldsRef = useRef(new Set<keyof OverlayInfo>());
  const lastCommittedRef = useRef<OverlayInfo>(selectedOverlay);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevSerializedRef = useRef("");
  const onCommitRef = useRef(onCommit);
  const onDraftPendingChangeRef = useRef(onDraftPendingChange);
  const draftOwnerRef = useRef(owner);
  const draftIdRef = useRef(createOverlayDraftId());
  const draftSourceRef = useRef(selectedOverlay);
  const incomingRef = useRef({ onCommit, onDraftPendingChange, owner });
  incomingRef.current = { onCommit, onDraftPendingChange, owner };
  // Outgoing work retains its callbacks and baseline, including same-ID owners.
  if (draftOwnerRef.current === owner && draftRef.current.id === selectedOverlay.id) {
    onCommitRef.current = onCommit;
    onDraftPendingChangeRef.current = onDraftPendingChange;
    draftSourceRef.current = selectedOverlay;
  }
  const selectedOverlayRef = useRef(selectedOverlay);
  selectedOverlayRef.current = selectedOverlay;

  const replaceDraft = useCallback((nextOverlay: OverlayInfo) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const normalized = normalizeOverlayForSync(nextOverlay);
    if (isDirtyRef.current && draftRef.current.id) {
      onDraftPendingChangeRef.current?.(draftRef.current.id, false, draftIdRef.current);
    }
    draftOwnerRef.current = incomingRef.current.owner;
    draftIdRef.current = createOverlayDraftId();
    draftSourceRef.current = nextOverlay;
    onCommitRef.current = incomingRef.current.onCommit;
    onDraftPendingChangeRef.current = incomingRef.current.onDraftPendingChange;
    setDraft(normalized);
    draftRef.current = normalized;
    lastCommittedRef.current = normalized;
    isDirtyRef.current = false;
    dirtyFieldsRef.current.clear();
    prevSerializedRef.current = JSON.stringify(normalized);
  }, []);

  const scheduleCommit = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      const fromRedux = draftSourceRef.current;
      const draft = draftRef.current;
      if (!draft.id || draft.id !== fromRedux.id) return;
      const fields = [...dirtyFieldsRef.current];
      const changedFields = Object.fromEntries(fields.map((field) => [field, draft[field]])) as Partial<OverlayInfo>;
      const next = buildCommitPayload(fromRedux, draft, fields);
      onDraftPendingChangeRef.current?.(draft.id, false, draftIdRef.current);
      draftRef.current = next;
      setDraft(next);
      lastCommittedRef.current = next;
      isDirtyRef.current = false;
      dirtyFieldsRef.current.clear();
      onCommitRef.current(next, changedFields);
    }, OVERLAY_DRAFT_DEBOUNCE_MS);
  }, []);

  const patchDraft = useCallback(
    (partial: Partial<OverlayInfo>) => {
      const next = { ...draftRef.current, ...partial };
      Object.keys(partial).forEach((key) => dirtyFieldsRef.current.add(key as keyof OverlayInfo));
      if (next.id) onDraftPendingChangeRef.current?.(next.id, true, draftIdRef.current, [...dirtyFieldsRef.current]);
      draftRef.current = next;
      isDirtyRef.current = true;
      setDraft(next);
      scheduleCommit();
    },
    [scheduleCommit],
  );

  const flushDraft = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const fromRedux = draftSourceRef.current;
    const draft = draftRef.current;
    if (!isDirtyRef.current || draft.id !== fromRedux.id) return;
    const fields = [...dirtyFieldsRef.current];
    const changedFields = Object.fromEntries(fields.map((field) => [field, draft[field]])) as Partial<OverlayInfo>;
    const next = buildCommitPayload(fromRedux, draft, fields);
    if (_.isEqual(next, lastCommittedRef.current)) {
      onDraftPendingChangeRef.current?.(draft.id, false, draftIdRef.current);
      isDirtyRef.current = false;
      dirtyFieldsRef.current.clear();
      return;
    }
    onDraftPendingChangeRef.current?.(draft.id, false, draftIdRef.current);
    draftRef.current = next;
    setDraft(next);
    lastCommittedRef.current = next;
    isDirtyRef.current = false;
    dirtyFieldsRef.current.clear();
    onCommitRef.current(next, changedFields);
  }, []);

  /** Merge into draft without scheduling Redux (parent already committed, e.g. style editor). */
  const mergeDraftLocal = useCallback((partial: Partial<OverlayInfo>) => {
    setDraft((prev) => {
      const next = { ...prev, ...partial };
      if (isDirtyRef.current) {
        Object.keys(partial).forEach((key) => dirtyFieldsRef.current.add(key as keyof OverlayInfo));
        if (next.id) onDraftPendingChangeRef.current?.(next.id, true, draftIdRef.current, [...dirtyFieldsRef.current]);
      }
      draftRef.current = next;
      return next;
    });
  }, []);

  // Flush pending edits for the previous overlay, then load the newly selected one.
  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const incoming = selectedOverlayRef.current;
    const current = draftRef.current;
    if (current.id && (current.id !== incoming.id || draftOwnerRef.current !== owner)) {
      if (isDirtyRef.current && !_.isEqual(current, lastCommittedRef.current)) {
        // Redux already points at the next overlay; commit the previous overlay as-is (normalized).
        const fields = [...dirtyFieldsRef.current];
        const changedFields = Object.fromEntries(fields.map((field) => [field, current[field]])) as Partial<OverlayInfo>;
        onCommitRef.current(
          buildCommitPayload(draftSourceRef.current, current, fields),
          changedFields,
        );
      }
    }
    replaceDraft(incoming);
  }, [owner, replaceDraft, selectedOverlay.id]);

  // Sync draft from Redux when props change (formatting-only merge while text is dirty).
  useEffect(() => {
    const ser = JSON.stringify(selectedOverlay);
    if (ser === prevSerializedRef.current) return;

    if (!selectedOverlay.id) {
      prevSerializedRef.current = ser;
      return;
    }

    if (isDirtyRef.current) {
      const localFields = Object.fromEntries(
        [...dirtyFieldsRef.current].map((field) => [field, draftRef.current[field]]),
      ) as Partial<OverlayInfo>;
      const next = { ...selectedOverlay, ...localFields };
      draftRef.current = next;
      setDraft(next);
      prevSerializedRef.current = ser;
      return;
    }

    replaceDraft(selectedOverlay);
  }, [replaceDraft, selectedOverlay]);

  useEffect(
    () => () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const fromRedux = draftSourceRef.current;
      const draft = draftRef.current;
      if (isDirtyRef.current && draft.id) {
        onDraftPendingChangeRef.current?.(draft.id, false, draftIdRef.current);
        if (
          draft.id === fromRedux.id &&
          !_.isEqual(
            buildCommitPayload(fromRedux, draft, [...dirtyFieldsRef.current]),
            lastCommittedRef.current,
          )
        ) {
          const fields = [...dirtyFieldsRef.current];
          const changedFields = Object.fromEntries(fields.map((field) => [field, draft[field]])) as Partial<OverlayInfo>;
          onCommitRef.current(buildCommitPayload(fromRedux, draft, fields), changedFields);
        }
      }
    },
    [],
  );

  return { draft, patchDraft, flushDraft, mergeDraftLocal, replaceDraft };
}
