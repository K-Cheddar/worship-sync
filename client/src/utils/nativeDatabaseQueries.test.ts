import * as environment from "./environment";
import {
  allDocsByKeysBatched,
  allDocsByRangeBatched,
  NATIVE_SQLITE_READ_PAGE_SIZE,
} from "./nativeDatabaseQueries";

describe("native database read pagination", () => {
  beforeEach(() => {
    jest.spyOn(environment, "isCapacitorNative").mockReturnValue(true);
  });

  afterEach(() => jest.restoreAllMocks());

  it("splits large exact-key reads into bounded bridge requests and keeps key order", async () => {
    const keys = Array.from({ length: 35 }, (_, index) => `doc-${index}`);
    const allDocs = jest.fn(async (options: { keys: string[] }) => ({
      rows: options.keys.map((key) => ({ id: key, key, doc: { _id: key } })),
    }));
    const result = await allDocsByKeysBatched(
      { allDocs } as never,
      keys,
      { include_docs: true },
    );

    expect(allDocs.mock.calls.map(([options]) => options.keys.length)).toEqual([16, 16, 3]);
    expect(allDocs.mock.calls.every(([options]) => options.keys.length <= NATIVE_SQLITE_READ_PAGE_SIZE)).toBe(true);
    expect(result.rows.map((row) => row.id)).toEqual(keys);
  });

  it("pages key ranges without gaps or duplicate boundary rows while keeping bridge pages bounded", async () => {
    const documents = Array.from({ length: 35 }, (_, index) => ({
      id: `doc-${String(index).padStart(3, "0")}`,
      doc: { _id: `doc-${String(index).padStart(3, "0")}` },
    }));
    const allDocs = jest.fn(async (options: {
      startkey?: string;
      skip?: number;
      limit: number;
      update_seq?: boolean;
    }) => {
      const startIndex = options.startkey
        ? documents.findIndex(({ id }) => id >= options.startkey!)
        : 0;
      const rows = documents.slice(
        Math.max(0, startIndex) + (options.skip ?? 0),
        Math.max(0, startIndex) + (options.skip ?? 0) + options.limit,
      );
      return { rows, update_seq: 7 };
    });
    const result = await allDocsByRangeBatched(
      { allDocs } as never,
      { include_docs: true },
    );

    expect(allDocs.mock.calls.map(([options]) => options.limit)).toEqual([16, 16, 16]);
    expect(allDocs.mock.calls.map(([options]) => options.startkey)).toEqual([
      undefined,
      "doc-015",
      "doc-030",
    ]);
    expect(allDocs.mock.calls.map(([options]) => options.skip)).toEqual([0, 0, 0]);
    expect(allDocs.mock.calls.every(([options]) => options.limit <= NATIVE_SQLITE_READ_PAGE_SIZE)).toBe(true);
    expect(allDocs.mock.calls.every(([options]) => options.update_seq === true)).toBe(true);
    expect(result.rows.map(({ id }) => id)).toEqual(documents.map(({ id }) => id));
    expect(result.scan_consistent).toBe(true);
  });

  it("aborts a paged snapshot if the database changes between pages", async () => {
    const allDocs = jest.fn()
      .mockResolvedValueOnce({ rows: Array(16).fill({ id: "a" }), update_seq: 7 })
      .mockResolvedValueOnce({ rows: [{ id: "z" }], update_seq: 8 });

    await expect(allDocsByRangeBatched({ allDocs } as never, { update_seq: true }))
      .rejects.toThrow("changed during a paged native read");
  });

  it("does not skip the next key when a deleted page boundary is no longer returned", async () => {
    let documents = Array.from({ length: 34 }, (_, index) =>
      `doc-${String(index).padStart(3, "0")}`,
    );
    const firstPageSnapshot = [...documents];
    let calls = 0;
    const allDocs = jest.fn(async (options: {
      startkey?: string;
      skip?: number;
      limit: number;
      update_seq?: boolean;
    }) => {
      calls += 1;
      if (calls === 2) documents = documents.filter((id) => id !== "doc-015");
      const adjustedStart = options.startkey
        ? documents.findIndex((id) => id >= options.startkey!)
        : 0;
      const rows = documents.slice(
        Math.max(0, adjustedStart),
        Math.max(0, adjustedStart) + options.limit,
      ).map((id) => ({ id }));
      return { rows, update_seq: 7 };
    });

    const result = await allDocsByRangeBatched({ allDocs } as never, {});

    expect(result.rows.map(({ id }) => id)).toEqual(firstPageSnapshot);
    expect(documents).not.toContain("doc-015");
    expect(result.rows.map(({ id }) => id)).toContain("doc-016");
  });

  it.each(["insert", "modify", "delete"] as const)(
    "rejects a native inventory changed by a concurrent %s between pages",
    async (change) => {
      let updateSeq = 7;
      let documents = Array.from({ length: 34 }, (_, index) => `doc-${index}`);
      const allDocs = jest.fn(async (options: { startkey?: string; limit: number }) => {
        if (allDocs.mock.calls.length === 1) {
          const rows = documents.slice(0, options.limit).map((id) => ({ id }));
          return { rows, update_seq: updateSeq };
        }
        if (change === "insert") documents = [...documents, "doc-new"];
        if (change === "modify") documents = [...documents.slice(0, 1), ...documents.slice(2)];
        if (change === "delete") documents = documents.filter((id) => id !== "doc-15");
        updateSeq += 1;
        const start = options.startkey
          ? documents.findIndex((id) => id >= options.startkey!)
          : 0;
        return {
          rows: documents.slice(start, start + options.limit).map((id) => ({ id })),
          update_seq: updateSeq,
        };
      });

      await expect(allDocsByRangeBatched({ allDocs } as never, {}))
        .rejects.toThrow("changed during a paged native read");
    },
  );
});
