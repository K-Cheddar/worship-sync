import {
  buildServicePlanningPreview,
  overlayPlanHasExecutableChange,
} from "./buildServicePlanningPreview";
import type { EventData } from "../../containers/Overlays/eventParser";
import type { DBItem, OverlayInfo, ServiceItem } from "../../types";
import type { ServicePlanningConfig } from "../../types/integrations";
import { itemDocumentToLibraryEntry } from "../../utils/itemLibrary";
import { getOutlineCandidateLineItemKey, getServicePlanningLineItemKey } from "../../utils/servicePlanningSyncKeys";

const song = (id: string, name: string): ServiceItem => ({
  _id: id,
  name,
  type: "song",
  listId: id,
});

const songDoc = (id: string, name: string): DBItem =>
  ({ _id: id, name, type: "song" }) as DBItem;

const servicePlanning: ServicePlanningConfig = {
  enabled: true,
  people: [],
  sectionRules: [
    {
      id: "section-rule",
      matchSectionName: "Praise",
      matchMode: "contains",
      headingName: "Praise",
    },
  ],
  elementRules: [
    {
      id: "element-rule",
      matchElementType: "Song of Praise",
      matchMode: "contains",
      overlaySyncEnabled: false,
      displayName: "",
      nameSources: ["ledBy"],
      multiOverlay: { mode: "single" },
      outlineSync: { enabled: true, itemType: "song" },
    },
  ],
};

const buildPreview = (
  row: EventData,
  libraryEntries: ServiceItem[],
  allSongDocs: DBItem[] = [],
  customDocumentLibrary: ServiceItem[] = [],
  defaultBibleVersion?: string,
  planConfig = servicePlanning,
) =>
  buildServicePlanningPreview({
    importData: {
      planLabel: "Sat, Aug 1",
      sections: [{ sectionName: "Praise & Prayer", rows: [row] }],
      teamAssignments: [],
    },
    servicePlanning: planConfig,
    overlays: [],
    songLibrary: allSongDocs.length ? allSongDocs.map(itemDocumentToLibraryEntry) : libraryEntries,
    customDocumentLibrary,
    activeOutlineList: [],
    defaultBibleVersion,
  });

const baseRow: EventData = {
  elementType: "Song of Praise",
  title: "How Great is Our God (E)",
  ledBy: "Praise Team",
};

describe("buildServicePlanningPreview song matching", () => {
  const library = [
    song("song-42", "How Great Is Our God"),
    song("song-99", "How Great Is Our God (Live)"),
  ];

  it("uses the song the plan already linked instead of matching the title again", () => {
    // The operator resolved this in Services; re-guessing could land on the
    // near-duplicate, and this row is on its way into the live outline.
    const { outlineCandidates } = buildPreview(
      { ...baseRow, songId: "song-99", songTitle: "How Great Is Our God (Live)" },
      library,
    );

    expect(outlineCandidates[0].matchedLibraryItem?._id).toBe("song-99");
  });

  it("matches on the plan's song title rather than the row title", () => {
    const { outlineCandidates } = buildPreview(
      { ...baseRow, title: "Song of Praise", songTitle: "How Great Is Our God" },
      library,
    );

    expect(outlineCandidates[0].matchedLibraryItem?._id).toBe("song-42");
  });

  it("still matches a scraped row that carries no song identity", () => {
    const { outlineCandidates } = buildPreview(baseRow, [
      song("song-42", "How Great Is Our God"),
    ]);

    expect(outlineCandidates[0].matchedLibraryItem?._id).toBe("song-42");
  });

  it("matches a song document from cached documents", () => {
    const { outlineCandidates, lineItems } = buildPreview(
      { ...baseRow, title: "How Great is Our God" },
      [],
      [songDoc("song-42", "How Great is Our God")],
    );

    expect(outlineCandidates[0].matchedLibraryItem?._id).toBe("song-42");
    expect(lineItems[0].matchedLibraryItem?._id).toBe("song-42");
  });

  it("falls back to matching when the linked song has left the library", () => {
    const { outlineCandidates } = buildPreview(
      { ...baseRow, songId: "deleted-song", songTitle: "How Great Is Our God" },
      [song("song-42", "How Great Is Our God")],
    );

    expect(outlineCandidates[0].matchedLibraryItem?._id).toBe("song-42");
  });
});

