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
    return await db.allDocs(options) as AllDocsResponse<T>;
  }

  const {
    startkey: initialStartKey,
    skip: initialSkip = 0,
    limit: requestedLimit,
    ...baseOptions
  } = options;
  let startkey = initialStartKey;
  let firstPage: AllDocsResponse<T> | undefined;
  const rows: AllDocsRow<T>[] = [];

  while (requestedLimit === undefined || rows.length < requestedLimit) {
    const remaining = requestedLimit === undefined
      ? NATIVE_SQLITE_READ_PAGE_SIZE
      : requestedLimit - rows.length;
    const limit = Math.min(NATIVE_SQLITE_READ_PAGE_SIZE, remaining);
    const page = await db.allDocs({
      ...baseOptions,
      ...(startkey === undefined ? {} : { startkey }),
      skip: rows.length === 0 ? initialSkip : 1,
      limit,
    }) as AllDocsResponse<T>;
    assertSameUpdateSequence(firstPage, page);
    firstPage ??= page;
    rows.push(...page.rows);
    if (page.rows.length < limit) break;
    const lastRow = page.rows[page.rows.length - 1];
    const lastId = lastRow?.id ?? lastRow?.key;
    if (!lastId || lastId === startkey) {
      throw new Error("The local database returned a non-advancing native page.");
    }
    startkey = lastId;
  }

  return { ...firstPage, rows };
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
