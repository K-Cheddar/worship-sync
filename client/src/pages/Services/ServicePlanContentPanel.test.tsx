import Modal from "../../components/Modal/Modal";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GlobalInfoContext } from "../../context/globalInfo";
import { getChurchResource, getChurchResourceUrl, listChurchResources } from "../../api/auth";
import ServicePlanContentPanel from "./ServicePlanContentPanel";
import { EMPTY_RICH_TEXT, plainTextToRichText } from "../../types/richText";
import type { ServicePlanElement } from "../../types/servicePlan";

let mockSongDocs: Array<Record<string, unknown>> = [];
let mockAllFreeFormDocs: Array<{ _id: string; name: string; type: string; slides: unknown[] }> = [];
let mockPickerProps: Record<string, any> | null = null;
const mockGetChurchResource = jest.mocked(getChurchResource);
const mockGetChurchResourceUrl = jest.mocked(getChurchResourceUrl);
const mockListChurchResources = jest.mocked(listChurchResources);
jest.mock("../../hooks", () => ({
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({ allDocs: { allSongDocs: mockSongDocs, allFreeFormDocs: mockAllFreeFormDocs } }),
}));

jest.mock("../../api/auth", () => ({
  getChurchResource: jest.fn(),
  getChurchResourceUrl: jest.fn(),
  getSongAudioUrl: jest.fn(),
  listChurchResources: jest.fn(),
}));

jest.mock("./ServicePlanLibraryPicker", () => ({
  __esModule: true,
  default: (props: Record<string, any>) => {
    mockPickerProps = props;
    return null;
  },
}));

jest.mock("./ServicePlanCustomDocumentPicker", () => ({
  __esModule: true,
  default: ({ onSelectDocument }: { onSelectDocument: (document: never) => void }) => (
    <div role="dialog" aria-label="Add custom document">
      {mockAllFreeFormDocs.map((document) => (
        <button key={document._id} type="button" onClick={() => onSelectDocument(document as never)}>
          Pick {document.name}
        </button>
      ))}
    </div>
  ),
}));

jest.mock("./ServicePlanScripturePopover", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../../components/YouTubePlaylistPlayer/YouTubePlaylistPlayer", () => ({
  __esModule: true,
  default: () => <div aria-label="YouTube player" />,
}));

jest.mock("../../components/ContentPreview/ContentPreviewDialog", () => ({
  __esModule: true,
  default: ({ resource, onClose }: { resource: { title?: string; url?: string } | null; onClose: () => void }) => resource ? (
    <Modal isOpen onClose={onClose} title="Content preview" description="Preview resource" zIndexLevel={2}><div data-preview-url={resource.url}>{resource.title || resource.url}</div></Modal>
  ) : null,
}));

jest.mock("../../containers/ItemSlides/StaticSlideThumbnail", () => ({
  __esModule: true,
  default: ({ slide }: { slide: { name: string } }) => <div>{slide.name}</div>,
}));

const element = (overrides: Partial<ServicePlanElement> = {}): ServicePlanElement => ({
  id: "element-1",
  type: "free",
  title: plainTextToRichText("Special Music"),
  ...overrides,
});

