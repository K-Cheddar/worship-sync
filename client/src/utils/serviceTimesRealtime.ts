import type { Database } from "firebase/database";
import type { ServiceTime } from "../types";
import { getChurchDataPath } from "./firebasePaths";
import { subscribeWithPermissionRetry } from "./firebaseListeners";
import {
  composeServiceTimes,
  projectLegacyDisplayServiceTimes,
  readLegacyServiceTimes,
  type ServicePersistenceMode,
} from "./serviceTimesPersistence";

type ServiceTimeReader = "application" | "operational" | "paired-display";

type SubscribeOptions = {
  db: Database;
  churchId: string;
  reader: ServiceTimeReader;
  onServices: (services: ServiceTime[]) => void;
  onMode?: (mode: ServicePersistenceMode) => void;
};

const splitModeFromSnapshot = (value: unknown): ServicePersistenceMode =>
  value === 1 || (
    value && typeof value === "object" &&
    (value as { protocolVersion?: unknown }).protocolVersion === 1
  )
    ? "split-v1"
    : "legacy";

/**
 * Reads the current service protocol and composes its bounded RTDB listeners.
 * Paired displays never subscribe to the legacy mixed record; in split mode
 * they receive only the operational schedule definition and runtime fields.
 */
export const subscribeServiceTimesRealtime = ({
  db,
  churchId,
  reader,
  onServices,
  onMode,
}: SubscribeOptions): (() => void) => {
  let cancelled = false;
  let modeUnsubscribe: (() => void) | undefined;
  let recordUnsubscribes: Array<() => void> = [];
  let currentMode: ServicePersistenceMode = "loading";
  let recordValues: Record<string, unknown> = {};
  let receivedPaths = new Set<string>();

  const stopRecords = () => {
    recordUnsubscribes.forEach((unsubscribe) => unsubscribe());
    recordUnsubscribes = [];
    recordValues = {};
    receivedPaths = new Set();
  };

  const publishSplitRecords = () => {
    if (cancelled || currentMode !== "split-v1") return;
    const hasPlanningDetails = reader === "application";
    const required = hasPlanningDetails
      ? ["serviceDefinitions", "servicePlanningDetails", "serviceRuntime"]
      : ["serviceDefinitions", "serviceRuntime"];
    if (!required.every((path) => receivedPaths.has(path))) return;
    onServices(composeServiceTimes({
      definitions: recordValues.serviceDefinitions,
      planningDetails: hasPlanningDetails ? recordValues.servicePlanningDetails : undefined,
      runtime: recordValues.serviceRuntime,
    }));
  };

  const startSplitRecords = () => {
    stopRecords();
    const paths = reader === "application"
      ? ["serviceDefinitions", "servicePlanningDetails", "serviceRuntime"]
      : ["serviceDefinitions", "serviceRuntime"];
    recordUnsubscribes = paths.map((path) => subscribeWithPermissionRetry(
      db,
      getChurchDataPath(churchId, path),
      (snapshot) => {
        if (cancelled || currentMode !== "split-v1") return;
        recordValues[path] = snapshot.val() ?? {};
        receivedPaths.add(path);
        publishSplitRecords();
      },
      { label: `service times ${path}` },
    ));
  };

  const startLegacyReader = () => {
    stopRecords();
    recordUnsubscribes = [subscribeWithPermissionRetry(
      db,
      getChurchDataPath(churchId, "services"),
      (snapshot) => {
        if (cancelled || currentMode !== "legacy") return;
        const value = snapshot.val();
        onServices(reader === "application"
          ? readLegacyServiceTimes(value)
          : projectLegacyDisplayServiceTimes(value));
      },
      { label: "legacy service times" },
    )];
  };

  const applyMode = (nextMode: ServicePersistenceMode) => {
    if (cancelled || nextMode === "loading") return;
    const changed = currentMode !== nextMode;
    currentMode = nextMode;
    onMode?.(nextMode);
    if (!changed) return;
    if (nextMode === "split-v1") startSplitRecords();
    else startLegacyReader();
  };

  modeUnsubscribe = subscribeWithPermissionRetry(
    db,
    getChurchDataPath(churchId, "servicePersistence", "protocolVersion"),
    (snapshot) => applyMode(splitModeFromSnapshot(snapshot.val())),
    { label: "service persistence protocol" },
  );

  return () => {
    cancelled = true;
    modeUnsubscribe?.();
    stopRecords();
  };
};
