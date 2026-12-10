import { useCallback, useContext, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useDispatch, useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useToast } from "../../context/toastContext";
import {
  selectControllerProfiles,
  setControllerProfileOutputs,
} from "../../store/controllerProfilesSlice";
import { selectDisplayOutputs } from "../../store/displayOutputsSlice";
import type { RootState } from "../../store/store";
import { isPushOutputType } from "../../utils/displayOutputs";
import { writeControllerOutputAssignment } from "../../utils/controllerProfilesWriter";

const DEFAULT_SAVE_ERROR =
  "Couldn't save that display assignment. Check your connection and try again.";

/** Shared persistence path for assignments edited from either configuration surface. */
const useControllerOutputAssignment = () => {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { firebaseDb, churchId } = useContext(GlobalInfoContext) || {};
  const { access } = useContext(GlobalInfoContext) || {};
  const canConfigure = access === "full" || access === "music";
  const { showToast } = useToast();
  const profilesLoaded = useSelector(
    (state: RootState) => state.controllerProfiles?.isLoaded ?? false,
  );
  const outputsLoaded = useSelector(
    (state: RootState) => state.displayOutputs?.isLoaded ?? false,
  );
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());
  const ownerRef = useRef({ churchId, firebaseDb });
  ownerRef.current = { churchId, firebaseDb };

  const isPending = useCallback(
    (profileId: string, outputId: string) =>
      pendingKeys.has(`${profileId}:${outputId}`),
    [pendingKeys],
  );

  const assignOutput = useCallback(
    async (
      profileId: string,
      outputId: string,
      assigned: boolean,
      failureMessage = DEFAULT_SAVE_ERROR,
    ) => {
      if (!canConfigure || !profilesLoaded || !outputsLoaded || !firebaseDb || !churchId) {
        return false;
      }
      const key = `${profileId}:${outputId}`;
      if (pendingKeys.has(key)) return false;
      const state = store.getState();
      const profile = selectControllerProfiles(state).find(
        (candidate) => candidate.id === profileId,
      );
      if (!profile) return false;
      const outputs = selectDisplayOutputs(state).filter((output) =>
        isPushOutputType(output.type),
      );
      const startedFor = { churchId, firebaseDb };
      setPendingKeys((current) => new Set(current).add(key));
      try {
        const savedProfile = await writeControllerOutputAssignment(
          firebaseDb,
          churchId,
          profile,
          outputId,
          assigned,
          outputs,
        );
        if (!savedProfile) {
          showToast(failureMessage, "error");
          return false;
        }
        // A transaction belongs to the church and database that started it.
        // It may finish after navigation, but its result must never hydrate the
        // newly active church's Redux state.
        if (
          ownerRef.current.churchId === startedFor.churchId &&
          ownerRef.current.firebaseDb === startedFor.firebaseDb
        ) {
          dispatch(
            setControllerProfileOutputs({
              id: profileId,
              outputIds: savedProfile.outputIds,
            }),
          );
        }
        return true;
      } finally {
        setPendingKeys((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [
      churchId,
      canConfigure,
      dispatch,
      firebaseDb,
      outputsLoaded,
      pendingKeys,
      profilesLoaded,
      showToast,
      store,
    ],
  );

  return { assignOutput, isPending, profilesLoaded, outputsLoaded, canConfigure };
};

export default useControllerOutputAssignment;
