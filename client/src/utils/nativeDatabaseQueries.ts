import type PouchDB from "pouchdb-browser";
import { isCapacitorNative } from "./environment";

export const NATIVE_SQLITE_READ_PAGE_SIZE = 16;

type AllDocsRow<T> = {
  id?: string;
  key?: string;
  doc?: T;
  error?: string;
  value?: { deleted?: boolean; rev?: string };
};

type AllDocsResponse<T> = {
  rows: AllDocsRow<T>[];
  total_rows?: number;
  offset?: number;
  update_seq?: unknown;
  scan_consistent?: boolean;
};

type AllDocsOptions = {
  include_docs?: boolean;
  update_seq?: boolean;
  conflicts?: boolean;
  attachments?: boolean;
  startkey?: string;
  endkey?: string;
  inclusive_end?: boolean;
  descending?: boolean;
  skip?: number;
  limit?: number;
};

export type BulkDocsPageResult = {
  ok?: boolean;
  id?: string;
  rev?: string;
  name?: string;
  error?: boolean | string;
};

const assertSameUpdateSequence = (
  first: AllDocsResponse<unknown> | undefined,
  next: AllDocsResponse<unknown>,
) => {
  if (
    first?.update_seq !== undefined &&
    JSON.stringify(first.update_seq) !== JSON.stringify(next.update_seq)
  ) {
    throw new Error("The local database changed during a paged native read.");
  }
};

/** Fetch an exact ID list in small native bridge requests. */
export const allDocsByKeysBatched = async <T = unknown>(
  db: PouchDB.Database,
  keys: readonly string[],
  options: Omit<AllDocsOptions, "startkey" | "endkey" | "skip" | "limit"> = {},
): Promise<AllDocsResponse<T>> => {
  if (keys.length === 0) return { rows: [], total_rows: 0, offset: 0 };
  const pageSize = isCapacitorNative() ? NATIVE_SQLITE_READ_PAGE_SIZE : keys.length;
  let firstPage: AllDocsResponse<T> | undefined;
  const rows: AllDocsRow<T>[] = [];

  for (let offset = 0; offset < keys.length; offset += pageSize) {
    const page = await db.allDocs({
      ...options,
      keys: keys.slice(offset, offset + pageSize),
    }) as AllDocsResponse<T>;
    assertSameUpdateSequence(firstPage, page);
    firstPage ??= page;
    rows.push(...page.rows);
  }

  return { ...firstPage, rows };
};

/** Page a key range at the SQLite query boundary; web keeps its existing query. */
export const allDocsByRangeBatched = async <T = unknown>(
  db: PouchDB.Database,
  options: AllDocsOptions,
): Promise<AllDocsResponse<T>> => {
  if (!isCapacitorNative()) {
    const response = await db.allDocs(options) as AllDocsResponse<T>;
    return { ...response, scan_consistent: true };
  }

  const {
    startkey: initialStartKey,
    skip: initialSkip = 0,
    limit: requestedLimit,
    ...baseOptions
  } = options;
  let startkey = initialStartKey;
  let cursorKey: string | undefined;
  let firstPage: AllDocsResponse<T> | undefined;
  const rows: AllDocsRow<T>[] = [];

  while (requestedLimit === undefined || rows.length < requestedLimit) {
    const remaining = requestedLimit === undefined
      ? NATIVE_SQLITE_READ_PAGE_SIZE
      : requestedLimit - rows.length;
    const continuation = cursorKey !== undefined;
    const pageCursorKey = cursorKey;
    const limit = Math.min(
      NATIVE_SQLITE_READ_PAGE_SIZE,
      remaining + (continuation ? 1 : 0),
    );
    const page = await db.allDocs({
      ...baseOptions,
      ...(startkey === undefined ? {} : { startkey }),
      skip: continuation ? 0 : initialSkip,
      limit,
      // Paged native reads must carry one snapshot sequence even when a caller
      // only needs rows; destructive callers use it to reject stale inventory.
      update_seq: true,
    }) as AllDocsResponse<T>;
    assertSameUpdateSequence(firstPage, page);
    firstPage ??= page;
    const pageRows = continuation
      ? page.rows.filter((row) => {
        const key = row.id ?? row.key;
        if (typeof key !== "string") return false;
        return baseOptions.descending ? key < pageCursorKey! : key > pageCursorKey!;
      }).slice(0, remaining)
      : page.rows;
    rows.push(...pageRows);
    if (page.rows.length < limit) break;
    const lastRow = pageRows[pageRows.length - 1];
    const lastId = lastRow?.id ?? lastRow?.key;
    if (typeof lastId !== "string" || lastId === cursorKey) {
      throw new Error("The local database returned a non-advancing native page.");
    }
    cursorKey = lastId;
    startkey = lastId;
  }

  return {
    ...firstPage,
    rows,
    scan_consistent: firstPage?.update_seq !== undefined,
  };
};

/** Confirm a scan's update sequence still owns a destructive cleanup decision. */
export const isDatabaseSnapshotCurrent = async (
  db: PouchDB.Database,
  snapshot: Pick<AllDocsResponse<unknown>, "update_seq" | "scan_consistent">,
) => {
  if (!snapshot.scan_consistent || snapshot.update_seq === undefined) return false;
  const current = await db.info() as { update_seq?: unknown };
  return JSON.stringify(current.update_seq) === JSON.stringify(snapshot.update_seq);
};

/** Keep native bulk writes small while preserving the caller's result order. */
export const bulkDocsBatched = async <T extends object>(
  db: PouchDB.Database,
  docs: readonly T[],
): Promise<BulkDocsPageResult[]> => {
  if (docs.length === 0) return [];
  const pageSize = isCapacitorNative() ? NATIVE_SQLITE_READ_PAGE_SIZE : docs.length;
  const results: BulkDocsPageResult[] = [];
  for (let offset = 0; offset < docs.length; offset += pageSize) {
    const pageResults = await db.bulkDocs(docs.slice(offset, offset + pageSize) as never);
    results.push(...pageResults as BulkDocsPageResult[]);
  }
  return results;
};
