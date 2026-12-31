import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getChurchDefaultBibleVersion,
  type ChurchDefaultBibleVersionResponse,
} from "../api/auth";
import { GlobalInfoContext } from "./globalInfo";
import { getAuthenticatedSessionGeneration } from "../api/authErrorBus";
import {
  DEFAULT_BIBLE_VERSION,
  resolveBibleVersion,
} from "../utils/bibleVersions";

type ChurchBibleVersionStatus = "loading" | "ready" | "error";

type ScopedVersion = {
  churchId: string;
  scopeKey: string;
  version: string;
  status: ChurchBibleVersionStatus;
};

type ChurchBibleVersionContextValue = {
  churchId: string;
  scopeKey: string;
  defaultBibleVersion: string;
  status: ChurchBibleVersionStatus;
  refresh: () => Promise<string>;
  adoptSavedVersion: (
    churchId: string,
    scopeKey: string,
    result: ChurchDefaultBibleVersionResponse,
  ) => void;
};

const fallbackValue: ChurchBibleVersionContextValue = {
  churchId: "",
  scopeKey: "",
  defaultBibleVersion: DEFAULT_BIBLE_VERSION,
  status: "ready",
  refresh: async () => DEFAULT_BIBLE_VERSION,
  adoptSavedVersion: () => undefined,
};

const ChurchBibleVersionContext =
  createContext<ChurchBibleVersionContextValue>(fallbackValue);

export const ChurchBibleVersionProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const globalInfo = useContext(GlobalInfoContext);
  const churchId = globalInfo?.churchId || "";
  const loginState = globalInfo?.loginState || "";
  const sessionKind = globalInfo?.sessionKind || "";
  const userId = sessionKind === "human" ? globalInfo?.userId || "" : "";
  const deviceId = globalInfo?.device?.deviceId || "";
  const canRead = Boolean(
    churchId &&
      loginState === "success" &&
      (sessionKind === "human" ||
        sessionKind === "workstation" ||
        sessionKind === "display"),
  );
  const scopeKey = JSON.stringify([
    churchId,
    loginState,
    sessionKind,
    userId,
    deviceId,
    getAuthenticatedSessionGeneration(),
  ]);

  const churchIdRef = useRef(churchId);
  churchIdRef.current = churchId;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const canReadRef = useRef(canRead);
  canReadRef.current = canRead;
  const requestIdRef = useRef(0);
  const inFlightRef = useRef<{
    scopeKey: string;
    requestId: number;
    promise: Promise<string>;
  } | null>(null);
  const mountedRef = useRef(false);
  const [loaded, setLoaded] = useState<ScopedVersion | null>(null);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const refresh = useCallback((): Promise<string> => {
    const requestedChurchId = churchIdRef.current;
    const requestedScopeKey = scopeKeyRef.current;
    if (!mountedRef.current || !canReadRef.current || !requestedChurchId) {
      return Promise.resolve(DEFAULT_BIBLE_VERSION);
    }

    const inFlight = inFlightRef.current;
    if (inFlight?.scopeKey === requestedScopeKey) return inFlight.promise;

    const requestId = ++requestIdRef.current;
    setLoaded({
      churchId: requestedChurchId,
      scopeKey: requestedScopeKey,
      version: loadedRef.current?.scopeKey === requestedScopeKey
        ? loadedRef.current.version
        : DEFAULT_BIBLE_VERSION,
      status: "loading",
    });

    const promise = getChurchDefaultBibleVersion(requestedChurchId)
      .then((result) => {
        const version = resolveBibleVersion(result.defaultBibleVersion);
        const isCurrentRequest =
          mountedRef.current &&
          churchIdRef.current === requestedChurchId &&
          scopeKeyRef.current === requestedScopeKey &&
          requestIdRef.current === requestId;
        if (isCurrentRequest) {
          setLoaded({
            churchId: requestedChurchId,
            scopeKey: requestedScopeKey,
            version,
            status: "ready",
          });
        }
        if (isCurrentRequest) return version;
        const activeVersion = loadedRef.current;
        return activeVersion?.scopeKey === scopeKeyRef.current
          ? activeVersion.version
          : DEFAULT_BIBLE_VERSION;
      })
      .catch(() => {
        const activeVersion = loadedRef.current;
        const retainedVersion =
          activeVersion?.scopeKey === requestedScopeKey
            ? activeVersion.version
            : DEFAULT_BIBLE_VERSION;
        if (
          mountedRef.current &&
          churchIdRef.current === requestedChurchId &&
          scopeKeyRef.current === requestedScopeKey &&
          requestIdRef.current === requestId
        ) {
          setLoaded({
            churchId: requestedChurchId,
            scopeKey: requestedScopeKey,
            version: retainedVersion,
            status: "error",
          });
        }
        return activeVersion?.scopeKey === scopeKeyRef.current
          ? activeVersion.version
          : DEFAULT_BIBLE_VERSION;
      })
      .finally(() => {
        if (inFlightRef.current?.requestId === requestId) {
          inFlightRef.current = null;
        }
      });
    inFlightRef.current = {
      scopeKey: requestedScopeKey,
      requestId,
      promise,
    };
    return promise;
  }, []);

  const adoptSavedVersion = useCallback(
    (
      savedChurchId: string,
      savedScopeKey: string,
      result: ChurchDefaultBibleVersionResponse,
    ) => {
      if (
        !canReadRef.current ||
        churchIdRef.current !== savedChurchId ||
        scopeKeyRef.current !== savedScopeKey
      ) {
        return;
      }
      requestIdRef.current += 1;
      inFlightRef.current = null;
      setLoaded({
        churchId: savedChurchId,
        scopeKey: savedScopeKey,
        version: resolveBibleVersion(result.defaultBibleVersion),
        status: "ready",
      });
    },
    [],
  );

  useEffect(() => {
    if (canRead) void refresh();
  }, [canRead, scopeKey, refresh]);

  useEffect(() => {
    if (!canRead) return;
    const onOnline = () => void refresh();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [canRead, refresh]);

  const activeLoaded = loaded?.scopeKey === scopeKey ? loaded : null;
  const value: ChurchBibleVersionContextValue = {
    churchId,
    scopeKey,
    defaultBibleVersion: activeLoaded?.version || DEFAULT_BIBLE_VERSION,
    status: !canRead
      ? "ready"
      : activeLoaded?.status || "loading",
    refresh,
    adoptSavedVersion,
  };

  return (
    <ChurchBibleVersionContext.Provider value={value}>
      {children}
    </ChurchBibleVersionContext.Provider>
  );
};

export const useChurchBibleVersion = () =>
  useContext(ChurchBibleVersionContext);