describe("buildServicePlanningPreview line item details", () => {
  it("passes plan timing, notes, resources, and microphone assignments into its display model", () => {
    const { lineItems } = buildPreview(
      {
        ...baseRow,
        startTime: "10:59",
        durationMinutes: 1.5,
        note: "Play the intro first.",
        teamNotes: [{ teamName: "Media Team", note: "Check playback." }],
        contentResources: [
          {
            id: "resource-1",
            type: "url",
            title: "Dropbox video",
            url: "https://example.com/video",
          },
        ],
        microphoneAssignments: [
          { assigneeName: "Mikaela Cox", microphoneIds: ["mic-orange"] },
        ],
      },
      [],
    );

    expect(lineItems[0]).toMatchObject({
      startTime: "10:59",
      durationMinutes: 1.5,
      note: "Play the intro first.",
      teamNotes: [{ teamName: "Media Team", note: "Check playback." }],
      contentResources: [{ title: "Dropbox video", url: "https://example.com/video" }],
      microphoneAssignments: [
        { assigneeName: "Mikaela Cox", microphoneIds: ["mic-orange"] },
      ],
    });
  });
});

describe("buildServicePlanningPreview scripture matching", () => {
  const psalm = {
    label: "Psalms 90:1-2 NLT",
    book: "Psalms",
    chapter: "90",
    verseRange: "1-2",
    version: "NLT",
  };
  const john = {
    label: "John 3:16 NLT",
    book: "John",
    chapter: "3",
    verseRange: "16",
    version: "NLT",
  };
  const parsed = ({ book, chapter, verseRange, version }: typeof psalm) => ({
    book,
    chapter,
    verseRange,
    version,
  });

  it("makes a scripture the operator attached a Bible row on its own", () => {
    // No element rule matches "bible" — the rules match the *source's* free-text
    // element type, which a hand-added plan element never has.
    const { outlineCandidates } = buildPreview(
      {
        elementType: "bible",
        title: "Sermon text",
        ledBy: "Pastor Lee",
        scriptureRefs: [psalm],
      },
      [],
    );

    expect(outlineCandidates).toHaveLength(1);
    expect(outlineCandidates[0].outlineItemType).toBe("bible");
    expect(outlineCandidates[0].parsedRef).toEqual(parsed(psalm));
  });

  it("gives every attached passage its own candidate, named by the passage", () => {
    const { outlineCandidates, lineItems } = buildPreview(
      {
        elementType: "bible",
        title: "Sermon text",
        ledBy: "",
        scriptureRefs: [psalm, john],
      },
      [],
    );

    expect(outlineCandidates.map((candidate) => candidate.title)).toEqual([
      "Psalms 90:1-2 NLT",
      "John 3:16 NLT",
    ]);
    expect(outlineCandidates.map((candidate) => candidate.parsedRef)).toEqual([
      parsed(psalm),
      parsed(john),
    ]);
    // The preview mirrors the source order of service, so the row stays one row.
    expect(lineItems).toHaveLength(1);
    expect(lineItems[0].title).toBe("Sermon text");
  });

  it("prefers the attached reference over re-reading the row title", () => {
    const { outlineCandidates } = buildPreview(
      {
        elementType: "Scripture Reading",
        title: "John 3:16",
        ledBy: "",
        scriptureRefs: [psalm],
      },
      [],
    );

    expect(outlineCandidates[0].parsedRef).toEqual(parsed(psalm));
  });

  it("leaves a row with no attached scripture to the element rules", () => {
    const { outlineCandidates } = buildPreview(
      { elementType: "Scripture Reading", title: "Psalms 90 (NLT)", ledBy: "" },
      [],
    );

    expect(outlineCandidates).toHaveLength(0);
  });

  it("uses the captured church default for unversioned planning references and keeps explicit versions", () => {
    const scripturePlanConfig: ServicePlanningConfig = {
      ...servicePlanning,
      elementRules: [{
        ...servicePlanning.elementRules[0],
        id: "scripture-rule",
        matchElementType: "Scripture Reading",
        outlineSync: { enabled: true, itemType: "bible" },
      }],
    };
    const unversioned = buildPreview({
      elementType: "Scripture Reading",
      title: "John 3:16",
      ledBy: "",
    }, [], [], [], "NLT", scripturePlanConfig);
    const explicit = buildPreview({
      elementType: "Scripture Reading",
      title: "John 3:16 ESV",
      ledBy: "",
    }, [], [], [], "NLT", scripturePlanConfig);

    expect(unversioned.outlineCandidates[0].parsedRef?.version).toBe("NLT");
    expect(explicit.outlineCandidates[0].parsedRef?.version).toBe("ESV");
  });
});

