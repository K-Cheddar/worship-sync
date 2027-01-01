import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import type { ContextType, ReactNode } from "react";
import type PouchDB from "pouchdb-browser";
import ServicePlanEditor from "./ServicePlanEditor";
import {
  collectServicePlanRoleNoteOptions,
  collectServicePlanTeamNoteLabels,
} from "./servicePlanNoteOptions";
import { roleNoteMatchesServicePlanTeam } from "./servicePlanRoleNoteTeam";
import { buildServicePlanSectionsFromImport } from "./servicePlanFromImport";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ToastProvider } from "../../context/toastContext";
import { RehearsalPlaybackProvider } from "../../components/RehearsalPlayer/RehearsalPlaybackContext";
import {
  createMockControllerContext,
  createMockGlobalContext,
} from "../../test/mocks";
import {
  listServicePlanTemplates,
  saveServicePlanTemplate,
  getServicePlan,
  getServicePlanAssignmentHistory,
  getServicePlanMicrophones,
  getServiceEquipment,
  publishServicePlan,
  saveServicePlan,
  saveServicePlanAssignmentHistory,
  saveServicePlanMicrophones,
  sendServicePlanShareEmail,
  unpublishServicePlan,
  updateServicePlanPublicLive,
  searchYouTubeVideos,
  AuthApiError,
} from "../../api/auth";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { getServicePlanningImportDataFromUrl } from "../../containers/Overlays/eventParser";
import {
  getPlanningCenterPlanImport,
  listPlanningCenterPlans,
  listPlanningCenterPlansForDate,
  listPlanningCenterServiceTypes,
} from "../../api/planningCenter";
import type {
  PlanningCenterPlanImport,
  PlanningCenterPlanSummary,
} from "../../api/planningCenter";
import { getPublicServiceFlow } from "../../services/serviceFlowApi";
import { extractTextFromPdfFile } from "./extractPdfText";
import type {
  TeamPosition,
  TeamRecord,
  TeamRosterMember,
  TeamScheduleOccurrence,
  TeamService,
} from "../../api/authTypes";
import type { ServicePlan } from "../../types/servicePlan";
import type { ServicePlanTemplateResource } from "./servicePlanTemplateResource";
import type { TeamsAssignmentSummaryRow } from "../Teams/pages/teamsAssignmentsSummary";
import type { ServicePlanTimingSource } from "./servicePlanTimingUtils";
import { plainTextToRichText, richTextToPlainText } from "../../types/richText";
import { calendarDateInTimeZone } from "../../utils/teamScheduleOccurrences";
import * as generalUtils from "../../utils/generalUtils";
import {
  flushServicePlanRecoveryDraftWrites,
  readServicePlanRecoveryDraft,
  saveServicePlanRecoveryDraft,
} from "./servicePlanRecovery";

jest.mock("../../api/auth", () => ({
  // Autosave's conflict check does `error instanceof AuthApiError`, so the
  // mocked module has to supply a real class or that check throws.
  AuthApiError: class AuthApiError extends Error {
    status?: number;
    details?: unknown;
    constructor(
      message: string,
      options: { status?: number; details?: unknown } = {},
    ) {
      super(message);
      this.name = "AuthApiError";
      this.status = options.status;
      this.details = options.details;
    }
  },
  listServicePlanTemplates: jest.fn(),
  saveServicePlanTemplate: jest.fn(),
  deleteServicePlanTemplate: jest.fn(),
  getServicePlan: jest.fn(),
  getServicePlanAssignmentHistory: jest.fn(),
  getServicePlanMicrophones: jest.fn(),
  getServiceEquipment: jest.fn(),
  publishServicePlan: jest.fn(),
  saveServicePlan: jest.fn(),
  saveServicePlanAssignmentHistory: jest.fn(),
  saveServicePlanMicrophones: jest.fn(),
  sendServicePlanShareEmail: jest.fn(),
  unpublishServicePlan: jest.fn(),
  updateServicePlanPublicLive: jest.fn(),
  searchYouTubeVideos: jest.fn(),
  getSongAudioUrl: jest.fn(),
}));

jest.mock("../../api/planningCenter", () => ({
  getPlanningCenterPlanImport: jest.fn(),
  listPlanningCenterPlansForDate: jest.fn(),
  listPlanningCenterServiceTypes: jest.fn(),
  listPlanningCenterPlans: jest.fn(),
}));

// Song attach/create modal — row contract is covered in ElementRow tests; keep
// this light so editor flows can assert open/seed without CreateItem chrome.
jest.mock("./ServicePlanLibraryPicker", () => ({
  __esModule: true,
  default: ({
    initialQuery,
    initialLyrics,
    startInCreate,
    onSelectSong,
  }: {
    initialQuery?: string;
    initialLyrics?: string;
    startInCreate?: boolean;
    onSelectSong?: (songRef: {
      kind: "library";
      songId: string;
      songName: string;
    }) => void;
  }) => (
    <div
      data-testid="song-picker"
      data-initial-query={initialQuery ?? ""}
      data-initial-lyrics={initialLyrics ?? ""}
      data-start-in-create={startInCreate ? "true" : "false"}
    >
      <button
        type="button"
        onClick={() =>
          onSelectSong?.({
            kind: "library",
            songId: "created-song",
            songName: initialQuery || "Created song",
          })
        }
      >
        Complete song creation
      </button>
    </div>
  ),
}));

jest.mock("../../containers/Overlays/eventParser", () => ({
  getServicePlanningImportDataFromUrl: jest.fn(),
}));
jest.mock("../../services/serviceFlowApi", () => ({
  getPublicServiceFlow: jest.fn(),
}));

jest.mock("../../context/churchServiceTimeZone", () => ({
  useChurchServiceTimeZone: () => ({
    status: "ready",
    timeZone: "America/New_York",
    isConfigured: true,
    legacyTimeZoneSuggestion: null,
    refresh: jest.fn(),
  }),
}));

jest.mock("./extractPdfText", () => ({
  extractTextFromPdfFile: jest.fn(),
}));

// The library picker, the song suggestion popover, and the plan song lyrics
// viewer all read songs via useSelector.
let mockAllSongDocs: Array<Record<string, unknown>> = [];
jest.mock("../../hooks", () => ({
  useSelector: (selector: (state: unknown) => unknown) =>
    selector({
      allDocs: {
        allSongDocs: mockAllSongDocs,
        songLibraryDiagnostics: [],
        isInitialized: true,
      },

      undoable: { present: { preferences: { scrollbarWidth: "thin" } } },
    }),
  useDispatch: () => jest.fn(),
}));

const mockListServicePlanTemplates = jest.mocked(listServicePlanTemplates);
const mockSaveServicePlanTemplate = jest.mocked(saveServicePlanTemplate);
const mockGetServicePlan = jest.mocked(getServicePlan);
const mockGetPlanningCenterPlanImport = jest.mocked(
  getPlanningCenterPlanImport,
);
const mockListPlanningCenterPlans = jest.mocked(listPlanningCenterPlans);
const mockListPlanningCenterPlansForDate = jest.mocked(
  listPlanningCenterPlansForDate,
);
const mockListPlanningCenterServiceTypes = jest.mocked(
  listPlanningCenterServiceTypes,
);
const mockGetServicePlanAssignmentHistory = jest.mocked(
  getServicePlanAssignmentHistory,
);
const mockGetServicePlanMicrophones = jest.mocked(getServicePlanMicrophones);
const mockGetServiceEquipment = jest.mocked(getServiceEquipment);
const mockSaveServicePlanAssignmentHistory = jest.mocked(
  saveServicePlanAssignmentHistory,
);
const mockSaveServicePlanMicrophones = jest.mocked(saveServicePlanMicrophones);
const mockGetServicePlanningImportDataFromUrl = jest.mocked(
  getServicePlanningImportDataFromUrl,
);
const mockGetPublicServiceFlow = jest.mocked(getPublicServiceFlow);
const mockExtractTextFromPdfFile = jest.mocked(extractTextFromPdfFile);
const mockPublishServicePlan = jest.mocked(publishServicePlan);
const mockSaveServicePlan = jest.mocked(saveServicePlan);
const mockUnpublishServicePlan = jest.mocked(unpublishServicePlan);
const mockSendServicePlanShareEmail = jest.mocked(sendServicePlanShareEmail);
const mockUpdateServicePlanPublicLive = jest.mocked(
  updateServicePlanPublicLive,
);
const mockSearchYouTubeVideos = jest.mocked(searchYouTubeVideos);
const oneTimeService: TeamService = {
  id: "service-1",
  serviceId: "service-1",
  churchId: "church-1",
  name: "Easter Sunday",
  timerType: "countdown",
  reccurence: "one_time",
  dateTimeISO: "2026-07-26T14:00:00.000Z",
};

// The occurrence is now chosen up front by the Plans list (TeamsPlansPage) and
// handed to the editor as a prop — this component no longer picks it itself.
const occurrence: TeamScheduleOccurrence = {
  occurrenceId: "service-1@2026-07-26T14:00:00.000Z",
  serviceId: "service-1",
  name: "Easter Sunday",
  startsAt: "2026-07-26T14:00:00.000Z",
};

const nextOccurrence: TeamScheduleOccurrence = {
  occurrenceId: "service-1@2026-08-02T14:00:00.000Z",
  serviceId: "service-1",
  name: "Easter Sunday",
  startsAt: "2026-08-02T14:00:00.000Z",
};

const planningCenterCandidate = (
  id = "pco-plan-1",
  serviceTypeId = "pco-type-1",
  startsAt = "2026-07-26T14:00:00.000Z",
): PlanningCenterPlanSummary => ({
  id,
  serviceTypeId,
  serviceTypeName:
    serviceTypeId === "pco-type-1" ? "Sunday Worship" : "Evening Worship",
  dates: "Jul 26",
  title: "Sunday Worship",
  label: "Jul 26 · Sunday Worship",
  itemsCount: 1,
  sortDate: startsAt,
  updatedAt: "2026-07-20T12:00:00Z",
  serviceTimes: [{ startsAt, timeType: "service" }],
  sourceUrl: `https://services.planningcenteronline.com/plans/${id}`,
});

const planningCenterImport = (
  planId = "pco-plan-1",
  serviceTypeId = "pco-type-1",
  title = "Opening Song",
): PlanningCenterPlanImport => ({
  planLabel: "Sunday Worship",
  sourceUrl: `https://services.planningcenteronline.com/plans/${planId}`,
  serviceTypeId,
  planId,
  sections: [
    {
      sectionName: "Worship",
      rows: [
        {
          sourceOccurrenceId: "pco-item-1",
          elementType: "song",
          title,
          ledBy: "",
          startTime: "10:00",
        },
      ],
    },
  ],
  teamAssignments: [],
});

type RenderEditorProps = {
  userId?: string;
  service?: TeamService;
  occurrence?: TeamScheduleOccurrence;
  members?: TeamRosterMember[];
  positions?: TeamPosition[];
  teams?: TeamRecord[];
  canEdit?: boolean;
  initialEditing?: boolean;
  hideIdleViewFooter?: boolean;
  onBack?: () => void;
  planNavigation?: {
    onPrevious?: () => void;
    onNext?: () => void;
  };
  occurrenceSwitcher?: {
    options: { occurrenceId: string; label: string }[];
    onSelect: (occurrenceId: string) => void;
  };
  teamEquipment?: {
    rows: TeamsAssignmentSummaryRow[];
    savingMicrophoneSlot?: string | null;
    savingIemSlot?: string | null;
    onMicrophoneChange: (
      row: TeamsAssignmentSummaryRow,
      microphoneIds: string[],
    ) => void;
    onIemChange: (row: TeamsAssignmentSummaryRow, iemIds: string[]) => void;
  };
  scheduledAssignmentRows?: TeamsAssignmentSummaryRow[];
  mobileServingContent?: ReactNode;
  onPlanTimingChange?: (source: ServicePlanTimingSource | null) => void;
  templateResource?: ServicePlanTemplateResource;
  planningCenterConnected?: boolean;
  planningCenterAccountLabel?: string;
  planningCenterAccountId?: string;
  planningCenterConnectionRevision?: string;
};

const editorTree = ({
  userId = "test-user-id",
  service = oneTimeService,
  occurrence: occurrenceProp = occurrence,
  members = [],
  positions = [],
  teams = [],
  canEdit = true,
  initialEditing = false,
  hideIdleViewFooter = false,
  onBack,
  planNavigation,
  occurrenceSwitcher,
  teamEquipment,
  scheduledAssignmentRows,
  mobileServingContent,
  onPlanTimingChange,
  templateResource,
  planningCenterConnected = false,
  planningCenterAccountLabel = "Example Church",
  planningCenterAccountId = "",
  planningCenterConnectionRevision = "",
}: RenderEditorProps = {}) => {
  const globalInfo = createMockGlobalContext({ churchId: "church-1", userId });
  if (planningCenterConnected) {
    globalInfo.churchIntegrations = {
      ...globalInfo.churchIntegrations,
      planningCenter: {
        ...globalInfo.churchIntegrations.planningCenter,
        enabled: true,
        connected: true,
        accountLabel: planningCenterAccountLabel,
        accountId: planningCenterAccountId,
        connectionRevision: planningCenterConnectionRevision,
      },
    };
  }
  return (
    <GlobalInfoContext.Provider
      value={globalInfo as ContextType<typeof GlobalInfoContext>}
    >
      <RehearsalPlaybackProvider>
        <ToastProvider>
          <ServicePlanEditor
            service={service}
            occurrence={occurrenceProp}
            members={members}
            positions={positions}
            teams={teams}
            canEdit={canEdit}
            initialEditing={initialEditing}
            hideIdleViewFooter={hideIdleViewFooter}
            onBack={onBack}
            planNavigation={planNavigation}
            occurrenceSwitcher={occurrenceSwitcher}
            teamEquipment={teamEquipment}
            scheduledAssignmentRows={scheduledAssignmentRows}
            mobileServingContent={mobileServingContent}
            onPlanTimingChange={onPlanTimingChange}
            templateResource={templateResource}
          />
        </ToastProvider>
      </RehearsalPlaybackProvider>
    </GlobalInfoContext.Provider>
  );
};

const renderEditor = (props: RenderEditorProps = {}) =>
  render(editorTree(props));

const setViewportMediaQueryWidth = (width: number) => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(min-width: 1024px)" && width >= 1024,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }),
  });
};

const getShareSubmenuTrigger = () => {
  const items = screen.getAllByRole("menuitem");
  const trigger = items.find((item) => item.textContent?.trim().startsWith("Share"));
  if (!trigger) throw new Error("The compact Share menu item was not rendered.");
  return trigger;
};

const renderEditorWithDb = (
  db: PouchDB.Database,
  props: RenderEditorProps = {},
) =>
  render(
    <ControllerInfoContext.Provider value={createMockControllerContext({ db })}>
      {editorTree(props)}
    </ControllerInfoContext.Provider>,
  );

const mockPlanLayout = () =>
  jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    top: 0,
    right: 800,
    bottom: 600,
    left: 0,
    toJSON: () => ({}),
  } as DOMRect);

describe("collectServicePlanTeamNoteLabels", () => {
  it("returns sorted unique non-empty team note labels", () => {
    expect(
      collectServicePlanTeamNoteLabels([
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "el-1",
              type: "free",
              title: plainTextToRichText("One"),
              teamNotes: [
                {
                  id: "tn-1",
                  label: "Media Team",
                  note: plainTextToRichText("a"),
                },
                { id: "tn-2", label: "Band", note: plainTextToRichText("b") },
                { id: "tn-3", label: "  ", note: plainTextToRichText("c") },
                { id: "tn-4", label: "Band", note: plainTextToRichText("d") },
              ],
            },
          ],
        },
      ]),
    ).toEqual(["Band", "Media Team"]);
  });
});

describe("role note filter options", () => {
  // Behavior change: the filter lists the full roster (quiet roles included),
  // not only roles that already have notes/mics. Selecting a quiet role still
  // hides other roles' notes via the existing roleNotesFilter matchers.
  it("keeps quiet roster roles available in the filter", () => {
    const allRoles = collectServicePlanRoleNoteOptions(
      [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "el-1",
              type: "free",
              title: plainTextToRichText("One"),
              teamNotes: [
                {
                  id: "note-1",
                  scope: "role",
                  positionId: "camera",
                  label: "Media Team · Camera",
                  note: plainTextToRichText("Hold the wide shot."),
                },
              ],
            },
          ],
        },
      ],
      [
        {
          positionId: "camera",
          churchId: "church-1",
          teamId: "media",
          name: "Camera",
          icon: "camera",
        },
        {
          positionId: "lyrics",
          churchId: "church-1",
          teamId: "media",
          name: "Lyrics",
          icon: "lyrics",
        },
      ],
      [
        {
          teamId: "media",
          churchId: "church-1",
          name: "Media Team",
          memberIds: [],
        },
      ],
    );

    const filterOptions = allRoles.filter((role) =>
      roleNoteMatchesServicePlanTeam(role, ""),
    );

    expect(filterOptions.map((role) => role.positionId).sort()).toEqual([
      "camera",
      "lyrics",
    ]);
  });

  it("scopes all-role choices to the selected team", () => {
    const allRoles = [
      {
        positionId: "director",
        label: "Director",
        teamId: "media",
        teamName: "Media Team",
      },
      {
        positionId: "lead-coordinator",
        label: "Lead Coordinator",
        teamId: "coordinators",
        teamName: "Coordinators",
      },
    ];

    expect(
      allRoles.filter((role) =>
        roleNoteMatchesServicePlanTeam(role, "Coordinators"),
      ),
    ).toEqual([allRoles[1]]);
  });
});

