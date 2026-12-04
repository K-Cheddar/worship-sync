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

  it("pages key ranges without gaps or duplicate boundary rows", async () => {
    const documents = Array.from({ length: 35 }, (_, index) => ({
      id: `doc-${String(index).padStart(3, "0")}`,
      doc: { _id: `doc-${String(index).padStart(3, "0")}` },
    }));
    const allDocs = jest.fn(async (options: {
      startkey?: string;
      skip?: number;
      limit: number;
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
      "doc-031",
    ]);
    expect(allDocs.mock.calls.map(([options]) => options.skip)).toEqual([0, 1, 1]);
    expect(result.rows.map(({ id }) => id)).toEqual(documents.map(({ id }) => id));
  });

  it("aborts a paged snapshot if the database changes between pages", async () => {
    const allDocs = jest.fn()
      .mockResolvedValueOnce({ rows: Array(16).fill({ id: "a" }), update_seq: 7 })
      .mockResolvedValueOnce({ rows: [{ id: "z" }], update_seq: 8 });

    await expect(allDocsByRangeBatched({ allDocs } as never, { update_seq: true }))
      .rejects.toThrow("changed during a paged native read");
  });
});
