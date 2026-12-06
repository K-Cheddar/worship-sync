import {
  createLocalPouchDatabase,
  destroyLocalPouchDatabase,
  releaseLocalPouchDatabase,
} from "./localPouchDatabase";
import { isCapacitorNative } from "./environment";

const PROBE_PAGE_SIZE = 4;
const PROBE_WRITE_BATCH_SIZE = 16;
const PROBE_DOCUMENT_COUNT = 256;
const PROBE_PAYLOAD = "x".repeat(2_048);
const OVERSIZED_FIELD = "x".repeat(1024 * 1024 + 64);
const MAX_APPROXIMATE_PAGE_BYTES = PROBE_PAGE_SIZE * 2 * 1024 * 1024 + PROBE_PAGE_SIZE * 128;

type ChangesProbeResult = NonNullable<Window["__worshipSyncNativeSqliteDiagnostics"]> extends {
  runChangesProbe?: () => Promise<infer Result>;
} ? Result : never;

let activeProbe: Promise<ChangesProbeResult> | null = null;
let activeExistingDatabaseProbe: Promise<ExistingDatabaseChangesProbeResult> | null = null;

type ExistingDatabaseChangesProbeResult = {
  databaseOpened: boolean;
  documentCount: number;
  changesRead: number;
  pageCount: number;
  approximateBridgeBytes: number;
  maxRowsPerPage: number;
  lastRowsPerPage: number;
  lastSqlLimit: number;
  lastApproximateBridgeBytes: number;
  sqlLimitHonored: boolean;
  activeQueries: number;
  errorKind?: string;
};

