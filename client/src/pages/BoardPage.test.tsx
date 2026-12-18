import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import BoardPage from "./BoardPage";
import {
  createBoardPost,
  deleteOwnBoardPost,
  getBoardAlias,
  getBoardPosts,
  updateOwnBoardPost,
} from "../boards/api";
import { storeBoardPostOwnerCredential } from "../boards/boardPostOwnerCredentials";
import { useBoardEventStream } from "../boards/useBoardEventStream";

jest.mock("../boards/api", () => ({
  createBoardPost: jest.fn(),
  deleteOwnBoardPost: jest.fn(),
  getBoardAlias: jest.fn(),
  getBoardPosts: jest.fn(),
  updateOwnBoardPost: jest.fn(),
}));

jest.mock("../boards/useBoardEventStream", () => ({
  useBoardEventStream: jest.fn(),
}));

const mockGetBoardAlias = jest.mocked(getBoardAlias);
const mockGetBoardPosts = jest.mocked(getBoardPosts);
const mockCreateBoardPost = jest.mocked(createBoardPost);
const mockUpdateOwnBoardPost = jest.mocked(updateOwnBoardPost);
const mockDeleteOwnBoardPost = jest.mocked(deleteOwnBoardPost);
const mockUseBoardEventStream = jest.mocked(useBoardEventStream);

const saveOwnerCredential = (postDocId: string, boardId = "board-a") =>
  storeBoardPostOwnerCredential({
    aliasId: "sunday",
    postDocId,
    boardId,
    credential: `bpo_${"a".repeat(43)}`,
    expiresAt: Date.now() + 60_000,
  });

