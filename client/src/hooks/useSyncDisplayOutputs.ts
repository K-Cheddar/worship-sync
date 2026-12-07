import { useCallback, useEffect, useRef, useState } from "react";
import { type Database } from "firebase/database";
import { useDispatch, useSelector } from "./reduxHooks";
import { useFirebaseValueWithRetry } from "./useFirebaseValueWithRetry";
import { setDisplayOutputsForChurch } from "../store/displayOutputsSlice";
import { setDisplayMirrorSettingsForChurch } from "../store/displayMirrorSettingsSlice";
import { getChurchDataPath } from "../utils/firebasePaths";
import type { RootState } from "../store/store";

/**
 * Sync the church's display output registry from Firebase into Redux.
 *
 * Every surface needs this, not just controllers: a paired screen resolves which
 * output it renders from this list, and a controller resolves which previews and
 * transmit toggles to show. The node is absent for churches that predate the
 * registry — `setDisplayOutputsForChurch` normalizes that to the built-ins, so
 * a missing node degrades to today's behavior rather than an empty controller.
 */
export const useSyncDisplayOutputs = (
  firebaseDb: Database | null | undefined,
  churchId: string | null | undefined,
  sharedDataReady: boolean,
) => {
  const dispatch = useDispatch();
  const isLoaded = useSelector(
    (state: RootState) => state.displayOutputs?.isLoaded ?? false,
  );
  const [resyncKey, setResyncKey] = useState(0);
  const wasLoadedRef = useRef(false);

  // A full RESET (logout / church switch) returns this slice to isLoaded:
  // false. DisplayOutputsSync lives at the app root, so its Firebase listener
  // can stay attached and never get another snapshot — bump resyncKey so the
  // Displays panel does not stay disabled. Controller page leave uses
  // RESET_CONTROLLER_SESSION and keeps this slice loaded.
  useEffect(() => {
    if (wasLoadedRef.current && !isLoaded) {
      setResyncKey((key) => key + 1);
    }
    wasLoadedRef.current = isLoaded;
  }, [isLoaded]);

  const handleDisplayOutputs = useCallback(
    (data: unknown) => {
      if (!churchId) return;
      dispatch(setDisplayOutputsForChurch({ churchId, data }));
    },
    [churchId, dispatch],
  );

  useFirebaseValueWithRetry({
    db: firebaseDb,
    path: churchId ? getChurchDataPath(churchId, "displayOutputs") : null,
    enabled: !!firebaseDb && !!churchId && !!sharedDataReady,
    onData: handleDisplayOutputs,
    label: "display outputs",
    resyncKey,
  });

  const handleDisplayMirrorSettings = useCallback(
    (data: unknown) => {
      if (!churchId) return;
      dispatch(setDisplayMirrorSettingsForChurch({ churchId, data }));
    },
    [churchId, dispatch],
  );

  // A single church-scoped sidecar keeps mirror choices safe from older clients
  // that still rewrite the display registry. Missing nodes preserve legacy
  // same-profile mirroring; explicit empty records stay empty.
  useFirebaseValueWithRetry({
    db: firebaseDb,
    path: churchId ? getChurchDataPath(churchId, "displayMirrorSettings") : null,
    enabled: !!firebaseDb && !!churchId && !!sharedDataReady,
    onData: handleDisplayMirrorSettings,
    label: "display mirror settings",
    resyncKey,
  });
};
