import { BoardCleanupError, deleteBoardAlias, softResetBoardAlias } from "./api";

const mockAuthenticatedFetch = jest.fn();

jest.mock("../api/auth", () => ({
  authenticatedApiFetchWithRecovery: (...args: unknown[]) => mockAuthenticatedFetch(...args),
}));

const response = (status: number, data: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
}) as Response;

describe("board cleanup API outcomes", () => {
  beforeEach(() => mockAuthenticatedFetch.mockReset());

  it("returns an explicit partial result for HTTP 207 and sends the selected session", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(207, {
      success: false,
      deletedCount: 2,
      failedCount: 1,
      failedDocumentIds: ["post:board-a:3"],
    }));

    await expect(softResetBoardAlias("sunday", "board-a")).resolves.toEqual({
      outcome: "partial",
      status: 207,
      data: {
        success: false,
        deletedCount: 2,
        failedCount: 1,
        failedDocumentIds: ["post:board-a:3"],
      },
    });
    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      "api/boards/admin/aliases/sunday/soft-reset",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedCurrentBoardId: "board-a" }),
      }),
    );
  });

  it("keeps an HTTP failure distinct from a lost acknowledgement", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(409, { error: "The session changed." }));
    await expect(deleteBoardAlias("sunday", "board-a")).rejects.toMatchObject({
      name: "BoardCleanupError",
      status: 409,
      outcome: "definitive-failure",
    });

    mockAuthenticatedFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(deleteBoardAlias("sunday", "board-a")).rejects.toBeInstanceOf(BoardCleanupError);
    await expect(deleteBoardAlias("sunday", "board-a")).rejects.toMatchObject({
      outcome: "uncertain",
    });
  });
});
