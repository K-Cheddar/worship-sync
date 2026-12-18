import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import ServicePlanSectionList from "./ServicePlanSectionList";
import allDocsReducer from "../../store/allDocsSlice";
import type {
  ServicePlanElement,
  ServicePlanMicrophone,
  ServiceEquipment,
  ServicePlanSection,
  ServicePlanSongReference,
} from "../../types/servicePlan";
import type { DBItem } from "../../types";
import { plainTextToRichText } from "../../types/richText";

let desktopPanel = true;

jest.mock("../../hooks/useMediaQuery", () => ({
  useMediaQuery: (query: string) =>
    query === "(min-width: 1280px)" ? desktopPanel : false,
}));

jest.mock("./ServicePlanContentPanel", () => ({
  __esModule: true,
  default: ({
    element,
    onOpenSongDetails,
    onScriptureAttachModeChange,
    onResourceEditorModeChange,
  }: {
    element: ServicePlanElement;
    onOpenSongDetails?: (songRef: ServicePlanSongReference) => void;
    onScriptureAttachModeChange?: (active: boolean) => void;
    onResourceEditorModeChange?: (active: boolean) => void;
  }) => (
    <div aria-label={`Content for ${element.id}`}>
      <p>Content panel for {element.id}</p>
      <button
        type="button"
        onClick={() =>
          onOpenSongDetails?.({
            kind: "library",
            songId: "song-a",
            songName: "Song A",
          })
        }
      >
        Open song details
      </button>
      <button type="button" onClick={() => onScriptureAttachModeChange?.(true)}>
        Begin scripture attachment
      </button>
      <button type="button" onClick={() => onScriptureAttachModeChange?.(false)}>
        Attach scripture
      </button>
      <button type="button" onClick={() => onResourceEditorModeChange?.(true)}>
        Begin resource entry
      </button>
      <button type="button" onClick={() => onResourceEditorModeChange?.(false)}>
        Finish resource entry
      </button>
    </div>
  ),
}));

jest.mock("./ServicePlanSongDetailsPanel", () => ({
  __esModule: true,
  default: ({ song }: { song: DBItem }) => (
    <div aria-label={`Song details for ${song.name}`}>Song details for {song.name}</div>
  ),
}));

jest.mock("./ServicePlanAssigneeList", () => ({
  __esModule: true,
  addMicrophoneSlot: (assignees: unknown[]) => assignees,
  addServicePlanAssignee: (assignees: unknown[]) => assignees,
  DebouncedAssigneeNameField: () => null,
  default: ({
    itemLabel,
    onEdit,
    assignees = [],
    microphones = [],
    iemEquipment = [],
  }: {
    itemLabel: string;
    onEdit?: () => void;
    assignees?: Array<{ name?: string; microphoneIds?: string[]; iemIds?: string[] }>;
    microphones?: ServicePlanMicrophone[];
    iemEquipment?: ServiceEquipment[];
  }) => (
    <div aria-label={`Assignments for ${itemLabel}`}>
      {onEdit ? (
        <button type="button" onClick={onEdit}>
          Open assignments for {itemLabel}
        </button>
      ) : null}
      <p>Assignments for {itemLabel}</p>
      {assignees.map((assignee) => (
        <div key={assignee.name}>
          <span>{assignee.name}</span>
          {(assignee.microphoneIds || []).map((id) => {
            const item = microphones.find((candidate) => candidate.id === id);
            if (!item) return null;
            const { ServicePlanMicrophoneChip } = jest.requireActual("../../components/ServicePlanMicrophoneChip") as typeof import("../../components/ServicePlanMicrophoneChip");
            return <ServicePlanMicrophoneChip key={id} microphone={item} />;
          })}
          {(assignee.iemIds || []).map((id) => {
            const equipment = iemEquipment.find((candidate) => candidate.id === id);
            if (!equipment) return null;
            const { ServiceEquipmentChip } = jest.requireActual("../../components/ServiceEquipmentChip") as typeof import("../../components/ServiceEquipmentChip");
            return <ServiceEquipmentChip key={id} equipment={equipment} />;
          })}
        </div>
      ))}
    </div>
  ),
}));