describe("BoardPage", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    jest.clearAllMocks();
    mockGetBoardAlias.mockResolvedValue({
      alias: {
        _id: "alias:sunday",
        type: "alias",
        docType: "board-alias",
        aliasId: "sunday",
        title: "Sunday Board",
        database: "demo",
        currentBoardId: "board-a",
        history: [],
        createdAt: 1,
        updatedAt: 1,
      },
      board: {
        _id: "board:board-a",
        type: "board",
        docType: "board",
        id: "board-a",
        aliasId: "sunday",
        database: "demo",
        createdAt: 1,
        archived: false,
      },
    });
  });

  const renderPage = () =>
    render(
      <MemoryRouter initialEntries={["/boards/sunday"]}>
        <Routes>
          <Route path="/boards/:aliasId" element={<BoardPage />} />
        </Routes>
      </MemoryRouter>,
    );

  it("uses the saved display name and submits a post after the name step", async () => {
    localStorage.setItem("worshipsyncBoardName", "Taylor");
    localStorage.setItem("worshipsyncBoardParticipantId", "participant-123");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [],
    });
    mockCreateBoardPost.mockResolvedValue({
      post: {} as any,
      ownerCredential: `bpo_${"a".repeat(43)}`,
      ownerCredentialExpiresAt: Date.now() + 60_000,
    });

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/Posting as/i)).toBeInTheDocument();
    expect(screen.getByText("Taylor")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Display name/i)).not.toBeInTheDocument();

    await user.type(
      await screen.findByLabelText(/Question/i),
      "Please pray for our team.",
    );
    await user.click(screen.getByRole("button", { name: /^Send$/i }));

    expect(mockGetBoardPosts).toHaveBeenCalledWith("sunday", {
      includeHidden: false,
      viewerAuthorId: "participant-123",
    });
    expect(mockCreateBoardPost).toHaveBeenCalledWith(
      "sunday",
      expect.objectContaining({
        author: "Taylor",
        authorId: expect.any(String),
        text: "Please pray for our team.",
      }),
    );
    expect(mockGetBoardAlias).toHaveBeenCalledTimes(1);
    expect(mockGetBoardPosts).toHaveBeenCalledTimes(1);
  });

  it("blocks continue when the display name is taken by another participant", async () => {
    localStorage.setItem("worshipsyncBoardParticipantId", "my-device");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [
        {
          _id: "post:board-a:1",
          type: "post",
          docType: "board-post",
          id: "1",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Alex",
          authorId: "other-device",
          text: "Hi",
          timestamp: 1,
          hidden: false,
          highlighted: false,
        },
      ],
    });

    const user = userEvent.setup();
    renderPage();

    const nameInput = await screen.findByLabelText(/Display name/i);
    await user.type(nameInput, "Alex");
    await user.click(screen.getByRole("button", { name: /^Continue$/i }));

    expect(
      await screen.findByText(/That display name is already in use/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Posting as/i)).not.toBeInTheDocument();
  });

  it("saves the display name after continue, supports edit, and hides other users' hidden posts", async () => {
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [
        {
          _id: "post:board-a:1",
          type: "post",
          docType: "board-post",
          id: "1",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Alex",
          authorId: "p1",
          text: "Visible post",
          timestamp: 1,
          hidden: false,
          highlighted: false,
        },
        {
          _id: "post:board-a:2",
          type: "post",
          docType: "board-post",
          id: "2",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Jamie",
          authorId: "p2",
          text: "Hidden post",
          timestamp: 2,
          hidden: true,
          highlighted: false,
        },
      ],
    });

    const user = userEvent.setup();
    renderPage();

    const nameInput = await screen.findByLabelText(/Display name/i);
    await user.type(nameInput, "Jordan");
    await user.click(screen.getByRole("button", { name: /^Continue$/i }));

    await waitFor(() => {
      expect(localStorage.getItem("worshipsyncBoardName")).toBe("Jordan");
    });

    expect(screen.getByText(/Posting as/i)).toBeInTheDocument();
    expect(screen.getByText("Jordan")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Edit display name/i }),
    );
    const dialog = await screen.findByRole("dialog", { name: /Change display name/i });
    const editInput = within(dialog).getByLabelText(/Display name/i);
    await user.clear(editInput);
    await user.type(editInput, "Riley");
    await user.click(within(dialog).getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(localStorage.getItem("worshipsyncBoardName")).toBe("Riley");
    });
    expect(screen.getByText("Riley")).toBeInTheDocument();

    expect(screen.getByText(/^Visible post$/i)).toBeInTheDocument();
    expect(screen.queryByText(/Hidden post/i)).not.toBeInTheDocument();
  });

  it("does not show hidden posts to public participants, including the author", async () => {
    localStorage.setItem("worshipsyncBoardParticipantId", "p2");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [
        {
          _id: "post:board-a:1",
          type: "post",
          docType: "board-post",
          id: "1",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Alex",
          authorId: "p1",
          text: "Visible post",
          timestamp: 1,
          hidden: false,
          highlighted: false,
        },
        {
          _id: "post:board-a:2",
          type: "post",
          docType: "board-post",
          id: "2",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Jamie",
          authorId: "p2",
          text: "My hidden post",
          timestamp: 2,
          hidden: true,
          highlighted: false,
        },
      ],
    });

    const user = userEvent.setup();
    renderPage();

    const nameInput = await screen.findByLabelText(/Display name/i);
    await user.type(nameInput, "Jamie");
    await user.click(screen.getByRole("button", { name: /^Continue$/i }));

    expect(screen.getByText(/^Visible post$/i)).toBeInTheDocument();
    expect(screen.queryByText(/^My hidden post$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Hidden from others/i)).not.toBeInTheDocument();
  });

  it("shows a character count after 400 characters and enforces the 800 character limit", async () => {
    localStorage.setItem("worshipsyncBoardName", "Taylor");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [],
    });

    renderPage();

    const questionInput = await screen.findByLabelText(/Question/i);

    expect(screen.queryByText("0/800")).not.toBeInTheDocument();

    fireEvent.change(questionInput, { target: { value: "a".repeat(401) } });
    expect(screen.getByText("401/800")).toBeInTheDocument();

    fireEvent.change(questionInput, { target: { value: "b".repeat(800) } });
    expect((questionInput as HTMLTextAreaElement).value).toHaveLength(800);
    expect(screen.getByText("800/800")).toBeInTheDocument();
  });

  it("refreshes only posts on post events from the board stream", async () => {
    let refreshCallback:
      | ((event: { type: string; presentationFontScale?: number }) => void)
      | undefined;
    mockUseBoardEventStream.mockImplementation((_aliasId, onMessage) => {
      refreshCallback = onMessage;
    });

    mockGetBoardPosts
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [],
      })
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [
          {
            _id: "post:board-a:1",
            type: "post",
            docType: "board-post",
            id: "1",
            aliasId: "sunday",
            boardId: "board-a",
            database: "demo",
            author: "Alex",
            text: "New post from stream",
            timestamp: 1,
            hidden: false,
            highlighted: false,
          },
        ],
      });

    renderPage();

    expect(await screen.findByText(/No posts yet/i)).toBeInTheDocument();
    const initialAliasCalls = mockGetBoardAlias.mock.calls.length;

    await act(async () => {
      refreshCallback?.({ type: "post-created" });
    });

    expect(await screen.findByText(/New post from stream/i)).toBeInTheDocument();
    expect(mockGetBoardAlias).toHaveBeenCalledTimes(initialAliasCalls);
    expect(mockGetBoardPosts).toHaveBeenCalledTimes(2);
  });

  it("lets an attendee edit and delete only posts with a private owner credential", async () => {
    localStorage.setItem("worshipsyncBoardName", "Alex");
    localStorage.setItem("worshipsyncBoardParticipantId", "p1");
    saveOwnerCredential("post:board-a:mine");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [
        {
          _id: "post:board-a:mine",
          type: "post",
          docType: "board-post",
          id: "mine",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Alex",
          authorId: "p1",
          text: "My question",
          timestamp: 1,
          hidden: false,
          highlighted: false,
        },
        {
          _id: "post:board-a:theirs",
          type: "post",
          docType: "board-post",
          id: "theirs",
          aliasId: "sunday",
          boardId: "board-a",
          database: "demo",
          author: "Other",
          authorId: "p2",
          text: "Their post",
          timestamp: 2,
          hidden: false,
          highlighted: false,
        },
      ],
    });
    mockUpdateOwnBoardPost.mockResolvedValue({
      post: {} as any,
    });
    mockDeleteOwnBoardPost.mockResolvedValue({ ok: true });

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/^My question$/i)).toBeInTheDocument();
    expect(screen.getByText(/^Their post$/i)).toBeInTheDocument();

    expect(
      screen.getAllByRole("button", { name: /Edit this post/i }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: /Delete this post/i }),
    ).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: /Edit this post/i }));
    const editDialog = await screen.findByRole("dialog", { name: /Edit your post/i });
    const messageField = within(editDialog).getByLabelText(/Message/i);
    await user.clear(messageField);
    await user.type(messageField, "Updated question");
    await user.click(within(editDialog).getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(mockUpdateOwnBoardPost).toHaveBeenCalledWith(
        "sunday",
        "post:board-a:mine",
        expect.objectContaining({
          ownerCredential: `bpo_${"a".repeat(43)}`,
          text: "Updated question",
        }),
      );
    });

    await user.click(screen.getByRole("button", { name: /Delete this post/i }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: /Delete this post/i,
    });
    expect(within(deleteDialog).getByRole("button", { name: /^Delete$/i })).toHaveAttribute("data-variant", "presentDestructive");
    await user.click(within(deleteDialog).getByRole("button", { name: /^Delete$/i }));

    await waitFor(() => {
      expect(mockDeleteOwnBoardPost).toHaveBeenCalledWith(
        "sunday",
        "post:board-a:mine",
        { ownerCredential: `bpo_${"a".repeat(43)}` },
      );
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Delete this post/i })).not.toBeInTheDocument());
  });

  it("keeps post deletion locked while pending and shows a retryable error", async () => {
    localStorage.setItem("worshipsyncBoardName", "Alex");
    localStorage.setItem("worshipsyncBoardParticipantId", "p1");
    saveOwnerCredential("post:board-a:mine");
    mockGetBoardPosts.mockResolvedValue({
      aliasId: "sunday",
      boardId: "board-a",
      posts: [{
        _id: "post:board-a:mine", type: "post", docType: "board-post", id: "mine",
        aliasId: "sunday", boardId: "board-a", database: "demo", author: "Alex",
        authorId: "p1", text: "My question", timestamp: 1, hidden: false, highlighted: false,
      }],
    });
    let rejectDelete!: (error: Error) => void;
    mockDeleteOwnBoardPost.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectDelete = reject;
    }));

    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /Delete this post/i }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this post?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("button", { name: "Deleting..." })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.pointerDown(document.body);
    await user.click(within(dialog).getByRole("button", { name: "Deleting..." }));
    expect(screen.getByRole("dialog", { name: "Delete this post?" })).toBeInTheDocument();
    expect(mockDeleteOwnBoardPost).toHaveBeenCalledTimes(1);

    rejectDelete(new Error("The post could not be deleted."));
    expect(await screen.findByText("The post could not be deleted.")).toBeInTheDocument();
    const retryDialog = screen.getByRole("dialog", { name: "Delete this post?" });
    expect(retryDialog).not.toHaveAttribute("aria-busy", "true");
    expect(within(retryDialog).getByRole("button", { name: "Delete" })).toBeEnabled();
  });

  it("refreshes posts when the stream reports an update after a soft delete", async () => {
    let refreshCallback:
      | ((event: { type: string; presentationFontScale?: number }) => void)
      | undefined;
    mockUseBoardEventStream.mockImplementation((_aliasId, onMessage) => {
      refreshCallback = onMessage;
    });

    localStorage.setItem("worshipsyncBoardName", "Alex");
    localStorage.setItem("worshipsyncBoardParticipantId", "p1");
    saveOwnerCredential("post:board-a:1");
    mockGetBoardPosts
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [
          {
            _id: "post:board-a:1",
            type: "post",
            docType: "board-post",
            id: "1",
            aliasId: "sunday",
            boardId: "board-a",
            database: "demo",
            author: "Alex",
            authorId: "p1",
            text: "Soon gone",
            timestamp: 1,
            hidden: false,
            highlighted: false,
          },
        ],
      })
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [],
      });

    renderPage();

    expect(await screen.findByText(/^Soon gone$/i)).toBeInTheDocument();

    await act(async () => {
      refreshCallback?.({ type: "post-updated" });
    });

    await waitFor(() => {
      expect(screen.queryByText(/^Soon gone$/i)).not.toBeInTheDocument();
    });
    expect(mockGetBoardPosts).toHaveBeenCalledTimes(2);
  });

  it("closes the edit modal when a stream refresh removes the post", async () => {
    let refreshCallback:
      | ((event: { type: string; presentationFontScale?: number }) => void)
      | undefined;
    mockUseBoardEventStream.mockImplementation((_aliasId, onMessage) => {
      refreshCallback = onMessage;
    });

    localStorage.setItem("worshipsyncBoardName", "Alex");
    localStorage.setItem("worshipsyncBoardParticipantId", "p1");
    saveOwnerCredential("post:board-a:1");
    mockGetBoardPosts
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [
          {
            _id: "post:board-a:1",
            type: "post",
            docType: "board-post",
            id: "1",
            aliasId: "sunday",
            boardId: "board-a",
            database: "demo",
            author: "Alex",
            authorId: "p1",
            text: "Still here",
            timestamp: 1,
            hidden: false,
            highlighted: false,
          },
        ],
      })
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [],
      });

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/^Still here$/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Edit this post/i }));
    expect(
      await screen.findByRole("dialog", { name: /Edit your post/i }),
    ).toBeInTheDocument();

    await act(async () => {
      refreshCallback?.({ type: "post-updated" });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Edit your post/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("closes the delete confirmation when a stream refresh removes the post", async () => {
    let refreshCallback:
      | ((event: { type: string; presentationFontScale?: number }) => void)
      | undefined;
    mockUseBoardEventStream.mockImplementation((_aliasId, onMessage) => {
      refreshCallback = onMessage;
    });

    localStorage.setItem("worshipsyncBoardName", "Alex");
    localStorage.setItem("worshipsyncBoardParticipantId", "p1");
    saveOwnerCredential("post:board-a:1");
    mockGetBoardPosts
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [
          {
            _id: "post:board-a:1",
            type: "post",
            docType: "board-post",
            id: "1",
            aliasId: "sunday",
            boardId: "board-a",
            database: "demo",
            author: "Alex",
            authorId: "p1",
            text: "To delete",
            timestamp: 1,
            hidden: false,
            highlighted: false,
          },
        ],
      })
      .mockResolvedValueOnce({
        aliasId: "sunday",
        boardId: "board-a",
        posts: [],
      });

    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/^To delete$/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Delete this post/i }));
    expect(
      await screen.findByRole("dialog", { name: /Delete this post/i }),
    ).toBeInTheDocument();

    await act(async () => {
      refreshCallback?.({ type: "post-updated" });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Delete this post/i }),
      ).not.toBeInTheDocument();
    });
  });
});
