import { BoardCleanupError, deleteBoardAlias, getBoardPosts, softResetBoardAlias } from "./api";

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

  it("keeps HTTP 207 as a pending outcome and sends the selected session", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(207, {
      success: false,
      outcome: "pending",
      retryable: true,
      deletedCount: 2,
      failedCount: 1,
      failedDocumentIds: ["post:board-a:3"],
    }));

    await expect(softResetBoardAlias("sunday", "board-a")).rejects.toMatchObject({
      name: "BoardCleanupError",
      outcome: "pending",
      status: 207,
      details: expect.objectContaining({ outcome: "pending", retryable: true }),
    });
    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      "api/boards/admin/aliases/sunday/soft-reset",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedCurrentBoardId: "board-a" }),
      }),
    );
  });

  it("reports complete only after the server confirms its persisted outcome", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(200, {
      success: true,
      outcome: "complete",
      deletedCount: 3,
    }));
    await expect(softResetBoardAlias("sunday", "board-a")).resolves.toEqual({
      outcome: "complete",
      status: 200,
      data: { success: true, outcome: "complete", deletedCount: 3 },
    });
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

  it("sends attendee owner credentials in a request body instead of the posts URL", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(200, {
      aliasId: "sunday",
      boardId: "board-a",
      posts: [],
    }));
    const credential = `bpo_${"a".repeat(43)}`;

    await expect(getBoardPosts("sunday", {
      boardId: "board-a",
      ownerCredentials: { "post:board-a:one": credential },
    })).resolves.toMatchObject({ aliasId: "sunday", boardId: "board-a" });

    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      "api/boards/sunday/posts/query",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          boardId: "board-a",
          ownerCredentials: { "post:board-a:one": credential },
        }),
      }),
    );
    expect(mockAuthenticatedFetch.mock.calls[0][0]).not.toContain(credential);
  });

  it("keeps public board reads on the session-scoped GET", async () => {
    mockAuthenticatedFetch.mockResolvedValue(response(200, {
      aliasId: "sunday",
      boardId: "board-a",
      posts: [],
    }));

    await getBoardPosts("sunday", { boardId: "board-a", ownerCredentials: {} });

    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      "api/boards/sunday/posts?boardId=board-a",
      expect.any(Object),
    );
  });
});