const microphone: ServicePlanMicrophone = {
  id: "mic-a",
  name: "Orange",
  type: "handheld",
  color: "#f97316",
};

const createElement = (id: string): ServicePlanElement => ({
  id,
  type: "free",
  title: plainTextToRichText(`Item ${id.slice(-1).toUpperCase()}`),
  startTime: "10:00",
  durationMinutes: 5,
});

const createSections = (): ServicePlanSection[] => [{
  id: "section-a",
  name: "Section A",
  elements: [createElement("item-a"), createElement("item-b")],
}];

const createTwoSections = (): ServicePlanSection[] => [
  {
    id: "section-a",
    name: "Section A",
    elements: [createElement("item-a")],
  },
  {
    id: "section-b",
    name: "Section B",
    elements: [createElement("item-b")],
  },
];

const moveElementToSection = (
  sections: ServicePlanSection[],
  elementId: string,
  targetSectionId: string,
): ServicePlanSection[] => {
  const element = sections
    .flatMap((section) => section.elements)
    .find((candidate) => candidate.id === elementId);
  if (!element) return sections;
  return sections.map((section) => ({
    ...section,
    elements: [
      ...section.elements.filter((candidate) => candidate.id !== elementId),
      ...(section.id === targetSectionId ? [element] : []),
    ],
  }));
};

const songDocument = {
  _id: "song-a",
  type: "song",
  name: "Song A",
} as DBItem;
const songDocuments = [songDocument];
const emptyAssignedToHistoryValues: string[] = [];
const emptyRoleNoteOptions: never[] = [];
const emptyTeamNoteOptions: never[] = [];

let originalMatchMedia: typeof window.matchMedia;

beforeEach(() => {
  originalMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: desktopPanel && query === "(min-width: 1280px)",
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  desktopPanel = true;
});

const renderList = ({
  structureOnly = false,
  desktop = true,
  initialSections = createSections(),
  reviewingElementId = null,
  isFollowingLive = false,
  scrollId,
  microphones: microphoneCatalog = structureOnly ? [microphone] : [],
  iemEquipment = [],
}: {
  structureOnly?: boolean;
  desktop?: boolean;
  initialSections?: ServicePlanSection[];
  reviewingElementId?: string | null;
  isFollowingLive?: boolean;
  scrollId?: string;
  microphones?: ServicePlanMicrophone[];
  iemEquipment?: ServiceEquipment[];
} = {}) => {
  desktopPanel = desktop;

  const Harness = () => {
    const [sections, setSections] = useState(initialSections);
    const [selection, setSelection] = useState<{
      sectionId: string;
      elementId?: string;
    } | null>(null);

    return (
      <>
        <ServicePlanSectionList
            sections={sections}
            canEdit
            isEditing
            structureOnly={structureOnly}
            onSectionsChange={setSections}
            selection={selection}
            onSelectionChange={setSelection}
            assignedToHistoryValues={emptyAssignedToHistoryValues}
            roleNoteOptions={emptyRoleNoteOptions}
            scheduledPositionOptions={emptyRoleNoteOptions}
            teamNoteOptions={emptyTeamNoteOptions}
            microphones={microphoneCatalog}
            iemEquipment={iemEquipment}
            allSongDocs={songDocuments}
            reviewingElementId={reviewingElementId}
            isFollowingLive={isFollowingLive}
            scrollId={scrollId}
        />
        <button
          type="button"
          onClick={() => setSelection({ sectionId: "section-a", elementId: "item-b" })}
        >
          Externally select Item B
        </button>
        <button
          type="button"
          onClick={() => setSelection({ sectionId: "section-a" })}
        >
          Externally select Section A
        </button>
        <button
          type="button"
          onClick={() => setSections((current) => moveElementToSection(current, "item-a", "section-b"))}
        >
          Move Item A to Section B
        </button>
        <button
          type="button"
          onClick={() => setSections((current) => [...current].reverse())}
        >
          Reorder sections
        </button>
      </>
    );
  };

  return render(
    <Provider store={configureStore({ reducer: { allDocs: allDocsReducer } })}>
      <Harness />
    </Provider>,
  );
};