describe("ServicePlanContentPanel resources", () => {
  beforeEach(() => {
    mockPickerProps = null;
    mockSongDocs = [];
    mockAllFreeFormDocs = [];
    mockGetChurchResource.mockReset();
    mockGetChurchResourceUrl.mockReset();
    mockListChurchResources.mockReset();
  });

  it("keeps a pending song picker open and rejects attachment to a changed plan element", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(
      <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />,
    );
    await user.click(screen.getByRole("button", { name: "Add song" }));
    expect(mockPickerProps?.isOpen).toBe(true);

    act(() => mockPickerProps?.onBusyChange(true));
    rerender(
      <ServicePlanContentPanel element={element({ id: "element-2" })} allowEdit onUpdate={onUpdate} />,
    );

    expect(mockPickerProps?.isOpen).toBe(true);
    await expect(mockPickerProps?.onSelectSong({
      kind: "library",
      songId: "song-new",
      songName: "New song",
    })).rejects.toThrow("The selected plan item or account changed while the song was being created.");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("attaches a newly saved song to the latest element song list through the latest update callback", async () => {
    const user = userEvent.setup();
    const staleUpdate = jest.fn();
    const latestUpdate = jest.fn();
    const existingSong = { id: "ref-existing", kind: "library" as const, songId: "song-existing", songName: "Existing song" };
    const concurrentlyAddedSong = { id: "ref-concurrent", kind: "library" as const, songId: "song-concurrent", songName: "Concurrent song" };
    const createdSong = { kind: "library" as const, songId: "song-created", songName: "Created song" };
    const { rerender } = render(
      <ServicePlanContentPanel
        element={element({ songRefs: [existingSong] })}
        allowEdit
        onUpdate={staleUpdate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Add song" }));
    const callbackCapturedBeforeConcurrentChange = mockPickerProps?.onSelectSong;
    expect(callbackCapturedBeforeConcurrentChange).toEqual(expect.any(Function));

    rerender(
      <ServicePlanContentPanel
        element={element({ songRefs: [existingSong, concurrentlyAddedSong] })}
        allowEdit
        onUpdate={latestUpdate}
      />,
    );

    await act(async () => callbackCapturedBeforeConcurrentChange?.(createdSong));

    expect(staleUpdate).not.toHaveBeenCalled();
    expect(latestUpdate).toHaveBeenCalledWith(expect.objectContaining({
      songRefs: [
        existingSong,
        concurrentlyAddedSong,
        expect.objectContaining({ songId: "song-created", songName: "Created song" }),
      ],
    }));
  });

  it.each([
    { label: "church", ownerChanges: { churchId: "church-b" } },
    { label: "account", ownerChanges: { userId: "user-b", database: "database-b" } },
  ])("rejects a deferred song attachment after the $label changes", async ({ ownerChanges }) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const owner = {
      churchId: "church-a",
      database: "database-a",
      userId: "user-a",
      hostId: "host-a",
      sessionKind: "human",
      loginState: "success",
    };
    const renderPanel = (currentOwner: typeof owner) => (
      <GlobalInfoContext.Provider value={currentOwner as never}>
        <ServicePlanContentPanel
          element={element()}
          attachmentScopeKey="service-plan-a"
          allowEdit
          onUpdate={onUpdate}
        />
      </GlobalInfoContext.Provider>
    );
    const view = render(renderPanel(owner));

    await user.click(screen.getByRole("button", { name: "Add song" }));
    const callbackCapturedBeforeOwnerChange = mockPickerProps?.onSelectSong;
    expect(callbackCapturedBeforeOwnerChange).toEqual(expect.any(Function));
    view.rerender(renderPanel({ ...owner, ...ownerChanges }));

    await expect(callbackCapturedBeforeOwnerChange!({
      kind: "library",
      songId: "song-created",
      songName: "Created song",
    })).rejects.toThrow("The selected plan item or account changed while the song was being created.");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("saves and clears an event-label override without requiring opt-in", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(
      <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />,
    );

    expect(screen.queryByRole("checkbox", { name: /Include assigned people/i })).not.toBeInTheDocument();
    const eventLabel = screen.getByRole("textbox", { name: /Event label \(optional\)/ });
    await user.type(eventLabel, "Panelist");
    await user.tab();

    expect(onUpdate).toHaveBeenLastCalledWith({
      participantOverlay: { eventLabel: "Panelist" },
    });

    rerender(
      <ServicePlanContentPanel
        element={element({ participantOverlay: { eventLabel: "Panelist" } })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );
    await user.clear(screen.getByRole("textbox", { name: /Event label \(optional\)/ }));
    await user.tab();
    expect(onUpdate).toHaveBeenLastCalledWith({ participantOverlay: undefined });
  });

  it.each([
    ["Title only", ""],
    ["", "Notes only"],
    ["Title and notes", "With notes"],
  ])("saves text with title %j and notes %j", async (title, notes) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Text / Notes" }));
    if (title) await user.type(screen.getByRole("textbox", { name: /Title \(optional\)/ }), title);
    if (notes) await user.type(screen.getByRole("textbox", { name: "Notes (optional)" }), notes);
    await user.click(screen.getByRole("button", { name: "Add resource" }));

    const resources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(resources).toEqual([expect.objectContaining({
      id: expect.any(String), type: "text", title: title || "Notes",
      data: { text: notes ? plainTextToRichText(notes) : EMPTY_RICH_TEXT },
    })]);
    rerender(<ServicePlanContentPanel element={element({ resources })} allowEdit onUpdate={onUpdate} />);
    expect(screen.getByTitle(title || "Notes")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Attached resources" })).toHaveTextContent(notes || title);
    await user.click(screen.getByRole("button", { name: `Edit resource ${title || "Notes"}` }));
    await user.click(screen.getByRole("button", { name: "Save resource" }));
    expect(onUpdate).toHaveBeenLastCalledWith({ resources });
  });

  it.each(["", "   "])("rejects text with an empty title and notes (%j)", async (blank) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Text / Notes" }));
    if (blank) {
      await user.type(screen.getByRole("textbox", { name: /Title \(optional\)/ }), blank);
      await user.type(screen.getByRole("textbox", { name: "Notes (optional)" }), blank);
      await user.click(screen.getByRole("button", { name: "Bold" }));
    }
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Add a title or notes before saving.");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["Title only", "", ""],
    ["", "Notes only", ""],
    ["", "", "https://example.com"],
    ["Title and notes", "With notes", ""],
  ])("validates generic title %j, notes %j, URL %j", async (title, notes, url) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element({ resources: [
      { id: "generic-1", type: "generic", title: "Original title" },
    ] })} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Edit resource Original title" }));
    const titleInput = screen.getByRole("textbox", { name: /Title \(optional\)/ });
    await user.clear(titleInput);
    if (title) await user.type(titleInput, title);
    if (notes) await user.type(screen.getByRole("textbox", { name: "Notes (optional)" }), notes);
    if (url) await user.type(screen.getByRole("textbox", { name: /URL \(optional\)/ }), url);
    await user.click(screen.getByRole("button", { name: "Save resource" }));
    expect(onUpdate).toHaveBeenCalledWith({ resources: [{
      id: "generic-1", type: "generic", title: title || "Untitled resource",
      ...(notes ? { data: { notes: plainTextToRichText(notes) } } : {}),
      ...(url ? { url } : {}),
    }] });
  });

  it.each(["", "   "])("rejects a completely empty generic resource (%j)", async (blank) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element({ resources: [
      { id: "generic-1", type: "generic", title: "Original title" },
    ] })} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Edit resource Original title" }));
    await user.clear(screen.getByRole("textbox", { name: /Title \(optional\)/ }));
    if (blank) {
      await user.type(screen.getByRole("textbox", { name: /Title \(optional\)/ }), blank);
      await user.type(screen.getByRole("textbox", { name: "Notes (optional)" }), blank);
      await user.type(screen.getByRole("textbox", { name: /URL \(optional\)/ }), blank);
    }
    await user.click(screen.getByRole("button", { name: "Save resource" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Add a title, notes, or URL before saving.");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it.each(["text", "generic"])("preserves an existing %s resource's title, rich notes, and identity", async (type) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const richNotes = { blocks: [{ type: "paragraph" as const, spans: [{ text: "Keep formatting", bold: true, italic: true }] }] };
    const resource = { id: "existing-1", type, title: "Existing title", data: { [type === "text" ? "text" : "notes"]: richNotes } };
    render(<ServicePlanContentPanel element={element({ resources: [resource] })} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Edit resource Existing title" }));
    expect(screen.getByRole("textbox", { name: /Title \(optional\)/ })).toHaveValue("Existing title");
    expect(screen.getByRole("textbox", { name: "Notes (optional)" })).toHaveTextContent("Keep formatting");
    await user.click(screen.getByRole("button", { name: "Save resource" }));
    expect(onUpdate).toHaveBeenCalledWith({ resources: [resource] });
  });

  it.each(["http://example.com", "https://example.com"])("saves a web link without a title: %j", async (url) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Link" }));
    expect(screen.queryByRole("textbox", { name: /Notes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: "Note formatting" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /^URL:/ }), url);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    expect(onUpdate).toHaveBeenCalledWith({ resources: [expect.objectContaining({ type: "url", title: url, url })] });
  });

  it.each(["", "invalid", "ftp://example.com"])("rejects a web link without an HTTP/HTTPS URL: %j", async (url) => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Link" }));
    if (url) await user.type(screen.getByRole("textbox", { name: /^URL:/ }), url);
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid http or https URL.");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("uses the shared rich-text toolbar while editing a text resource", async () => {
    const user = userEvent.setup();
    render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={jest.fn()} />);

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Text / Notes" }));

    expect(screen.getByRole("toolbar", { name: "Note formatting" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bold" })).toBeInTheDocument();
  });

  it("preserves inline formatting when a text resource is saved", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(
      <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />,
    );

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Text / Notes" }));
    const editor = screen.getByRole("textbox", { name: "Notes (optional)" });
    await user.type(editor, "Important note");
    await user.keyboard("{Control>}a{/Control}");
    await user.click(screen.getByRole("button", { name: "Bold" }));
    await user.click(screen.getByRole("button", { name: "More formatting" }));
    await user.click(screen.getByRole("button", { name: "Italic" }));
    await user.click(screen.getByRole("button", { name: "Add resource" }));

    const resources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(resources?.[0].data?.text).toEqual({
      blocks: [
        { type: "paragraph", spans: [{ text: "Important note", bold: true, italic: true }] },
      ],
    });

    rerender(
      <ServicePlanContentPanel
        element={element({ resources })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );
    expect(screen.getByText("Important note")).toHaveClass("font-bold", "italic");
  });

  it("preserves formatting in a generic resource's optional notes", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(
      <ServicePlanContentPanel
        element={element({
          resources: [
            { id: "generic-1", type: "generic", title: "Instructions", data: { notes: "Important note" } },
          ],
        })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit resource Instructions" }));
    const editor = screen.getByRole("textbox", { name: "Notes (optional)" });
    await user.click(editor);
    await user.keyboard("{Control>}a{/Control}");
    await user.click(screen.getByRole("button", { name: "Bold" }));
    await user.click(screen.getByRole("button", { name: "More formatting" }));
    await user.click(screen.getByRole("button", { name: "Italic" }));
    await user.click(screen.getByRole("button", { name: "Save resource" }));

    expect(onUpdate.mock.calls.at(-1)?.[0].resources[0].data?.notes).toEqual({
      blocks: [
        { type: "paragraph", spans: [{ text: "Important note", bold: true, italic: true }] },
      ],
    });
  });

  it("adds multiple resources and removes one without touching the other", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Text / Notes" }));
    await user.type(screen.getByLabelText(/Title/), "Sermon notes");
    await user.type(screen.getByRole("textbox", { name: "Notes (optional)" }), "Welcome the guest speaker.");
    await user.click(screen.getByRole("button", { name: "Add resource" }));

    const firstResources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(firstResources).toHaveLength(1);
    expect(firstResources[0]).toMatchObject({
      type: "text",
      title: "Sermon notes",
      data: { text: plainTextToRichText("Welcome the guest speaker.") },
    });
    rerender(<ServicePlanContentPanel element={element({ resources: firstResources })} allowEdit onUpdate={onUpdate} />);

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Link" }));
    await user.type(screen.getByLabelText(/Title/), "Offering instructions");
    await user.type(screen.getByLabelText(/URL/), "https://example.com/offering");
    await user.click(screen.getByRole("button", { name: "Add resource" }));

    const secondResources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(secondResources).toHaveLength(2);
    expect(secondResources[0].title).toBe("Sermon notes");
    expect(secondResources[1].title).toBe("Offering instructions");
    expect(secondResources[1].type).toBe("url");

    rerender(
      <ServicePlanContentPanel
        element={element({ resources: secondResources })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Remove resource Sermon notes" }));
    expect(onUpdate.mock.calls.at(-1)?.[0].resources).toEqual([secondResources[1]]);
  }, 15000);

  it("reorders song, scripture, and custom-document attachments in one sequence", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(
      <ServicePlanContentPanel
        element={element({
          songRefs: [{ id: "song-occurrence", kind: "library", songId: "song-1", songName: "Opening" }],
          resources: [
            { id: "scripture-occurrence", type: "scripture", title: "John 3:16", data: { scripture: { label: "John 3:16", book: "John", chapter: "3", verseRange: "16", version: "NIV" } } },
            { id: "document-occurrence", type: "custom-document", title: "Reading", data: { customDocumentId: "doc-1" } },
          ],
          contentOrder: ["song-occurrence", "scripture-occurrence", "document-occurrence"],
        })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Move John 3:16 NIV later" }));

    expect(onUpdate).toHaveBeenLastCalledWith({
      contentOrder: ["song-occurrence", "document-occurrence", "scripture-occurrence"],
    });
  });

  it("preserves stored song and scripture resource references when removing another resource", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const storedSong = {
      id: "stored-song",
      type: "song",
      title: "Opening Song",
      data: { songId: "song-1" },
    };
    const storedScripture = {
      id: "stored-scripture",
      type: "scripture",
      title: "Psalm 100",
      data: { label: "Psalm 100" },
    };
    render(
      <ServicePlanContentPanel
        element={element({
          songRef: { kind: "library", songId: "song-1", songName: "Opening Song" },
          scriptureRef: { label: "Psalm 100", book: "Psalms", chapter: "100", verseRange: "", version: "NIV" },
          resources: [
            storedSong,
            storedScripture,
            { id: "extra", type: "url", title: "Extra link", url: "https://example.com" },
          ],
        })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Remove resource Extra link" }));

    expect(onUpdate).toHaveBeenCalledWith({
      resources: [storedSong, storedScripture],
    });
  });

  it("opens an authenticated custom document in a read-only slide preview", async () => {
    const user = userEvent.setup();
    mockAllFreeFormDocs = [{
      _id: "document-1",
      name: "Welcome slides",
      type: "free",
      slides: [{ id: "slide-1", name: "Title slide" }],
    }];
    render(
      <ServicePlanContentPanel
        element={element({
          resources: [{
            id: "document-ref",
            type: "custom-document",
            title: "Welcome slides",
            data: { customDocumentId: "document-1" },
          }],
        })}
        allowEdit={false}
        onUpdate={jest.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Preview custom document Welcome slides" }));

    expect(await screen.findByRole("heading", { name: "Welcome slides" })).toBeInTheDocument();
    expect(screen.getByText("Title slide", { selector: "figcaption" })).toBeInTheDocument();
  });

  it("renders YouTube resources with the shared player and unknown resources safely", () => {
    render(
      <ServicePlanContentPanel
        element={element({
          resources: [
            {
              id: "youtube-1",
              type: "youtube",
              title: "Rehearsal video",
              provider: "youtube",
              mediaId: "dQw4w9WgXcQ",
              url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            },
            { id: "future-1", type: "future-provider", title: "Future resource" },
          ],
        })}
        allowEdit={false}
        onUpdate={jest.fn()}
      />,
    );

    expect(screen.getByText("Rehearsal video")).toBeInTheDocument();
    expect(screen.getByText("YouTube")).toBeInTheDocument();
    expect(screen.getByText("Future resource")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
  });

  it("opens a linked resource in the viewer from the editable content panel", async () => {
    const user = userEvent.setup();
    const url = "https://www.dropbox.com/scl/fi/example/video.mp4";
    render(
      <ServicePlanContentPanel
        element={element({
          resources: [{ id: "link-1", type: "url", title: url, url }],
        })}
        allowEdit
        onUpdate={jest.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: `Preview ${url}` }));

    expect(screen.getByRole("dialog", { name: "Content preview" })).toHaveTextContent(url);
  });

  it("attaches an existing song MP3 by reference", async () => {
    mockSongDocs = [{
      _id: "song-1",
      name: "Special Music",
      type: "song",
      songAudio: {
        id: "audio-1",
        fileName: "accompaniment.mp3",
        key: "churches/church-1/songs/song-1/audio-1.mp3",
        contentType: "audio/mpeg",
        sizeBytes: 100,
        uploadedAt: "2026-01-01T00:00:00.000Z",
      },
    }];
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(<ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />);

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "Media / MP3" }));
    await user.click(screen.getByRole("button", { name: /accompaniment\.mp3/ }));

    expect(onUpdate).toHaveBeenCalledWith({
      resources: [expect.objectContaining({
        type: "audio",
        mediaId: "audio-1",
        data: { songId: "song-1", audioId: "audio-1" },
      })],
    });
  });

  it("searches files and previews one before attaching it", async () => {
    mockListChurchResources.mockResolvedValue({
      success: true,
      resources: [
        {
          id: "file-1",
          churchId: "church-1",
          name: "Service guide",
          kind: "document",
          storage: {
            key: "churches/church-1/files/file-1/original",
            fileName: "guide.pdf",
            contentType: "application/pdf",
            sizeBytes: 100,
            uploadedAt: "2026-01-01T00:00:00.000Z",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          createdBy: "user-1",
          updatedAt: "2026-01-01T00:00:00.000Z",
          updatedBy: "user-1",
        },
        {
          id: "file-2",
          churchId: "church-1",
          name: "Volunteer notes",
          kind: "document",
          storage: {
            key: "churches/church-1/files/file-2/original",
            fileName: "notes.txt",
            contentType: "text/plain",
            sizeBytes: 50,
            uploadedAt: "2026-01-01T00:00:00.000Z",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          createdBy: "user-1",
          updatedAt: "2026-01-01T00:00:00.000Z",
          updatedBy: "user-1",
        },
      ],
    });
    mockGetChurchResourceUrl.mockResolvedValue({
      url: "https://example.test/file-1.pdf",
      expiresAt: "2026-01-01T00:15:00.000Z",
    });
    const user = userEvent.setup();
    const onUpdate = jest.fn();

    render(
      <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
        <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />
      </GlobalInfoContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "File" }));

    expect(await screen.findByRole("dialog", { name: "Choose a file" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search files" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search files" }), "guide");
    expect(screen.getByRole("button", { name: /^Service guide/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Volunteer notes/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Preview file Service guide" }));
    expect(screen.getByRole("dialog", { name: "Content preview" })).toHaveTextContent("Service guide");
    expect(onUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close modal" }));

    await user.click(screen.getByRole("button", { name: /^Service guide/ }));
    expect(onUpdate).toHaveBeenCalledWith({
      resources: [expect.objectContaining({
        type: "document",
        data: { resourceId: "file-1" },
      })],
    });
  });

  it("previews an external ChurchResource through its original URL and stores only its ID", async () => {
    const externalUrl = "https://docs.google.com/document/d/guide/edit";
    mockListChurchResources.mockResolvedValue({
      success: true,
      resources: [{
        id: "churchResource_external",
        churchId: "church-1",
        name: "External guide",
        kind: "document",
        sourceType: "external",
        external: { url: externalUrl, provider: "google-drive", mediaType: "document" },
        createdAt: "2026-01-01T00:00:00.000Z",
        createdBy: "user-1",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "user-1",
      }],
    });
    const user = userEvent.setup();
    const onUpdate = jest.fn();

    render(
      <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
        <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />
      </GlobalInfoContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await user.click(screen.getByRole("menuitem", { name: "File" }));
    await user.click(await screen.findByRole("button", { name: "Preview file External guide" }));
    expect(within(screen.getByRole("dialog", { name: "Content preview" })).getByText("External guide")).toHaveAttribute("data-preview-url", externalUrl);
    expect(onUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close modal" }));

    await user.click(screen.getByRole("button", { name: /^External guide/ }));
    expect(onUpdate).toHaveBeenCalledWith({
      resources: [expect.objectContaining({
        type: "document",
        data: { resourceId: "churchResource_external" },
      })],
    });
    expect(JSON.stringify(onUpdate.mock.calls.at(-1)?.[0])).not.toContain(externalUrl);
  });

  it("fetches only referenced ChurchResources and renders a referenced MP3 as audio", async () => {
    mockGetChurchResource.mockResolvedValue({
      success: true,
      resource: {
        id: "churchResource_mp3",
        churchId: "church-1",
        name: "Rehearsal track",
        kind: "audio",
        storage: {
          key: "churches/church-1/files/churchResource_mp3/original",
          fileName: "rehearsal.mp3",
          contentType: "audio/mpeg",
          sizeBytes: 100,
          uploadedAt: "2026-01-01T00:00:00.000Z",
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        createdBy: "user-1",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "user-1",
      },
    });
    mockGetChurchResourceUrl.mockResolvedValue({
      url: "https://example.test/transient-resource-url",
      expiresAt: "2026-01-01T00:15:00.000Z",
    });
    render(
      <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
        <ServicePlanContentPanel
          element={element({
            resources: [{
              id: "resource-ref-1",
              type: "document",
              title: "Church resource",
              data: { resourceId: "churchResource_mp3" },
            }],
          })}
          allowEdit={false}
          onUpdate={jest.fn()}
        />
      </GlobalInfoContext.Provider>,
    );

    await waitFor(() => expect(mockGetChurchResource).toHaveBeenCalledWith("church-1", "churchResource_mp3"));
    expect(mockListChurchResources).not.toHaveBeenCalled();
    expect(await screen.findByLabelText("rehearsal.mp3")).toBeInTheDocument();
    expect(screen.getByText("Audio")).toBeInTheDocument();
    expect(mockGetChurchResourceUrl).toHaveBeenCalledWith({
      churchId: "church-1",
      resourceId: "churchResource_mp3",
    });
  });

  it("uses resolved external video metadata for the service-plan resource card and shared preview", async () => {
    const externalUrl = "https://video.example.test/clip";
    mockGetChurchResource.mockResolvedValue({
      success: true,
      resource: {
        id: "churchResource_video",
        churchId: "church-1",
        name: "Service clip",
        kind: "other",
        sourceType: "external",
        external: { url: externalUrl, provider: "direct", mediaType: "video" },
        createdAt: "2026-01-01T00:00:00.000Z",
        createdBy: "user-1",
        updatedAt: "2026-01-01T00:00:00.000Z",
        updatedBy: "user-1",
      },
    });
    render(
      <GlobalInfoContext.Provider value={{ churchId: "church-1" } as never}>
        <ServicePlanContentPanel
          element={element({
            resources: [{
              id: "resource-ref-video",
              type: "document",
              title: "Church resource",
              data: { resourceId: "churchResource_video" },
            }],
          })}
          allowEdit={false}
          onUpdate={jest.fn()}
        />
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByText("Video")).toBeInTheDocument();
    await userEvent.setup().click(screen.getAllByRole("button", { name: "Preview Service clip" })[0]);
    expect(within(screen.getByRole("dialog", { name: "Content preview" })).getByText("Service clip")).toHaveAttribute("data-preview-url", externalUrl);
  });

  it("keeps legacy song and scripture attachments visible and detachable", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    render(
      <ServicePlanContentPanel
        element={element({
          songRefs: [{ kind: "library", songId: "song-1", songName: "Welcome Song" }],
          scriptureRefs: [{
            label: "John 3:16 (NIV)",
            book: "John",
            chapter: "3",
            verseRange: "16",
            version: "NIV",
          }],
        })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );

    expect(screen.getAllByText("Welcome Song").length).toBeGreaterThan(0);
    expect(screen.getAllByText("John 3:16 (NIV)").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Remove song Welcome Song" }));
    expect(onUpdate).toHaveBeenCalledWith({ songRef: undefined, songRefs: [] });
    await user.click(screen.getByRole("button", { name: "Remove scripture John 3:16 (NIV)" }));
    expect(onUpdate).toHaveBeenCalledWith({ scriptureRef: undefined, scriptureRefs: [] });
  });

  it("dismisses the final imported pending song and stays empty after rerender", async () => {
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const importedElement = element({
      type: "song",
      sourceOccurrenceId: "source-occurrence-1",
      sourceElementTypeRaw: "Song",
      sourceContentTitleRaw: "Unmatched Song",
      songRef: { kind: "pending", title: "Unmatched Song", lyricsText: "" },
    });
    const { rerender } = render(
      <ServicePlanContentPanel element={importedElement} allowEdit onUpdate={onUpdate} />,
    );

    expect(screen.getByText("Not in library")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove song Unmatched Song" }));

    const update = onUpdate.mock.calls[0][0];
    expect(update).toMatchObject({
      songRef: undefined,
      songRefs: [],
      sourceSongReferenceDismissed: true,
      sourceSongReferenceDismissedOccurrenceId: "source-occurrence-1",
    });
    expect(update.sourceSongReferenceDismissedFingerprint).toBeTruthy();
    rerender(
      <ServicePlanContentPanel element={{ ...importedElement, ...update }} allowEdit onUpdate={onUpdate} />,
    );

    expect(screen.queryByText("Not in library")).not.toBeInTheDocument();
    expect(screen.getByText("No song attached.")).toBeInTheDocument();
  });

  it("attaches multiple custom documents by ordered id references and removes one", async () => {
    mockAllFreeFormDocs = [
      { _id: "doc-1", name: "Welcome Slides", type: "free", slides: [{ text: "not copied" }] },
      { _id: "doc-2", name: "Prayer Guide", type: "free", slides: [{ text: "not copied" }] },
    ];
    const user = userEvent.setup();
    const onUpdate = jest.fn();
    const { rerender } = render(
      <ServicePlanContentPanel element={element()} allowEdit onUpdate={onUpdate} />,
    );

    await user.click(screen.getByRole("button", { name: "Add custom document" }));
    await user.click(screen.getByRole("button", { name: "Pick Welcome Slides" }));
    const firstResources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(firstResources).toHaveLength(1);
    expect(firstResources[0]).toMatchObject({
      type: "custom-document",
      title: "Welcome Slides",
      data: { customDocumentId: "doc-1" },
    });
    expect(firstResources[0]).not.toHaveProperty("slides");

    rerender(
      <ServicePlanContentPanel
        element={element({ resources: firstResources })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Pick Prayer Guide" }));
    const orderedResources = onUpdate.mock.calls.at(-1)?.[0].resources;
    expect(orderedResources.map((resource: { data: { customDocumentId: string } }) => resource.data.customDocumentId)).toEqual([
      "doc-1",
      "doc-2",
    ]);

    rerender(
      <ServicePlanContentPanel
        element={element({ resources: orderedResources })}
        allowEdit
        onUpdate={onUpdate}
      />,
    );
    expect(screen.getByText("Welcome Slides")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove custom document Welcome Slides" }));
    expect(onUpdate.mock.calls.at(-1)?.[0].resources).toEqual([orderedResources[1]]);
  });

});