describe("ServicePlanEditor", () => {
  // Import/autosave flows use waitFor budgets that stack under full-suite load;
  // the default 5s Jest timeout is too tight for this file when the machine is busy.
  jest.setTimeout(15_000);

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    Reflect.deleteProperty(window, "matchMedia");
    flushServicePlanRecoveryDraftWrites();
    sessionStorage.clear();
    for (const key of Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    )) {
      if (key?.startsWith("worship-sync:service-plan-draft:"))
        localStorage.removeItem(key);
      if (key?.startsWith("worshipsyncServicePlanLastUsedTemplates:"))
        localStorage.removeItem(key);
    }
    localStorage.removeItem("worshipsyncServicePlanImportSource");
    localStorage.removeItem("worshipsyncServicePublicNotesTeam");
    mockAllSongDocs = [];
    mockExtractTextFromPdfFile.mockReset();
    mockGetServicePlan.mockResolvedValue({ success: true, servicePlan: null });
    mockGetPlanningCenterPlanImport.mockResolvedValue(
      planningCenterImport() as PlanningCenterPlanImport,
    );
    mockListPlanningCenterServiceTypes.mockResolvedValue({ items: [] });
    mockListPlanningCenterPlans.mockResolvedValue({ items: [] });
    mockListPlanningCenterPlansForDate.mockResolvedValue({ items: [] });
    mockGetPublicServiceFlow.mockReset();
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [],
    });
    mockSaveServicePlanTemplate.mockResolvedValue({
      success: true,
      template: {} as never,
    });
    mockGetServicePlanAssignmentHistory.mockResolvedValue({
      success: true,
      values: [],
    });
    mockGetServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [],
      audiences: [],
    });
    mockGetServiceEquipment.mockResolvedValue({ success: true, equipment: [] });
    mockSaveServicePlanAssignmentHistory.mockResolvedValue({
      success: true,
      values: [],
    });
    mockSaveServicePlanMicrophones.mockResolvedValue({
      success: true,
      microphones: [],
      audiences: [],
    });
    mockSaveServicePlan.mockImplementation(
      async (_churchId, planKey, body) => ({
        success: true,
        servicePlan: {
          planId: `church-1::${planKey}`,
          churchId: "church-1",
          planKey,
          ...body,
        } as ServicePlan,
      }),
    );
    mockPublishServicePlan.mockResolvedValue({
      success: true,
      publicUrl: "https://www.worshipsync.net/#/services/share-token",
      servicePlan: {} as ServicePlan,
    });
    mockUnpublishServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {} as ServicePlan,
    });
    mockSendServicePlanShareEmail.mockResolvedValue({
      success: true,
      sent: 1,
      failed: 0,
      failedRecipients: [],
    });
    mockUpdateServicePlanPublicLive.mockResolvedValue({
      success: true,
      servicePlan: {} as ServicePlan,
    });
  });

  it.each(["link", "file"])(
    "requires confirmation before a native %s plan replaces existing content",
    async (source) => {
      mockGetServicePlan.mockResolvedValue({
        success: true,
        servicePlan: {
          planId: "plan-1",
          churchId: "church-1",
          planKey: "service-1@2026-07-26",
          serviceId: "service-1",
          date: "2026-07-26",
          name: "Easter Sunday",
          published: true,
          revision: 3,
          sections: [
            {
              id: "old-section",
              name: "Current",
              elements: [
                {
                  id: "old-item",
                  type: "free",
                  title: plainTextToRichText("Keep this until confirmed"),
                },
              ],
            },
          ],
        } as ServicePlan,
      });
      mockGetPublicServiceFlow.mockResolvedValue({
        service: {
          shareId: "source-share",
          title: "Source",
          startsAt: "2026-07-26T14:00:00Z",
          timezone: "UTC",
          revision: 7,
          sections: [
            {
              id: "public-section",
              title: "Imported",
              items: [
                {
                  id: "public-item",
                  title: "Public item",
                  durationSeconds: 45,
                  notes: { blocks: [] },
                },
              ],
            },
          ],
          live: { mode: "schedule" },
        },
      } as never);
      localStorage.setItem("worshipsyncServicePlanImportSource", "worshipSync");

      const user = userEvent.setup();
      renderEditor();
      await screen.findByText("Keep this until confirmed");
      if (source === "link") {
        await user.click(screen.getByRole("button", { name: /Plan actions/i }));
        await user.click(
          await screen.findByRole("menuitem", { name: /Import updates/i }),
        );
        fireEvent.change(screen.getByLabelText(/Public service-plan link/i), {
          target: {
            value: "https://www.worshipsync.net/services/source-share",
          },
        });
        await user.click(screen.getByRole("button", { name: /Import plan/i }));
      } else {
        const file = new File(["{}"], "plan.json", {
          type: "application/json",
        });
        Object.defineProperty(file, "text", {
          value: async () =>
            JSON.stringify({
              format: "worshipsync-service-plan",
              version: 1,
              sections: [
                {
                  id: "source",
                  name: "Imported",
                  elements: [
                    {
                      id: "source-item",
                      type: "free",
                      title: plainTextToRichText("Public item"),
                    },
                  ],
                },
              ],
            }),
        });
        fireEvent.change(screen.getByLabelText("WorshipSync JSON plan"), {
          target: { files: [file] },
        });
      }

      expect(
        await screen.findByRole("heading", {
          name: "Replace this plan's content?",
        }),
      ).toBeInTheDocument();
      expect(screen.getByText("Keep this until confirmed")).toBeInTheDocument();
      expect(mockGetPublicServiceFlow.mock.calls).toEqual(
        source === "link" ? [["source-share"]] : [],
      );
      await user.click(
        screen.getByRole("button", { name: /Replace content/i }),
      );
      expect(await screen.findByDisplayValue("Imported")).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Replace this plan's content?" }),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    ["link", "loading edit"],
    ["file", "loading edit"],
    ["link", "confirmation edit"],
    ["file", "confirmation edit"],
    ["link", "loading switch"],
    ["file", "loading switch"],
    ["link", "confirmation switch"],
    ["file", "confirmation switch"],
  ])("protects native %s imports across a %s", async (source, boundary) => {
    const currentPlan: ServicePlan = {
      planId: "plan-1",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Sunday",
      sections: [
        {
          id: "section",
          name: "Worship",
          elements: [
            {
              id: "item",
              type: "free",
              title: plainTextToRichText("Current item"),
              durationSeconds: 300,
            },
          ],
        },
      ],
    };
    mockGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: currentPlan })
      .mockResolvedValue({
        success: true,
        servicePlan: {
          ...currentPlan,
          planId: "plan-2",
          planKey: "service-1@2026-08-02",
          date: "2026-08-02",
          sections: [
            {
              ...currentPlan.sections[0],
              elements: [
                {
                  ...currentPlan.sections[0].elements[0],
                  title: plainTextToRichText("Upcoming item"),
                },
              ],
            },
          ],
        },
      });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const importedTitle = "Stale imported item";
    mockGetPublicServiceFlow.mockReturnValue(
      gate.then(() => ({
        service: {
          shareId: "source",
          title: "Source",
          startsAt: occurrence.startsAt,
          timezone: "UTC",
          revision: 1,
          sections: [
            {
              id: "source",
              title: "Imported",
              items: [
                {
                  id: "source-item",
                  title: importedTitle,
                  durationSeconds: 45,
                  notes: { blocks: [] },
                },
              ],
            },
          ],
          live: { mode: "schedule" },
        },
      })) as never,
    );
    const file = new File(["{}"], "plan.json", { type: "application/json" });
    Object.defineProperty(file, "text", {
      value: () =>
        gate.then(() =>
          JSON.stringify({
            format: "worshipsync-service-plan",
            version: 1,
            sections: [
              {
                id: "source",
                name: "Imported",
                elements: [
                  {
                    id: "source-item",
                    type: "free",
                    title: plainTextToRichText(importedTitle),
                  },
                ],
              },
            ],
          }),
        ),
    });
    localStorage.setItem("worshipsyncServicePlanImportSource", "worshipSync");
    const user = userEvent.setup();
    const view = renderEditor({ initialEditing: true });
    await screen.findByLabelText(/^Duration/i);
    if (source === "link") {
      await user.click(screen.getByRole("button", { name: /Plan actions/i }));
      await user.click(
        await screen.findByRole("menuitem", { name: /Import updates/i }),
      );
      fireEvent.change(screen.getByLabelText(/Public service-plan link/i), {
        target: { value: "https://www.worshipsync.net/services/source" },
      });
      await user.click(screen.getByRole("button", { name: /Import plan/i }));
    } else {
      fireEvent.change(screen.getByLabelText("WorshipSync JSON plan"), {
        target: { files: [file] },
      });
    }
    if (boundary.startsWith("confirmation")) {
      await act(async () => {
        finish();
      });
      await screen.findByRole("heading", {
        name: "Replace this plan's content?",
      });
    }
    if (boundary.endsWith("switch")) {
      view.rerender(editorTree({ occurrence: nextOccurrence }));
      await screen.findByText("Upcoming item");
    } else {
      const duration = screen.getByLabelText(/^Duration/i);
      fireEvent.change(duration, { target: { value: "20" } });
      fireEvent.blur(duration);
    }
    if (boundary.startsWith("loading"))
      await act(async () => {
        finish();
      });
    if (boundary === "confirmation edit")
      await user.click(
        screen.getByRole("button", { name: /Replace content/i }),
      );
    expect(
      screen.queryByRole("heading", { name: "Replace this plan's content?" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(importedTitle)).not.toBeInTheDocument();
    const switched = boundary.endsWith("switch");
    if (!switched)
      await screen.findByText(
        "The plan changed. Import it again to review the latest draft.",
      );
    expect(Boolean(screen.queryByText("Upcoming item"))).toBe(switched);
    expect(Boolean(screen.queryByDisplayValue("20 min"))).toBe(!switched);
    const savedElements = mockSaveServicePlan.mock.calls
      .flatMap(([, , body]) => body.sections ?? [])
      .flatMap((section) => section.elements);
    expect(
      savedElements.some(
        (element) => richTextToPlainText(element.title) === importedTitle,
      ),
    ).toBe(false);
  });

  it.each(["link", "file"])(
    "keeps the current plan's import pending after a stale %s completion",
    async (source) => {
      const plan: ServicePlan = {
        planId: "a",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Sunday",
        sections: [
          {
            id: "section",
            name: "Worship",
            elements: [
              {
                id: "item",
                type: "free",
                title: plainTextToRichText("Current item"),
              },
            ],
          },
        ],
      };
      mockGetServicePlan
        .mockResolvedValueOnce({ success: true, servicePlan: plan })
        .mockResolvedValue({
          success: true,
          servicePlan: {
            ...plan,
            planId: "b",
            planKey: "service-1@2026-08-02",
            date: "2026-08-02",
          },
        });
      let rejectOld!: (error: Error) => void;
      const oldRead = new Promise<string>((_resolve, reject) => {
        rejectOld = reject;
      });
      const pendingCurrentRead = new Promise<never>(() => undefined);
      mockGetPublicServiceFlow
        .mockReturnValueOnce(oldRead as never)
        .mockReturnValue(pendingCurrentRead);
      localStorage.setItem("worshipsyncServicePlanImportSource", "worshipSync");
      const user = userEvent.setup();
      const view = renderEditor();
      await screen.findByText("Current item");
      const startLink = async () => {
        await user.click(screen.getByRole("button", { name: /Plan actions/i }));
        await user.click(
          await screen.findByRole("menuitem", { name: /Import updates/i }),
        );
        fireEvent.change(screen.getByLabelText(/Public service-plan link/i), {
          target: { value: "https://www.worshipsync.net/services/source" },
        });
        await user.click(screen.getByRole("button", { name: /Import plan/i }));
      };
      if (source === "link") await startLink();
      else {
        const file = new File(["{}"], "slow.json", {
          type: "application/json",
        });
        Object.defineProperty(file, "text", { value: () => oldRead });
        fireEvent.change(screen.getByLabelText("WorshipSync JSON plan"), {
          target: { files: [file] },
        });
        mockGetPublicServiceFlow
          .mockReset()
          .mockReturnValue(pendingCurrentRead);
      }
      view.rerender(editorTree({ occurrence: nextOccurrence }));
      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(2));
      await screen.findByText("Current item");
      await startLink();
      expect(screen.getByRole("button", { name: /Importing/ })).toBeDisabled();
      await act(async () => {
        rejectOld(new Error("Previous plan download failed"));
      });
      expect(screen.getByRole("button", { name: /Importing/ })).toBeDisabled();
      expect(
        screen.queryByText(/Previous plan download failed/),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("Imported WorshipSync plan. Review the content."),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    ["link", false],
    ["file", false],
    ["link", true],
    ["file", true],
  ] as const)(
    "protects direct native %s imports into an empty draft (edited: %s)",
    async (source, editDuringLoad) => {
      const importedSections = [
        {
          id: "source",
          name: "Imported",
          elements: [
            {
              id: "source-item",
              type: "free",
              title: plainTextToRichText("New imported item"),
            },
          ],
        },
      ];
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      mockGetPublicServiceFlow.mockReturnValue(
        gate.then(() => ({
          service: {
            shareId: "source",
            title: "Source",
            startsAt: occurrence.startsAt,
            timezone: "UTC",
            revision: 1,
            sections: [
              {
                id: "source",
                title: "Imported",
                items: [
                  {
                    id: "source-item",
                    title: "New imported item",
                    durationSeconds: 45,
                    notes: { blocks: [] },
                  },
                ],
              },
            ],
            live: { mode: "schedule" },
          },
        })) as never,
      );
      localStorage.setItem("worshipsyncServicePlanImportSource", "worshipSync");
      const user = userEvent.setup();
      renderEditor();
      await user.click(
        await screen.findByRole("button", { name: /Start from scratch/i }),
      );
      if (source === "file") {
        const file = new File(["{}"], "plan.json", {
          type: "application/json",
        });
        Object.defineProperty(file, "text", {
          value: () =>
            gate.then(() =>
              JSON.stringify({
                format: "worshipsync-service-plan",
                version: 1,
                sections: importedSections,
              }),
            ),
        });
        fireEvent.change(screen.getByLabelText("WorshipSync JSON plan"), {
          target: { files: [file] },
        });
      } else {
        await user.click(screen.getByRole("button", { name: /Plan actions/i }));
        await user.click(
          await screen.findByRole("menuitem", { name: /Import updates/i }),
        );
        fireEvent.change(screen.getByLabelText(/Public service-plan link/i), {
          target: { value: "https://www.worshipsync.net/services/source" },
        });
        await user.click(screen.getByRole("button", { name: /Import plan/i }));
      }
      if (editDuringLoad) {
        const name = screen.getByDisplayValue("Service");
        fireEvent.change(name, { target: { value: "Edited empty draft" } });
        fireEvent.blur(name);
      }
      await act(async () => {
        finish();
      });
      expect(
        await screen.findByDisplayValue(
          editDuringLoad ? "Edited empty draft" : "Imported",
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "Replace this plan's content?" }),
      ).not.toBeInTheDocument();
      expect(
        await screen.findByText(
          editDuringLoad
            ? "The plan changed. Import it again to review the latest draft."
            : "Imported WorshipSync plan. Review the content.",
        ),
      ).toBeInTheDocument();
    },
  );

  it("autosaves the canonical church-local plan date across a UTC date boundary", async () => {
    const localSaturdayOccurrence: TeamScheduleOccurrence = {
      ...occurrence,
      occurrenceId: "service-1@2026-10-04T03:30:00.000Z",
      serviceId: "service-1",
      startsAt: "2026-10-04T03:30:00.000Z",
      serviceDate: "2026-10-03",
    };
    const user = userEvent.setup();
    renderEditor({ occurrence: localSaturdayOccurrence });
    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );
    await waitFor(
      () =>
        expect(mockSaveServicePlan).toHaveBeenCalledWith(
          "church-1",
          "service-1@2026-10-03",
          expect.anything(),
        ),
      { timeout: 2_500 },
    );
    const [, planKey, body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(planKey).toBe("service-1@2026-10-03");
    expect(body.date).toBe("2026-10-03");
    expect(body.startsAt).toBe("2026-10-04T03:30:00.000Z");
    expect(localSaturdayOccurrence.occurrenceId).toBe(
      "service-1@2026-10-04T03:30:00.000Z",
    );
  });

  describe("Equipment tab", () => {
    const microphoneTeam: TeamRecord = {
      teamId: "team-1",
      churchId: "church-1",
      name: "Worship",
      memberIds: [],
      usesMicrophoneAssignments: true,
    };

    const scheduledRow: TeamsAssignmentSummaryRow = {
      teamId: "team-1",
      teamName: "Worship",
      scheduleId: "schedule-1",
      occurrenceId: occurrence.occurrenceId,
      positionId: "position-vocal",
      positionName: "Vocal",
      columnKey: "position-vocal::0",
      slotLabel: "Vocal 1",
      memberName: "Avery Stone",
      canNotify: true,
      microphoneIds: [],
    };

    const withCatalog = () => {
      mockGetServicePlanMicrophones.mockResolvedValue({
        success: true,
        microphones: [
          { id: "mic-lead", name: "Lead", type: "Handheld", color: "#22d3ee" },
        ],
        audiences: [],
      });
      mockGetServiceEquipment.mockResolvedValue({
        success: true,
        equipment: [
          {
            id: "iem-black",
            category: "iem",
            name: "Black",
            subtype: "wireless-beltpack",
          },
        ],
      });
    };

    it("allocates a microphone to a scheduled role away from the running order", async () => {
      const user = userEvent.setup();
      const onChange = jest.fn();
      withCatalog();

      renderEditor({
        teams: [microphoneTeam],
        teamEquipment: {
          rows: [scheduledRow],
          onMicrophoneChange: onChange,
          onIemChange: jest.fn(),
        },
      });

      await user.click(
        await screen.findByRole("tab", { name: /Equipment assignments/i }),
      );
      expect(screen.getAllByRole("tab")).toHaveLength(3);
      expect(
        screen.queryByRole("tab", { name: /Who's serving/i }),
      ).not.toBeInTheDocument();
      // The picker identifies both the scheduled person and role, so duplicate
      // role slots are unambiguous during live setup.
      const microphoneSelect = await screen.findByRole("combobox", {
        name: /Microphone for Avery Stone \(Vocal 1\)/i,
      });

      await user.click(microphoneSelect);
      await user.click(await screen.findByRole("option", { name: /Lead/i }));

      expect(onChange).toHaveBeenCalledWith(scheduledRow, ["mic-lead"]);
    });

    it("shows IEM assignments for an IEM-only team", async () => {
      const user = userEvent.setup();
      const onIemChange = jest.fn();
      const iemTeam = {
        ...microphoneTeam,
        usesMicrophoneAssignments: false,
        usesIemAssignments: true,
      };
      withCatalog();

      renderEditor({
        teams: [iemTeam],
        teamEquipment: {
          rows: [{ ...scheduledRow, microphoneIds: [], iemIds: [] }],
          onMicrophoneChange: jest.fn(),
          onIemChange,
        },
      });

      await user.click(
        await screen.findByRole("tab", { name: /Equipment assignments/i }),
      );
      const iemSelect = await screen.findByRole("combobox", {
        name: /Microphone for Avery Stone \(Vocal 1\) IEM/i,
      });
      await user.click(iemSelect);
      await user.click(await screen.findByRole("option", { name: /Black/i }));

      expect(onIemChange).toHaveBeenCalledWith(
        expect.objectContaining({ columnKey: "position-vocal::0" }),
        ["iem-black"],
      );
    });

    it("keeps Mics available with guidance when no scheduled role can hold one", async () => {
      const user = userEvent.setup();
      withCatalog();

      // Same rows, but the team never opted into microphone assignments.
      renderEditor({
        teams: [{ ...microphoneTeam, usesMicrophoneAssignments: false }],
        teamEquipment: {
          rows: [scheduledRow],
          onMicrophoneChange: jest.fn(),
          onIemChange: jest.fn(),
        },
      });

      expect(
        await screen.findByRole("button", { name: /Start from scratch/i }),
      ).toBeInTheDocument();
      await user.click(
        await screen.findByRole("tab", { name: /Equipment assignments/i }),
      );
      expect(
        screen.getByText(
          /No scheduled roles for teams that use equipment yet/i,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("tab", { name: /Order of service/i }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("tab", { name: /Rehearse/i }),
      ).toBeInTheDocument();
    });
  });

  describe("Service summary", () => {
    const openPlan = () => {
      mockGetServicePlan.mockResolvedValue({
        success: true,
        servicePlan: {
          planId: "church-1::service-1@2026-07-26",
          churchId: "church-1",
          planKey: "service-1@2026-07-26",
          serviceId: "service-1",
          date: "2026-07-26",
          name: "Easter Sunday",
          sections: [
            {
              id: "section-1",
              name: "Worship",
              elements: [
                {
                  id: "el-1",
                  type: "song",
                  title: plainTextToRichText("Living Hope"),
                },
              ],
            },
          ],
        },
      });
    };

    const emptySlot: TeamsAssignmentSummaryRow = {
      teamId: "team-1",
      teamName: "Worship",
      scheduleId: "schedule-1",
      occurrenceId: occurrence.occurrenceId,
      positionId: "position-vocal",
      positionName: "Vocal",
      columnKey: "position-vocal::0",
      slotLabel: "Vocal 1",
      memberName: null,
      canNotify: null,
      microphoneIds: [],
    };

    it("hides the summary when there are no scheduled assignment rows", async () => {
      openPlan();
      renderEditor();

      expect(
        await screen.findByRole("button", {
          name: "View full name: Living Hope",
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByLabelText("Service summary"),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/filled/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/responses/i)).not.toBeInTheDocument();
    });

    it("shows fill progress for empty scheduled slots without a useless 0/0 responses count", async () => {
      openPlan();
      renderEditor({ scheduledAssignmentRows: [emptySlot] });

      const summary = await screen.findByLabelText("Service summary");
      expect(within(summary).getByText("0/1 filled")).toBeInTheDocument();
      expect(within(summary).queryByText(/responses/i)).not.toBeInTheDocument();
      expect(
        within(summary).queryByRole("button", { name: /^Details$/i }),
      ).not.toBeInTheDocument();
    });

    it("shows response progress once scheduled slots are filled", async () => {
      openPlan();
      renderEditor({
        teams: [
          {
            teamId: "team-1",
            churchId: "church-1",
            name: "Worship",
            memberIds: [],
            usesMicrophoneAssignments: true,
          },
        ],
        scheduledAssignmentRows: [
          {
            ...emptySlot,
            memberId: "member-1",
            memberName: "Avery Stone",
            response: "accepted",
          },
        ],
      });

      const summary = await screen.findByLabelText("Service summary");
      expect(within(summary).getByText("1/1 filled")).toBeInTheDocument();
      expect(within(summary).getByText("1/1 responses")).toBeInTheDocument();
    });

    it("shows mic coverage under Details when filled people can hold microphones", async () => {
      const user = userEvent.setup();
      openPlan();
      renderEditor({
        teams: [
          {
            teamId: "team-1",
            churchId: "church-1",
            name: "Worship",
            memberIds: [],
            usesMicrophoneAssignments: true,
          },
        ],
        scheduledAssignmentRows: [
          {
            ...emptySlot,
            memberId: "member-1",
            memberName: "Avery Stone",
            microphoneIds: ["mic-lead"],
          },
        ],
        teamEquipment: {
          rows: [
            {
              ...emptySlot,
              memberId: "member-1",
              memberName: "Avery Stone",
              microphoneIds: ["mic-lead"],
            },
          ],
          onMicrophoneChange: jest.fn(),
          onIemChange: jest.fn(),
        },
      });

      const summary = await screen.findByLabelText("Service summary");
      const details = within(summary).getByRole("button", {
        name: /^Details$/i,
      });
      expect(details).toHaveAttribute("data-slot", "button");
      expect(details).toHaveAttribute("data-variant", "none");
      expect(details).toHaveAttribute("aria-expanded", "false");
      await user.click(details);
      expect(
        within(summary).getByText("Mics: 1/1 assigned"),
      ).toBeInTheDocument();
      const hideDetails = within(summary).getByRole("button", {
        name: "Hide details",
      });
      expect(hideDetails).toHaveAttribute("aria-expanded", "true");
      await user.click(hideDetails);
      expect(
        within(summary).queryByText("Mics: 1/1 assigned"),
      ).not.toBeInTheDocument();
    });

    it("shows IEM coverage independently for IEM-capable roles", async () => {
      const user = userEvent.setup();
      openPlan();
      renderEditor({
        teams: [
          {
            teamId: "team-1",
            churchId: "church-1",
            name: "Monitors",
            memberIds: [],
            usesIemAssignments: true,
          },
        ],
        scheduledAssignmentRows: [
          {
            ...emptySlot,
            memberId: "member-1",
            memberName: "Avery Stone",
            iemIds: ["iem-black"],
          },
        ],
        teamEquipment: {
          rows: [
            {
              ...emptySlot,
              memberId: "member-1",
              memberName: "Avery Stone",
              iemIds: ["iem-black"],
            },
          ],
          onMicrophoneChange: jest.fn(),
          onIemChange: jest.fn(),
        },
      });

      const summary = await screen.findByLabelText("Service summary");
      await user.click(
        within(summary).getByRole("button", { name: /^Details$/i }),
      );
      expect(
        within(summary).getByText("IEMs: 1/1 assigned"),
      ).toBeInTheDocument();
      expect(within(summary).queryByText(/^Mics:/i)).not.toBeInTheDocument();
    });
  });

  it("shows the rehearsal collection and opens full song details", async () => {
    const user = userEvent.setup();
    mockAllSongDocs = [
      {
        _id: "song-1",
        name: "Living Hope",
        type: "song",
        selectedArrangement: 0,
        arrangements: [],
        slides: [],
        shouldSendTo: { projector: true, monitor: true, stream: true },
        songLinks: [
          {
            id: "link-1",
            label: "Tutorial",
            url: "https://example.com/tutorial",
          },
        ],
        songAudio: {
          id: "audio-1",
          key: "churches/church-1/songs/song-1/audio-1.mp3",
          fileName: "living-hope.mp3",
          contentType: "audio/mpeg",
          sizeBytes: 3_524_633,
          uploadedAt: "2026-08-06T12:00:00.000Z",
        },
      },
    ];
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "plan-1",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "element-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                songRefs: [
                  {
                    kind: "library",
                    songId: "song-1",
                    songName: "Living Hope",
                  },
                ],
              },
            ],
          },
        ],
      } as ServicePlan,
    });

    renderEditor();
    await user.click(await screen.findByRole("tab", { name: "Rehearse" }));

    const setlist = await screen.findByRole("region", {
      name: "Rehearse songs",
    });
    expect(
      within(setlist).getByRole("link", { name: /Tutorial/i }),
    ).toHaveAttribute("href", "https://example.com/tutorial");
    expect(
      within(setlist).getByRole("button", { name: "Play Living Hope" }),
    ).toBeInTheDocument();
    expect(
      within(setlist).queryByRole("button", { name: "Download" }),
    ).not.toBeInTheDocument();

    await user.click(
      within(setlist).getByRole("button", {
        name: /View song details for Living Hope/i,
      }),
    );
    expect(
      await screen.findByText(/Song details.*Living Hope/i),
    ).toBeInTheDocument();
  });

  it("saves a YouTube link through the repository and canonicalizes legacy song slides", async () => {
    mockSearchYouTubeVideos.mockResolvedValue({
      query: "Living Hope",
      cached: false,
      results: [
        {
          videoId: "abcdefghijk",
          title: "Living Hope (Official Video)",
          channelName: "Phil Wickham",
          thumbnail: "https://img.youtube.com/vi/abcdefghijk/default.jpg",
          description: "Official music video",
          watchUrl: "https://www.youtube.com/watch?v=abcdefghijk",
        },
      ],
    });
    const legacySong = {
      _id: "song-legacy",
      _rev: "1-legacy",
      type: "song",
      name: "Living Hope",
      selectedArrangement: 0,
      slides: [
        {
          id: "legacy-slide",
          type: "Verse",
          name: "Verse 1",
          boxes: [
            { id: "legacy-box", words: "Lyrics", width: 1920, height: 1080 },
          ],
          monitorCurrentBandBoxes: [{ id: "current-clone", fontSize: 31 }],
          monitorNextBandBoxes: [{ id: "next-clone", fontSize: 28 }],
        },
      ],
      monitorLayout: { currentFontSizePx: 31, nextFontSizePx: 28 },
      arrangements: [
        {
          id: "arr-1",
          name: "Master",
          formattedLyrics: [],
          songOrder: [],
          slides: [],
        },
      ],
      shouldSendTo: { projector: true, monitor: true, stream: true },
    };
    const missing = () =>
      Object.assign(new Error("missing"), {
        status: 404,
        name: "not_found",
      });
    const put = jest.fn(async (_document: Record<string, unknown>) => ({
      ok: true,
      id: legacySong._id,
      rev: "2-canonical",
    }));
    const db = {
      get: jest.fn(async (id: string) => {
        if (id === "allItems") return { _id: "allItems", items: [] };
        if (id === legacySong._id) return legacySong;
        throw missing();
      }),
      put,
    } as unknown as PouchDB.Database;
    mockAllSongDocs = [legacySong];
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "plan-youtube",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "element-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                songRef: {
                  kind: "library",
                  songId: legacySong._id,
                  songName: legacySong.name,
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditorWithDb(db);
    await user.click(await screen.findByRole("tab", { name: "Rehearse" }));
    const setlist = await screen.findByRole("region", {
      name: "Rehearse songs",
    });
    await user.click(
      within(setlist).getByRole("button", { name: "Find video" }),
    );
    await screen.findByText("Living Hope (Official Video)");
    await user.click(screen.getByRole("button", { name: "Link video" }));

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const persisted = put.mock.calls[0][0];
    const persistedArrangements = persisted.arrangements as Array<
      Record<string, unknown>
    >;
    expect(persisted.songLinks).toEqual([
      expect.objectContaining({
        label: "YouTube",
        url: "https://www.youtube.com/watch?v=abcdefghijk",
      }),
    ]);
    expect(persisted).not.toHaveProperty("slides");
    expect(persisted).not.toHaveProperty("monitorLayout");
    expect(persistedArrangements).toEqual([
      expect.objectContaining({
        id: "arr-1",
        monitorLayout: { currentFontSizePx: 31, nextFontSizePx: 28 },
        slides: [expect.objectContaining({ id: "legacy-slide" })],
      }),
    ]);
    const persistedSlides = persistedArrangements[0].slides as Array<
      Record<string, unknown>
    >;
    expect(persistedSlides[0]).not.toHaveProperty("monitorCurrentBandBoxes");
    expect(persistedSlides[0]).not.toHaveProperty("monitorNextBandBoxes");
  });

  it("offers to start from scratch for an occurrence with no plan yet", async () => {
    renderEditor();
    expect(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    ).toBeInTheDocument();
  });

  it("publishes draft timing changes to the embedding surface", async () => {
    const user = userEvent.setup();
    const onPlanTimingChange = jest.fn();
    renderEditor({ onPlanTimingChange });

    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );

    await waitFor(() => {
      expect(onPlanTimingChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          planKey: "service-1@2026-07-26",
          startsAt: occurrence.startsAt,
          sections: expect.any(Array),
        }),
      );
    });
  });

  // The Controller workspace picks the occurrence itself and has no Plans list
  // to go back to, so the switch has to be reachable from the plan's own menu —
  // including on a service with no plan saved yet, or the operator is stuck.
  // Drill-in (not a side submenu) keeps the picker on-screen on narrow viewports.
  it("switches to another occurrence from the plan actions menu", async () => {
    const user = userEvent.setup();
    const onSelect = jest.fn();

    renderEditor({
      occurrenceSwitcher: {
        options: [
          {
            occurrenceId: occurrence.occurrenceId,
            label: "Easter Sunday · Sun, Jul 26, 2:00 PM",
          },
          {
            occurrenceId: "service-2@2026-07-29T23:00:00.000Z",
            label: "Midweek · Wed, Jul 29, 7:00 PM",
          },
        ],
        onSelect,
      },
    });

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Switch service/i }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: /Midweek/i }),
    );

    expect(onSelect).toHaveBeenCalledWith("service-2@2026-07-29T23:00:00.000Z");
  });

  it("leaves the plan actions menu alone when there is nothing to switch to", async () => {
    renderEditor({
      occurrenceSwitcher: {
        options: [
          {
            occurrenceId: occurrence.occurrenceId,
            label: "Easter Sunday · Sun, Jul 26, 2:00 PM",
          },
        ],
        onSelect: jest.fn(),
      },
    });

    expect(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Plan actions/i }),
    ).not.toBeInTheDocument();
  });

  // Notes uses a drill-in panel so filters stay fully visible at the viewport edge.
  it("opens role notes as a drill-in panel in the plan actions menu", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                teamNotes: [
                  {
                    id: "rn-1",
                    scope: "role",
                    positionId: "camera",
                    label: "Media Team · Camera",
                    note: plainTextToRichText("Hold the wide shot."),
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({
      positions: [
        {
          positionId: "camera",
          churchId: "church-1",
          teamId: "media",
          name: "Camera",
        },
      ],
      teams: [
        {
          teamId: "media",
          churchId: "church-1",
          name: "Media Team",
          memberIds: [],
        },
      ],
    });

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /^Notes:/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Filter by role/i }),
    );

    expect(
      screen.getByRole("textbox", { name: /Search roles/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^All roles$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: /^Back$/i }));
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: /Filter by role/i }));
    await user.click(
      within(screen.getByRole("region", { name: "Role options" })).getByRole("button", {
        name: "Camera",
      }),
    );
    const roleIndicator = await screen.findByRole("button", {
      name: "Open Notes filters: Notes filtered by role: Camera",
    });
    expect(roleIndicator).toHaveAttribute(
      "title",
      "Notes filtered by role: Camera",
    );
    await user.click(roleIndicator);
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by role: Camera",
    }));
    expect(screen.queryByRole("button", { name: /^Open Notes filters:/i }))
      .not.toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePublicNotesTeam")).toBeNull();
  });

  it("shows previous and next plan controls in the chrome when navigation is provided", async () => {
    const user = userEvent.setup();
    const onPrevious = jest.fn();
    const onNext = jest.fn();
    const onBack = jest.fn();

    renderEditor({
      onBack,
      planNavigation: { onPrevious, onNext },
    });

    expect(
      await screen.findByRole("button", { name: /Back to Plans/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: /Plan navigation/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Previous plan/i }));
    await user.click(screen.getByRole("button", { name: /Next plan/i }));
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it.each([320, 375, 390, 430, 768, 900])(
    "hides plan navigation in mobile edit mode at %ipx and restores it on Done",
    async (width) => {
      setViewportMediaQueryWidth(width);
      mockGetServicePlan.mockResolvedValue({
        success: true,
        servicePlan: planWithTwoSections,
      });
      const user = userEvent.setup();
      renderEditor({
        onBack: jest.fn(),
        planNavigation: { onPrevious: jest.fn(), onNext: jest.fn() },
      });

      expect(await screen.findByRole("group", { name: "Plan navigation" }))
        .toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
      expect(screen.queryByRole("group", { name: "Plan navigation" }))
        .not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Previous plan" }))
        .not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Done" }));
      expect(await screen.findByRole("group", { name: "Plan navigation" }))
        .toBeInTheDocument();
    },
  );

  it("hides navigation when a mobile entry point opens directly in edit mode", async () => {
    setViewportMediaQueryWidth(390);
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    renderEditor({
      initialEditing: true,
      onBack: jest.fn(),
      planNavigation: { onPrevious: jest.fn(), onNext: jest.fn() },
    });

    expect(await screen.findByRole("button", { name: "Done" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Plan navigation" }))
      .not.toBeInTheDocument();
  });

  it("preserves plan navigation while editing on desktop", async () => {
    setViewportMediaQueryWidth(1024);
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    const user = userEvent.setup();
    renderEditor({
      onBack: jest.fn(),
      planNavigation: { onPrevious: jest.fn(), onNext: jest.fn() },
    });

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("group", { name: "Plan navigation" }))
      .toBeInTheDocument();
  });

  it("disables a missing previous or next plan neighbor in the chrome", async () => {
    renderEditor({
      onBack: jest.fn(),
      planNavigation: { onNext: jest.fn() },
    });

    expect(
      await screen.findByRole("button", { name: /Previous plan/i }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /Next plan/i })).toBeEnabled();
  });

  it("autosaves a new draft after the editor pauses", async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );

    await waitFor(
      () => {
        expect(mockSaveServicePlan).toHaveBeenCalledWith(
          "church-1",
          "service-1@2026-07-26",
          expect.objectContaining({ baseRevision: 0 }),
        );
      },
      { timeout: 2_500 },
    );
  });

  it("saves the next edit against the revision the server returned", async () => {
    const user = userEvent.setup();
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 4,
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free",
                title: plainTextToRichText("Living Hope"),
              },
            ],
          },
        ],
      },
    });
    mockSaveServicePlan.mockImplementation(
      async (_churchId, planKey, body) => ({
        success: true,
        servicePlan: {
          planId: `church-1::${planKey}`,
          churchId: "church-1",
          planKey,
          ...body,
          revision: (body.baseRevision ?? 0) + 1,
        } as ServicePlan,
      }),
    );

    renderEditor();
    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    const title = await screen.findByLabelText(/^Title/i);
    await user.type(title, "!");
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(1), {
      timeout: 2_500,
    });
    expect(mockSaveServicePlan.mock.calls[0][2]).toEqual(
      expect.objectContaining({ baseRevision: 4 }),
    );

    await user.type(title, "!");
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(2), {
      timeout: 2_500,
    });
    expect(mockSaveServicePlan.mock.calls[1][2]).toEqual(
      expect.objectContaining({ baseRevision: 5 }),
    );
  });

  it("does not send the previous plan's revision after prev/next onto a lower-revision plan", async () => {
    const user = userEvent.setup();
    const sundayPlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 50,
      sections: [
        {
          id: "section-sunday",
          name: "Worship",
          elements: [
            {
              id: "el-sunday",
              type: "free" as const,
              title: plainTextToRichText("Sunday item"),
            },
          ],
        },
      ],
    };
    const nextWeekPlan = {
      planId: "church-1::service-1@2026-08-02",
      churchId: "church-1",
      planKey: "service-1@2026-08-02",
      serviceId: "service-1",
      date: "2026-08-02",
      name: "Easter Sunday",
      revision: 3,
      sections: [
        {
          id: "section-next",
          name: "Worship",
          elements: [
            {
              id: "el-next",
              type: "free" as const,
              title: plainTextToRichText("Next week item"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockImplementation(async (_churchId, planKey) => ({
      success: true,
      servicePlan: planKey === nextWeekPlan.planKey ? nextWeekPlan : sundayPlan,
    }));
    mockSaveServicePlan.mockImplementation(
      async (_churchId, planKey, body) => ({
        success: true,
        servicePlan: {
          planId: `church-1::${planKey}`,
          churchId: "church-1",
          planKey,
          ...body,
          revision: (body.baseRevision ?? 0) + 1,
        } as ServicePlan,
      }),
    );

    const view = renderEditor();
    expect(
      await screen.findByRole("button", {
        name: "View full name: Sunday item",
      }),
    ).toBeInTheDocument();

    view.rerender(
      editorTree({
        occurrence: nextOccurrence,
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "View full name: Next week item",
      }),
    ).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.type(await screen.findByLabelText(/^Title/i), "!");
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(1), {
      timeout: 2_500,
    });
    expect(mockSaveServicePlan).toHaveBeenCalledWith(
      "church-1",
      "service-1@2026-08-02",
      expect.objectContaining({ baseRevision: 3 }),
    );
    expect(mockSaveServicePlan.mock.calls[0][2].baseRevision).not.toBe(50);
  });

  it("offers field review only for a concurrent-edit conflict", async () => {
    const user = userEvent.setup();
    const latestPlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Their version",
      revision: 9,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "el-1",
              type: "free" as const,
              title: plainTextToRichText("Their item"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        ...latestPlan,
        name: "Easter Sunday",
        revision: 8,
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free" as const,
                title: plainTextToRichText("Our item"),
              },
            ],
          },
        ],
      },
    });
    mockSaveServicePlan.mockRejectedValueOnce(
      new AuthApiError("Conflict", {
        status: 409,
        details: { servicePlan: latestPlan },
      }),
    );

    renderEditor();
    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.type(await screen.findByLabelText(/^Title/i), "!");

    expect(
      await screen.findByText("Plan changed elsewhere", undefined, {
        timeout: 2_500,
      }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "Review plan changes" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Their item/).length).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", {
        name: "Use latest and discard local changes",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByDisplayValue("Our item!")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review changes" }));
    expect(
      await screen.findByRole("dialog", { name: "Review plan changes" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Use latest and discard local changes",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /^Local/ })[0]);
    let resolveLatest!: (
      value: Awaited<ReturnType<typeof getServicePlan>>,
    ) => void;
    mockGetServicePlan.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLatest = resolve;
      }),
    );
    await user.click(screen.getByRole("button", { name: "Apply merged plan" }));
    expect(
      await screen.findByRole("button", { name: "Checking latest…" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Review plan changes" }),
      ).not.toBeInTheDocument(),
    );
    await act(async () => {
      resolveLatest({
        success: true,
        servicePlan: {
          ...latestPlan,
          revision: 10,
          sections: [
            {
              id: "section-1",
              name: "Worship",
              elements: [
                {
                  id: "el-1",
                  type: "free",
                  title: plainTextToRichText("Stale response"),
                },
              ],
            },
          ],
        },
      });
    });
    expect(screen.queryByText("Stale response")).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Our item!")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review changes" }));
    expect(
      await screen.findByRole("dialog", { name: "Review plan changes" }),
    ).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /^Local/ })[0]);
    mockGetServicePlan.mockResolvedValueOnce({
      success: true,
      servicePlan: {
        ...latestPlan,
        revision: 10,
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free",
                title: plainTextToRichText("Newest item"),
              },
            ],
          },
        ],
      },
    });
    await user.click(screen.getByRole("button", { name: "Apply merged plan" }));
    expect(await screen.findByText("Newest item")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply merged plan" }),
    ).toBeDisabled();

    await user.click(screen.getAllByRole("button", { name: /^Local/ })[0]);
    mockSaveServicePlan.mockRejectedValueOnce(
      new Error("temporary network failure"),
    );
    await user.click(screen.getByRole("button", { name: "Apply merged plan" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Review plan changes" }),
      ).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByText("Retrying save…", undefined, { timeout: 4_000 }),
    ).toBeInTheDocument();
    expect(
      readServicePlanRecoveryDraft(
        "test-user-id",
        "church-1",
        latestPlan.planKey,
      ),
    ).not.toBeNull();
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(3), {
      timeout: 8_000,
    });
    await waitFor(() => {
      expect(
        readServicePlanRecoveryDraft(
          "test-user-id",
          "church-1",
          latestPlan.planKey,
        ),
      ).toBeNull();
    });
  });

  it("does not offer Reload latest after a generic save failure", async () => {
    const user = userEvent.setup();
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 4,
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free" as const,
                title: plainTextToRichText("Living Hope"),
              },
            ],
          },
        ],
      },
    });
    mockSaveServicePlan.mockRejectedValue(new Error("500"));

    renderEditor();
    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.type(await screen.findByLabelText(/^Title/i), "!");

    expect(
      await screen.findByText("Retrying save…", undefined, { timeout: 2_500 }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reload latest" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Plan changed elsewhere"),
    ).not.toBeInTheDocument();
  });

  it("keeps recovery private across an account switch in the same tab", async () => {
    const currentPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 2,
      sections: [{ id: "section-1", name: "Worship", elements: [] }],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: currentPlan,
    });
    saveServicePlanRecoveryDraft(
      "test-user-id",
      "church-1",
      currentPlan.planKey,
      {
        savedAt: Date.now(),
        base: currentPlan,
        local: { ...currentPlan, name: "Private recovered plan" },
      },
    );

    const view = render(editorTree({ userId: "test-user-id" }));
    expect(
      await screen.findByText(
        "Unsaved plan changes are available from this tab.",
      ),
    ).toBeInTheDocument();

    view.rerender(editorTree({ userId: "another-user-id" }));
    await waitFor(() => {
      expect(
        screen.queryByText("Unsaved plan changes are available from this tab."),
      ).not.toBeInTheDocument();
    });
    expect(
      readServicePlanRecoveryDraft(
        "test-user-id",
        "church-1",
        currentPlan.planKey,
      ),
    ).not.toBeNull();
  });

  it("restores after an existing edit and retains the snapshot through a failed save and retry", async () => {
    const user = userEvent.setup();
    const original: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 1,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            { id: "el-1", type: "free", title: plainTextToRichText("Welcome") },
          ],
        },
      ],
    };
    let latest = original;
    let saveCount = 0;
    mockGetServicePlan.mockImplementation(async () => ({
      success: true,
      servicePlan: latest,
    }));
    mockSaveServicePlan.mockImplementation(
      async (_churchId, planKey, payload) => {
        saveCount += 1;
        if (saveCount === 2) throw new Error("temporary network failure");
        latest = {
          ...latest,
          ...payload,
          planKey,
          revision: (latest.revision || 0) + 1,
        } as ServicePlan;
        return { success: true, servicePlan: latest };
      },
    );
    saveServicePlanRecoveryDraft("test-user-id", "church-1", original.planKey, {
      savedAt: Date.now(),
      base: original,
      local: {
        ...original,
        sections: [
          {
            ...original.sections[0],
            elements: [
              {
                ...original.sections[0].elements[0],
                title: plainTextToRichText("Welcome now"),
              },
            ],
          },
        ],
      },
    });

    renderEditor();
    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.type(screen.getByLabelText(/^Title/i), " now");
    await user.click(screen.getByRole("button", { name: "Restore draft" }));

    expect(
      await screen.findByText("Retrying save…", undefined, { timeout: 6_000 }),
    ).toBeInTheDocument();
    expect(
      readServicePlanRecoveryDraft(
        "test-user-id",
        "church-1",
        original.planKey,
      ),
    ).not.toBeNull();
    await waitFor(() => expect(saveCount).toBeGreaterThanOrEqual(3), {
      timeout: 8_000,
    });
    expect(await screen.findByDisplayValue("Welcome now")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        readServicePlanRecoveryDraft(
          "test-user-id",
          "church-1",
          original.planKey,
        ),
      ).toBeNull();
    });
  });

  it("applies a template associated with another service to an empty plan", async () => {
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [
        {
          templateId: "tpl-1",
          churchId: "church-1",
          name: "Standard Sabbath",
          serviceId: "service-2",
          sections: [
            {
              id: "tpl-section",
              name: "Worship",
              elements: [
                {
                  id: "tpl-el",
                  type: "free",
                  title: plainTextToRichText("Call to Worship"),
                  durationMinutes: 4,
                },
              ],
            },
          ],
        },
      ],
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: "Choose a template" }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: /Apply template Standard Sabbath/i,
      }),
    );

    expect(
      JSON.parse(
        localStorage.getItem(
          "worshipsyncServicePlanLastUsedTemplates:church-1",
        ) || "{}",
      ),
    ).toEqual({ "service-1": "tpl-1" });

    expect(await screen.findByLabelText(/^Title/i)).toHaveValue(
      "Call to Worship",
    );

    // Applying a template is persisted automatically after the editing pause.
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(1), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls[0];
    expect(body.sections[0].name).toBe("Worship");
    expect(body.sections[0].elements[0].durationMinutes).toBe(4);
    // Re-keyed on apply so two plans from one template never share ids.
    expect(body.sections[0].id).not.toBe("tpl-section");
    expect(body.sections[0].elements[0].id).not.toBe("tpl-el");
  });

  it("uses an externally supplied template catalog without listing templates", async () => {
    const ensureLoaded = jest.fn();
    renderEditor({
      templateResource: {
        data: [
          {
            templateId: "shared-template",
            churchId: "church-1",
            name: "Shared Sabbath",
            sections: [],
          },
        ],
        loaded: true,
        loading: false,
        error: null,
        ensureLoaded,
        upsert: jest.fn(),
        remove: jest.fn(),
      },
    });

    expect(
      await screen.findByRole("button", { name: /Apply Shared Sabbath/i }),
    ).toBeInTheDocument();
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(mockListServicePlanTemplates).not.toHaveBeenCalled();
  });

  it("applies the service default template with one click", async () => {
    const serviceWithDefault: TeamService = {
      ...oneTimeService,
      defaultPlanTemplateId: "tpl-default",
    };
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [
        {
          templateId: "tpl-default",
          churchId: "church-1",
          name: "Standard Sabbath",
          serviceId: "service-2",
          sections: [
            {
              id: "tpl-section",
              name: "Word",
              elements: [
                {
                  id: "tpl-reading",
                  type: "free",
                  title: plainTextToRichText("Scripture reading"),
                  scheduledPositionIds: ["reader"],
                },
              ],
            },
          ],
        },
      ],
    });

    const user = userEvent.setup();
    renderEditor({
      service: serviceWithDefault,
      scheduledAssignmentRows: [
        {
          teamId: "worship-elements",
          teamName: "Worship Elements",
          scheduleId: "schedule-1",
          occurrenceId: occurrence.occurrenceId,
          positionId: "reader",
          positionName: "Scripture Reader",
          columnKey: "reader::0",
          slotLabel: "Scripture Reader",
          memberId: "member-1",
          memberName: "Avery Stone",
          canNotify: true,
          microphoneIds: [],
        },
      ],
    });

    await user.click(
      await screen.findByRole("button", { name: "Choose a template" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Apply a template" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /close/i }));

    await user.click(
      await screen.findByRole("button", { name: /Apply Standard Sabbath/i }),
    );

    expect(await screen.findByText(/Avery Stone/)).toBeInTheDocument();
    expect(await screen.findByLabelText(/^Title/i)).toHaveValue(
      "Scripture reading",
    );

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalledTimes(1), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls[0];
    expect(body.sections[0].elements[0].scheduledPositionIds).toEqual([
      "reader",
    ]);
    expect(body.sections[0].elements[0].id).not.toBe("tpl-reading");
  });

  it("shows the resolved template name and truncates long names accessibly", async () => {
    const longName =
      "A very long saved template name for the Saturday service outline";
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [
        {
          templateId: "tpl-long",
          churchId: "church-1",
          name: longName,
          serviceId: "service-1",
          sections: [],
        },
      ],
    });

    renderEditor();

    const button = await screen.findByRole("button", {
      name: `Apply ${longName}`,
    });
    expect(button).toHaveAttribute("title", `Apply ${longName}`);
    expect(within(button).getByText(`Apply ${longName}`)).toHaveClass(
      "truncate",
    );
  });

  it("uses the persisted last-used template when no default is configured", async () => {
    localStorage.setItem(
      "worshipsyncServicePlanLastUsedTemplates:church-1",
      JSON.stringify({ "service-1": "tpl-last" }),
    );
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [
        {
          templateId: "tpl-first",
          churchId: "church-1",
          name: "First",
          sections: [],
        },
        {
          templateId: "tpl-last",
          churchId: "church-1",
          name: "Last used",
          sections: [],
        },
      ],
    });

    renderEditor();

    expect(
      await screen.findByRole("button", { name: "Apply Last used" }),
    ).toBeInTheDocument();
  });

  it("opens the picker from the main side when no primary template resolves", async () => {
    mockListServicePlanTemplates.mockResolvedValue({
      success: true,
      templates: [
        {
          templateId: "tpl-one",
          churchId: "church-1",
          name: "First",
          sections: [],
        },
        {
          templateId: "tpl-two",
          churchId: "church-1",
          name: "Second",
          sections: [],
        },
      ],
    });

    const user = userEvent.setup();
    renderEditor();

    const chooseButtons = await screen.findAllByRole("button", {
      name: "Choose a template",
    });
    await user.click(chooseButtons[0]);

    expect(
      await screen.findByRole("heading", { name: "Apply a template" }),
    ).toBeInTheDocument();
  });

  it("saves the current plan's structure as a template without its week-specific picks", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                assignedName: "Jane Doe",
                songRef: {
                  kind: "library",
                  songId: "song-1",
                  songName: "Living Hope",
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Save as template/i }),
    );
    await user.type(
      await screen.findByLabelText(/Template name/i),
      "Standard Sabbath",
    );
    await user.click(screen.getByRole("button", { name: /^Save template$/i }));

    await waitFor(() => expect(mockSaveServicePlanTemplate).toHaveBeenCalled());
    const [, body] = mockSaveServicePlanTemplate.mock.calls[0];
    expect(body.name).toBe("Standard Sabbath");
    expect(body.serviceId).toBe("service-1");
    expect(body.sections[0].name).toBe("Worship");
    // Structure only — the week's song and assignment must not travel.
    expect(body.sections[0].elements[0].songRef).toBeUndefined();
    expect(body.sections[0].elements[0].assignees).toEqual([]);
  });

  it("shows every team's imported notes even when a team filter was saved", async () => {
    // The operator once focused "Coordinators" on the public plan view; that
    // preference is shared with this editor and outlives the session.
    localStorage.setItem("worshipsyncServicePublicNotesTeam", "Coordinators");
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sat, Aug 1 - 10 AM",
      sections: [
        {
          sectionName: "Teaching & Mission",
          rows: [
            {
              elementType: "Sabbath School Lesson Study",
              title: "Panel",
              ledBy: "Greg Baldeo",
              teamNotes: [
                { teamName: "Media Team", note: "3 or 4 headsets" },
                {
                  teamName: "Sabbath School Panel (g)",
                  note: "Begin after the countdown.",
                },
                { teamName: "Coordinators", note: "Prep the platform." },
              ],
            },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", {
        name: /Import from Service Planning/i,
      }),
    );
    // Set the URL in one event — typing character-by-character is too slow
    // under full-suite load for the default Jest timeout.
    fireEvent.change(screen.getByLabelText(/Planning URL/i), {
      target: {
        value: "https://planning.myamplify.io/public/serviceFlow.cfm?_wp=abc",
      },
    });
    await user.click(screen.getByRole("button", { name: /^Import plan$/i }));

    // All three teams' notes are visible, not just the saved one.
    expect(await screen.findByText("Media Team")).toBeInTheDocument();
    expect(screen.getByText("Sabbath School Panel (g)")).toBeInTheDocument();
    expect(screen.getByText("Coordinators")).toBeInTheDocument();

    // And all three are what actually gets saved.
    await waitFor(
      () => {
        expect(mockSaveServicePlan).toHaveBeenCalledTimes(1);
      },
      { timeout: 2_500 },
    );
    const [, , body] = mockSaveServicePlan.mock.calls[0];
    expect(
      body.sections?.[0]?.elements?.[0]?.teamNotes?.map(
        (note: { label: string }) => note.label,
      ),
    ).toEqual(["Media Team", "Sabbath School Panel (g)", "Coordinators"]);
  });

  it("replaces an untouched scratch draft on import instead of leaving its blank section", async () => {
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sunday, Jul 26",
      sections: [
        {
          sectionName: "Welcome & Connection",
          rows: [
            {
              elementType: "Welcome",
              title: "Pastoral Greetings",
              ledBy: "Jane",
            },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();

    // Starting from scratch seeds one empty "Service" section. Importing over
    // it must not treat that as a plan to reconcile.
    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );
    expect(await screen.findByDisplayValue("Service")).toBeInTheDocument();
    // Empty scratch can autosave before the import finishes under suite load.
    // Drain and clear that write so the assertion below is about the import.
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    mockSaveServicePlan.mockClear();

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    // Set the URL in one event — typing it character by character is the
    // slowest thing in this test, and this suite runs close to its budget.
    fireEvent.change(screen.getByLabelText(/Planning URL/i), {
      target: { value: "https://services.planningcenteronline.com/plans/123" },
    });
    // Scratch drafts have a section but no items, so this is a fresh import —
    // not an updates pass over existing content.
    await user.click(screen.getByRole("button", { name: /^Import plan$/i }));

    expect(
      await screen.findByDisplayValue("Welcome & Connection"),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Service")).not.toBeInTheDocument();

    // Let the autosave this import queued actually land, both to assert what
    // was persisted and so its timer can't fire during the next test.
    await waitFor(
      () => {
        const body = mockSaveServicePlan.mock.calls.at(-1)?.[2];
        expect(
          body?.sections.map((section: { name: string }) => section.name),
        ).toEqual(["Welcome & Connection"]);
      },
      {
        timeout: 2_500,
      },
    );
  });

  it("imports a plan from a Service Planning URL into editable sections", async () => {
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sunday, Jul 26",
      sections: [
        {
          sectionName: "Worship",
          rows: [
            { elementType: "Song", title: "Great Are You Lord", ledBy: "Jane" },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", {
        name: /Import from Service Planning/i,
      }),
    );
    fireEvent.change(screen.getByLabelText(/Planning URL/i), {
      target: {
        value: "https://services.planningcenteronline.com/plans/123",
      },
    });
    await user.click(screen.getByRole("button", { name: /^Import plan$/i }));

    await waitFor(() => {
      expect(mockGetServicePlanningImportDataFromUrl).toHaveBeenCalledWith(
        "https://services.planningcenteronline.com/plans/123",
      );
    });
    // The name is editable inline on the row itself — no expanding needed.
    expect(await screen.findByLabelText(/^Title/i)).toHaveValue(
      "Great Are You Lord",
    );

    await waitFor(
      () => {
        expect(mockSaveServicePlan).toHaveBeenCalledTimes(1);
      },
      { timeout: 2_500 },
    );
    const [, , body] = mockSaveServicePlan.mock.calls[0];
    expect(body.sourceImport).toEqual({
      source: "servicePlanning",
      sourceUrl: "https://services.planningcenteronline.com/plans/123",
      loadedAt: expect.any(String),
      planLabel: "Sunday, Jul 26",
    });
    // Regression: the plan name must track the occurrence being planned
    // (Easter Sunday), not the imported source's own plan label — the two
    // can describe entirely different dates when a template plan is reused.
    expect(body.name).toBe("Easter Sunday");
    // Regression: imported elements previously landed with no start time at
    // all (only "Start from scratch" seeded the timing anchor).
    expect(body.sections[0].elements[0].startTime).toBeTruthy();
  });

  it("offers a legacy item match during the first import into a mixed-provenance plan", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "message",
            name: "Message",
            elements: [
              {
                id: "legacy-sermon",
                type: "free",
                title: plainTextToRichText("Sermon"),
                notes: plainTextToRichText("Operator notes"),
              },
            ],
          },
          {
            id: "worship",
            sourcePlanningManaged: true,
            name: "Worship",
            elements: [
              {
                id: "tracked-song",
                sourcePlanningManaged: true,
                sourceOccurrenceId: "pco-song",
                type: "free",
                title: plainTextToRichText("Opening Song"),
              },
            ],
          },
        ],
      },
    });
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sunday, Jul 26",
      sections: [
        {
          sectionName: "Response & Celebration",
          rows: [
            {
              elementType: "Sermon",
              title: "Sermon",
              ledBy: "",
              startTime: "10:30",
            },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    fireEvent.change(screen.getByLabelText(/Planning URL/i), {
      target: { value: "https://services.planningcenteronline.com/plans/123" },
    });
    await user.click(screen.getByRole("button", { name: /Apply updates/i }));

    expect(
      await screen.findByRole("checkbox", { name: "Confirm match for Sermon" }),
    ).not.toBeChecked();
    expect(screen.queryByText("Moved")).not.toBeInTheDocument();
    expect(screen.getByText("Possible matches")).toBeInTheDocument();
    expect(
      screen.getByText("Message → Response & Celebration"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Added")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", { name: "Confirm match for Sermon" }),
    );
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const savedSections = mockSaveServicePlan.mock.calls.at(-1)![2].sections!;
    const destination = savedSections.find(
      ({ name }) => name === "Response & Celebration",
    );
    expect(destination?.elements).toEqual([
      expect.objectContaining({
        id: "legacy-sermon",
        notes: plainTextToRichText("Operator notes"),
      }),
    ]);
    expect(richTextToPlainText(destination!.elements[0].title)).toBe("Sermon");
    expect(
      savedSections.find(({ id }) => id === "message")?.elements ?? [],
    ).toEqual([]);
    expect(savedSections.find(({ id }) => id === "worship")?.elements).toEqual([
      expect.objectContaining({
        id: "tracked-song",
        sourceOccurrenceId: "pco-song",
      }),
    ]);
    expect(
      savedSections
        .flatMap(({ elements }) => elements)
        .filter(({ id }) => id === "legacy-sermon"),
    ).toHaveLength(1);
  });

  it("offers one optional review prompt after an external import adds ambiguous items", async () => {
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sunday Service",
      sections: [
        {
          sectionName: "Program",
          rows: [
            {
              elementType: "Special Feature",
              title: "Unknown free-text Title",
              ledBy: "",
              note: "Source note",
            },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", {
        name: /Import from Service Planning/i,
      }),
    );
    fireEvent.change(screen.getByLabelText(/Planning URL/i), {
      target: {
        value: "https://planning.myamplify.io/public/serviceFlow.cfm?_wp=abc",
      },
    });
    await user.click(screen.getByRole("button", { name: /^Import plan$/i }));

    expect(
      await screen.findByText(
        "1 imported item needs a quick interpretation review.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review items" }));
    expect(await screen.findAllByText("Unknown free-text Title")).toHaveLength(
      3,
    );
    expect(screen.getAllByText("Source note")).toHaveLength(2);
  });

  it("imports a Planning Center PDF file and remembers that source", async () => {
    mockExtractTextFromPdfFile.mockResolvedValue(`Main Worship Service
Length
in mins
SMC Worship Experience
15:00 SML
Host: Charmers Malcolm
4:00 Opening Song: How Great Thou Art
4:00 Song: Great Is Thy Faithfulness
4:00 Appeal Song: I Surrender All
108:00`);

    const user = userEvent.setup();
    const view = renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Choose import source/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Planning Center PDF/i }),
    );

    expect(localStorage.getItem("worshipsyncServicePlanImportSource")).toBe(
      "planningCenterPdf",
    );

    const pdfInput = screen.getByLabelText(/Planning Center PDF/i);
    const file = new File(["%PDF-fake"], "order-of-service.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(pdfInput, { target: { files: [file] } });

    expect(
      await screen.findByDisplayValue("SMC Worship Experience"),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("SML")).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("Opening Song: How Great Thou Art"),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("Song: Great Is Thy Faithfulness"),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("Appeal Song: I Surrender All"),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(mockExtractTextFromPdfFile).toHaveBeenCalledWith(file);
    });
    await waitFor(
      () => {
        expect(mockSaveServicePlan).toHaveBeenCalled();
      },
      { timeout: 2_500 },
    );
    const [, , body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(body.sourceImport).toEqual({
      source: "planningCenterPdf",
      sourceUrl: "",
      loadedAt: expect.any(String),
      planLabel: expect.stringContaining("Main Worship Service"),
    });
    expect(body.sections?.[0]?.elements?.[0]?.assignees?.[0]?.name).toBe(
      "Host: Charmers Malcolm",
    );
    expect(body.sections?.[0]?.elements?.map((item) => item.startTime)).toEqual(
      ["10:00", "10:15", "10:19", "10:23"],
    );
    expect(body.sections?.[0]?.elements?.[2]?.songRef).toEqual({
      kind: "pending",
      title: "Great Is Thy Faithfulness",
      lyricsText: "",
    });
    expect(
      body.sections?.[0]?.elements
        ?.slice(1, 4)
        .map(({ title }) => richTextToPlainText(title)),
    ).toEqual([
      "Opening Song: How Great Thou Art",
      "Song: Great Is Thy Faithfulness",
      "Appeal Song: I Surrender All",
    ]);

    view.unmount();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Choose import source/i }),
    );
    expect(
      await screen.findByRole("menuitem", { name: /Planning Center PDF/i }),
    ).toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePlanImportSource")).toBe(
      "planningCenterPdf",
    );
  });

  it("resolves a PDF note conflict in the editor and autosaves the selected note decision", async () => {
    const oldNote = "Choir selection before the message";
    const updatedNote = "Dedication prayer for incoming ministry volunteers";
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 1,
        sourceImport: {
          source: "planningCenterPdf",
          sourceUrl: "",
          loadedAt: "2026-07-20T12:00:00.000Z",
          planLabel: "Sunday worship",
        },
        sections: [
          {
            id: "section-1",
            sourcePlanningManaged: true,
            name: "SMC Worship Experience",
            elements: [
              {
                id: "local-prayer",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Prayer"),
                notes: plainTextToRichText(oldNote),
                sourceNoteRaw: oldNote,
                assignees: [
                  {
                    id: "local-assignee",
                    name: "Elder Naomi Brooks",
                    microphoneIds: ["mic-1", "mic-2", "mic-3"],
                    iemIds: ["iem-1"],
                  },
                ],
                servicePlanningImport: {
                  observed: {
                    elementType: "Prayer",
                    title: "Prayer",
                    ledBy: "Elder Naomi Brooks",
                    note: oldNote,
                  },
                  applied: {
                    elementType: "Prayer",
                    title: "Prayer",
                    ledBy: "Elder Naomi Brooks",
                    note: oldNote,
                  },
                  pendingFields: [],
                },
              },
            ],
          },
        ],
      } as ServicePlan,
    });
    mockExtractTextFromPdfFile.mockResolvedValue(`Main Worship Service
Length
in mins
SMC Worship Experience
5:00 Prayer
${updatedNote}
108:00`);

    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
      target: {
        files: [
          new File(["%PDF-fake"], "updated-note.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });

    await screen.findByText(/change selected/i);
    expect(
      await screen.findByRole("checkbox", { name: "Update Prayer" }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    expect(
      await screen.findByText(
        /1 imported item needs a quick interpretation review/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review items" }));

    const noteConflict = screen.getByRole("region", { name: "Note conflict" });
    expect(
      within(noteConflict).getByText("Existing notes"),
    ).toBeInTheDocument();
    expect(within(noteConflict).getByText(oldNote)).toBeInTheDocument();
    expect(
      within(noteConflict).getByText("Updated PDF note"),
    ).toBeInTheDocument();
    expect(within(noteConflict).getByText(updatedNote)).toBeInTheDocument();
    expect(
      screen.queryByText("No mapping is needed for this item."),
    ).not.toBeInTheDocument();
    expect(
      within(noteConflict).getByText(
        /Using the updated note replaces all existing notes shown here/,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("radio", { name: /Use updated PDF note/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Resolve note conflict & finish" }),
    );
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });

    const [, , saved] = mockSaveServicePlan.mock.calls.at(-1)!;
    const savedPrayer = saved.sections
      ?.flatMap(({ elements }) => elements)
      .find(({ id }) => id === "local-prayer");
    expect(savedPrayer).toMatchObject({
      notes: plainTextToRichText(updatedNote),
      sourceNoteRaw: updatedNote,
      servicePlanningImport: {
        observed: { note: updatedNote },
        applied: { note: updatedNote },
        pendingFields: [],
        managedNotes: [
          expect.objectContaining({
            id: expect.any(String),
            fingerprint: expect.any(String),
          }),
        ],
      },
      importAmbiguity: {
        status: "confirmed",
        sourceNoteConflict: { resolution: "useUpdated" },
      },
    });
    expect(savedPrayer?.assignees).toEqual([
      expect.objectContaining({
        id: "local-assignee",
        microphoneIds: ["mic-1", "mic-2", "mic-3"],
        iemIds: ["iem-1"],
      }),
    ]);
  });

  it.each([
    ["two rows", "review"],
    ["three rows", "review"],
    ["three rows", "addition"],
  ] as const)(
    "keeps a collided Prayer review-only and saves only the selected %s / %s change",
    async (scenario, selection) => {
      const prayerKey = (occurrenceIndex: number) =>
        JSON.stringify([
          "planningCenterPdf",
          "prayer",
          "duplicate",
          300,
          occurrenceIndex,
        ]);
      const localPrayerA = {
        id: "local-prayer-a",
        sourcePlanningManaged: true,
        planningCenterPdfMatchKey: prayerKey(0),
        planningCenterPdfSourcePosition: 1,
        type: "free" as const,
        title: plainTextToRichText("Prayer"),
        startTime: "09:05",
        durationSeconds: 300,
        notes: plainTextToRichText("Keep note A"),
        assignees: [
          {
            id: "slot-a",
            name: "Avery",
            microphoneIds: ["mic-a"],
            iemIds: ["iem-a"],
          },
        ],
        resources: [
          { id: "attachment-a", type: "text", title: "Local attachment A" },
        ],
      };
      const localPrayerB = {
        id: "local-prayer-b",
        sourcePlanningManaged: true,
        planningCenterPdfMatchKey: prayerKey(1),
        planningCenterPdfSourcePosition: 3,
        type: "free" as const,
        title: plainTextToRichText("Prayer"),
        startTime: "09:15",
        durationSeconds: 300,
        notes: plainTextToRichText("Keep note B"),
        assignees: [
          {
            id: "slot-b",
            name: "Jordan",
            microphoneIds: ["mic-b"],
            iemIds: ["iem-b"],
          },
        ],
        resources: [
          { id: "attachment-b", type: "text", title: "Local attachment B" },
        ],
      };
      mockGetServicePlan.mockResolvedValue({
        success: true,
        servicePlan: {
          planId: "church-1::service-1@2026-07-26",
          churchId: "church-1",
          planKey: "service-1@2026-07-26",
          serviceId: "service-1",
          date: "2026-07-26",
          name: "Easter Sunday",
          sourceImport: {
            source: "planningCenterPdf",
            sourceUrl: "",
            loadedAt: "2026-07-20T12:00:00.000Z",
            planLabel: "Sunday worship",
          },
          sections: [
            {
              id: "section-1",
              sourcePlanningManaged: true,
              name: "Worship",
              elements: [
                {
                  id: "local-opening",
                  sourcePlanningManaged: true,
                  type: "free",
                  title: plainTextToRichText("Opening"),
                  startTime: "09:00",
                  durationSeconds: 300,
                },
                localPrayerA,
                {
                  id: "local-response",
                  sourcePlanningManaged: true,
                  type: "free",
                  title: plainTextToRichText("Response"),
                  startTime: "09:10",
                  durationSeconds: 300,
                },
                localPrayerB,
                {
                  id: "local-closing",
                  sourcePlanningManaged: true,
                  type: "free",
                  title: plainTextToRichText("Closing"),
                  startTime: "09:20",
                  durationSeconds: 300,
                },
              ],
            },
          ],
        } as ServicePlan,
      });
      const pdfRows =
        scenario === "two rows"
          ? "5:00 Response\n5:00 Prayer\n5:00 Closing\n5:00 Opening\n5:00 Prayer"
          : "5:00 Opening\n5:00 Prayer\n5:00 Prayer\nNew occurrence note\n5:00 Response\n5:00 Prayer\n5:00 Closing";
      mockExtractTextFromPdfFile.mockResolvedValue(`Main Worship Service
Length
in mins
Worship
${pdfRows}
108:00`);

      const user = userEvent.setup();
      renderEditor();
      await user.click(
        await screen.findByRole("button", { name: /Plan actions/i }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: /Import updates/i }),
      );
      fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
        target: {
          files: [
            new File(["%PDF-fake"], "duplicate-prayers.pdf", {
              type: "application/pdf",
            }),
          ],
        },
      });

      const reviewMatch = await screen.findByRole("checkbox", {
        name: "Confirm match for Prayer",
      });
      expect(reviewMatch).not.toBeChecked();
      await user.click(
        screen.getByRole("checkbox", { name: "Select all updates" }),
      );
      const selectedChange =
        selection === "review"
          ? reviewMatch
          : screen.getByRole("checkbox", { name: "Add Prayer" });
      await user.click(selectedChange);
      await user.click(screen.getByRole("button", { name: "Apply 1 change" }));

      await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
        timeout: 2_500,
      });
      const [, , body] = mockSaveServicePlan.mock.calls.at(-1)!;
      const savedItems =
        body.sections?.flatMap(({ elements }) => elements) || [];
      const savedPrayers = savedItems.filter(
        ({ title }) => richTextToPlainText(title) === "Prayer",
      );
      expect(savedItems.map(({ id }) => id)).toHaveLength(
        new Set(savedItems.map(({ id }) => id)).size,
      );
      expect(savedPrayers).toHaveLength(selection === "addition" ? 3 : 2);
      expect(savedPrayers.map(({ id }) => id)).toEqual(
        expect.arrayContaining(["local-prayer-a", "local-prayer-b"]),
      );
      expect(
        savedPrayers.find(({ id }) => id === "local-prayer-a"),
      ).toMatchObject({
        planningCenterPdfSourcePosition: scenario === "two rows" ? 4 : 1,
        notes: plainTextToRichText("Keep note A"),
        assignees: [
          { id: "slot-a", microphoneIds: ["mic-a"], iemIds: ["iem-a"] },
        ],
        resources: [{ id: "attachment-a" }],
      });
      expect(
        savedPrayers.find(({ id }) => id === "local-prayer-b"),
      ).toMatchObject({
        planningCenterPdfSourcePosition: 3,
        notes: plainTextToRichText("Keep note B"),
        assignees: [
          { id: "slot-b", microphoneIds: ["mic-b"], iemIds: ["iem-b"] },
        ],
        resources: [{ id: "attachment-b" }],
      });
      const addedPrayers = savedPrayers.filter(
        ({ id }) => id !== "local-prayer-a" && id !== "local-prayer-b",
      );
      expect(
        addedPrayers.map(({ notes }) => richTextToPlainText(notes)),
      ).toEqual(selection === "addition" ? ["New occurrence note"] : []);
      expect(
        savedPrayers.find(({ id }) => id === "local-prayer-a")
          ?.planningCenterPdfMatchReviewRequired,
      ).toBe(selection === "addition" ? true : undefined);
    },
  );

  it("refreshes a duration-only Planning Center PDF from the existing anchor and cascades reviewed times", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sourceImport: {
          source: "planningCenterPdf",
          sourceUrl: "",
          loadedAt: "2026-07-20T12:00:00.000Z",
          planLabel: "Sunday worship",
        },
        sections: [
          {
            id: "section-1",
            sourcePlanningManaged: true,
            name: "SMC Worship Experience",
            elements: [
              {
                id: "welcome",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Welcome"),
                startTime: "09:00",
                durationSeconds: 300,
                durationMinutes: 5,
              },
              {
                id: "prayer",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Prayer"),
                startTime: "09:05",
                durationSeconds: 300,
                durationMinutes: 5,
              },
            ],
          },
        ],
      },
    });
    mockExtractTextFromPdfFile.mockResolvedValue(`Main Worship Service
Length
in mins
SMC Worship Experience
8:00 Welcome
5:00 Prayer
108:00`);

    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    expect(
      screen.getByRole("checkbox", {
        name: "Remove source items no longer listed",
      }),
    ).not.toBeChecked();
    const file = new File(["%PDF-fake"], "updated-order.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
      target: { files: [file] },
    });

    expect(await screen.findByText(/1 change selected/i)).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Update Welcome" }),
    ).toBeChecked();
    expect(
      screen.queryByRole("checkbox", { name: "Update Prayer" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByText("Schedule impact (1)"));
    expect(screen.getByText(/Prayer.*09:05.*09:08/)).toBeInTheDocument();
    expect(
      screen.getByText(/Timing reflects the selected changes/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(
      body.sections?.[0]?.elements?.map((item) => ({
        id: item.id,
        startTime: item.startTime,
        durationSeconds: item.durationSeconds,
      })),
    ).toEqual([
      { id: "welcome", startTime: "09:00", durationSeconds: 480 },
      { id: "prayer", startTime: "09:08", durationSeconds: 300 },
    ]);
  });

  it("reviews optional PDF removals and recalculates from a later section's start time", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sourceImport: {
          source: "planningCenterPdf",
          sourceUrl: "",
          loadedAt: "2026-07-20T12:00:00.000Z",
          planLabel: "Sunday worship",
        },
        sections: [
          { id: "empty-first", name: "Prelude", elements: [] },
          {
            id: "section-1",
            sourcePlanningManaged: true,
            name: "SMC Worship Experience",
            elements: [
              {
                id: "opening",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Opening"),
                startTime: "09:00",
                durationSeconds: 300,
              },
              {
                id: "manual",
                type: "free",
                title: plainTextToRichText("Manual item"),
                startTime: "09:05",
                durationSeconds: 120,
              },
              {
                id: "prayer",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Prayer"),
                startTime: "09:07",
                durationSeconds: 300,
              },
              {
                id: "song",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Song"),
                startTime: "09:12",
                durationSeconds: 300,
              },
            ],
          },
        ],
      },
    });
    mockExtractTextFromPdfFile.mockResolvedValue(`Main Worship Service
Length
in mins
SMC Worship Experience
5:00 Prayer
5:00 Song
108:00`);

    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    const removeMissing = screen.getByRole("checkbox", {
      name: "Remove source items no longer listed",
    });
    expect(removeMissing).not.toBeChecked();
    await user.click(removeMissing);

    const file = new File(["%PDF-fake"], "updated-order.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
      target: { files: [file] },
    });

    expect(
      await screen.findByRole("checkbox", { name: "Remove Opening" }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("checkbox", { name: "Select all updates" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Remove Opening" }));
    expect(
      screen.getByRole("button", { name: "Apply 1 change" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(body.sections?.[0]).toMatchObject({
      id: "empty-first",
      elements: [],
    });
    const refreshedItems = body.sections?.[1]?.elements || [];
    expect(
      refreshedItems.map((item) => richTextToPlainText(item.title)),
    ).toEqual(["Manual item", "Prayer", "Song"]);
    expect(
      refreshedItems.map(({ id, startTime }) => ({ id, startTime })),
    ).toEqual([
      { id: "manual", startTime: "09:00" },
      { id: "prayer", startTime: "09:02" },
      { id: "song", startTime: "09:07" },
    ]);
  });

  it.each(["reading", "reviewing"])(
    "preserves edits made while %s a PDF import",
    async (phase) => {
      mockGetServicePlan.mockResolvedValue({
        success: true,
        servicePlan: {
          planId: "church-1::service-1@2026-07-26",
          churchId: "church-1",
          planKey: "service-1@2026-07-26",
          serviceId: "service-1",
          date: "2026-07-26",
          name: "Sunday Worship",
          sourceImport: {
            source: "planningCenterPdf",
            sourceUrl: "",
            loadedAt: "2026-07-20T12:00:00Z",
            planLabel: "Sunday",
          },
          sections: [
            {
              id: "worship",
              name: "Worship",
              sourcePlanningManaged: true,
              elements: [
                {
                  id: "welcome",
                  type: "free",
                  title: plainTextToRichText("Welcome"),
                  sourcePlanningManaged: true,
                  durationSeconds: 300,
                },
              ],
            },
          ],
        },
      });
      let resolvePdf!: (value: string) => void;
      mockExtractTextFromPdfFile.mockReturnValue(
        new Promise((resolve) => {
          resolvePdf = resolve;
        }),
      );
      const user = userEvent.setup();
      renderEditor({ initialEditing: true });
      await screen.findByLabelText(/^Duration/i);
      await user.click(screen.getByRole("button", { name: /Plan actions/i }));
      await user.click(
        await screen.findByRole("menuitem", { name: /Import updates/i }),
      );
      fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
        target: {
          files: [
            new File(["pdf"], "updated.pdf", { type: "application/pdf" }),
          ],
        },
      });
      const finishReading = async () => {
        await act(async () => {
          resolvePdf("Sunday Worship\nWorship\n8:00 Welcome");
        });
      };
      if (phase === "reviewing") {
        await finishReading();
        await screen.findByRole("button", { name: "Apply 1 change" });
      }
      const duration = screen.getByLabelText(/^Duration/i);
      fireEvent.change(duration, { target: { value: "20" } });
      await waitFor(() => expect(duration).toHaveValue("20"));
      fireEvent.blur(duration);
      if (phase === "reading") await finishReading();
      else
        await user.click(
          screen.getByRole("button", { name: "Apply 1 change" }),
        );
      expect(
        await screen.findByText(
          "The plan changed. Import it again to review the latest draft.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Apply 1 change" }),
      ).not.toBeInTheDocument();
      await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
        timeout: 2500,
      });
      expect(
        mockSaveServicePlan.mock.calls.at(-1)![2].sections?.[0].elements[0]
          .durationSeconds,
      ).toBe(1200);
    },
  );

  it("ignores a PDF import that finishes after switching to another plan", async () => {
    const currentPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      sourceImport: {
        source: "planningCenterPdf",
        sourceUrl: "",
        loadedAt: "2026-07-20T12:00:00.000Z",
        planLabel: "Sunday worship",
      },
      sections: [
        {
          id: "current-section",
          sourcePlanningManaged: true,
          name: "Worship",
          elements: [
            {
              id: "current-item",
              sourcePlanningManaged: true,
              type: "free",
              title: plainTextToRichText("Current item"),
            },
          ],
        },
      ],
    };
    const nextPlan: ServicePlan = {
      ...currentPlan,
      planId: "church-1::service-1@2026-08-02",
      planKey: "service-1@2026-08-02",
      date: "2026-08-02",
      sections: [
        {
          id: "next-section",
          name: "Worship",
          elements: [
            {
              id: "next-item",
              type: "free",
              title: plainTextToRichText("Upcoming item"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: currentPlan })
      .mockResolvedValueOnce({ success: true, servicePlan: nextPlan });
    let resolvePdfText: ((text: string) => void) | undefined;
    mockExtractTextFromPdfFile.mockReturnValue(
      new Promise((resolve) => {
        resolvePdfText = resolve;
      }),
    );

    const user = userEvent.setup();
    const view = renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    const file = new File(["%PDF-fake"], "slow-order.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(screen.getByLabelText(/Planning Center PDF/i), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(mockExtractTextFromPdfFile).toHaveBeenCalledWith(file),
    );

    view.rerender(editorTree({ occurrence: nextOccurrence }));
    await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Upcoming item")).toBeInTheDocument();

    await act(async () => {
      resolvePdfText?.(`Main Worship Service
Length
in mins
SMC Worship Experience
5:00 Stale item
108:00`);
      await Promise.resolve();
    });

    expect(screen.queryByText("Stale item")).not.toBeInTheDocument();
    expect(screen.getByText("Upcoming item")).toBeInTheDocument();
    expect(mockSaveServicePlan).not.toHaveBeenCalled();
  });

  it("refreshes an existing plan with only the selected Service Planning fields", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sourceImport: {
          source: "servicePlanning",
          sourceUrl: "https://services.planningcenteronline.com/plans/123",
          loadedAt: "2026-07-20T12:00:00.000Z",
          planLabel: "Sunday, Jul 26",
        },
        sections: [
          {
            id: "section-1",
            sourcePlanningManaged: true,
            name: "Worship",
            elements: [
              {
                id: "element-1",
                sourcePlanningManaged: true,
                type: "free",
                title: plainTextToRichText("Old welcome"),
                startTime: "09:00",
                assignedName: "Avery",
              },
            ],
          },
        ],
      },
    });
    mockGetServicePlanningImportDataFromUrl.mockResolvedValue({
      planLabel: "Sunday, Jul 26",
      sections: [
        {
          sectionName: "Worship",
          rows: [
            {
              elementType: "Welcome",
              title: "Welcome home",
              ledBy: "Blair",
              startTime: "09:05",
            },
          ],
        },
      ],
      teamAssignments: [],
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Import updates/i }),
    );
    expect(screen.getByLabelText(/Planning URL/i)).toHaveValue(
      "https://services.planningcenteronline.com/plans/123",
    );
    expect(
      screen.getByRole("checkbox", { name: /Titles and content/i }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("checkbox", { name: /Start times and durations/i }),
    );
    await user.click(screen.getByRole("button", { name: /Apply updates/i }));
    expect(await screen.findByText(/1 change selected/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Apply 1 change/i }));

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls[0];
    expect(body.sections?.[0]?.elements?.[0]).toMatchObject({
      id: "element-1",
      startTime: "09:00",
    });
    expect(body.sections?.[0]?.elements?.[0]?.assignees?.[0]?.name).toBe(
      "Blair",
    );
    // Non-generic elementType wins over the longer content title.
    expect(
      body.sections?.[0]?.elements?.[0]?.title.blocks[0].spans[0].text,
    ).toBe("Welcome");
  });

  it("suggests roster members and past free-text names for Assigned to, not roster-linked", async () => {
    const janeDoe: TeamRosterMember = {
      memberId: "member-1",
      churchId: "church-1",
      firstName: "Jane",
      lastName: "Doe",
      positionIds: [],
      blockoutDates: [],
    };
    mockGetServicePlanAssignmentHistory.mockResolvedValue({
      success: true,
      values: ["Guest Speaker Sam"],
    });

    const user = userEvent.setup();
    renderEditor({ members: [janeDoe] });

    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );
    await user.click(screen.getByRole("button", { name: /^Add item$/i }));
    // Microphones hang off a person now, so an item starts with nobody on it.
    // Assignment editing opens in a side sheet to keep the plan list stable.
    await user.click(
      await screen.findByRole("button", { name: /Assignees for item/i }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Add person/i }),
    );

    const assignedToField = await screen.findByRole("textbox", {
      name: /Assigned to/i,
    });
    await user.click(assignedToField);

    expect(await screen.findByText("Jane Doe")).toBeInTheDocument();
    expect(screen.getByText("Guest Speaker Sam")).toBeInTheDocument();

    mockSaveServicePlanAssignmentHistory.mockClear();
    fireEvent.mouseDown(
      screen.getByRole("button", {
        name: /remove "Guest Speaker Sam" from history/i,
      }),
    );
    await waitFor(() =>
      expect(mockSaveServicePlanAssignmentHistory).toHaveBeenCalledWith(
        "church-1",
        [],
      ),
    );
    expect(screen.queryByText("Guest Speaker Sam")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /remove "Jane Doe" from history/i,
      }),
    ).not.toBeInTheDocument();

    // Confirms this is plain free-text suggestion, not roster-linked: typing
    // a name that isn't a suggestion is accepted as-is.
    await user.type(assignedToField, "Someone New");
    expect(assignedToField).toHaveValue("Someone New");
  });

  it("builds a plan from scratch: add a section, add an element, edit its title, and autosave", async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );
    // Empty scratch can autosave under suite load; drain it so the assertion
    // below is about the title edit, not the seed write.
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    mockSaveServicePlan.mockClear();

    // Seeded with one default section; Add item targets it without an extra pick.
    await user.click(screen.getByRole("button", { name: /^Add item$/i }));
    await user.type(screen.getByLabelText(/^Title/i), "Great Are You Lord");

    // Add-item can autosave an empty title before the typed value flushes;
    // wait for the save that includes the edited title.
    await waitFor(
      () => {
        const body = mockSaveServicePlan.mock.calls.at(-1)?.[2];
        expect(body?.sections?.[0]?.elements?.[0]?.title).toEqual(
          plainTextToRichText("Great Are You Lord"),
        );
      },
      { timeout: 2_500 },
    );
    const [churchId, planKey, body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(churchId).toBe("church-1");
    expect(planKey).toBe("service-1@2026-07-26");
    expect(body.serviceId).toBe("service-1");
    // The first element added to an empty plan seeds the timing anchor from
    // the occurrence's own start time (14:00 UTC on 2026-07-26).
    expect(body.sections[0].elements[0].startTime).toBeTruthy();
  });

  it("cascades duration edits forward and start-time edits into the previous item's duration", async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );

    await user.click(screen.getByRole("button", { name: /^Add item$/i }));
    await user.click(screen.getByRole("button", { name: /^Add item$/i }));

    // fireEvent.change (not userEvent.clear/type) — number inputs behave
    // unpredictably under userEvent's per-keystroke typing simulation in jsdom.
    // Per-element fields are labeled exactly "Time"/"Duration" —
    // anchored regexes so this doesn't also match the plan-level
    // "Service start time" field, which contains the same substring.
    const durationInputs = screen.getAllByLabelText(/^Duration/i);
    fireEvent.change(durationInputs[0], { target: { value: "15" } });
    // Wait for the controlled duration field to commit before blur — otherwise
    // onBlur still sees the previous durationText from the render closure.
    await waitFor(() => {
      expect(durationInputs[0]).toHaveValue("15");
    });
    fireEvent.blur(durationInputs[0]);

    const startTimeInputs = screen.getAllByLabelText(/^Time/i);
    await waitFor(() => {
      expect((startTimeInputs[0] as HTMLInputElement).value).toBeTruthy();
    });
    // TimePicker displays 12-hour "hh:mm AA" (zero-padded hour) while the plan
    // stores 24-hour, so the expected cascade result matches the display format.
    // Derive from the first field so this stays valid across local timezones
    // (occurrence start is absolute UTC; display is local).
    const firstStart = (startTimeInputs[0] as HTMLInputElement).value;
    const [, rawHour, rawMinute, meridiem] =
      firstStart.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i) || [];
    const hour24 =
      (Number(rawHour) % 12) + (meridiem.toUpperCase() === "PM" ? 12 : 0);
    const totalMinutes = hour24 * 60 + Number(rawMinute) + 15;
    const nextHour24 = Math.floor(totalMinutes / 60) % 24;
    const nextHour12 = nextHour24 % 12 === 0 ? 12 : nextHour24 % 12;
    const expectedSecondStart = `${String(nextHour12).padStart(2, "0")}:${String(
      totalMinutes % 60,
    ).padStart(2, "0")} ${nextHour24 >= 12 ? "PM" : "AM"}`;
    await waitFor(() => {
      expect(
        (screen.getAllByLabelText(/^Time/i)[1] as HTMLInputElement).value,
      ).toBe(expectedSecondStart);
    });
  });

  const planWithTwoSections: ServicePlan = {
    planId: "church-1::service-1@2026-07-26",
    churchId: "church-1",
    planKey: "service-1@2026-07-26",
    serviceId: "service-1",
    date: "2026-07-26",
    name: "Easter Sunday",
    sections: [
      { id: "section-1", name: "Worship", elements: [] },
      { id: "section-2", name: "Word", elements: [] },
    ],
  };

  it("compacts service details from the existing plan scroll event without moving the running order", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    const user = userEvent.setup();
    renderEditor({
      onBack: jest.fn(),
      scheduledAssignmentRows: [
        {
          teamId: "team-1",
          teamName: "Worship",
          scheduleId: "schedule-1",
          occurrenceId: occurrence.occurrenceId,
          positionId: "position-vocal",
          positionName: "Vocal",
          columnKey: "position-vocal::0",
          slotLabel: "Vocal 1",
          memberName: null,
          canNotify: null,
          microphoneIds: [],
        },
      ],
    });

    const planList = await screen.findByRole("region", {
      name: "Service plan",
    });
    Object.defineProperty(planList, "scrollHeight", {
      configurable: true,
      value: 1_200,
    });
    Object.defineProperty(planList, "clientHeight", {
      configurable: true,
      value: 320,
    });
    expect(screen.getByLabelText("Service summary")).toBeInTheDocument();

    planList.scrollTop = 80;
    fireEvent.wheel(planList, { deltaY: 80 });
    fireEvent.scroll(planList);

    const showDetails = await screen.findByRole("button", {
      name: "Show service details",
    });
    expect(showDetails).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Service summary")).not.toBeInTheDocument();
    expect(screen.getByText("Synced")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Service plan" })).toBe(planList);
    expect(planList.scrollTop).toBe(80);

    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Notes:/i }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }));
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    expect(planList.scrollTop).toBe(80);
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", {
      name: "Open Notes filters: Notes hidden",
    }));
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    ).toHaveAttribute("data-state", "checked");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes hidden",
    }));
    expect(screen.queryByRole("button", { name: /^Open Notes filters:/i }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    expect(planList.scrollTop).toBe(80);

    await user.click(showDetails);
    expect(screen.getByLabelText("Service summary")).toBeInTheDocument();
    expect(screen.getByText("Jul 26, 2026")).toBeVisible();
    expect(planList.scrollTop).toBe(80);
  });

  it("keeps the mobile header compact through upward scroll and edit mode until the plan returns to the top", async () => {
    setViewportMediaQueryWidth(390);
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    const user = userEvent.setup();
    renderEditor({
      onBack: jest.fn(),
      planNavigation: { onPrevious: jest.fn(), onNext: jest.fn() },
    });

    const planList = await screen.findByRole("region", {
      name: "Service plan",
    });
    expect(screen.getByText("Jul 26, 2026")).toBeVisible();

    planList.scrollTop = 80;
    fireEvent.wheel(planList, { deltaY: 80 });
    fireEvent.scroll(planList);
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Plan navigation" })).toBeInTheDocument();

    planList.scrollTop = 160;
    fireEvent.scroll(planList);
    planList.scrollTop = 100;
    fireEvent.scroll(planList);
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();

    planList.scrollTop = 180;
    fireEvent.scroll(planList);
    planList.scrollTop = 110;
    fireEvent.scroll(planList);
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("button", { name: /^Done$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Plan navigation" })).not.toBeInTheDocument();
    expect(planList.scrollTop).toBe(110);

    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    expect(screen.getByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Plan navigation" })).toBeInTheDocument();
    expect(planList.scrollTop).toBe(110);

    planList.scrollTop = 3;
    fireEvent.scroll(planList);
    expect(screen.getByRole("button", { name: "Show service details" })).toBeInTheDocument();
    planList.scrollTop = 1;
    fireEvent.scroll(planList);

    expect(screen.queryByRole("button", { name: "Show service details" })).not.toBeInTheDocument();
    expect(screen.getByText("Jul 26, 2026")).toBeVisible();
    expect(planList.scrollTop).toBe(1);
  });

  it("opens in edit mode when the entry point requests it", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    renderEditor({ initialEditing: true });

    expect(
      await screen.findByRole("button", { name: /^Done$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Edit$/i }),
    ).not.toBeInTheDocument();
  });

  it("reclaims the idle workspace footer and keeps edit and pending-save controls available", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });
    let finishSave!: () => void;
    const gate = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    mockSaveServicePlan.mockImplementationOnce(async (_churchId, planKey, body) => {
      await gate;
      return {
        success: true,
        servicePlan: { ...planWithTwoSections, planKey, ...body },
      };
    });

    const user = userEvent.setup();
    renderEditor({ hideIdleViewFooter: true });
    const planList = await screen.findByRole("region", { name: "Service plan" });
    expect(screen.queryByRole("group", { name: "Plan controls" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("button", { name: "Add section" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add section" }));
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Plan controls" })).toHaveTextContent(/Saving/),
    );
    await user.click(screen.getByRole("button", { name: /^Done$/i }));

    try {
      await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), { timeout: 5_000 });
      expect(screen.getByRole("group", { name: "Plan controls" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Add section" })).not.toBeInTheDocument();
    } finally {
      await act(async () => finishSave());
    }
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Plan controls" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("region", { name: "Service plan" })).toBe(planList);
  });

  it("undoes and redoes a structural edit, and autosaves the restored plan", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    expect(await screen.findByDisplayValue("Worship")).toBeInTheDocument();
    // Nothing edited yet, so neither control is live.
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: /More tools for Worship/i }),
    );
    await user.click(screen.getByRole("menuitem", { name: /Remove section/i }));
    expect(screen.queryByDisplayValue("Worship")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByDisplayValue("Worship")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();

    // The undone plan is the plan of record — autosave persists it.
    await waitFor(
      () => {
        expect(
          mockSaveServicePlan.mock.calls
            .at(-1)?.[2]
            .sections.map((section) => section.name),
        ).toEqual(["Worship", "Word"]);
      },
      { timeout: 3_000 },
    );

    await user.click(screen.getByRole("button", { name: "Redo" }));
    expect(screen.queryByDisplayValue("Worship")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  it("undoes with the keyboard and clears history when the operator clicks Done", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.click(
      await screen.findByRole("button", { name: /More tools for Word/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Remove section/i }),
    );
    expect(screen.queryByDisplayValue("Word")).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: "z", ctrlKey: true });
    expect(await screen.findByDisplayValue("Word")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "z", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByDisplayValue("Word")).not.toBeInTheDocument();
    });

    // Done commits the editing session, so there is nothing left to step back
    // through when the operator returns to Edit.
    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  it("does not record or autosave unchanged timing fields during an edit session", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        ...planWithTwoSections,
        sections: [{
          id: "section-1",
          name: "Worship",
          elements: [{
            id: "timed-item",
            type: "free",
            title: plainTextToRichText("Welcome"),
            startTime: "09:03",
            durationMinutes: 3,
            durationSeconds: 185,
          }],
        }],
      },
    });
    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    const time = await screen.findByLabelText(/^Time/i);
    fireEvent.focus(time);
    fireEvent.blur(time);
    const duration = screen.getByLabelText(/^Duration/i);
    fireEvent.focus(duration);
    fireEvent.blur(duration);
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 1_300));
    });
    expect(mockSaveServicePlan).not.toHaveBeenCalled();
  });

  it("collapses a typing burst on one field into a single undo step", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    const sectionName = await screen.findByDisplayValue("Worship");
    await user.clear(sectionName);
    await user.type(sectionName, "Opening");
    expect(await screen.findByDisplayValue("Opening")).toBeInTheDocument();

    // One press returns the whole burst — including the clear, which shares the
    // field's coalesce key — rather than one character.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByDisplayValue("Worship")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("keeps removing a note its own undo step, even right after typing in it", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free",
                title: plainTextToRichText("Welcome"),
                notes: plainTextToRichText("Original"),
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.click(screen.getByRole("button", { name: /Expand notes/i }));
    await user.click(await screen.findByRole("textbox", { name: "Notes" }));
    await user.keyboard("X");

    // Removing lands immediately after the typing burst and writes the same
    // `notes` shape, so only the row can say it is a discrete action.
    await user.click(screen.getByRole("button", { name: /Remove note/i }));
    await waitFor(
      () => {
        expect(
          richTextToPlainText(
            mockSaveServicePlan.mock.calls.at(-1)![2].sections[0].elements[0]
              .notes,
          ),
        ).not.toContain("X");
      },
      { timeout: 3_000 },
    );
    mockSaveServicePlan.mockClear();

    // Undo must land on the typed note, not jump back past the typing too.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(
      () => {
        expect(
          richTextToPlainText(
            mockSaveServicePlan.mock.calls.at(-1)![2].sections[0].elements[0]
              .notes,
          ),
        ).toContain("X");
      },
      { timeout: 3_000 },
    );
  });

  it("leaves undo alone for a field that owns its own history", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: planWithTwoSections,
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.click(
      await screen.findByRole("button", { name: /More tools for Word/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /Remove section/i }),
    );

    // Plain inputs carry data-ignore-undo so the browser's own character-level
    // undo still applies inside them; the plan-level step must not also fire.
    fireEvent.keyDown(await screen.findByDisplayValue("Worship"), {
      key: "z",
      ctrlKey: true,
    });
    expect(screen.queryByDisplayValue("Word")).not.toBeInTheDocument();

    // A rich-text field marks the keystroke handled before it reaches us.
    const markHandled = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", markHandled, true);
    fireEvent.keyDown(document, { key: "z", ctrlKey: true, cancelable: true });
    document.removeEventListener("keydown", markHandled, true);
    expect(screen.queryByDisplayValue("Word")).not.toBeInTheDocument();
  });

  it("loads an existing plan for the occurrence instead of offering to start from scratch", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
              },
            ],
          },
        ],
      },
    });

    renderEditor();

    // Existing plans open in compact view mode — titles are text, not inputs.
    expect(
      await screen.findByRole("button", {
        name: "View full name: Living Hope",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /^Title/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Start from scratch/i }),
    ).not.toBeInTheDocument();
  });

  it("offers starter actions again when an existing plan has no sections left", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [],
      },
    });

    renderEditor();

    expect(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Choose import source/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /Import from Service Planning/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /Choose a template/i }),
    ).toHaveLength(2);
    expect(screen.queryByLabelText(/Plan name/i)).not.toBeInTheDocument();
  });

  it("returns to starter actions after the last section is removed", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    expect(await screen.findByDisplayValue("Worship")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /More tools for Worship/i }),
    );
    await user.click(screen.getByRole("menuitem", { name: /Remove section/i }));

    expect(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Worship")).not.toBeInTheDocument();
  });

  it("keeps the draft editor after starting from scratch on a cleared plan", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(
      await screen.findByRole("button", { name: /Start from scratch/i }),
    );

    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    await user.click(
      screen.getByRole("menuitem", { name: /Edit service details/i }),
    );
    expect(await screen.findByLabelText(/Plan name/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Close/i }));
    expect(
      screen.queryByRole("button", { name: /Start from scratch/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Add item$/i })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: /Add section/i }),
    ).toBeInTheDocument();
  });

  it("collapses an existing element to a single line with compact chips, and expands/collapses on click", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                startTime: "10:00",
                durationMinutes: 5,
                assignedName: "Jane Doe",
                notes: plainTextToRichText("Slow the tempo down."),
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({
      teams: [
        {
          teamId: "team-band",
          churchId: "church-1",
          name: "Band",
          memberIds: [],
        },
      ],
    });

    expect(
      screen.queryByRole("button", { name: /Assignees for Living Hope/i }),
    ).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));

    // Name, time, duration and assignee are all editable on the one-line row
    // itself — nothing has to be expanded to change them.
    expect(await screen.findByLabelText(/^Title/i)).toHaveValue("Living Hope");
    expect(screen.getByLabelText(/^Time/i)).toHaveValue("10:00 AM");
    expect(screen.getByLabelText(/^Duration/i)).toHaveValue("5 min");
    await user.type(screen.getByLabelText(/^Title/i), "!");
    expect(screen.getByLabelText(/^Title/i)).toHaveValue("Living Hope!");
    await user.click(
      screen.getByRole("button", {
        name: /Show all 1 participant for Living Hope/i,
      }),
    );
    expect(await screen.findByLabelText(/^Assigned to/i)).toHaveValue(
      "Jane Doe",
    );
    await user.click(screen.getByRole("button", { name: /Close side panel/i }));
    await user.click(screen.getByRole("button", { name: /^Done$/i }));

    // Content and notes stay close to the row, but use separate actions.
    // Existing notes start minimized to one preview line — expand to edit.
    // AnimateCollapse keeps the editor mounted while minimized, so prefer roles
    // over getByText (preview and hidden editor both contain the note text).
    expect(
      await screen.findByRole("button", { name: /Expand notes/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Notes" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Edit$/i })).toBeInTheDocument();
  });

  it("resets shared, team, and role note editors across edit sessions without losing edits", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "opening",
                type: "free",
                title: plainTextToRichText("Opening"),
                notes: plainTextToRichText("Shared opening note"),
                teamNotes: [
                  {
                    id: "band-note",
                    label: "Band",
                    note: plainTextToRichText("Band cue"),
                  },
                  {
                    id: "camera-note",
                    scope: "role",
                    positionId: "camera",
                    label: "Camera",
                    note: plainTextToRichText("Camera cue"),
                  },
                ],
              },
              {
                id: "message",
                type: "free",
                title: plainTextToRichText("Message"),
                notes: plainTextToRichText("Shared message note"),
              },
            ],
          },
          {
            id: "section-2",
            name: "Post-service",
            elements: [
              {
                id: "closing",
                type: "free",
                title: plainTextToRichText("Closing"),
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({
      teams: [
        {
          teamId: "team-media",
          churchId: "church-1",
          name: "Media Team",
          memberIds: [],
        },
      ],
      positions: [
        {
          positionId: "camera",
          churchId: "church-1",
          teamId: "team-media",
          name: "Camera",
        },
      ],
    });

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    for (const trigger of screen.getAllByRole("button", { name: /Expand notes/i })) {
      await user.click(trigger);
    }
    await user.click(screen.getByRole("button", { name: /Expand Band/i }));
    await user.click(screen.getByRole("button", { name: /Expand Camera/i }));
    await user.click(screen.getAllByRole("button", { name: "Collapse section" })[1]);

    mockSaveServicePlan.mockClear();
    const sharedNotes = screen.getAllByRole("textbox", { name: "Notes" });
    expect(sharedNotes).toHaveLength(2);
    await user.click(sharedNotes[0]);
    await user.keyboard(" Revised");
    await user.click(screen.getByRole("textbox", { name: "Band note" }));
    await user.keyboard(" Revised");
    const cameraNote = screen.getByRole("textbox", { name: /Camera note/i });
    await user.click(cameraNote);
    await user.keyboard(" Revised");

    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /Expand notes/i })).toHaveLength(2),
    );
    expect(screen.getAllByRole("button", { name: /Expand notes/i })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Expand Band/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Expand Camera/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand section" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Expand notes/i })[0]).toHaveTextContent("Revised");
    expect(screen.getByRole("button", { name: /Expand Band/i })).toHaveTextContent("Revised");
    expect(screen.getByRole("button", { name: /Expand Camera/i })).toHaveTextContent("Revised");
    expect(screen.queryByRole("textbox", { name: "Notes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Band note" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Camera note/i })).not.toBeInTheDocument();

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const saved = mockSaveServicePlan.mock.calls.at(-1)![2];
    expect(richTextToPlainText(saved.sections[0].elements[0].notes)).toContain("Revised");
    expect(
      richTextToPlainText(
        saved.sections[0].elements[0].teamNotes?.find((note) => note.id === "band-note")?.note,
      ),
    ).toContain("Revised");
    expect(
      richTextToPlainText(
        saved.sections[0].elements[0].teamNotes?.find((note) => note.id === "camera-note")?.note,
      ),
    ).toContain("Revised");

    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    expect(screen.getAllByRole("button", { name: /Expand notes/i })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Expand Band/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Expand Camera/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand section" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Notes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Band note" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Camera note/i })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /Expand notes/i })[0]);
    expect(await screen.findByRole("textbox", { name: "Notes" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    await user.click(screen.getAllByRole("button", { name: /Expand notes/i })[0]);
    expect(await screen.findByRole("textbox", { name: "Notes" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("autosaves note typing without requiring the editor to blur", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "free",
                title: plainTextToRichText("Welcome"),
                notes: plainTextToRichText("Original"),
              },
            ],
          },
        ],
      },
    });
    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.click(screen.getByRole("button", { name: /Expand notes/i }));
    const notes = await screen.findByRole("textbox", { name: "Notes" });
    mockSaveServicePlan.mockClear();

    await user.click(notes);
    await user.keyboard("X");

    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const [, , body] = mockSaveServicePlan.mock.calls.at(-1)!;
    expect(richTextToPlainText(body.sections[0].elements[0].notes)).toContain(
      "X",
    );
    expect(notes).toHaveFocus();
  });

  it("hides notes from the plan view without changing saved content", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                notes: plainTextToRichText("Slow the tempo down."),
                teamNotes: [
                  {
                    id: "tn-1",
                    label: "Band",
                    note: plainTextToRichText("Watch the bridge cue."),
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    expect(
      await screen.findByRole("button", { name: /Expand notes/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Expand Band/i }),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /^Notes:/i }),
    );
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /Expand notes/i }),
      ).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /Expand Band/i }),
      ).not.toBeInTheDocument();
    });

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: /^Notes:/i }));
    const hideNotesMenuItem = await screen.findByRole("menuitemcheckbox", {
      name: /^Hide notes$/i,
    });
    expect(hideNotesMenuItem).toHaveAttribute("data-state", "checked");
    await user.click(hideNotesMenuItem);
    expect(
      await screen.findByRole("button", { name: /Expand notes/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Expand Band/i }),
    ).toBeInTheDocument();
  });

  it("filters the plan view to one team's notes", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                notes: plainTextToRichText("Slow the tempo down."),
                teamNotes: [
                  {
                    id: "tn-1",
                    label: "Band",
                    note: plainTextToRichText("Watch the bridge cue."),
                  },
                  {
                    id: "tn-2",
                    label: "Media Team",
                    note: plainTextToRichText("Lower house lights."),
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    expect(
      await screen.findByRole("button", { name: /Expand Band/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Expand Media Team/i }),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: /^Notes:/i }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: /^Band$/i }),
    );

    expect(
      screen.getByRole("button", { name: /Expand Band/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Expand Media Team/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Expand notes/i }),
    ).toBeInTheDocument();

    const teamIndicator = screen.getByRole("button", {
      name: "Open Notes filters: Notes filtered by team: Band",
    });
    expect(teamIndicator).toHaveAttribute(
      "title",
      "Notes filtered by team: Band",
    );
    await user.click(teamIndicator);
    expect(
      await screen.findByRole("menuitemcheckbox", { name: /^Hide notes$/i }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by team: Band",
    }));
    expect(screen.queryByRole("button", { name: /^Open Notes filters:/i }))
      .not.toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePublicNotesTeam")).toBeNull();
    expect(screen.getByRole("button", { name: /Expand Media Team/i })).toBeInTheDocument();
  });

  it("keeps the plan-level Add item control available while sections collapse", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();

    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await screen.findByLabelText(/^Title/i);
    expect(
      screen.getByRole("button", { name: /Choose item destination/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Collapse section/i }));
    // Collapsed section content stays mounted for the height animation but is
    // aria-hidden / inert — role queries should not see it.
    expect(
      screen.getByRole("button", { name: /Expand section/i }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("textbox", { name: /^Title/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Choose item destination/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Expand section/i }));
    expect(
      await screen.findByRole("textbox", { name: /^Title/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Choose item destination/i }),
    ).toBeInTheDocument();
  });

  it("disables editing controls when canEdit is false", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [{ id: "section-1", name: "Worship", elements: [] }],
      },
    });

    renderEditor({ canEdit: false });

    expect(
      screen.queryByRole("button", { name: /Save plan/i }),
    ).not.toBeInTheDocument();
    expect(await screen.findByText("Synced")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Edit$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Add section/i }),
    ).not.toBeInTheDocument();
  });

  it("catches up schedule progress and missed publicLive changes after a long resume under StrictMode", async () => {
    let nowMs = Date.parse("2026-07-26T14:01:00.000Z");
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    const sections = [
      {
        id: "section-1",
        name: "Worship",
        elements: [
          {
            id: "welcome",
            type: "free",
            title: plainTextToRichText("Welcome"),
            startTime: "14:00",
            durationMinutes: 5,
          },
          {
            id: "message",
            type: "free",
            title: plainTextToRichText("Message"),
            startTime: "14:05",
            durationMinutes: 30,
          },
        ],
      },
    ];
    const initialPlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      timezone: "UTC",
      revision: 4,
      sections,
      publicLive: { mode: "schedule" as const },
    } as ServicePlan;
    const resumedPlan = {
      ...initialPlan,
      publicLive: { mode: "manual" as const, currentElementId: "message" },
    };
    let getServicePlanCallCount = 0;
    mockGetServicePlan.mockImplementation(async () => ({
      success: true,
      servicePlan: getServicePlanCallCount++ < 2 ? initialPlan : resumedPlan,
    }));
    const onPlanTimingChange = jest.fn();

    try {
      render(<StrictMode>{editorTree({ onPlanTimingChange })}</StrictMode>);
      expect(
        await screen.findByLabelText("Live on schedule: Welcome"),
      ).toBeInTheDocument();
      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(2));
      expect(onPlanTimingChange).toHaveBeenCalledWith(
        expect.objectContaining({
          timezone: "UTC",
          startsAt: initialPlan.startsAt,
        }),
      );

      act(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        nowMs += 10_001;
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(3));
      expect(
        screen.getByLabelText("Live (pinned): Message"),
      ).toBeInTheDocument();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("shows remote Make Live times after the service plan refreshes on resume", async () => {
    let nowMs = Date.parse("2026-07-26T14:01:00.000Z");
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    const initialPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      timezone: "UTC",
      revision: 4,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
              startTime: "14:00",
              durationSeconds: 300,
            },
            {
              id: "message",
              type: "free",
              title: plainTextToRichText("Message"),
              startTime: "14:05",
              durationSeconds: 1_800,
            },
          ],
        },
      ],
      publicLive: { mode: "schedule" },
    };
    const remoteLivePlan: ServicePlan = {
      ...initialPlan,
      publicLive: {
        mode: "anchored",
        currentElementId: "message",
        startedAt: "2026-07-26T13:57:00.000Z",
      },
    };
    let getServicePlanCallCount = 0;
    mockGetServicePlan.mockImplementation(async () => ({
      success: true,
      servicePlan: getServicePlanCallCount++ < 2 ? initialPlan : remoteLivePlan,
    }));

    try {
      render(<StrictMode>{editorTree({})}</StrictMode>);
      expect(
        await screen.findByLabelText("Live on schedule: Welcome"),
      ).toBeInTheDocument();
      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(2));

      act(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        nowMs += 10_001;
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(3));
      expect(
        screen.getByLabelText("Live-adjusted time 01:57 PM; planned 02:05 PM"),
      ).toHaveClass("text-blue-300");
      expect(screen.getByText("02:00 PM", { selector: "time" })).toHaveClass(
        "text-gray-400",
      );
      expect(mockSaveServicePlan).not.toHaveBeenCalled();
      expect(
        remoteLivePlan.sections[0].elements.map((element) => element.startTime),
      ).toEqual(["14:00", "14:05"]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("preserves an unsaved draft and merges an independent remote change on resume", async () => {
    let nowMs = Date.parse("2026-07-26T14:01:00.000Z");
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    let resolveSave: (() => void) | null = null;
    const initialPlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      revision: 1,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
        {
          id: "section-2",
          name: "Response",
          elements: [
            {
              id: "response",
              type: "free",
              title: plainTextToRichText("Response"),
            },
          ],
        },
      ],
    } as ServicePlan;
    mockGetServicePlan
      .mockResolvedValueOnce({ success: true, servicePlan: initialPlan })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: { ...initialPlan, revision: 9, name: "Remote version" },
      });
    mockSaveServicePlan.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSave = () =>
            resolve({ success: true, servicePlan: initialPlan });
        }),
    );

    try {
      const user = userEvent.setup();
      renderEditor({ initialEditing: true });
      await screen.findByDisplayValue("Worship");
      await user.click(
        screen.getByRole("button", { name: /More tools for Worship/i }),
      );
      await user.click(
        screen.getByRole("menuitem", { name: /Remove section/i }),
      );
      expect(screen.queryByDisplayValue("Worship")).not.toBeInTheDocument();
      expect(screen.getAllByDisplayValue("Response").length).toBeGreaterThan(0);

      act(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        nowMs += 10_001;
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await waitFor(() => expect(mockGetServicePlan).toHaveBeenCalledTimes(2));
      const finishSave = resolveSave as (() => void) | null;
      if (finishSave) await act(async () => finishSave());
      expect(screen.queryByDisplayValue("Worship")).not.toBeInTheDocument();
      expect(screen.getAllByDisplayValue("Response").length).toBeGreaterThan(0);
      expect(await screen.findByText("Remote version")).toBeInTheDocument();
      expect(
        screen.queryByText("Plan changed elsewhere"),
      ).not.toBeInTheDocument();
    } finally {
      const finishSave = resolveSave as (() => void) | null;
      if (finishSave) {
        await act(async () => finishSave());
      }
      nowSpy.mockRestore();
    }
  });

  it("shares from plan actions on narrow layouts and lets an editor make an item live from its row", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    // Make live only appears on the service's calendar day — pin this
    // occurrence to "today" in the mocked church timezone so the control is available.
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    // Plan key still uses the UTC YYYY-MM-DD from startsAt (getOccurrenceDate).
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const publishedPlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      published: true,
      publicLive: { mode: "schedule" },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
            {
              id: "message",
              type: "free",
              title: plainTextToRichText("Message"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: publishedPlan,
      publicUrls: {
        team: "https://www.worshipsync.net/#/services/share-token",
        general: "https://www.worshipsync.net/#/services/general-share-token",
      },
    });
    mockUpdateServicePlanPublicLive
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: {
            mode: "anchored",
            currentElementId: "welcome",
            startedAt: new Date().toISOString(),
          },
        },
      })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: { mode: "manual", currentElementId: "welcome" },
        },
      })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: { mode: "manual", currentElementId: "message" },
        },
      })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: {
            mode: "anchored",
            currentElementId: "message",
            startedAt: new Date().toISOString(),
          },
        },
      });

    const user = userEvent.setup();
    renderEditor({ occurrence: todayOccurrence });
    await screen.findByText("Welcome");
    const cancelEmailDialog = async () => {
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("heading", { name: "Email service plan" }),
        ).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(document.body).not.toHaveAttribute("data-scroll-locked"),
      );
      await waitFor(() =>
        expect(document.body).not.toHaveStyle({ pointerEvents: "none" }),
      );
    };

    // Header Share is md+ only (`hidden md:inline-flex`); below that (and in
    // jsdom, where the base `hidden` rule wins) share stays in Plan actions.
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    expect(
      await screen.findByRole("menuitem", { name: /Save as template/i }),
    ).toBeInTheDocument();
    await user.click(getShareSubmenuTrigger());
    const planActionsMenu = screen.getByRole("menu");
    expect(planActionsMenu).toHaveClass(
      "w-80",
      "max-w-[calc(100vw-1rem)]",
      "md:w-64",
    );
    expect(
      await screen.findByRole("button", { name: /Copy detailed view link/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /View detailed view/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Copy simple view link/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /View simple view/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Email detailed view/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Email simple view/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Copy detailed view link/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.getByRole("button", { name: /View detailed view/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.getByRole("button", { name: /Email detailed view/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.getByRole("button", { name: /Copy simple view link/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.getByRole("button", { name: /View simple view/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.getByRole("button", { name: /Email simple view/i }),
    ).toHaveClass("max-md:min-w-0");
    expect(
      screen.queryByRole("menuitem", { name: /^Email$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /Disable shared links/i }),
    ).toBeInTheDocument();
    // The pair is symmetric now: a published plan says so instead of only
    // offering the off switch.
    expect(
      screen.getByRole("menuitem", { name: /Shared links enabled/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /Enable shared links/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Serving links include notes/i),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Email detailed view/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Email service plan" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: /^Subject:/ }),
    ).toHaveDisplayValue(/Easter Sunday Service Plan/);
    expect(
      screen.getByText(/current detailed service plan link/i),
    ).toBeInTheDocument();
    await cancelEmailDialog();

    await user.keyboard("{Escape}");

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(getShareSubmenuTrigger());
    await user.click(
      screen.getByRole("button", { name: /Email simple view/i }),
    );
    expect(
      await screen.findByText(/current simple service plan link/i),
    ).toBeInTheDocument();
    await cancelEmailDialog();
    await user.keyboard("{Escape}");

    await user.click(
      await screen.findByRole("button", { name: /Make Welcome live/i }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenCalledWith(
        "church-1",
        planKey,
        { mode: "anchored", currentElementId: "welcome" },
      );
    });
    expect(
      await screen.findByLabelText(/Live, started .*: Welcome/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    expect(
      await screen.findByRole("menuitem", { name: /Pause automatic advance/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /Return to planned schedule/i }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("menuitem", { name: /Pause automatic advance/i }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenLastCalledWith(
        "church-1",
        planKey,
        { mode: "manual", currentElementId: "welcome" },
      );
    });

    await user.click(
      await screen.findByRole("button", { name: /Make Message live/i }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenLastCalledWith(
        "church-1",
        planKey,
        { mode: "manual", currentElementId: "message" },
      );
    });

    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    expect(
      await screen.findByRole("menuitem", {
        name: /Continue automatic timing/i,
      }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("menuitem", { name: /Continue automatic timing/i }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenLastCalledWith(
        "church-1",
        planKey,
        { mode: "anchored", currentElementId: "message" },
      );
    });
    await user.click(screen.getByRole("button", { name: /Plan actions/i }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: /Return to planned schedule/i,
      }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenLastCalledWith(
        "church-1",
        planKey,
        { mode: "schedule" },
      );
    });
  });

  it("refreshes live controls at midnight when a manual item stays selected", async () => {
    const startOfDay = Date.parse("2026-07-27T03:59:30.000Z");
    const occurrenceDate = "2026-07-26";
    const startsAt = `${occurrenceDate}T14:00:00.000Z`;
    const dayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${startsAt}`,
      serviceId: "service-1",
      name: "Sunday Service",
      startsAt,
    };
    const planKey = `service-1@${occurrenceDate}`;
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: `church-1::${planKey}`,
        churchId: "church-1",
        planKey,
        serviceId: "service-1",
        date: occurrenceDate,
        name: "Sunday Service",
        startsAt,
        published: true,
        publicLive: { mode: "manual", currentElementId: "welcome" },
        sections: [{
          id: "section-1",
          name: "Worship",
          elements: [
            { id: "welcome", type: "free", title: plainTextToRichText("Welcome") },
            { id: "message", type: "free", title: plainTextToRichText("Message") },
          ],
        }],
      },
    });

    jest.useFakeTimers();
    jest.setSystemTime(startOfDay);
    const view = renderEditor({ occurrence: dayOccurrence });
    try {
      expect(
        await screen.findByRole("button", { name: /Make Message live/i }),
      ).toBeInTheDocument();
      await act(async () => {
        jest.setSystemTime(Date.parse("2026-07-27T04:00:00.000Z"));
        jest.advanceTimersByTime(1_000);
      });
      expect(
        screen.queryByRole("button", { name: /Make Message live/i }),
      ).not.toBeInTheDocument();
    } finally {
      view.unmount();
      jest.useRealTimers();
    }
  });

  it("offers an explicit publish for an unpublished plan", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const draftPlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      published: false,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: draftPlan,
    });
    mockPublishServicePlan.mockResolvedValue({
      success: true,
      servicePlan: { ...draftPlan, published: true },
      publicUrl: "/public/plan",
    });

    const user = userEvent.setup();
    renderEditor({ occurrence: todayOccurrence });
    await screen.findByText("Welcome");

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(getShareSubmenuTrigger());

    // Previously the only way to publish was to copy a link you did not want.
    // Worded as enable/disable because many plans can be published at once —
    // the current-service link picks whichever is running or next.
    const publishItem = await screen.findByRole("menuitem", {
      name: /Enable shared links/i,
    });
    expect(
      screen.queryByRole("menuitem", { name: /Disable shared links/i }),
    ).not.toBeInTheDocument();

    await user.click(publishItem);

    await waitFor(() => {
      expect(mockPublishServicePlan).toHaveBeenCalledWith("church-1", planKey);
    });
  });

  it("scrolls to the live item in view mode when the live element changes", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const publishedPlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      published: true,
      publicLive: { mode: "schedule" },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
            {
              id: "message",
              type: "free",
              title: plainTextToRichText("Message"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: publishedPlan,
    });
    mockUpdateServicePlanPublicLive
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: {
            mode: "anchored",
            currentElementId: "welcome",
            startedAt: new Date().toISOString(),
          },
        },
      })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: {
          ...publishedPlan,
          publicLive: {
            mode: "anchored",
            currentElementId: "message",
            startedAt: new Date().toISOString(),
          },
        },
      });

    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockReturnValue(true);
    const layout = mockPlanLayout();

    const user = userEvent.setup();
    renderEditor({ occurrence: todayOccurrence });

    await user.click(
      await screen.findByRole("button", { name: /Make Welcome live/i }),
    );
    await waitFor(() => {
      expect(keepInView).toHaveBeenCalledWith(
        expect.objectContaining({
          shouldScrollToCenter: true,
        }),
      );
    });
    expect(
      screen.getByLabelText(/Live, started .*: Welcome/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Service plan" }),
    ).toBeInTheDocument();

    keepInView.mockClear();
    await user.click(await screen.findByRole("button", { name: /^Edit$/i }));
    await user.click(await screen.findByRole("button", { name: /^Done$/i }));
    await user.click(
      await screen.findByRole("button", { name: /Make Message live/i }),
    );
    await waitFor(() => {
      expect(mockUpdateServicePlanPublicLive).toHaveBeenLastCalledWith(
        "church-1",
        planKey,
        { mode: "anchored", currentElementId: "message" },
      );
    });
    // Still editing — do not follow live yet.
    await waitFor(() => {
      expect(keepInView).toHaveBeenCalledWith(
        expect.objectContaining({
          shouldScrollToCenter: true,
        }),
      );
    });
    keepInView.mockRestore();
    layout.mockRestore();
  });

  it("keeps every adjusted time from the Make Live anchor after automatic advancement", async () => {
    const nowMs = Date.parse("2026-07-26T14:06:00.000Z");
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(nowMs);
    const livePlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      timezone: "UTC",
      publicLive: {
        mode: "anchored",
        currentElementId: "song",
        startedAt: "2026-07-26T14:02:00.000Z",
      },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
              startTime: "14:00",
              durationSeconds: 300,
            },
            {
              id: "song",
              type: "free",
              title: plainTextToRichText("Song"),
              startTime: "14:05",
              durationSeconds: 60,
            },
            {
              id: "closing",
              type: "free",
              title: plainTextToRichText("Closing"),
              startTime: "14:06",
              durationSeconds: 600,
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: livePlan,
    });

    try {
      const user = userEvent.setup();
      renderEditor();

      expect(
        await screen.findByLabelText(
          "Live-adjusted time 02:02 PM; planned 02:05 PM",
        ),
      ).toHaveClass("text-blue-300");
      expect(
        screen.getByLabelText("Live-adjusted time 02:03 PM; planned 02:06 PM"),
      ).toHaveClass("text-blue-300");
      expect(screen.getByText("02:00 PM", { selector: "time" })).toHaveClass(
        "text-gray-400",
      );
      expect(
        screen.getByLabelText("Live, started 2:02 PM: Closing"),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^Edit$/i }));
      expect(
        screen
          .getAllByLabelText("Time")
          .map((input) => (input as HTMLInputElement).value),
      ).toEqual(["02:00 PM", "02:05 PM", "02:06 PM"]);
      expect(mockSaveServicePlan).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("follows by default and resumes the same live row inside the plan list", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const livePlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      publicLive: { mode: "manual", currentElementId: "welcome" },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
            {
              id: "song",
              type: "free",
              title: plainTextToRichText("Opening song"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: livePlan,
    });
    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockReturnValue(true);
    const layout = mockPlanLayout();
    const user = userEvent.setup();

    renderEditor({ occurrence: todayOccurrence, hideIdleViewFooter: true });
    await waitFor(() => expect(keepInView).toHaveBeenCalled());
    expect(keepInView.mock.calls[0][0].parent).toHaveAttribute(
      "id",
      "service-plan-list",
    );
    const initialCallCount = keepInView.mock.calls.length;

    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
    const planRegion = screen.getByRole("region", { name: "Service plan" });
    fireEvent.pointerDown(planRegion);
    fireEvent.scroll(planRegion);
    const followButton = await screen.findByRole("button", {
      name: /Follow live/i,
    });
    await user.click(followButton);
    await waitFor(() => {
      expect(keepInView).toHaveBeenCalledTimes(initialCallCount + 1);
    });
    expect(
      screen.queryByRole("button", { name: /Follow live/i }),
    ).not.toBeInTheDocument();

    expect(screen.queryByRole("group", { name: "Plan controls" })).not.toBeInTheDocument();

    const resumedCallCount = keepInView.mock.calls.length;
    await user.click(screen.getByRole("button", { name: /^Edit$/i }));
    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    expect(keepInView).toHaveBeenCalledTimes(resumedCallCount);
    keepInView.mockRestore();
    layout.mockRestore();
  });

  it("preserves the editing viewport and shows Follow live when the live row is outside the plan viewport", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const livePlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      publicLive: { mode: "manual", currentElementId: "welcome" },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: livePlan,
    });

    let rowTop = 140;
    const getRect = jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.id === "service-plan-list") {
          return {
            x: 0,
            y: 100,
            width: 600,
            height: 200,
            top: 100,
            bottom: 300,
            left: 0,
            right: 600,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (this.id === "service-plan-element-welcome") {
          return {
            x: 0,
            y: rowTop,
            width: 500,
            height: 30,
            top: rowTop,
            bottom: rowTop + 30,
            left: 0,
            right: 500,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          toJSON: () => ({}),
        } as DOMRect;
      });
    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockImplementation(({ child, parent }) => {
        rowTop = 140;
        parent.scrollTop = 140;
        return true;
      });
    const user = userEvent.setup();

    try {
      renderEditor({ occurrence: todayOccurrence });
      await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(1));
      const planList = screen.getByRole("region", { name: "Service plan" });
      Object.defineProperty(planList, "clientHeight", {
        configurable: true,
        value: 200,
      });

      await user.click(screen.getByRole("button", { name: /^Edit$/i }));
      rowTop = 20;
      planList!.scrollTop = 480;
      await user.click(screen.getByRole("button", { name: /^Done$/i }));

      expect(
        await screen.findByRole("button", { name: /Follow live/i }),
      ).toBeInTheDocument();
      expect(planList!.scrollTop).toBe(480);
      expect(rowTop).toBe(20);
      expect(keepInView).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Follow live/i }));
      await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(2));
      expect(rowTop).toBe(140);
      expect(planList!.scrollTop).toBe(140);
    } finally {
      getRect.mockRestore();
      keepInView.mockRestore();
    }
  });

  it("reconciles on return to Plan and keeps an explicit pause across tabs", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const initialPlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      publicLive: { mode: "manual", currentElementId: "welcome" },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
            {
              id: "song",
              type: "free",
              title: plainTextToRichText("Opening song"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: initialPlan,
    });
    let resolveLiveUpdate:
      | ((result: { success: true; servicePlan: ServicePlan }) => void)
      | null = null;
    mockUpdateServicePlanPublicLive
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLiveUpdate = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLiveUpdate = resolve;
          }),
      );
    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockReturnValue(true);
    const layout = mockPlanLayout();
    const user = userEvent.setup();

    renderEditor({ occurrence: todayOccurrence });
    await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(1));
    const makeSongLive = await screen.findByRole("button", {
      name: /Make Opening song live/i,
    });

    await user.click(makeSongLive);
    await waitFor(() =>
      expect(mockUpdateServicePlanPublicLive).toHaveBeenCalledTimes(1),
    );
    await user.click(screen.getByRole("tab", { name: "Rehearse" }));
    await act(async () =>
      resolveLiveUpdate?.({
        success: true,
        servicePlan: {
          ...initialPlan,
          publicLive: { mode: "manual", currentElementId: "song" },
        },
      }),
    );
    await user.click(
      screen.getByRole("tab", { name: "Plan / Order of service" }),
    );
    await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(2));
    expect(keepInView.mock.calls[1][0].child).toHaveAttribute(
      "id",
      "service-plan-element-song",
    );

    fireEvent.wheel(screen.getByRole("region", { name: "Service plan" }));
    expect(
      await screen.findByRole("button", { name: /Follow live/i }),
    ).toBeInTheDocument();
    const makeWelcomeLive = await screen.findByRole("button", {
      name: /Make Welcome live/i,
    });
    await user.click(makeWelcomeLive);
    await waitFor(() =>
      expect(mockUpdateServicePlanPublicLive).toHaveBeenCalledTimes(2),
    );
    await user.click(screen.getByRole("tab", { name: "Rehearse" }));
    await act(async () =>
      resolveLiveUpdate?.({
        success: true,
        servicePlan: {
          ...initialPlan,
          publicLive: { mode: "manual", currentElementId: "welcome" },
        },
      }),
    );
    await user.click(
      screen.getByRole("tab", { name: "Plan / Order of service" }),
    );
    expect(
      await screen.findByRole("button", { name: /Follow live/i }),
    ).toBeInTheDocument();
    expect(keepInView).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: /Follow live/i }));
    await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(3));
    expect(keepInView.mock.calls[2][0].child).toHaveAttribute(
      "id",
      "service-plan-element-welcome",
    );
    keepInView.mockRestore();
    layout.mockRestore();
  });

  it("waits for a collapsed live section's expansion before scrolling", async () => {
    const timeZone = "America/New_York";
    const todayDate = calendarDateInTimeZone(new Date(), timeZone);
    const todayStartsAt = `${todayDate}T14:00:00.000Z`;
    const todayOccurrence: TeamScheduleOccurrence = {
      occurrenceId: `service-1@${todayStartsAt}`,
      serviceId: "service-1",
      name: "Easter Sunday",
      startsAt: todayStartsAt,
    };
    const planKey = `service-1@${todayStartsAt.slice(0, 10)}`;
    const initialPlan: ServicePlan = {
      planId: `church-1::${planKey}`,
      churchId: "church-1",
      planKey,
      serviceId: "service-1",
      date: todayDate,
      name: "Easter Sunday",
      startsAt: todayStartsAt,
      publicLive: { mode: "manual", currentElementId: "welcome" },
      sections: [
        {
          id: "section-1",
          name: "Welcome",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
        {
          id: "section-2",
          name: "Worship",
          elements: [
            {
              id: "song",
              type: "free",
              title: plainTextToRichText("Opening song"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: initialPlan,
    });
    mockUpdateServicePlanPublicLive.mockResolvedValue({
      success: true,
      servicePlan: {
        ...initialPlan,
        publicLive: { mode: "manual", currentElementId: "song" },
      },
    });
    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockReturnValue(true);
    const layout = mockPlanLayout();
    let transitionRunning = false;
    const originalGetAnimations = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "getAnimations",
    );
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: () => (transitionRunning ? [{ playState: "running" }] : []),
    });

    try {
      renderEditor({ occurrence: todayOccurrence });
      await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(1));
      const makeSongLive = screen.getByRole("button", {
        name: /Make Opening song live/i,
      });
      const collapseButtons = screen.getAllByRole("button", {
        name: "Collapse section",
      });
      fireEvent.click(collapseButtons[1]);

      transitionRunning = true;
      fireEvent.click(makeSongLive);
      await waitFor(() =>
        expect(mockUpdateServicePlanPublicLive).toHaveBeenCalled(),
      );
      await act(async () => {
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => resolve()),
        );
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => resolve()),
        );
      });
      expect(keepInView).toHaveBeenCalledTimes(1);

      transitionRunning = false;
      fireEvent.transitionEnd(
        screen.getByRole("region", { name: "Service plan" }),
      );
      await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(2));
      expect(keepInView.mock.calls[1][0].child).toHaveAttribute(
        "id",
        "service-plan-element-song",
      );
    } finally {
      keepInView.mockRestore();
      layout.mockRestore();
      if (originalGetAnimations) {
        Object.defineProperty(
          HTMLElement.prototype,
          "getAnimations",
          originalGetAnimations,
        );
      } else {
        delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
      }
    }
  });

  it("starts a new follow cycle when the selected occurrence changes", async () => {
    const planFor = (target: TeamScheduleOccurrence): ServicePlan => {
      const planKey = `${target.serviceId}@${target.startsAt.slice(0, 10)}`;
      return {
        planId: `church-1::${planKey}`,
        churchId: "church-1",
        planKey,
        serviceId: target.serviceId,
        date: target.startsAt.slice(0, 10),
        name: target.name || "Easter Sunday",
        startsAt: target.startsAt,
        publicLive: { mode: "manual", currentElementId: "welcome" },
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "welcome",
                type: "free",
                title: plainTextToRichText("Welcome"),
              },
            ],
          },
        ],
      };
    };
    mockGetServicePlan
      .mockResolvedValueOnce({
        success: true,
        servicePlan: planFor(occurrence),
      })
      .mockResolvedValueOnce({
        success: true,
        servicePlan: planFor(nextOccurrence),
      });
    const keepInView = jest
      .spyOn(generalUtils, "keepElementInView")
      .mockReturnValue(true);
    const layout = mockPlanLayout();
    const { rerender } = render(editorTree({ occurrence }));

    await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(1));
    rerender(editorTree({ occurrence: nextOccurrence }));
    await waitFor(() => expect(keepInView).toHaveBeenCalledTimes(2));
    keepInView.mockRestore();
    layout.mockRestore();
  });

  it("publishes when copying a share link for an unpublished plan", async () => {
    const draftPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      published: false,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: draftPlan,
    });
    mockPublishServicePlan.mockResolvedValue({
      success: true,
      servicePlan: { ...draftPlan, published: true },
      publicUrl: "https://www.worshipsync.net/#/services/share-token",
      teamPublicUrl: "https://www.worshipsync.net/#/services/share-token",
      generalPublicUrl:
        "https://www.worshipsync.net/#/services/general-share-token",
    });

    const user = userEvent.setup();
    renderEditor();
    await screen.findByText("Welcome");

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(getShareSubmenuTrigger());
    await user.click(
      await screen.findByRole("button", { name: /Copy detailed view link/i }),
    );
    await waitFor(() => {
      expect(mockPublishServicePlan).toHaveBeenCalledWith(
        "church-1",
        "service-1@2026-07-26",
      );
    });
    expect(
      await screen.findByText(/Detailed view link copied/i),
    ).toBeInTheDocument();
  });

  it("publishes and opens a view link for an unpublished plan", async () => {
    const draftPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      startsAt: "2026-07-26T14:00:00.000Z",
      published: false,
      sections: [
        {
          id: "section-1",
          name: "Worship",
          elements: [
            {
              id: "welcome",
              type: "free",
              title: plainTextToRichText("Welcome"),
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: draftPlan,
    });
    mockPublishServicePlan.mockResolvedValue({
      success: true,
      servicePlan: { ...draftPlan, published: true },
      publicUrl: "https://www.worshipsync.net/#/services/share-token",
      teamPublicUrl: "https://www.worshipsync.net/#/services/share-token",
      generalPublicUrl:
        "https://www.worshipsync.net/#/services/general-share-token",
    });
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);

    const user = userEvent.setup();
    renderEditor();
    await screen.findByText("Welcome");

    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(getShareSubmenuTrigger());
    await user.click(
      await screen.findByRole("button", { name: /View simple view/i }),
    );
    await waitFor(() => {
      expect(mockPublishServicePlan).toHaveBeenCalledWith(
        "church-1",
        "service-1@2026-07-26",
      );
    });
    expect(openSpy).toHaveBeenCalledWith(
      "https://www.worshipsync.net/#/services/general-share-token",
      "_blank",
      "noopener,noreferrer",
    );
    openSpy.mockRestore();
  });

  it("flushes a published plan before sending its share email", async () => {
    const publishedPlan: ServicePlan = {
      ...planWithTwoSections,
      published: true,
    };
    const events: string[] = [];
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: publishedPlan,
      publicUrls: {
        team: "https://www.worshipsync.net/#/services/share-token",
      },
    });
    mockSaveServicePlan.mockImplementation(async (_churchId, planKey, body) => {
      events.push("save");
      return {
        success: true,
        servicePlan: {
          ...publishedPlan,
          ...body,
          planKey,
        } as ServicePlan,
      };
    });
    mockSendServicePlanShareEmail.mockImplementation(async () => {
      events.push("send");
      return {
        success: true,
        sent: 1,
        failed: 0,
        failedRecipients: [],
      };
    });

    const user = userEvent.setup();
    renderEditor({ initialEditing: true });

    const sectionName = await screen.findByDisplayValue("Worship");
    await user.clear(sectionName);
    await user.type(sectionName, "Opening");
    await user.click(
      await screen.findByRole("button", { name: /Plan actions/i }),
    );
    await user.click(getShareSubmenuTrigger());
    await user.click(
      await screen.findByRole("button", { name: /Email detailed view/i }),
    );
    await user.type(
      await screen.findByRole("textbox", { name: "To" }),
      "one@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Send email" }));

    await waitFor(() => {
      expect(mockSendServicePlanShareEmail).toHaveBeenCalledWith(
        "church-1",
        "service-1@2026-07-26",
        expect.objectContaining({ shareVersion: "detailed" }),
      );
    });
    expect(
      await screen.findByText(
        "Service plan email sent successfully to one@example.com.",
      ),
    ).toBeInTheDocument();
    expect(events).toEqual(["save", "send"]);
  });

  it("opens library song lyrics from a plan song badge", async () => {
    mockAllSongDocs = [
      {
        _id: "song-1",
        name: "Living Hope",
        type: "song",
        selectedArrangement: 0,
        arrangements: [
          {
            name: "Master",
            formattedLyrics: [
              {
                id: "v1",
                name: "Verse 1",
                words: "Who am I that the highest King",
              },
            ],
          },
        ],
      },
    ];
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Living Hope"),
                songRef: {
                  kind: "library",
                  songId: "song-1",
                  songName: "Living Hope",
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({ canEdit: false });

    await user.click(
      await screen.findByRole("button", {
        name: /View song details for Living Hope/i,
      }),
    );

    expect(
      await screen.findByText("Song details — Living Hope"),
    ).toBeInTheDocument();
    expect(screen.getByText("Verse 1")).toBeInTheDocument();
    expect(
      screen.getByText("Who am I that the highest King"),
    ).toBeInTheDocument();
  });

  it("opens a status popover for a pending song without edit access", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Response",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Appeal Song"),
                songRef: {
                  kind: "pending",
                  title: "Appeal Song",
                  lyricsText: "Come as you are",
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({ canEdit: false });

    const plan = await screen.findByRole("region", { name: "Service plan" });
    expect(
      within(plan).getByRole("img", { name: /Not in library/i }),
    ).toBeInTheDocument();
    await user.click(
      within(plan).getByRole("button", {
        name: /View song status for Appeal Song/i,
      }),
    );
    expect(await screen.findByText("Song not found")).toBeInTheDocument();
    const statusPopover = screen.getByRole("dialog");
    expect(within(statusPopover).getByText("Appeal Song")).toBeInTheDocument();
    expect(
      within(statusPopover).getByText("This song is not in the library."),
    ).toBeInTheDocument();
  });

  it("opens the status popover for a pending plan song in read mode", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Response",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Appeal Song"),
                songRef: {
                  kind: "pending",
                  title: "Appeal Song",
                  lyricsText: "Come as you are",
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({ canEdit: true });

    await user.click(
      await screen.findByRole("button", {
        name: /View song status for Appeal Song/i,
      }),
    );

    expect(await screen.findByText("Song not found")).toBeInTheDocument();
    const statusPopover = screen.getByRole("dialog");
    expect(within(statusPopover).getByText("Appeal Song")).toBeInTheDocument();
    expect(
      within(statusPopover).getByText("This song is not in the library."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Lyrics — Appeal Song")).not.toBeInTheDocument();
  });

  it("creates a pending song from Rehearse while preserving every Plan occurrence", async () => {
    const pendingSong = {
      kind: "pending" as const,
      title: "Appeal Song",
      lyricsText: "Come as you are",
    };
    mockAllSongDocs = [
      {
        _id: "created-song",
        name: "Appeal Song",
        type: "song",
        selectedArrangement: 0,
        arrangements: [],
        slides: [],
        shouldSendTo: { projector: true, monitor: true, stream: true },
      },
    ];
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Response",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Appeal Song"),
                songRef: pendingSong,
              },
              {
                id: "el-2",
                type: "free",
                title: plainTextToRichText("Prayer"),
              },
              {
                id: "el-3",
                type: "song",
                title: plainTextToRichText("Appeal Song continued"),
                songRef: pendingSong,
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor();
    await user.click(await screen.findByRole("tab", { name: "Rehearse" }));
    const setlist = await screen.findByRole("region", {
      name: "Rehearse songs",
    });
    expect(
      within(setlist).getAllByRole("button", {
        name: /Create Appeal Song in the library/i,
      }),
    ).toHaveLength(2);

    await user.click(
      within(setlist).getAllByRole("button", {
        name: /Create Appeal Song in the library/i,
      })[0],
    );
    expect(await screen.findByTestId("song-picker")).toHaveAttribute(
      "data-start-in-create",
      "true",
    );
    await user.click(
      screen.getByRole("button", { name: "Complete song creation" }),
    );

    await waitFor(() => {
      expect(
        within(setlist).getAllByRole("button", {
          name: /View song details for Appeal Song/i,
        }),
      ).toHaveLength(1);
    });
    expect(
      within(setlist).queryByText(/Not in library/i),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("tab", { name: "Plan / Order of service" }),
    );
    expect(
      screen.getAllByRole("button", {
        name: /View song details for Appeal Song/i,
      }),
    ).toHaveLength(2);
  });

  it("explains when a library song badge cannot be resolved", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "el-1",
                type: "song",
                title: plainTextToRichText("Missing Song"),
                songRef: {
                  kind: "library",
                  songId: "deleted-song",
                  songName: "Missing Song",
                },
              },
            ],
          },
        ],
      },
    });

    const user = userEvent.setup();
    renderEditor({ canEdit: false });

    await user.click(
      await screen.findByRole("button", {
        name: /View song details for Missing Song/i,
      }),
    );

    expect(
      await screen.findByText("Lyrics — Missing Song"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/This song is not in the library right now/i),
    ).toBeInTheDocument();
  });

  it("does not query Planning Center when disconnected or when the editor is read only", async () => {
    const view = renderEditor();
    expect(
      await screen.findAllByRole("button", { name: /Choose a template/i }),
    ).not.toHaveLength(0);
    expect(mockListPlanningCenterServiceTypes).not.toHaveBeenCalled();
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
    view.unmount();

    renderEditor({ planningCenterConnected: true, canEdit: false });
    expect(
      await screen.findByRole("tab", { name: "Plan / Order of service" }),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterServiceTypes).not.toHaveBeenCalled();
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
  });

  it("keeps Planning Center discovery in the background until a result is ready", async () => {
    let resolvePlans!: (result: { items: PlanningCenterPlanSummary[] }) => void;
    mockListPlanningCenterPlansForDate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlans = resolve;
        }),
    );

    renderEditor({
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    });

    await waitFor(() =>
      expect(mockListPlanningCenterPlansForDate).toHaveBeenCalled(),
    );
    expect(
      screen.queryByRole("region", { name: "Planning Center plan discovery" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Checking Planning Center"),
    ).not.toBeInTheDocument();

    await act(async () => resolvePlans({ items: [planningCenterCandidate()] }));
    expect(
      await screen.findByRole("region", {
        name: "Planning Center plan discovery",
      }),
    ).toHaveTextContent("Planning Center plan found");
  });

  it("discovers a unique plan for an empty occurrence and imports only after the user asks", async () => {
    mockListPlanningCenterPlansForDate.mockResolvedValue({
      items: [planningCenterCandidate()],
    });
    mockGetPlanningCenterPlanImport.mockResolvedValue(
      planningCenterImport() as PlanningCenterPlanImport,
    );

    const user = userEvent.setup();
    renderEditor({
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    });

    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      within(suggestion).getByText("Planning Center plan found"),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledWith(
      "church-1",
      "pco-type-1",
      "2026-07-26",
    );
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
    expect(mockSaveServicePlan).not.toHaveBeenCalled();

    await user.click(
      within(suggestion).getByRole("button", { name: "Import plan" }),
    );
    expect(await screen.findByText("Opening Song")).toBeInTheDocument();
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledWith(
      "church-1",
      "pco-type-1",
      "pco-plan-1",
    );
    expect(mockSaveServicePlan.mock.calls.at(-1)?.[2]).toMatchObject({
      sourceImport: {
        source: "planningCenter",
        planningCenterServiceTypeId: "pco-type-1",
        planningCenterPlanId: "pco-plan-1",
      },
    });
  });

  it("dismisses an available plan suggestion until the editor is reopened", async () => {
    mockListPlanningCenterPlansForDate.mockResolvedValue({
      items: [planningCenterCandidate()],
    });
    const user = userEvent.setup();
    const props = {
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    };
    const view = renderEditor(props);
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", {
          name: "Planning Center plan discovery",
        }),
      ).not.toBeInTheDocument(),
    );
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();

    view.unmount();
    renderEditor(props);
    const reopenedSuggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      await within(reopenedSuggestion).findByRole("button", {
        name: "Import plan",
      }),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(2);
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
  });

  it("offers a dismissed suggestion again after the Planning Center plan changes", async () => {
    let updatedAt = "2026-07-20T12:00:00Z";
    mockListPlanningCenterPlansForDate.mockImplementation(
      async (_churchId, serviceTypeId, date) => ({
        items:
          date === "2026-07-26"
            ? [
                {
                  ...planningCenterCandidate("pco-plan-1", serviceTypeId),
                  updatedAt,
                },
              ]
            : [],
      }),
    );
    const user = userEvent.setup();
    const props = {
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    };
    const view = renderEditor(props);
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", {
          name: "Planning Center plan discovery",
        }),
      ).not.toBeInTheDocument(),
    );

    updatedAt = "2026-07-21T12:00:00Z";
    view.rerender(editorTree({ ...props, occurrence: nextOccurrence }));
    await waitFor(() =>
      expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(2),
    );
    view.rerender(editorTree(props));
    const changedSuggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      await within(changedSuggestion).findByRole("button", {
        name: "Import plan",
      }),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(3);
  });

  it("checks the exact linked plan and shows updates without changing the saved draft", async () => {
    const linkedPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 5,
      sourceImport: {
        source: "planningCenter",
        sourceUrl: "https://services.planningcenteronline.com/plans/pco-plan-1",
        loadedAt: "2026-07-20T12:00:00Z",
        planLabel: "Sunday Worship",
        planningCenterServiceTypeId: "pco-type-1",
        planningCenterPlanId: "pco-plan-1",
      },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          sourcePlanningManaged: true,
          elements: [
            {
              id: "item-1",
              sourcePlanningManaged: true,
              sourceOccurrenceId: "pco-item-1",
              type: "song",
              title: plainTextToRichText("Opening Song"),
              startTime: "10:00",
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: linkedPlan,
    });
    mockGetPlanningCenterPlanImport.mockResolvedValue(
      planningCenterImport("pco-plan-1", "pco-type-1", "Updated Opening Song"),
    );

    const user = userEvent.setup();
    renderEditor({ planningCenterConnected: true });

    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      within(suggestion).getByText("Planning Center updates available"),
    ).toBeInTheDocument();
    expect(within(suggestion).getByText(/1 updated/)).toBeInTheDocument();
    expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledWith(
      "church-1",
      "pco-type-1",
      "pco-plan-1",
    );
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
    expect(mockSaveServicePlan).not.toHaveBeenCalled();

    await user.click(
      within(suggestion).getByRole("button", { name: "Review updates" }),
    );
    expect(
      await screen.findByText("Review Planning Center updates"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Updated Opening Song").length).toBeGreaterThan(
      0,
    );
    expect(mockSaveServicePlan).not.toHaveBeenCalled();
  });

  it("does not prompt for an unchanged linked plan", async () => {
    const unchangedImport = planningCenterImport(
      "pco-plan-1",
      "pco-type-1",
      "Opening Song",
    );
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 2,
        sourceImport: {
          source: "planningCenter",
          sourceUrl:
            "https://services.planningcenteronline.com/plans/pco-plan-1",
          loadedAt: "2026-07-20T12:00:00Z",
          planLabel: "Sunday Worship",
          planningCenterServiceTypeId: "pco-type-1",
          planningCenterPlanId: "pco-plan-1",
        },
        sections: buildServicePlanSectionsFromImport(unchangedImport, []),
      } as ServicePlan,
    });
    mockGetPlanningCenterPlanImport.mockResolvedValue(unchangedImport);

    renderEditor({ planningCenterConnected: true });

    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledWith(
        "church-1",
        "pco-type-1",
        "pco-plan-1",
      ),
    );
    expect(
      screen.getByRole("region", { name: "Planning Center plan discovery" }),
    ).toHaveTextContent("Planning Center plan is up to date");
    expect(
      screen.queryByText("Planning Center updates available"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Review Planning Center updates"),
    ).not.toBeInTheDocument();
    expect(mockSaveServicePlan).not.toHaveBeenCalled();
  });

  it("keeps stale discovery quiet after autosave and rechecks only from an explicit action", async () => {
    const unchangedImport = planningCenterImport();
    unchangedImport.sections[0].rows[0].durationMinutes = 5;
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 2,
        sourceImport: {
          source: "planningCenter",
          sourceUrl:
            "https://services.planningcenteronline.com/plans/pco-plan-1",
          loadedAt: "2026-07-20T12:00:00Z",
          planLabel: "Sunday Worship",
          planningCenterServiceTypeId: "pco-type-1",
          planningCenterPlanId: "pco-plan-1",
        },
        sections: buildServicePlanSectionsFromImport(unchangedImport, []),
      } as ServicePlan,
    });
    mockGetPlanningCenterPlanImport.mockResolvedValue(unchangedImport);

    const user = userEvent.setup();
    renderEditor({ planningCenterConnected: true });
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(1),
    );
    expect(
      screen.getByRole("region", { name: "Planning Center plan discovery" }),
    ).toHaveTextContent("Planning Center plan is up to date");

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const duration = await screen.findByLabelText(/^Duration/i);
    fireEvent.change(duration, { target: { value: "10" } });
    await waitFor(() => expect(duration).toHaveValue("10"));
    fireEvent.blur(duration);
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    expect(
      screen.queryByRole("region", { name: "Planning Center plan discovery" }),
    ).not.toBeInTheDocument();
    expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Plan actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Check Planning Center" }),
    );
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(2),
    );
  });

  it("rejects a Planning Center preview when the source changes before apply", async () => {
    const linkedPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 5,
      sourceImport: {
        source: "planningCenter",
        sourceUrl: "https://services.planningcenteronline.com/plans/pco-plan-1",
        loadedAt: "2026-07-20T12:00:00Z",
        planLabel: "Sunday Worship",
        planningCenterServiceTypeId: "pco-type-1",
        planningCenterPlanId: "pco-plan-1",
      },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          sourcePlanningManaged: true,
          elements: [
            {
              id: "item-1",
              sourcePlanningManaged: true,
              sourceOccurrenceId: "pco-item-1",
              type: "song",
              title: plainTextToRichText("Opening Song"),
              startTime: "10:00",
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: linkedPlan,
    });
    mockGetPlanningCenterPlanImport.mockResolvedValueOnce(
      planningCenterImport("pco-plan-1", "pco-type-1", "Updated Opening Song"),
    );
    mockGetPlanningCenterPlanImport.mockResolvedValueOnce(
      planningCenterImport("pco-plan-1", "pco-type-1", "Changed Again"),
    );

    const user = userEvent.setup();
    renderEditor({ planningCenterConnected: true });
    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    await user.click(
      within(suggestion).getByRole("button", { name: "Review updates" }),
    );
    expect(
      await screen.findByText("Review Planning Center updates"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));

    const retryPrompt = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(retryPrompt).toHaveTextContent(
      "Planning Center changed while you were reviewing. Check again to review the latest updates.",
    );
    expect(
      screen.getByText(
        "Planning Center changed while you were reviewing. Review the latest updates.",
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByText("Review Planning Center updates"),
      ).not.toBeInTheDocument(),
    );
    expect(mockSaveServicePlan).not.toHaveBeenCalled();
  });

  it("closes a Planning Center review if the local draft changes during source verification", async () => {
    const linkedPlan: ServicePlan = {
      planId: "church-1::service-1@2026-07-26",
      churchId: "church-1",
      planKey: "service-1@2026-07-26",
      serviceId: "service-1",
      date: "2026-07-26",
      name: "Easter Sunday",
      revision: 5,
      sourceImport: {
        source: "planningCenter",
        sourceUrl: "https://services.planningcenteronline.com/plans/pco-plan-1",
        loadedAt: "2026-07-20T12:00:00Z",
        planLabel: "Sunday Worship",
        planningCenterServiceTypeId: "pco-type-1",
        planningCenterPlanId: "pco-plan-1",
      },
      sections: [
        {
          id: "section-1",
          name: "Worship",
          sourcePlanningManaged: true,
          elements: [
            {
              id: "item-1",
              sourcePlanningManaged: true,
              sourceOccurrenceId: "pco-item-1",
              type: "song",
              title: plainTextToRichText("Opening Song"),
              durationSeconds: 300,
              startTime: "10:00",
            },
          ],
        },
      ],
    };
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: linkedPlan,
    });
    let resolveLatest!: (value: PlanningCenterPlanImport) => void;
    mockGetPlanningCenterPlanImport
      .mockResolvedValueOnce(
        planningCenterImport(
          "pco-plan-1",
          "pco-type-1",
          "Updated Opening Song",
        ),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLatest = resolve;
          }),
      );

    const user = userEvent.setup();
    renderEditor({ planningCenterConnected: true });
    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await screen.findByLabelText(/^Duration/i);
    await user.click(
      within(suggestion).getByRole("button", { name: "Review updates" }),
    );
    await screen.findByText("Review Planning Center updates");
    await user.click(screen.getByRole("button", { name: "Apply 1 change" }));
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(2),
    );

    const duration = screen.getByLabelText(/^Duration/i);
    fireEvent.change(duration, { target: { value: "20" } });
    await waitFor(() => expect(duration).toHaveValue("20"));
    fireEvent.blur(duration);
    await act(async () => {
      resolveLatest(
        planningCenterImport(
          "pco-plan-1",
          "pco-type-1",
          "Updated Opening Song",
        ),
      );
    });

    expect(
      await screen.findByText(
        /The plan changed\. Check Planning Center again/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Review Planning Center updates"),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(mockSaveServicePlan).toHaveBeenCalled(), {
      timeout: 2_500,
    });
    const savedElements =
      mockSaveServicePlan.mock.calls.at(-1)?.[2].sections?.[0].elements || [];
    expect(
      savedElements.map((element) => richTextToPlainText(element.title)),
    ).toEqual(["Opening Song"]);
    expect(savedElements[0].durationSeconds).toBe(1200);
  });

  it("searches all service types for a combined occurrence and requires an explicit ambiguous choice", async () => {
    mockListPlanningCenterServiceTypes.mockResolvedValue({
      items: [
        { id: "pco-type-1", name: "Sunday Worship" },
        { id: "pco-type-2", name: "Evening Worship" },
      ],
    });
    mockListPlanningCenterPlansForDate.mockImplementation(
      async (_churchId, serviceTypeId) => ({
        items: [
          planningCenterCandidate(
            serviceTypeId === "pco-type-1" ? "pco-plan-1" : "pco-plan-2",
            serviceTypeId,
            serviceTypeId === "pco-type-1"
              ? "2026-07-26T14:00:00.000Z"
              : "2026-07-26T18:00:00.000Z",
          ),
        ],
      }),
    );
    mockGetPlanningCenterPlanImport.mockImplementation(
      async (_churchId, serviceTypeId, planId) =>
        planningCenterImport(planId, serviceTypeId),
    );

    const user = userEvent.setup();
    renderEditor({
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
      occurrence: {
        ...occurrence,
        serviceIds: ["service-1", "service-2"],
      },
    });

    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      within(suggestion).getByText(
        "More than one Planning Center plan matches this service",
      ),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(2);
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledWith(
      "church-1",
      "pco-type-1",
      "2026-07-26",
    );
    expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledWith(
      "church-1",
      "pco-type-2",
      "2026-07-26",
    );
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
    expect(
      within(suggestion).getByRole("button", { name: "Import plan" }),
    ).toBeDisabled();

    const candidateSelect = within(suggestion).getByRole("combobox", {
      name: "Choose a Planning Center plan",
    });
    candidateSelect.focus();
    await user.keyboard("{ArrowDown}Evening Worship{Enter}");
    expect(candidateSelect).toHaveTextContent(/Evening Worship/);
    await user.click(
      within(suggestion).getByRole("button", { name: "Import plan" }),
    );
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledWith(
        "church-1",
        "pco-type-2",
        "pco-plan-2",
      ),
    );
    await screen.findByText("Opening Song");
  });

  it("does not fall back to a date match when an exact linked plan is incomplete", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 2,
        sourceImport: {
          source: "planningCenter",
          sourceUrl: "",
          loadedAt: "2026-07-20T12:00:00Z",
          planLabel: "Sunday Worship",
          planningCenterPlanId: "pco-plan-1",
        },
        sections: [{ id: "section-1", name: "Worship", elements: [] }],
      } as ServicePlan,
    });

    renderEditor({
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    });

    expect(
      await screen.findByText(/saved Planning Center link is incomplete/i),
    ).toBeInTheDocument();
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
  });

  it("does not replace a linked Planning Center plan when the source is unavailable", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        name: "Easter Sunday",
        revision: 2,
        sourceImport: {
          source: "planningCenter",
          sourceUrl:
            "https://services.planningcenteronline.com/plans/pco-plan-1",
          loadedAt: "2026-07-20T12:00:00Z",
          planLabel: "Sunday Worship",
          planningCenterServiceTypeId: "pco-type-1",
          planningCenterPlanId: "pco-plan-1",
        },
        sections: [],
      } as ServicePlan,
    });
    mockGetPlanningCenterPlanImport.mockRejectedValue(
      new Error("Planning Center plan was deleted."),
    );
    mockListPlanningCenterPlansForDate.mockResolvedValue({
      items: [planningCenterCandidate("replacement-plan", "pco-type-1")],
    });

    renderEditor({
      planningCenterConnected: true,
      service: { ...oneTimeService, planningCenterServiceTypeId: "pco-type-1" },
    });

    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      await within(suggestion).findByText(/plan was deleted/i),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
    expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledWith(
      "church-1",
      "pco-type-1",
      "pco-plan-1",
    );
  });

  it("keeps the editor usable and retries after a temporary Planning Center error", async () => {
    mockListPlanningCenterServiceTypes
      .mockRejectedValueOnce(
        new Error("Planning Center is temporarily unavailable."),
      )
      .mockResolvedValue({
        items: [{ id: "pco-type-1", name: "Sunday Worship" }],
      });
    mockListPlanningCenterPlansForDate.mockResolvedValue({
      items: [planningCenterCandidate()],
    });
    const user = userEvent.setup();
    renderEditor({ planningCenterConnected: true });

    const suggestion = await screen.findByRole("region", {
      name: "Planning Center plan discovery",
    });
    expect(
      await within(suggestion).findByText(/temporarily unavailable/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Plan / Order of service" }),
    ).toBeInTheDocument();
    await user.click(
      await within(suggestion).findByRole("button", { name: "Try again" }),
    );

    expect(
      await screen.findByRole("button", { name: "Import plan" }),
    ).toBeInTheDocument();
    expect(mockListPlanningCenterServiceTypes).toHaveBeenCalledTimes(2);
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
  });

  it("releases import controls when a same-label Planning Center reconnect invalidates the result", async () => {
    localStorage.setItem("worshipsyncServicePlanImportSource", "planningCenter");
    mockListPlanningCenterServiceTypes.mockResolvedValue({
      items: [{ id: "pco-type-1", name: "Sunday Worship" }],
    });
    mockListPlanningCenterPlans.mockResolvedValue({
      items: [planningCenterCandidate()],
    });
    let resolveStaleImport!: (value: PlanningCenterPlanImport) => void;
    mockGetPlanningCenterPlanImport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStaleImport = resolve;
        }),
    );

    const user = userEvent.setup();
    const view = renderEditor({
      planningCenterConnected: true,
      planningCenterConnectionRevision: "connect-a",
    });
    await user.click(await screen.findByRole("button", { name: /Import from Planning Center/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Import plan" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Import plan" }));
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(1),
    );

    view.rerender(editorTree({
      planningCenterConnected: true,
      planningCenterConnectionRevision: "connect-b",
    }));
    await act(async () => {
      resolveStaleImport(
        planningCenterImport("pco-plan-1", "pco-type-1", "Stale account item"),
      );
    });

    expect(screen.queryByText("Stale account item")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Import plan" })).toBeEnabled(),
    );

    mockGetPlanningCenterPlanImport.mockResolvedValueOnce(
      planningCenterImport("pco-plan-1", "pco-type-1", "Fresh account item"),
    );
    await user.click(screen.getByRole("button", { name: "Import plan" }));
    expect(await screen.findByText("Fresh account item")).toBeInTheDocument();
  });

  it("does not let an older import clear a newer import's loading state", async () => {
    localStorage.setItem(
      "worshipsyncServicePlanImportSource",
      "planningCenter",
    );
    mockListPlanningCenterServiceTypes.mockResolvedValue({
      items: [{ id: "pco-type-1", name: "Sunday Worship" }],
    });
    mockListPlanningCenterPlans.mockResolvedValue({
      items: [planningCenterCandidate()],
    });
    let resolveStaleImport!: (value: PlanningCenterPlanImport) => void;
    mockGetPlanningCenterPlanImport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStaleImport = resolve;
        }),
    );
    let rejectPdfImport!: (reason?: unknown) => void;
    mockExtractTextFromPdfFile.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectPdfImport = reject;
      }),
    );

    const user = userEvent.setup();
    const view = renderEditor({ planningCenterConnected: true });
    await user.click(
      await screen.findByRole("button", {
        name: /Import from Planning Center/i,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Import plan" })).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "Import plan" }));
    await waitFor(() =>
      expect(mockGetPlanningCenterPlanImport).toHaveBeenCalledTimes(1),
    );

    view.rerender(
      editorTree({
        planningCenterConnected: true,
        planningCenterAccountLabel: "Another Church",
      }),
    );
    fireEvent.change(screen.getByLabelText("Planning Center PDF"), {
      target: {
        files: [new File(["pdf"], "order.pdf", { type: "application/pdf" })],
      },
    });
    await waitFor(() =>
      expect(mockExtractTextFromPdfFile).toHaveBeenCalledTimes(1),
    );

    await act(async () => {
      resolveStaleImport(
        planningCenterImport("pco-plan-1", "pco-type-1", "Stale account item"),
      );
    });
    expect(screen.getByRole("button", { name: "Importing…" })).toBeDisabled();

    await act(async () => {
      rejectPdfImport(new Error("PDF import stopped"));
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Import plan" })).toBeEnabled(),
    );
    expect(screen.queryByText("Stale account item")).not.toBeInTheDocument();
  });

  it("ignores date-search results from the previous connected account", async () => {
    let resolveFirstSearch:
      | ((value: { items: PlanningCenterPlanSummary[] }) => void)
      | undefined;
    mockListPlanningCenterPlansForDate
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstSearch = resolve;
          }),
      )
      .mockResolvedValue({ items: [] });
    mockListPlanningCenterServiceTypes.mockResolvedValue({
      items: [{ id: "pco-type-1", name: "Sunday Worship" }],
    });

    const view = render(editorTree({ planningCenterConnected: true }));
    await waitFor(() =>
      expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(1),
    );
    view.rerender(
      editorTree({
        planningCenterConnected: true,
        planningCenterAccountLabel: "Another Church",
      }),
    );
    await waitFor(() =>
      expect(mockListPlanningCenterPlansForDate).toHaveBeenCalledTimes(2),
    );

    await act(async () => {
      resolveFirstSearch?.({ items: [planningCenterCandidate()] });
    });
    expect(
      screen.queryByText("Planning Center plan found"),
    ).not.toBeInTheDocument();
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
  });

  it("does not run automatic discovery while a plan is live", async () => {
    mockGetServicePlan.mockResolvedValue({
      success: true,
      servicePlan: {
        planId: "church-1::service-1@2026-07-26",
        churchId: "church-1",
        planKey: "service-1@2026-07-26",
        serviceId: "service-1",
        date: "2026-07-26",
        revision: 2,
        publicLive: { mode: "manual", currentElementId: "live-item" },
        sections: [
          {
            id: "section-1",
            name: "Worship",
            elements: [
              {
                id: "live-item",
                type: "free",
                title: plainTextToRichText("Live item"),
              },
            ],
          },
        ],
      } as ServicePlan,
    });

    renderEditor({ planningCenterConnected: true });
    await screen.findByText("Live item");
    expect(mockGetPlanningCenterPlanImport).not.toHaveBeenCalled();
    expect(mockListPlanningCenterPlansForDate).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", { name: "Planning Center plan discovery" }),
    ).not.toBeInTheDocument();
  });
});