const waitFor = async (
  predicate: () => boolean,
  description: string,
  timeoutMs = 20_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}.`);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/**
 * Run only from the capacitor-development build. It creates and removes an
 * isolated SQLite database and reports counts/sizes, never document contents.
 */
export const runNativeSqliteChangesProbe = (): Promise<ChangesProbeResult> => {
  if (activeProbe) return activeProbe;
  activeProbe = runProbe().finally(() => {
    activeProbe = null;
  });
  return activeProbe;
};

/**
 * Reopen the existing demo database without changing its documents and read
 * one filtered changes page through the installed native PouchDB adapter.
 */
export const runExistingDatabaseChangesProbe = (): Promise<ExistingDatabaseChangesProbeResult> => {
  if (activeExistingDatabaseProbe) return activeExistingDatabaseProbe;
  activeExistingDatabaseProbe = runExistingDatabaseProbe().finally(() => {
    activeExistingDatabaseProbe = null;
  });
  return activeExistingDatabaseProbe;
};

const runExistingDatabaseProbe = async (): Promise<ExistingDatabaseChangesProbeResult> => {
  if (!isCapacitorNative()) throw new Error("The SQLite changes probe requires the native app.");
  const diagnostics = window.__worshipSyncStartupDiagnostics;
  if (!diagnostics) throw new Error("Startup diagnostics are not available.");
  const before = diagnostics.snapshot().nativeSqliteChanges;
  let database: PouchDB.Database | undefined;
  let databaseOpened = false;
  let documentCount = 0;
  let changesRead = 0;
  let errorKind: string | undefined;

  try {
    database = await createLocalPouchDatabase("worship-sync-demo");
    const info = await database.info();
    databaseOpened = true;
    documentCount = Number.isFinite(info.doc_count) ? info.doc_count : 0;

    try {
      const changes = database.changes({
        since: 0,
        limit: PROBE_PAGE_SIZE,
        include_docs: true,
        return_docs: false,
        selector: { _id: { $ne: "media" } },
      });
      changes.on("change", () => {
        changesRead += 1;
      });
      await changes;
    } catch (error) {
      const details = error as { code?: unknown; name?: unknown };
      errorKind =
        typeof details?.code === "string"
          ? details.code
          : typeof details?.name === "string"
            ? details.name
            : "CHANGES_READ_FAILED";
    }

    const after = diagnostics.snapshot().nativeSqliteChanges;
    const pageCount = after.pages - before.pages;
    const sqlLimitHonored =
      pageCount > 0 &&
      after.lastSqlLimit === PROBE_PAGE_SIZE &&
      after.lastRowsPerPage <= PROBE_PAGE_SIZE &&
      after.activeQueries === 0;
    return {
      databaseOpened,
      documentCount,
      changesRead,
      pageCount,
      approximateBridgeBytes:
        after.approximateBridgeBytes - before.approximateBridgeBytes,
      maxRowsPerPage: after.maxRowsPerPage,
      lastRowsPerPage: after.lastRowsPerPage,
      lastSqlLimit: after.lastSqlLimit,
      lastApproximateBridgeBytes: after.lastApproximateBridgeBytes,
      sqlLimitHonored,
      activeQueries: after.activeQueries,
      ...(errorKind ? { errorKind } : {}),
    };
  } finally {
    if (database) {
      await releaseLocalPouchDatabase(database.name, database).catch(() => undefined);
    }
  }
};

const runProbe = async (): Promise<ChangesProbeResult> => {
  if (!isCapacitorNative()) throw new Error("The SQLite changes probe requires the native app.");
  const diagnostics = window.__worshipSyncStartupDiagnostics;
  if (!diagnostics) throw new Error("Startup diagnostics are not available.");
  const before = diagnostics.snapshot().nativeSqliteChanges;
  const databaseName = `worshipsync-native-changes-probe-${Date.now()}`;
  let database: PouchDB.Database | undefined;
  let feed: PouchDB.Core.Changes<Record<string, unknown>> | undefined;
  let feedPromise: Promise<void> | null = null;
  let feedError: unknown;
  let released = false;
  const observedSequences = new Set<string>();
  const observedIds = new Set<string>();
  let eventCount = 0;
  let visibleBaseDocuments = 0;
  let excludedBaseDocuments = 0;

  try {
    database = await createLocalPouchDatabase(databaseName);
    const baseDocuments: Record<string, unknown>[] = [];
    for (let index = 0; index < PROBE_DOCUMENT_COUNT; index += 1) {
      const included = index % 5 !== 0;
      if (included) visibleBaseDocuments += 1;
      else excludedBaseDocuments += 1;
      baseDocuments.push({
        _id: `native-changes-probe-${String(index).padStart(4, "0")}`,
        includeInProbe: included,
        payload: PROBE_PAYLOAD,
      });
    }
    await database.bulkDocs(baseDocuments.slice(0, PROBE_WRITE_BATCH_SIZE));

    const startLiveFeed = () => {
      if (!database) throw new Error("The test database did not open.");
      feedPromise = new Promise<void>((resolve, reject) => {
        feed = database!.changes({
          since: 0,
          live: true,
          include_docs: true,
          selector: { includeInProbe: { $eq: true } },
        });
        feed
          .on("change", (change: {
            seq: unknown;
            id: string;
            doc?: Record<string, unknown>;
          }) => {
            const sequence = JSON.stringify(change.seq);
            if (observedSequences.has(sequence)) {
              reject(new Error("The native changes feed emitted a duplicate sequence."));
              return;
            }
            observedSequences.add(sequence);
            const id = String(change.id);
            observedIds.add(id);
            eventCount += 1;
            if ((change.doc as Record<string, unknown> | undefined)?.includeInProbe !== true) {
              reject(new Error("The selector returned a document that should have been filtered."));
            }
          })
          .on("error", (error: unknown) => {
            feedError = error;
            if ((error as { code?: string })?.code === "NATIVE_SQLITE_DOCUMENT_TOO_LARGE") {
              resolve();
            } else {
              reject(error);
            }
          });
      });
      void feedPromise.catch(() => undefined);
    };
    startLiveFeed();

    for (let offset = PROBE_WRITE_BATCH_SIZE; offset < baseDocuments.length; offset += PROBE_WRITE_BATCH_SIZE) {
      await database.bulkDocs(baseDocuments.slice(offset, offset + PROBE_WRITE_BATCH_SIZE));
    }
    const raceDocumentId = "native-changes-probe-racing-write";
    await database.put({
      _id: raceDocumentId,
      includeInProbe: true,
      payload: PROBE_PAYLOAD,
    });
    await waitFor(
      () => observedIds.size >= visibleBaseDocuments + 1,
      "the remaining snapshot and write made during hydration",
    );

    const updateTarget = (await database.get("native-changes-probe-0001")) as Record<string, unknown>;
    await database.put({ ...updateTarget, payload: `${PROBE_PAYLOAD}-updated` });
    await waitFor(
      () => eventCount >= visibleBaseDocuments + 2,
      "the live document update",
    );

    // Replay persisted history without writes to wake the listener. This
    // catches filtered pages that advance SQLite's sequence but emit fewer
    // than four matching rows.
    feed?.cancel();
    observedSequences.clear();
    observedIds.clear();
    eventCount = 0;
    feedError = undefined;
    startLiveFeed();
    await waitFor(
      () => observedIds.size >= visibleBaseDocuments + 1,
      "the complete filtered snapshot without concurrent writes",
    );

    const eventsBeforeLiveUpdate = eventCount;
    const liveUpdateTarget = (await database.get("native-changes-probe-0001")) as Record<string, unknown>;
    await database.put({ ...liveUpdateTarget, payload: `${PROBE_PAYLOAD}-live-updated` });
    await waitFor(
      () => eventCount > eventsBeforeLiveUpdate,
      "a live update after filtered snapshot hydration",
    );

    await database.put({
      _id: "native-changes-probe-oversized",
      includeInProbe: true,
      payload: OVERSIZED_FIELD,
    });
    const oversizedFeedPromise = feedPromise;
    if (!oversizedFeedPromise) throw new Error("The SQLite changes feed did not start.");
    await Promise.race([
      oversizedFeedPromise,
      waitFor(() => false, "the oversized document rejection", 20_000),
    ]);
    feed?.cancel();
    await releaseLocalPouchDatabase(databaseName, database);
    released = true;
    database = undefined;

    const after = diagnostics.snapshot().nativeSqliteChanges;
    const pageCount = after.pages - before.pages;
    if (
      pageCount <= 0 ||
      after.maxSqlLimit !== PROBE_PAGE_SIZE ||
      after.maxRowsPerPage > PROBE_PAGE_SIZE ||
      after.maxApproximateBridgeBytes > MAX_APPROXIMATE_PAGE_BYTES
    ) {
      throw new Error("The SQLite changes feed did not honor its SQL page limit.");
    }
    if (after.oversizedDocuments <= before.oversizedDocuments) {
      throw new Error("The oversized document was not rejected before its body crossed the bridge.");
    }
    if (after.activeQueries !== 0) throw new Error("A SQLite changes query remained active after cancellation.");
    if ((feedError as { code?: string } | undefined)?.code !== "NATIVE_SQLITE_DOCUMENT_TOO_LARGE") {
      throw new Error("The oversized document did not produce the expected explicit error.");
    }
    return {
      visibleDocuments: visibleBaseDocuments,
      excludedDocuments: excludedBaseDocuments,
      liveUpdatesObserved: eventCount - visibleBaseDocuments,
      oversizedDocumentRejected: true,
      pageCount,
      maxRowsPerPage: after.maxRowsPerPage,
      maxSqlLimit: after.maxSqlLimit,
      maxApproximateBridgeBytes: after.maxApproximateBridgeBytes,
      peakActiveQueries: after.peakActiveQueries,
      activeQueries: after.activeQueries,
    } as ChangesProbeResult;
  } finally {
    feed?.cancel();
    if (database && !released) {
      await releaseLocalPouchDatabase(databaseName, database).catch(() => undefined);
    }
    await destroyLocalPouchDatabase(databaseName).catch(() => undefined);
  }
};
