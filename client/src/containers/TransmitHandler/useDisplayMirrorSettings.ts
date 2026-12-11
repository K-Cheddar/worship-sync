import { useCallback, useContext, useRef, useState } from "react";
import { useStore } from "react-redux";
import { shallowEqual } from "react-redux";
import { useDispatch, useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useActiveControllerId } from "../../context/activeController";
import { useToast } from "../../context/toastContext";
import {
  selectDisplayMirrorSettingsChurchId,
  selectDisplayMirrorSettingsLoaded,
  selectDisplayMirrorSettingsRaw,
  updateDisplayMirrorSettingLocal,
} from "../../store/displayMirrorSettingsSlice";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import { selectControllerProfiles } from "../../store/controllerProfilesSlice";
import { selectOutputFollowing } from "../../store/presentationSlice";
import type { RootState } from "../../store/store";
import {
  normalizeDisplayMirrorSetting,
  type DisplayMirrorSetting,
} from "../../utils/displayMirrorSettings";
import {
  writeDisplayMirrorSelection,
} from "../../utils/displayMirrorSettingsWriter";

const SAVE_ERROR = "Couldn't save the mirror source. Check your connection and try again.";

const useDisplayMirrorSettings = () => {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { firebaseDb, churchId } = useContext(GlobalInfoContext) || {};
  const activeControllerId = useActiveControllerId();
  const { showToast } = useToast();
  const raw = useSelector(selectDisplayMirrorSettingsRaw);
  const isLoaded = useSelector(selectDisplayMirrorSettingsLoaded);
  const syncedChurchId = useSelector(selectDisplayMirrorSettingsChurchId);
  const outputsLoaded = useSelector((state) => state.displayOutputs?.isLoaded ?? false);
  const controllerProfiles = useSelector(selectControllerProfiles);
  const outputs = useSelector(selectDisplayOutputs);
  const activeFollowingIds = useSelector(
    (state) => Object.fromEntries(
      outputs.map((output) => [output.id, selectOutputFollowing(state, output.id)]),
    ),
    shallowEqual,
  );
  const controllerProfilesLoaded = useSelector((state) => state.controllerProfiles?.isLoaded ?? false);
  const controllerProfilesChurchId = useSelector((state) => state.controllerProfiles?.syncedChurchId ?? null);
  const outputsChurchId = useSelector((state) => state.displayOutputs?.syncedChurchId ?? null);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const ownerRef = useRef({ churchId, firebaseDb });
  ownerRef.current = { churchId, firebaseDb };
  const ready = !!churchId &&
    isLoaded && syncedChurchId === churchId &&
    outputsLoaded && outputsChurchId === churchId &&
    controllerProfilesLoaded && controllerProfilesChurchId === churchId;

  const save = useCallback(
    async (
      outputId: string,
      sourceId: string,
    ) => {
      if (!ready || !firebaseDb || !churchId) return false;
      const state = store.getState();
      const destination = selectDisplayOutputs(state).find((output) => output.id === outputId);
      if (!destination) return false;
      const key = `${outputId}:${sourceId}`;
      if (pending.has(key)) return false;
      const startedFor = { churchId, firebaseDb };
      setPending((current) => new Set(current).add(key));
      try {
        const setting = await writeDisplayMirrorSelection(
          firebaseDb,
          churchId,
          destination,
          sourceId,
          selectDisplayOutputs(state),
        );
        if (!setting) {
          showToast(SAVE_ERROR, "error");
          return false;
        }
        if (ownerRef.current.churchId === startedFor.churchId && ownerRef.current.firebaseDb === startedFor.firebaseDb) {
          dispatch(updateDisplayMirrorSettingLocal({ churchId, outputId, setting }));
        }
        return true;
      } finally {
        setPending((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [churchId, dispatch, firebaseDb, pending, ready, showToast, store],
  );

  const settings = useCallback(
    (outputId: string): DisplayMirrorSetting | null => {
      if (!ready) return null;
      const destination = outputs.find((output) => output.id === outputId);
      return destination
        ? normalizeDisplayMirrorSetting(
            raw && typeof raw === "object" ? (raw as Record<string, unknown>)[outputId] : undefined,
            destination,
            outputs,
            controllerProfiles,
            activeControllerId,
            activeFollowingIds[outputId],
          )
        : null;
    },
    [activeControllerId, activeFollowingIds, controllerProfiles, outputs, raw, ready],
  );

  return {
    ready,
    settings,
    isPending: (outputId: string) => [...pending].some((key) => key.startsWith(`${outputId}:`)),
    setSource: (outputId: string, sourceId: string) => save(outputId, sourceId),
  };
};

export default useDisplayMirrorSettings;
