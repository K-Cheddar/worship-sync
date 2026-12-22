import { useCallback, useContext, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useDispatch, useSelector } from "../../hooks";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useToast } from "../../context/toastContext";
import {
  selectControllerProfiles,
  selectControllerProfilesRemoteRevision,
  setControllerProfileOutputAssignment,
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
  const { firebaseDb, churchId, userId, sharedDataReady, access } = useContext(GlobalInfoContext) || {};
  const canConfigure = access === "full" || access === "music";
  const { showToast } = useToast();
  const profilesLoaded = useSelector(
    (state: RootState) => state.controllerProfiles?.isLoaded ?? false,
  );
  const outputsLoaded = useSelector(
    (state: RootState) => state.displayOutputs?.isLoaded ?? false,
  );
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());
  const pendingKeysRef = useRef(new Set<string>());
  const ownerRef = useRef({ churchId, firebaseDb, userId, access, sharedDataReady, generation: 0 });
  const previousOwner = ownerRef.current;
  if (
    previousOwner.churchId !== churchId ||
    previousOwner.firebaseDb !== firebaseDb ||
    previousOwner.userId !== userId ||
    previousOwner.access !== access ||
    previousOwner.sharedDataReady !== sharedDataReady
  ) {
    ownerRef.current = {
      churchId,
      firebaseDb,
      userId,
      access,
      sharedDataReady,
      generation: previousOwner.generation + 1,
    };
  }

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
      if (pendingKeysRef.current.has(key)) return false;
      const state = store.getState();
      const profile = selectControllerProfiles(state).find(
        (candidate) => candidate.id === profileId,
      );
      if (!profile) return false;
      const outputs = selectDisplayOutputs(state).filter((output) =>
        isPushOutputType(output.type),
      );
      const startedFor = ownerRef.current;
      const remoteRevision = selectControllerProfilesRemoteRevision(state);
      const isCurrentOperationOwner = () =>
        ownerRef.current.generation === startedFor.generation &&
        (ownerRef.current.access === "full" || ownerRef.current.access === "music") &&
        ownerRef.current.sharedDataReady === true;
      const canCommit = () => {
        if (!isCurrentOperationOwner()) return false;
        const latest = store.getState();
        const currentProfile = selectControllerProfiles(latest).find((candidate) => candidate.id === profileId);
        return Boolean(
          currentProfile?.enabled &&
          latest.displayOutputs?.isLoaded &&
          latest.displayOutputs.list.some((output) => output.id === outputId) &&
          latest.controllerProfiles?.isLoaded &&
          latest.controllerProfiles.syncedChurchId === churchId &&
          latest.displayOutputs.syncedChurchId === churchId
        );
      };
      pendingKeysRef.current.add(key);
      setPendingKeys((current) => new Set(current).add(key));
      try {
        const savedProfile = await writeControllerOutputAssignment(
          firebaseDb,
          churchId,
          profile,
          outputId,
          assigned,
          outputs,
          canCommit,
        );
        if (!savedProfile) {
          if (isCurrentOperationOwner()) showToast(failureMessage, "error");
          return false;
        }
        // A transaction belongs to the church and database that started it.
        // It may finish after navigation, but its result must never hydrate the
        // newly active church's Redux state.
        if (
          isCurrentOperationOwner() &&
          canCommit() &&
          selectControllerProfilesRemoteRevision(store.getState()) === remoteRevision
        ) {
          dispatch(
            setControllerProfileOutputAssignment({
              id: profileId,
              outputId,
              assigned,
            }),
          );
        }
        return true;
      } finally {
        pendingKeysRef.current.delete(key);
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
      profilesLoaded,
      showToast,
      store,
    ],
  );

  /** Cleanup after registry deletion, including disabled controller profiles. */
  const removeDeletedOutputAssignment = useCallback(
    async (profileId: string, outputId: string) => {
      if (!canConfigure || !profilesLoaded || !outputsLoaded || !firebaseDb || !churchId) {
        return false;
      }
      const key = `${profileId}:${outputId}`;
      if (pendingKeysRef.current.has(key)) return false;
      const state = store.getState();
      const profile = selectControllerProfiles(state).find(
        (candidate) => candidate.id === profileId,
      );
      if (!profile) return true;
      if (
        !profile.outputIds.includes(outputId) &&
        !profile.defaultSendOutputIds.includes(outputId)
      ) return true;

      const outputs = selectDisplayOutputs(state).filter((output) =>
        isPushOutputType(output.type),
      );
      const startedFor = ownerRef.current;
      const remoteRevision = selectControllerProfilesRemoteRevision(state);
      const isCurrentOperationOwner = () =>
        ownerRef.current.generation === startedFor.generation &&
        (ownerRef.current.access === "full" || ownerRef.current.access === "music") &&
        ownerRef.current.sharedDataReady === true;
      const canCommit = () => {
        if (!isCurrentOperationOwner()) return false;
        const latest = store.getState();
        return Boolean(
          selectControllerProfiles(latest).some((candidate) => candidate.id === profileId) &&
          latest.controllerProfiles?.isLoaded &&
          latest.controllerProfiles.syncedChurchId === churchId &&
          latest.displayOutputs?.isLoaded &&
          latest.displayOutputs.syncedChurchId === churchId
        );
      };
      pendingKeysRef.current.add(key);
      setPendingKeys((current) => new Set(current).add(key));
      try {
        const savedProfile = await writeControllerOutputAssignment(
          firebaseDb,
          churchId,
          profile,
          outputId,
          false,
          outputs,
          canCommit,
        );
        if (!savedProfile) {
          if (isCurrentOperationOwner()) {
            showToast(
              "Couldn't finish removing this display from controller settings. Check your connection and try again.",
              "error",
            );
          }
          return false;
        }
        if (
          isCurrentOperationOwner() &&
          canCommit() &&
          selectControllerProfilesRemoteRevision(store.getState()) === remoteRevision
        ) {
          dispatch(
            setControllerProfileOutputAssignment({
              id: profileId,
              outputId,
              assigned: false,
            }),
          );
        }
        return true;
      } finally {
        pendingKeysRef.current.delete(key);
        setPendingKeys((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [canConfigure, churchId, dispatch, firebaseDb, outputsLoaded, profilesLoaded, showToast, store],
  );

  return {
    assignOutput,
    removeDeletedOutputAssignment,
    isPending,
    profilesLoaded,
    outputsLoaded,
    canConfigure,
  };
};

export default useControllerOutputAssignment;
