import { FieldPath } from "firebase-admin/firestore";

const safeErrorCode = (error) =>
  String(error?.code || error?.name || "cleanup_failed").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

export const createRealtimeStaleDataCleanup = ({
  getFirestore,
  getRealtimeDatabase,
  logger = () => {},
  now = () => Date.now(),
  staleAfterMs = 60 * 60 * 1000,
  churchPageSize = 20,
  maxPerQuery = 100,
} = {}) => {
  let timer = null;
  let running = null;
  let churchCursor = null;
  const readinessOutputCursors = new Map();
  const readinessDeviceCursors = new Map();

  const getChurchPage = async (db) => {
    let query = db.collection("churches").orderBy(FieldPath.documentId());
    if (churchCursor) query = query.startAfter(churchCursor);
    let snapshot = await query.limit(churchPageSize).get();
    if (snapshot.empty && churchCursor) {
      churchCursor = null;
      snapshot = await db.collection("churches")
        .orderBy(FieldPath.documentId()).limit(churchPageSize).get();
    }
    if (snapshot.docs.length) churchCursor = snapshot.docs.at(-1).id;
    return snapshot.docs;
  };

  const removeStaleChildren = async (rtdb, path, timestampField, cutoff) => {
    const snapshot = await rtdb.ref(path)
      .orderByChild(timestampField)
      .startAt(1)
      .endAt(cutoff)
      .limitToFirst(maxPerQuery)
      .get();
    const children = snapshot?.val?.() || {};
    let removed = 0;
    for (const [key, value] of Object.entries(children)) {
      const timestamp = value?.[timestampField];
      if (!Number.isSafeInteger(timestamp) || timestamp < 1 || timestamp > cutoff) continue;
      const result = await rtdb.ref(`${path}/${key}`).transaction((current) => {
        const currentTimestamp = current?.[timestampField];
        if (currentTimestamp !== timestamp || currentTimestamp < 1 || currentTimestamp > cutoff) return;
        return null;
      });
      if (result?.committed) removed += 1;
    }
    return removed;
  };

  const cleanReadinessPath = async (rtdb, path, cutoff) => {
    const outputQuery = rtdb.ref(path).orderByKey();
    const outputCursor = readinessOutputCursors.get(path);
    let outputSnapshot = await (outputCursor
      ? outputQuery.startAfter(outputCursor).limitToFirst(20).get()
      : outputQuery.limitToFirst(20).get());
    if (!Object.keys(outputSnapshot?.val?.() || {}).length && outputCursor) {
      readinessOutputCursors.delete(path);
      outputSnapshot = await rtdb.ref(path).orderByKey().limitToFirst(20).get();
    }
    const outputs = outputSnapshot?.val?.() || {};
    if (Object.keys(outputs).length) {
      readinessOutputCursors.set(path, Object.keys(outputs).at(-1));
    }
    let removed = 0;
    for (const outputId of Object.keys(outputs)) {
      const devicePath = `${path}/${outputId}`;
      const deviceCursorKey = devicePath;
      const deviceQuery = rtdb.ref(devicePath).orderByKey();
      const deviceCursor = readinessDeviceCursors.get(deviceCursorKey);
      let deviceSnapshot = await (deviceCursor
        ? deviceQuery.startAfter(deviceCursor).limitToFirst(20).get()
        : deviceQuery.limitToFirst(20).get());
      if (!Object.keys(deviceSnapshot?.val?.() || {}).length && deviceCursor) {
        readinessDeviceCursors.delete(deviceCursorKey);
        deviceSnapshot = await rtdb.ref(devicePath).orderByKey().limitToFirst(20).get();
      }
      const devices = Object.keys(deviceSnapshot?.val?.() || {});
      if (devices.length) readinessDeviceCursors.set(deviceCursorKey, devices.at(-1));
      for (const deviceId of devices) {
        removed += await removeStaleChildren(
          rtdb,
          `${path}/${outputId}/${deviceId}`,
          "serverReportedAt",
          cutoff,
        );
      }
    }
    return removed;
  };

  const runOnce = async () => {
    if (running) return running;
    running = (async () => {
      const db = getFirestore();
      const rtdb = getRealtimeDatabase();
      const metrics = { churchesScanned: 0, activeInstancesRemoved: 0, readinessReportsRemoved: 0 };
      if (!db || !rtdb) return metrics;
      const churches = await getChurchPage(db);
      const cutoff = now() - staleAfterMs;
      for (const church of churches) {
        const churchId = church.id;
        metrics.churchesScanned += 1;
        metrics.activeInstancesRemoved += await removeStaleChildren(
          rtdb,
          `churches/${churchId}/data/activeInstances`,
          "serverLastActiveAt",
          cutoff,
        );
        metrics.readinessReportsRemoved += await cleanReadinessPath(
          rtdb,
          `churches/${churchId}/data/presentation/mediaPreparationReadiness`,
          cutoff,
        );
        metrics.readinessReportsRemoved += await cleanReadinessPath(
          rtdb,
          `churches/${churchId}/data/presentationReadiness`,
          cutoff,
        );
      }
      if (metrics.activeInstancesRemoved || metrics.readinessReportsRemoved) {
        logger({ event: "authorization.stale_realtime_data.cleaned", ...metrics });
      }
      return metrics;
    })();
    try {
      return await running;
    } catch (error) {
      logger({ event: "authorization.stale_realtime_data.cleanup_failed", errorCode: safeErrorCode(error) });
      throw error;
    } finally {
      running = null;
    }
  };

  const start = () => {
    if (timer || !getFirestore() || !getRealtimeDatabase()) return false;
    timer = setInterval(() => { void runOnce(); }, 30 * 60 * 1000);
    timer.unref?.();
    void runOnce();
    return true;
  };

  const stop = async () => {
    if (timer) clearInterval(timer);
    timer = null;
    if (running) await running;
  };

  return Object.freeze({ runOnce, start, stop });
};