describe("reusable saved-plan overlays", () => {
  it("matches the same event across different weekly plan and element IDs", () => {
    const overlayConfig: ServicePlanningConfig = {
      enabled: true,
      people: [
        {
          id: "michael",
          names: ["Michael"],
          displayName: "Michael",
          title: "Elder",
        },
      ],
      sectionRules: [],
      elementRules: [
        {
          id: "sabbath-school",
          matchElementType: "Sabbath School",
          matchMode: "exact",
          displayName: "Sabbath School Host",
          nameSources: ["ledBy"],
          multiOverlay: { mode: "single" },
        },
      ],
    };
    const previousWeekOverlay: OverlayInfo = {
      id: "weekly-host",
      type: "participant",
      name: "James",
      title: "Elder",
      event: " Sabbath   School Host ",
      formatting: { participantOverlayPosition: "right" },
      servicePlanSource: {
        planKey: "service@2026-09-25",
        elementId: "element-previous",
        candidateId: "element-previous:0",
      },
    };
    const build = (planKey: string, elementId: string, overlays: OverlayInfo[]) =>
      buildServicePlanningPreview({
        importData: {
          planLabel: "Service",
          sections: [{ sectionName: "Worship", rows: [{
            elementType: "Sabbath School",
            title: "Sabbath School",
            ledBy: "Michael",
            sourcePlanElementId: elementId,
            sourceOccurrenceId: elementId,
          }] }],
          sourcePlanKey: planKey,
          teamAssignments: [],
        },
        servicePlanning: overlayConfig,
        overlays,
        songLibrary: [],
        activeOutlineList: [],
      });

    const nextWeek = build(
      "service@2026-10-02",
      "element-next",
      [previousWeekOverlay],
    );

    expect(nextWeek.overlayPlan).toHaveLength(1);
    expect(nextWeek.overlayPlan[0]).toEqual(
      expect.objectContaining({
        action: "update",
        targetOverlayId: "weekly-host",
        patch: {
          name: "Michael",
          title: "Elder",
          event: "Sabbath School Host",
        },
      }),
    );

    const afterSync = {
      ...previousWeekOverlay,
      name: "Michael",
      title: "Elder",
      event: "Sabbath School Host",
    };
    const repeated = build("service@2026-10-02", "element-next", [afterSync]);
    expect(repeated.overlayPlan[0]).toEqual(
      expect.objectContaining({ action: "update", targetOverlayId: "weekly-host" }),
    );
    expect(overlayPlanHasExecutableChange(repeated.overlayPlan, [afterSync])).toBe(false);
  });
});

describe("buildServicePlanningPreview custom documents", () => {
  const document = (id: string, name: string): ServiceItem => ({
    _id: id,
    name,
    type: "free",
    listId: id,
  });

  it("resolves attached document ids to current church documents in order", () => {
    const { outlineCandidates, lineItems } = buildPreview(
      {
        elementType: "free",
        title: "Special Feature",
        ledBy: "",
        customDocumentRefs: [
          { documentId: "doc-2", title: "Old title" },
          { documentId: "doc-1", title: "Second" },
        ],
      },
      [],
      [],
      [document("doc-1", "Updated First"), document("doc-2", "Current Second")],
    );

    expect(lineItems[0].attachedCustomDocuments).toEqual([
      { documentId: "doc-2", title: "Current Second", inLibrary: true },
      { documentId: "doc-1", title: "Updated First", inLibrary: true },
    ]);
    expect(outlineCandidates.map((candidate) => candidate.customDocumentId)).toEqual([
      "doc-2",
      "doc-1",
    ]);
    expect(outlineCandidates.map((candidate) => candidate.matchedLibraryItem?.name)).toEqual([
      "Current Second",
      "Updated First",
    ]);
    expect(getOutlineCandidateLineItemKey(outlineCandidates[0])).toBe(
      getServicePlanningLineItemKey(lineItems[0]),
    );
  });

  it("keeps a missing document visible but prevents syncing it", () => {
    const { outlineCandidates, lineItems } = buildPreview(
      {
        elementType: "free",
        title: "Special Feature",
        ledBy: "",
        customDocumentRefs: [{ documentId: "deleted-doc", title: "Deleted document" }],
      },
      [],
    );

    expect(lineItems[0].attachedCustomDocuments).toEqual([
      { documentId: "deleted-doc", title: "Deleted document", inLibrary: false },
    ]);
    expect(outlineCandidates[0]).toMatchObject({
      outlineItemType: "custom-document",
      customDocumentId: "deleted-doc",
      matchedLibraryItem: null,
    });
  });
});