const panel = (label: string) => {
  const panels = screen.getAllByLabelText(label);
  return panels[desktopPanel ? 0 : panels.length - 1];
};

const selectItemB = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByDisplayValue("Item B"));
};

describe("ServicePlanSectionList item-specific panels", () => {
  it("lets editors classify sections and shows a subtle indicator for non-main phases", async () => {
    const user = userEvent.setup();
    renderList({ initialSections: [
      { id: "section-a", name: "Section A", elements: [] },
    ] });

    expect(screen.queryByText("Pre-service")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More tools for Section A" }));
    expect(screen.getByRole("menuitemradio", { name: "Main service" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitemradio", { name: "Post-service" }));

    expect(screen.getByText("Post-service")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More tools for Section A" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Main service" }));
    expect(screen.queryByText("Post-service")).not.toBeInTheDocument();
  });

  it("passes microphone and IEM catalogs to the inline row and assignment panel", async () => {
    const user = userEvent.setup();
    const microphones: ServicePlanMicrophone[] = [
      { id: "mic-countryman", name: "Countryman", type: "Headset", color: "#14b8a6" },
      { id: "mic-pastors", name: "Pastor's Mic", type: "Lapel", color: "#a855f7" },
      { id: "mic-blue", name: "Blue", type: "Handheld", color: "#2563eb" },
    ];
    const iem: ServiceEquipment = {
      id: "iem-blue",
      category: "iem",
      name: "Blue",
      subtype: "wireless-beltpack",
    };
    const item = {
      ...createElement("item-a"),
      assignees: [{
        id: "abigail",
        name: "Abigail",
        microphoneIds: microphones.map(({ id }) => id),
        iemIds: [iem.id],
      }],
    };
    renderList({
      initialSections: [{ id: "section-a", name: "Section A", elements: [item] }],
      microphones,
      iemEquipment: [iem],
    });

    const inlineAssignments = screen.getByLabelText("Assignments for Item A");
    expect(within(inlineAssignments).getByLabelText("Countryman · Headset")).toBeInTheDocument();
    expect(within(inlineAssignments).getByLabelText("Pastor's Mic · Lapel")).toBeInTheDocument();
    expect(within(inlineAssignments).getByLabelText("Blue · Handheld")).toBeInTheDocument();
    expect(within(inlineAssignments).getByLabelText("Blue · Wireless beltpack")).toBeInTheDocument();

    await user.click(within(inlineAssignments).getByRole("button", { name: "Open assignments for Item A" }));
    const assignmentPanel = panel("Assignment editor for Item A");
    expect(within(assignmentPanel).getByLabelText("Blue · Wireless beltpack")).toBeInTheDocument();
  });

  it("marks the transient review item without changing the editor selection", () => {
    renderList({ reviewingElementId: "item-b" });

    expect(screen.getByTestId("service-plan-element-item-b")).toHaveAttribute("data-reviewing", "true");
    expect(screen.getByTestId("service-plan-element-item-a")).not.toHaveAttribute("data-reviewing");
  });

  it("scrolls the active review item only when it is outside the plan viewport", () => {
    const scrollIntoView = jest.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.id === "review-scroll") {
        return { top: 100, bottom: 300, left: 0, right: 400, width: 400, height: 200, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;
      }
      if (this.id === "service-plan-element-item-b") {
        return { top: 50, bottom: 120, left: 0, right: 400, width: 400, height: 70, x: 0, y: 50, toJSON: () => ({}) } as DOMRect;
      }
      return originalGetBoundingClientRect.call(this);
    };

    try {
      renderList({ reviewingElementId: "item-b", scrollId: "review-scroll" });
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it.each([true, false])(
    "keeps the Content panel open and follows selection (%s desktop)",
    async (desktop) => {
      const user = userEvent.setup();
      renderList({ desktop });

      await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
      expect(panel("Content editor for Item A")).toBeInTheDocument();

      await selectItemB(user);

      expect(panel("Content editor for Item B")).toBeInTheDocument();
      expect(screen.getAllByText("Content panel for item-b").at(-1)).toBeInTheDocument();
    },
  );

  it.each([true, false])(
    "keeps the People/Microphones panel open and follows selection (%s desktop)",
    async (desktop) => {
      const user = userEvent.setup();
      renderList({ structureOnly: true, desktop });

      await user.click(screen.getByRole("button", { name: "Assignees for Item A" }));
      expect(panel("Assignment editor for Item A")).toBeInTheDocument();

      await selectItemB(user);

      expect(panel("Assignment editor for Item B")).toBeInTheDocument();
      expect(screen.getAllByText("Assignments for Item B").at(-1)).toBeInTheDocument();
    },
  );

  it("exits song details and shows the new item's Content panel", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Open song details" }));
    expect(panel("Song details for Song A")).toBeInTheDocument();

    await selectItemB(user);

    expect(panel("Content editor for Item B")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Song details for Song A" })).not.toBeInTheDocument();
  });

  it("does not open a panel when selecting an item with no panel open", async () => {
    const user = userEvent.setup();
    renderList();

    await selectItemB(user);

    expect(screen.queryByRole("complementary", { name: /editor for/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /editor for/i })).not.toBeInTheDocument();
  });

  it("hides Done while entering a resource and restores it afterward", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Begin resource entry" }));
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Finish resource entry" }));
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("follows a parent-controlled selection change when a panel is already open", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Externally select Item B" }));

    expect(panel("Content editor for Item B")).toBeInTheDocument();
  });

  it("closes item-specific content when selecting a section", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    expect(panel("Content editor for Item A")).toBeInTheDocument();

    await user.click(screen.getByDisplayValue("Section A"));

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: /editor for/i })).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /editor for/i })).not.toBeInTheDocument(),
    );
  });

  it("closes the panel when its represented section is deleted", async () => {
    const user = userEvent.setup();
    renderList({ initialSections: createTwoSections() });

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Open song details" }));
    expect(panel("Song details for Song A")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More tools for Section A" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove section" }));

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: /song details|editor for/i })).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /song details|editor for/i })).not.toBeInTheDocument(),
    );
    expect(screen.getByDisplayValue("Item B")).toBeInTheDocument();
  });

  it("keeps the panel attached to an element moved to another section", async () => {
    const user = userEvent.setup();
    renderList({ initialSections: createTwoSections() });

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Move Item A to Section B" }));

    expect(panel("Content editor for Item A")).toBeInTheDocument();
    expect(screen.getByText("Content panel for item-a")).toBeInTheDocument();
  });

  it("keeps the panel open when sections are reordered", async () => {
    const user = userEvent.setup();
    renderList({ initialSections: createTwoSections() });

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Reorder sections" }));

    expect(panel("Content editor for Item A")).toBeInTheDocument();
    expect(screen.getByText("Content panel for item-a")).toBeInTheDocument();
  });

  it("closes the panel for an external section-only selection", async () => {
    const user = userEvent.setup();
    renderList({ desktop: false });

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    await user.click(screen.getByRole("button", { name: "Externally select Section A" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /editor for/i })).not.toBeInTheDocument(),
    );
  });

  it("closes the panel when its represented item is deleted", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("button", { name: "Add content to Item A" }));
    expect(panel("Content editor for Item A")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions for Item A" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete item" }));

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: /editor for/i })).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /editor for/i })).not.toBeInTheDocument(),
    );
    expect(screen.getByDisplayValue("Item B")).toBeInTheDocument();
  });

});
