import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContextType } from "react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import type { ServiceTime } from "../types";
import type { ServicePlan } from "../types/servicePlan";
import {
  buildCurrentServiceViewerOptions,
  default as CurrentServiceViewer,
  useCurrentServiceViewerSelection,
} from "./CurrentServiceViewer";
import ServicePublicView from "./ServicePublicView";
import { buildServicePlanFlowSnapshot } from "./buildServicePlanFlowSnapshot";
import type { TeamScheduleOccurrence } from "../api/authTypes";
import type { PublicServiceFlowSnapshot } from "../services/serviceFlowTypes";
import { GlobalInfoContext } from "../context/globalInfo";
import { createMockGlobalContext } from "../test/mocks";
import store from "../store/store";
import { initiateServices } from "../store/serviceTimesSlice";
import {
  getServicePlanViewer,
} from "../api/auth";
import { useChat } from "../chat/ChatContext";
import { useServicePlanLiveSync } from "./Services/useServicePlanLiveSync";

jest.mock("../api/auth", () => ({
  getServicePlanViewer: jest.fn(),
}));

jest.mock("./Services/useServicePlanLiveSync", () => ({
  isServicePlanInvalidationEvent: jest.fn((event: { type: string }) =>
    event.type === "service-plan-updated" || event.type === "service-plan-removed",
  ),
  useServicePlanLiveSync: jest.fn(),
}));

jest.mock("../containers/Toolbar/ToolbarElements/UserSection", () => () => null);

jest.mock("../chat/ChatContext", () => ({
  useChat: jest.fn(),
}));

jest.mock("../context/churchServiceTimeZone", () => ({
  useChurchServiceTimeZone: () => ({
    status: "ready",
    timeZone: "America/New_York",
    isConfigured: true,
    legacyTimeZoneSuggestion: null,
    refresh: jest.fn(),
  }),
}));

const plan: ServicePlan = {
  planId: "plan-1",
  churchId: "church-1",
  planKey: "svc-1@2026-09-13",
  serviceId: "svc-1",
  date: "2026-09-13",
  name: "Sunday Service",
  sections: [
    {
      id: "worship",
      name: "Worship",
      elements: [
        {
          id: "welcome",
          type: "song",
          title: {
            blocks: [{ type: "paragraph", spans: [{ text: "Welcome" }] }],
          },
          notes: {
            blocks: [{ type: "paragraph", spans: [{ text: "Start quietly." }] }],
          },
          teamNotes: [
            {
              id: "team-note-1",
              label: "Worship Team",
              note: {
                blocks: [{ type: "paragraph", spans: [{ text: "Team detail." }] }],
              },
            },
          ],
          songRefs: [
            { kind: "library", songId: "song-1", songName: "Opening Song" },
          ],
          assignees: [
            { id: "assignee-1", name: "Avery Volunteer", memberId: "member-1" },
          ],
        },
      ],
    },
  ],
};

const occurrence = (
  occurrenceId: string,
  startsAt: string,
): TeamScheduleOccurrence => ({
  occurrenceId,
  serviceId: occurrenceId,
  name: occurrenceId,
  startsAt,
});

const service = (id: string, dateTimeISO: string): ServiceTime => ({
  id,
  name: id,
  timerType: "countdown",
  reccurence: "one_time",
  dateTimeISO,
});

const morningService = service("svc-1", "2026-09-13T13:00:00.000Z");
const tomorrowService = service("svc-2", "2026-09-14T13:00:00.000Z");

const mockedUseChat = jest.mocked(useChat);

const renderViewer = (
  services: ServiceTime[],
  canViewTeams = false,
  contextOverrides: Record<string, unknown> = {},
) => {
  store.dispatch(initiateServices(services));
  const context = createMockGlobalContext({
    churchId: "church-1",
    churchName: "Test Church",
    canViewServices: true,
    canViewTeams,
    ...contextOverrides,
  });
  return render(
    <Provider store={store}>
      <GlobalInfoContext.Provider
        value={context as ContextType<typeof GlobalInfoContext>}
      >
        <MemoryRouter>
          <CurrentServiceViewer />
        </MemoryRouter>
      </GlobalInfoContext.Provider>
    </Provider>,
  );
};

const buildDetailedSnapshot = (
  viewerPlan: ServicePlan,
  memberName = "Avery Stone",
  equipmentName = "Red IEM",
): PublicServiceFlowSnapshot => {
  const base = buildServicePlanFlowSnapshot({
    plan: viewerPlan,
    startsAt: "2026-09-13T13:00:00.000Z",
    churchName: "Test Church",
  });
  const roles = [
    { positionId: "lead", label: "Lead vocal", teamId: "worship", teamName: "Worship Team" },
    { positionId: "drums", label: "Drums", teamId: "worship", teamName: "Worship Team" },
  ];
  const service = {
    ...base.service,
    sections: base.service.sections.map((section) => ({
      ...section,
      items: section.items.map((item) => ({
        ...item,
        teamNotes: [
          {
            label: "Worship Team · Lead vocal",
            scope: "role" as const,
            positionId: "lead",
            teamId: "worship",
            teamName: "Worship Team",
            notes: { blocks: [{ type: "paragraph" as const, spans: [{ text: "Lead vocal cue." }] }] },
          },
          {
            label: "Worship Team · Drums",
            scope: "role" as const,
            positionId: "drums",
            teamId: "worship",
            teamName: "Worship Team",
            notes: { blocks: [{ type: "paragraph" as const, spans: [{ text: "Drums cue." }] }] },
          },
        ],
        microphoneAssignments: [{
          microphone: { id: "mic-blue", name: "Blue", type: "Headset", color: "#2563eb" },
          audiences: [{ positionId: "lead", roleName: "Lead vocal", teamId: "worship", teamName: "Worship Team" }],
          holderName: memberName,
        }],
        equipmentAssignments: [{
          equipment: { id: "iem-red", name: equipmentName, category: "iem" as const, subtype: "wireless-beltpack" },
          holderName: memberName,
        }],
      })),
    })),
  };
  return {
    ...base,
    roles,
    servingTeams: [{
      teamId: "worship",
      teamName: "Worship Team",
      members: [{
        positionId: "lead",
        positionName: "Lead vocal",
        memberName,
        profileImageUrl: "https://example.com/avery.jpg",
        microphones: [{ id: "mic-blue", name: "Blue", type: "Headset", color: "#2563eb" }],
        equipment: [{ id: "iem-red", name: equipmentName, category: "iem", subtype: "wireless-beltpack" }],
      }],
    }],
    service,
  } as PublicServiceFlowSnapshot;
};

const expectCurrentServiceToolbar = () => {
  const page = screen.getByRole("main");
  const toolbar = screen.getByRole("toolbar", { name: "Current service toolbar" });

  // The toolbar must be a direct child so sticky positioning uses the page scroller.
  // eslint-disable-next-line testing-library/no-node-access
  expect(toolbar.parentElement).toBe(page);
  expect(toolbar).toHaveClass("sticky", "top-0", "z-20", "w-full", "flex-wrap", "lg:grid");
  expect(toolbar).not.toHaveClass("w-dvw", "-translate-x-1/2", "-mt-4", "sm:-mt-6");

  return toolbar;
};

describe("CurrentServiceViewer", () => {
  beforeEach(() => {
    mockedUseChat.mockReturnValue(null);
    jest.mocked(useServicePlanLiveSync).mockReturnValue({
      connectionState: "connected",
      connectionFailure: null,
      authorizationFresh: true,
      authorizationLeaseKnown: true,
    });
  });

  afterEach(() => {
    cleanup();
    store.dispatch(initiateServices([]));
    jest.mocked(getServicePlanViewer).mockReset();
    jest.mocked(useServicePlanLiveSync).mockReset();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("renders plan content without roster assignments", () => {
    render(
      <ServicePublicView
        snapshot={buildServicePlanFlowSnapshot({
          plan,
          startsAt: "2026-09-13T13:00:00.000Z",
          churchName: "Test Church",
        })}
      />,
    );

    expect(screen.getByRole("heading", { name: "Worship" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(screen.getByText("Opening Song")).toBeInTheDocument();
    expect(screen.getByText("Start quietly.")).toBeInTheDocument();
    expect(screen.getByText("Team detail.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Team notes/ })).toBeInTheDocument();
    expect(screen.queryByText("Avery Volunteer")).not.toBeInTheDocument();
  });

  it("subscribes with Services access when broad Teams access is unavailable", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService], false, { canUseTeamsLiveSync: false });

    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    expect(useServicePlanLiveSync).toHaveBeenCalledWith(
      "church-1",
      expect.any(Function),
      true,
    );
  });

  it("shows a small delayed-updates status while REST service data remains available", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(useServicePlanLiveSync).mockReturnValue({
      connectionState: "disconnected",
      connectionFailure: "network",
      authorizationFresh: true,
      authorizationLeaseKnown: true,
    });
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService]);

    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    const delayedStatus = screen.getByText(
      "Live updates are delayed. Checking periodically.",
    );
    expect(delayedStatus).toHaveAttribute("role", "status");
    expect(screen.queryByText(/You are offline/i)).not.toBeInTheDocument();
  });

  it("shows workstation microphones, equipment, scheduled members, and role filters", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    localStorage.clear();
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: buildDetailedSnapshot(plan),
    });
    const user = userEvent.setup();

    renderViewer([morningService], false, { sessionKind: "workstation" });

    const equipmentPanel = await screen.findByRole("complementary", {
      name: "Equipment assignments",
    });
    expect(equipmentPanel).toHaveClass("lg:max-h-[calc(100dvh-6rem)]");
    expect(within(equipmentPanel).getByText("Avery Stone")).toBeInTheDocument();
    expect(within(equipmentPanel).getByText("Lead vocal")).toBeInTheDocument();
    expect(within(equipmentPanel).getByText("Blue")).toBeInTheDocument();
    expect(within(equipmentPanel).getByText("Red IEM")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Blue · Headset · Avery Stone"),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Red IEM · Wireless beltpack · Avery Stone"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Filter role notes" }));
    expect(screen.getByRole("button", { name: /Lead vocal/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Drums/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Lead vocal/ }));

    expect(screen.getByText("Lead vocal cue.")).toBeInTheDocument();
    expect(screen.queryByText("Drums cue.")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
  });

  it("shows a retry state instead of a reduced plan when a workstation snapshot is missing", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: null })
      .mockResolvedValueOnce({
        success: true,
        plan,
        snapshot: buildDetailedSnapshot(plan),
      });
    const user = userEvent.setup();

    renderViewer([morningService], false, { sessionKind: "workstation" });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Detailed service information is unavailable.",
    );
    expectCurrentServiceToolbar();
    expect(screen.queryByRole("heading", { name: "Sunday Service" })).not.toBeInTheDocument();
    expect(screen.queryByText("Opening Song")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("complementary", { name: "Equipment assignments" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
  });

  it("keeps the full workstation snapshot visible while reconnect refresh is pending", async () => {
    let nowMs = Date.parse("2026-09-13T12:00:00.000Z");
    jest
      .spyOn(Date, "now")
      .mockImplementation(() => nowMs);
    const setVisibility = (visibility: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
      });
    };
    let resolveReconnect: ((value: {
      success: true;
      plan: ServicePlan;
      snapshot: PublicServiceFlowSnapshot;
    }) => void) | undefined;
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({
        success: true,
        plan,
        snapshot: buildDetailedSnapshot(plan),
      })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnect = resolve;
      }));

    renderViewer([morningService], false, { sessionKind: "workstation" });
    const equipmentPanel = await screen.findByRole("complementary", {
      name: "Equipment assignments",
    });
    expect(within(equipmentPanel).getByText("Avery Stone")).toBeInTheDocument();

    act(() => {
      setVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      nowMs += 10_001;
      setVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(2));

    expect(within(equipmentPanel).getByText("Red IEM")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();

    const refreshedPlan = { ...plan, name: "Updated service" };
    await act(async () => {
      resolveReconnect?.({
        success: true,
        plan: refreshedPlan,
        snapshot: buildDetailedSnapshot(refreshedPlan),
      });
      await Promise.resolve();
    });

    expect(screen.getByRole("heading", { name: "Updated service" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Equipment assignments" })).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
  });

  it("projects every normalized content type once into the viewer snapshot", () => {
    const snapshot = buildServicePlanFlowSnapshot({
      plan: {
        ...plan,
        sections: [{
          ...plan.sections[0],
          elements: [{
            ...plan.sections[0].elements[0],
            songRef: { kind: "library", songId: "song-1", songName: "Opening Song" },
            scriptureRef: { label: "Psalm 100", book: "Psalms", chapter: "100", verseRange: "", version: "NIV" },
            resources: [
              { id: "resource-song", type: "song", title: "Opening Song", data: { songId: "song-1" } },
              { id: "resource-scripture", type: "scripture", title: "Psalm 100", data: { label: "Psalm 100" } },
              { id: "resource-youtube", type: "youtube", title: "Worship set", url: "https://youtube.com/watch?v=abc123" },
              { id: "resource-audio", type: "audio", title: "Reference audio" },
              { id: "resource-document", type: "document", title: "Set list", url: "https://storage.example/file?X-Amz-Signature=private-signature", data: { resourceId: "private-document-id" } },
              { id: "resource-custom-document", type: "custom-document", title: "Presentation Notes", data: { customDocumentId: "private-custom-document-id" } },
              {
                id: "resource-link",
                type: "url",
                title: "Rehearsal video",
                url: "https://example.com/rehearsal",
              },
              {
                id: "resource-text",
                type: "text",
                title: "Call notes",
                data: { text: "Bring the spare cable." },
              },
            ],
          }],
        }],
      },
      startsAt: "2026-09-13T13:00:00.000Z",
      churchName: "Test Church",
    });

    expect(snapshot.service.sections[0].items[0].resources).toEqual([
      { type: "song", title: "Opening Song" },
      { type: "scripture", title: "Psalms 100 NIV" },
      { type: "youtube", title: "Worship set", url: "https://youtube.com/watch?v=abc123" },
      { type: "audio", title: "Reference audio" },
      { type: "document", title: "Set list" },
      { type: "custom-document", title: "Presentation Notes" },
      {
        type: "url",
        title: "Rehearsal video",
        url: "https://example.com/rehearsal",
      },
      {
        type: "text",
        title: "Call notes",
        detail: "Bring the spare cable.",
        richTextContent: {
          blocks: [
            {
              type: "paragraph",
              spans: [{ text: "Bring the spare cable." }],
            },
          ],
        },
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("private-document-id");
    expect(JSON.stringify(snapshot)).not.toContain("private-custom-document-id");
    expect(JSON.stringify(snapshot)).not.toContain("private-signature");
  });

  it("loads only the automatically selected occurrence plan", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService]);

    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    expectCurrentServiceToolbar();
    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("overflow-x-hidden");
    expect(getServicePlanViewer).toHaveBeenCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);
  });

  it("renders the shared live-adjusted timeline for a current service plan", async () => {
    const nowMs = Date.parse("2026-09-13T12:59:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(nowMs);
    localStorage.setItem("worshipsyncServicePublicTheme", "dark");
    const livePlan: ServicePlan = {
      ...plan,
      startsAt: "2026-09-13T13:00:00.000Z",
      timezone: "UTC",
      publicLive: {
        mode: "anchored",
        currentElementId: "song",
        startedAt: "2026-09-13T12:58:00.000Z",
      },
      sections: [{
        id: "worship",
        name: "Worship",
        elements: [
          { id: "welcome", type: "free", title: { blocks: [] }, startTime: "13:00", durationSeconds: 120 },
          { id: "song", type: "free", title: { blocks: [] }, startTime: "13:02", durationSeconds: 300 },
          { id: "closing", type: "free", title: { blocks: [] }, startTime: "13:07", durationSeconds: 60 },
        ],
      }],
    };
    const snapshot = buildServicePlanFlowSnapshot({
      plan: livePlan,
      startsAt: livePlan.startsAt!,
      serverNowMs: nowMs,
    });
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan: livePlan,
      snapshot,
    });

    renderViewer([morningService], false, { sessionKind: "workstation" });

    expect(await screen.findByLabelText("Live-adjusted time 12:58 PM; planned 1:02 PM"))
      .toHaveClass("text-blue-300");
    expect(screen.getByLabelText("Live-adjusted time 1:03 PM; planned 1:07 PM"))
      .toHaveClass("text-blue-300");
    expect(screen.getByText("1:00 PM", { selector: "time" })).toHaveClass("text-neutral-300");
  });

  it("keeps branding and role-note filtering when the saved plan is unpublished", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    const unpublishedPlan: ServicePlan = {
      ...plan,
      sections: [{
        ...plan.sections[0],
        elements: [{
          ...plan.sections[0].elements[0],
          teamNotes: [
            ...plan.sections[0].elements[0].teamNotes!,
            {
              id: "role-note-1",
              label: "Worship Team · Lead Vocal",
              scope: "role",
              positionId: "lead-vocal",
              teamId: "worship",
              teamName: "Worship Team",
              note: {
                blocks: [{ type: "paragraph", spans: [{ text: "Lead vocal cue." }] }],
              },
            },
            {
              id: "role-note-2",
              label: "Worship Team · Drums",
              scope: "role",
              positionId: "drums",
              teamId: "worship",
              teamName: "Worship Team",
              note: {
                blocks: [{ type: "paragraph", spans: [{ text: "Drums cue." }] }],
              },
            },
          ],
        }],
      }],
    };
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan: unpublishedPlan,
      snapshot: {
        ...buildServicePlanFlowSnapshot({
          plan: unpublishedPlan,
          startsAt: "2026-09-13T13:00:00.000Z",
          churchName: "Test Church",
          branding: {
            churchLogoUrl: "https://res.cloudinary.com/example/image/upload/v1/church.png",
            churchPrimaryColor: "#112233",
            churchSecondaryColor: "#AABBCC",
          },
        }),
        roles: [
          { positionId: "lead-vocal", label: "Lead Vocal", teamId: "worship", teamName: "Worship Team" },
          { positionId: "drums", label: "Drums", teamId: "worship", teamName: "Worship Team" },
        ],
      },
    });

    renderViewer([morningService], true, {
      churchBranding: {
        mission: "",
        vision: "",
        logos: {
          square: {
            url: "https://res.cloudinary.com/example/image/upload/v1/church.png",
            publicId: "church",
          },
        },
        colors: [
          { label: "Primary", value: "#112233" },
          { label: "Accent", value: "#AABBCC" },
        ],
      },
    });

    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(screen.getByText("Test Church")).toBeInTheDocument();
    expect(screen.getByAltText("")).toHaveAttribute(
      "src",
      "https://res.cloudinary.com/example/image/upload/v1/church.png",
    );
    expect(screen.getByRole("heading", { name: "Worship" })).toHaveStyle({
      color: "#AABBCC",
    });
    expect(screen.getByRole("combobox", { name: /Team notes/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter role notes" })).toBeInTheDocument();
    expect(screen.getByText("Lead vocal cue.")).toBeInTheDocument();
    expect(screen.getByText("Drums cue.")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Filter role notes" }));
    await user.click(screen.getByRole("button", { name: /Lead Vocal/ }));
    expect(screen.getByText("Lead vocal cue.")).toBeInTheDocument();
    expect(screen.queryByText("Drums cue.")).not.toBeInTheDocument();
  });

  it("uses the published server snapshot when one is available", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    const publishedSnapshot = buildServicePlanFlowSnapshot({
      plan,
      startsAt: "2026-09-13T13:00:00.000Z",
      churchName: "Published Church",
      branding: {
        churchLogoUrl: "https://res.cloudinary.com/example/image/upload/published.png",
        churchPrimaryColor: "#445566",
        churchSecondaryColor: "#DDEEFF",
      },
    });
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: publishedSnapshot,
    });

    renderViewer([morningService], false, {
      churchBranding: {
        mission: "",
        vision: "",
        logos: { square: null, wide: null },
        colors: [],
      },
    });

    expect(await screen.findByText("Published Church")).toBeInTheDocument();
    expect(screen.getByAltText("")).toHaveAttribute(
      "src",
      "https://res.cloudinary.com/example/image/upload/published.png",
    );
    expect(screen.getByRole("heading", { name: "Worship" })).toHaveStyle({
      color: "#DDEEFF",
    });
  });

  it("shows a clear empty state when the selected service has no saved plan", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan: null,
      snapshot: null,
    });

    renderViewer([morningService]);

    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
    const toolbar = expectCurrentServiceToolbar();
    expect(within(toolbar).getByRole("link", { name: "Home" })).toBeInTheDocument();
    expect(within(toolbar).queryByText("Current service")).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("overflow-x-hidden");
    expect(toolbar).not.toHaveClass("rounded-xl");
    expect(screen.getByRole("combobox", { name: /Choose a service/i })).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );
  });

  it("keeps the shared toolbar above loading content in the page scroller", () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockReturnValue(new Promise<never>(() => undefined));

    renderViewer([morningService]);

    expect(screen.getByRole("status", { name: "Loading service" })).toBeInTheDocument();
    expectCurrentServiceToolbar();
  });

  it("keeps the shared toolbar when service viewing is unavailable", () => {
    renderViewer([morningService], false, { canViewServices: false });

    expect(screen.getByRole("heading", { name: "Service viewer unavailable" })).toBeInTheDocument();
    const toolbar = expectCurrentServiceToolbar();
    expect(within(toolbar).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/home");
  });

  it("does not wait for a church-wide service-plan list", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService]);

    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);
    expect(getServicePlanViewer).toHaveBeenCalledWith("church-1", "svc-1@2026-09-13");
  });

  it("groups bounded manual choices as recent, today, and upcoming", () => {
    const now = Date.parse("2026-09-13T08:00:00.000Z");
    const options = buildCurrentServiceViewerOptions(
      [
        occurrence("recent", "2026-09-12T10:00:00.000Z"),
        occurrence("today", "2026-09-13T10:00:00.000Z"),
        occurrence("later", "2026-09-14T10:00:00.000Z"),
      ],
      now,
      "America/New_York",
    );

    expect(options.map((option) => option.group)).toEqual([
      "Recent",
      "Today",
      "Upcoming",
    ]);
    expect(options.map((option) => option.value)).toEqual([
      "recent",
      "today",
      "later",
    ]);
  });

  it("does not build date-sensitive choices without a confirmed church timezone", () => {
    expect(
      buildCurrentServiceViewerOptions(
        [occurrence("later", "2026-09-14T10:00:00.000Z")],
        Date.parse("2026-09-13T08:00:00.000Z"),
        null,
      ),
    ).toEqual([]);
  });

  it("keeps manual selection until the viewer explicitly returns to automatic", () => {
    const result = {
      current: null as ReturnType<typeof useCurrentServiceViewerSelection> | null,
    };
    const Harness = ({ services }: { services: ServiceTime[] }) => {
      result.current = useCurrentServiceViewerSelection(services);
      return null;
    };
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T08:00:00.000Z"));

    render(
      <Harness
        services={[
          service("morning", "2026-09-13T09:00:00.000Z"),
          service("tomorrow", "2026-09-14T09:00:00.000Z"),
        ]}
      />,
    );
    const tomorrow = result.current?.occurrences.find(
      (candidate) => candidate.serviceId === "tomorrow",
    );
    act(() => {
      result.current?.selectOccurrence(tomorrow?.occurrenceId ?? "");
    });

    expect(result.current?.occurrence?.serviceId).toBe("tomorrow");
    expect(result.current?.selectedOccurrenceId).toBe(tomorrow?.occurrenceId);

    act(() => {
      result.current?.returnToCurrent();
    });

    expect(result.current?.occurrence?.serviceId).toBe("morning");
    expect(result.current?.selectedOccurrenceId).toBeNull();
  });

  it("switches between bounded services and returns to the automatic service", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockImplementation(async (_churchId, planKey) => {
      const selectedPlan = { ...plan, planKey, name: planKey };
      const isTomorrow = planKey.startsWith("svc-2@");
      return {
        success: true,
        plan: selectedPlan,
        snapshot: buildDetailedSnapshot(
          selectedPlan,
          isTomorrow ? "Clover Palmer" : "Avery Stone",
          isTomorrow ? "Blue IEM" : "Red IEM",
        ),
      };
    });
    const user = userEvent.setup();

    renderViewer([morningService, tomorrowService], false, {
      sessionKind: "workstation",
    });
    expect(await screen.findByRole("heading", { name: "svc-1@2026-09-13" })).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
    expect(
      within(screen.getByRole("complementary", { name: "Equipment assignments" }))
        .getByText("Red IEM"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: /Choose a service/ }));
    await user.click(await screen.findByRole("option", { name: /svc-2/ }));
    expect(await screen.findByRole("heading", { name: "svc-2@2026-09-14" })).toBeInTheDocument();
    expect(screen.getByText("Clover Palmer")).toBeInTheDocument();
    expect(
      within(screen.getByRole("complementary", { name: "Equipment assignments" }))
        .getByText("Blue IEM"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Avery Stone")).not.toBeInTheDocument();
    expect(screen.queryByText("Red IEM")).not.toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenLastCalledWith(
      "church-1",
      "svc-2@2026-09-14",
    );
    expect(
      screen.getByRole("button", { name: /return to current service/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /return to current service/i }));
    expect(await screen.findByRole("heading", { name: "svc-1@2026-09-13" })).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenLastCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );
  });

  it("refreshes after a meaningful hidden-to-visible transition", async () => {
    let nowMs = Date.parse("2026-09-13T12:00:00.000Z");
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });
    const setVisibility = (visibility: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
      });
    };

    renderViewer([morningService]);
    await screen.findByRole("heading", { name: "Welcome" });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);

    act(() => {
      setVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      nowMs += 10_001;
      setVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(2));
    expect(getServicePlanViewer).toHaveBeenLastCalledWith("church-1", "svc-1@2026-09-13");
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("refreshes only the active plan after the ten-minute stale interval", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService, tomorrowService]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);
    expect(getServicePlanViewer).toHaveBeenLastCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );

    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
      await Promise.resolve();
    });

    expect(getServicePlanViewer).toHaveBeenCalledTimes(2);
    expect(getServicePlanViewer).toHaveBeenLastCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );
  });

  it("reconciles at a shorter interval while the Services stream is disconnected", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(useServicePlanLiveSync).mockReturnValue({
      connectionState: "disconnected",
      connectionFailure: "network",
      authorizationFresh: true,
      authorizationLeaseKnown: true,
    });
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan,
      snapshot: null,
    });

    renderViewer([morningService]);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(44_999);
      await Promise.resolve();
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(2);
  });

  it("refreshes and removes the active plan from live events", async () => {
    const updatedPlan = { ...plan, name: "Updated live service" };
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: null })
      .mockResolvedValueOnce({ success: true, plan: updatedPlan, snapshot: null })
      .mockResolvedValueOnce({ success: true, plan: null, snapshot: null });

    renderViewer([morningService]);
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    expect(onMessage).toBeDefined();

    await act(async () => {
      await onMessage?.({ type: "service-plan-updated", planKey: "another@2026-09-13" });
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);

    await act(async () => {
      await onMessage?.({ type: "service-plan-updated", planKey: updatedPlan.planKey });
    });
    expect(await screen.findByRole("heading", { name: "Updated live service" })).toBeInTheDocument();
    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(2));
    expect(getServicePlanViewer).toHaveBeenLastCalledWith(
      "church-1",
      "svc-1@2026-09-13",
    );

    await act(async () => {
      await onMessage?.({ type: "service-plan-removed", planKey: "svc-1@2026-09-13" });
    });
    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(3);
  });

  it("clears an obsolete public snapshot when a refreshed plan has no replacement snapshot", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    const obsoleteSnapshot = {
      ...buildServicePlanFlowSnapshot({
        plan,
        startsAt: "2026-09-13T13:00:00.000Z",
        churchName: "Obsolete Published Church",
      }),
    };
    const updatedPlan = { ...plan, name: "Updated live service" };
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: obsoleteSnapshot })
      .mockResolvedValueOnce({ success: true, plan: updatedPlan, snapshot: null });

    renderViewer([morningService]);
    expect(await screen.findByText("Obsolete Published Church")).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    await act(async () => { await onMessage?.({ type: "service-plan-updated", planKey: plan.planKey }); });

    expect(await screen.findByRole("heading", { name: "Updated live service" })).toBeInTheDocument();
    expect(screen.queryByText("Obsolete Published Church")).not.toBeInTheDocument();
  });

  it("clears stale detailed team data and its cache when refresh omits the snapshot", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    const updatedPlan = { ...plan, name: "Updated live service" };
    const tomorrowPlan = {
      ...plan,
      planKey: "svc-2@2026-09-14",
      serviceId: "svc-2",
      date: "2026-09-14",
      name: "Tomorrow Service",
    };
    let resolveReturnToService: ((value: {
      success: true;
      plan: ServicePlan;
      snapshot: PublicServiceFlowSnapshot;
    }) => void) | undefined;
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({
        success: true,
        plan,
        snapshot: buildDetailedSnapshot(plan, "Old Team Member", "Old Team Equipment"),
      })
      .mockResolvedValueOnce({ success: true, plan: updatedPlan, snapshot: null })
      .mockResolvedValueOnce({
        success: true,
        plan: tomorrowPlan,
        snapshot: buildDetailedSnapshot(tomorrowPlan, "Tomorrow Member"),
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolveReturnToService = resolve; }));
    const user = userEvent.setup();

    renderViewer([morningService, tomorrowService], false, { sessionKind: "workstation" });
    expect(await screen.findByText("Old Team Member")).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    await act(async () => { await onMessage?.({ type: "service-plan-updated", planKey: plan.planKey }); });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Detailed service information is unavailable.",
    );
    expect(screen.queryByText("Old Team Member")).not.toBeInTheDocument();
    expect(screen.queryByText("Old Team Equipment")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: /Choose a service/ }));
    await user.click(await screen.findByRole("option", { name: /svc-2/ }));
    expect(await screen.findByText("Tomorrow Member")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /return to current service/i }));
    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(4));
    expect(screen.queryByText("Old Team Member")).not.toBeInTheDocument();

    await act(async () => {
      resolveReturnToService?.({
        success: true,
        plan: updatedPlan,
        snapshot: buildDetailedSnapshot(updatedPlan, "Fresh Team Member"),
      });
      await Promise.resolve();
    });
    expect(await screen.findByText("Fresh Team Member")).toBeInTheDocument();
  });

  it("does not invalidate the initial request when the stream first connects", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    let resolveInitial: ((value: { success: true; plan: ServicePlan; snapshot: null }) => void) | undefined;
    jest.mocked(getServicePlanViewer).mockReturnValueOnce(new Promise((resolve) => {
      resolveInitial = resolve;
    }));

    renderViewer([morningService]);
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    await act(async () => {
      void onMessage?.({ type: "connected", churchId: "church-1" });
      await Promise.resolve();
    });
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveInitial?.({ success: true, plan, snapshot: null });
      await Promise.resolve();
    });
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(1);
  });

  it("evicts a removed non-active plan from the viewer cache", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    let resolveRemovedPlan: ((value: { success: true; plan: null; snapshot: null }) => void) | undefined;
    const secondPlan = { ...plan, planKey: "svc-2@2026-09-14", serviceId: "svc-2", name: "Tomorrow Service" };
    jest.mocked(getServicePlanViewer).mockImplementation((_churchId, planKey) => {
      if (planKey === secondPlan.planKey) return Promise.resolve({ success: true, plan: secondPlan, snapshot: null });
      if (jest.mocked(getServicePlanViewer).mock.calls.length >= 3) return new Promise((resolve) => { resolveRemovedPlan = resolve; });
      return Promise.resolve({ success: true, plan, snapshot: null });
    });
    const user = userEvent.setup();
    renderViewer([morningService, tomorrowService]);
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: /Choose a service/ }));
    await user.click(await screen.findByRole("option", { name: /svc-2/ }));
    expect(await screen.findByRole("heading", { name: "Tomorrow Service" })).toBeInTheDocument();

    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    await act(async () => { await onMessage?.({ type: "service-plan-removed", planKey: plan.planKey }); });
    await user.click(screen.getByRole("button", { name: /return to current service/i }));
    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("heading", { name: "Sunday Service" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading service" })).toBeInTheDocument();

    await act(async () => {
      resolveRemovedPlan?.({ success: true, plan: null, snapshot: null });
      await Promise.resolve();
    });
    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
  });

  it("isolates loaded viewer plans and team details when the authenticated user changes", async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    let resolveSecondUser: ((value: { success: true; plan: ServicePlan; snapshot: PublicServiceFlowSnapshot }) => void) | undefined;
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: buildDetailedSnapshot(plan, "Avery User One") })
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecondUser = resolve; }));
    store.dispatch(initiateServices([morningService]));
    const renderForUser = (userId: string) => {
      const context = createMockGlobalContext({
        churchId: "church-1",
        churchName: "Test Church",
        canViewServices: true,
        canViewTeams: true,
        sessionKind: "human",
        userId,
      });
      return <Provider store={store}>
        <GlobalInfoContext.Provider value={context as ContextType<typeof GlobalInfoContext>}>
          <MemoryRouter><CurrentServiceViewer /></MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>;
    };
    const { rerender } = render(renderForUser("user-one"));
    expect(await screen.findByText("Avery User One")).toBeInTheDocument();

    rerender(renderForUser("user-two"));
    expect(screen.queryByText("Avery User One")).not.toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveSecondUser?.({ success: true, plan, snapshot: buildDetailedSnapshot(plan, "Bryn User Two") });
      await Promise.resolve();
    });
    expect(await screen.findByText("Bryn User Two")).toBeInTheDocument();
  });

  it("reconciles the active plan after the Services stream connects or reconnects", async () => {
    const refreshedPlan = { ...plan, name: "Reconnected service" };
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: null })
      .mockResolvedValueOnce({ success: true, plan: refreshedPlan, snapshot: null });

    renderViewer([morningService]);
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];

    await act(async () => { await onMessage?.({ type: "connected", churchId: "church-1" }); });

    expect(await screen.findByRole("heading", { name: "Reconnected service" })).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(2);
  });

  it("does not let an older plan refresh undo a newer removal", async () => {
    let resolveOlderRefresh: ((value: {
      success: true;
      plan: ServicePlan;
      snapshot: null;
    }) => void) | undefined;
    const olderPlan = { ...plan, name: "Older plan response" };
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: null })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveOlderRefresh = resolve;
      }))
      .mockResolvedValueOnce({ success: true, plan: null, snapshot: null });

    renderViewer([morningService]);
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];

    await act(async () => {
      void onMessage?.({ type: "service-plan-updated", planKey: plan.planKey });
      await Promise.resolve();
    });
    await act(async () => { await onMessage?.({ type: "service-plan-removed", planKey: plan.planKey }); });

    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(3);
    await act(async () => {
      resolveOlderRefresh?.({ success: true, plan: olderPlan, snapshot: null });
      await Promise.resolve();
    });

    expect(screen.queryByRole("heading", { name: "Older plan response" })).not.toBeInTheDocument();
    expect(screen.getByText("No Service Plan yet")).toBeInTheDocument();
  });

  it("updates current-service timing from a remote live-state event", async () => {
    const nowMs = Date.parse("2026-09-13T12:59:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(nowMs);
    const scheduledPlan: ServicePlan = {
      ...plan,
      startsAt: "2026-09-13T13:00:00.000Z",
      timezone: "UTC",
      publicLive: { mode: "schedule" },
      sections: [{
        id: "worship",
        name: "Worship",
        elements: [
          {
            id: "welcome",
            type: "free",
            title: { blocks: [{ type: "paragraph", spans: [{ text: "Welcome" }] }] },
            startTime: "13:00",
            durationSeconds: 120,
          },
          {
            id: "song",
            type: "free",
            title: { blocks: [{ type: "paragraph", spans: [{ text: "Song" }] }] },
            startTime: "13:02",
            durationSeconds: 300,
          },
          {
            id: "closing",
            type: "free",
            title: { blocks: [{ type: "paragraph", spans: [{ text: "Closing" }] }] },
            startTime: "13:07",
            durationSeconds: 60,
          },
        ],
      }],
    };
    const remotePlan: ServicePlan = {
      ...scheduledPlan,
      publicLive: {
        mode: "anchored",
        currentElementId: "song",
        startedAt: "2026-09-13T12:58:00.000Z",
      },
    };
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({
        success: true,
        plan: scheduledPlan,
        snapshot: buildServicePlanFlowSnapshot({
          plan: scheduledPlan,
          startsAt: scheduledPlan.startsAt!,
          serverNowMs: nowMs,
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        plan: remotePlan,
        snapshot: buildServicePlanFlowSnapshot({
          plan: remotePlan,
          startsAt: remotePlan.startsAt!,
          serverNowMs: nowMs,
        }),
      });

    renderViewer([morningService]);
    expect(await screen.findByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];

    await act(async () => {
      await onMessage?.({ type: "service-plan-updated", planKey: remotePlan.planKey });
    });

    expect(await screen.findByLabelText("Live-adjusted time 12:58 PM; planned 1:02 PM"))
      .toHaveClass("text-blue-300");
    expect(screen.getByLabelText("Live-adjusted time 1:03 PM; planned 1:07 PM"))
      .toHaveClass("text-blue-300");
    expect(screen.getByText("1:00 PM", { selector: "time" })).toHaveClass("text-neutral-300");
    await waitFor(() => expect(getServicePlanViewer).toHaveBeenCalledTimes(2));
  });

  it("keeps the enriched snapshot visible while an SSE refresh is pending", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    const enrichedSnapshot = {
      ...buildServicePlanFlowSnapshot({
        plan,
        startsAt: "2026-09-13T13:00:00.000Z",
        churchName: "Test Church",
      }),
      servingTeams: [{
        teamId: "worship",
        teamName: "Worship Team",
        members: [{
          positionId: "lead",
          positionName: "Lead vocal",
          memberName: "Avery Stone",
          profileImageUrl: "https://example.com/avery.jpg",
          microphones: [{ id: "mic-blue", name: "Blue", type: "Headset" }],
          equipment: [{ id: "iem-red", name: "Red IEM", category: "iem" }],
        }],
      }],
    } as PublicServiceFlowSnapshot;
    const updatedPlan = { ...plan, name: "Updated live service" };
    const updatedSnapshot = {
      ...buildServicePlanFlowSnapshot({
        plan: updatedPlan,
        startsAt: "2026-09-13T13:00:00.000Z",
        churchName: "Test Church",
      }),
      servingTeams: enrichedSnapshot.servingTeams,
    } as PublicServiceFlowSnapshot;
    let resolveRefresh: ((value: {
      success: true;
      plan: ServicePlan;
      snapshot: PublicServiceFlowSnapshot;
    }) => void) | undefined;
    jest.mocked(getServicePlanViewer)
      .mockResolvedValueOnce({ success: true, plan, snapshot: enrichedSnapshot })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveRefresh = resolve;
      }));

    renderViewer([morningService], true);
    expect(await screen.findByText("Avery Stone")).toBeInTheDocument();
    expect(screen.getByText("Red IEM")).toBeInTheDocument();

    const onMessage = jest.mocked(useServicePlanLiveSync).mock.calls[0]?.[1];
    await act(async () => {
      void onMessage?.({ type: "service-plan-updated", planKey: updatedPlan.planKey });
      await Promise.resolve();
    });

    expect(screen.getByRole("heading", { name: "Sunday Service" })).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
    expect(screen.getByText("Red IEM")).toBeInTheDocument();
    expect(getServicePlanViewer).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveRefresh?.({
        success: true,
        plan: updatedPlan,
        snapshot: updatedSnapshot,
      });
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Updated live service" })).toBeInTheDocument();
    expect(screen.getByText("Avery Stone")).toBeInTheDocument();
    expect(screen.getByText("Red IEM")).toBeInTheDocument();
  });

  it("does not carry an old request error into a newly selected occurrence", async () => {
    let rejectFirstRequest: ((error: Error) => void) | undefined;
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer)
      .mockReturnValueOnce(new Promise((_, reject) => {
        rejectFirstRequest = reject;
      }))
      .mockImplementation(async (_churchId, planKey) => ({
        success: true,
        plan: { ...plan, planKey, name: planKey },
        snapshot: null,
      }));
    const user = userEvent.setup();

    renderViewer([morningService, tomorrowService]);
    await user.click(screen.getByRole("combobox", { name: /Choose a service/ }));
    await user.click(await screen.findByRole("option", { name: /svc-2/ }));
    expect(await screen.findByRole("heading", { name: "svc-2@2026-09-14" })).toBeInTheDocument();

    await act(async () => {
      rejectFirstRequest?.(new Error("old occurrence failed"));
      await Promise.resolve();
    });

    expect(screen.queryByText("old occurrence failed")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "svc-2@2026-09-14" })).toBeInTheDocument();
  });

  it("rechecks the automatic choice when the scheduled start arrives", () => {
    jest.useFakeTimers();
    let nowMs = Date.parse("2026-09-13T08:00:00.000Z");
    jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    const result = {
      current: null as ReturnType<typeof useCurrentServiceViewerSelection> | null,
    };
    const Harness = () => {
      result.current = useCurrentServiceViewerSelection([
        service("morning", "2026-09-13T08:01:00.000Z"),
      ]);
      return null;
    };

    render(<Harness />);
    expect(result.current?.automaticResolution.reason).toBe("upcoming-today");

    act(() => {
      nowMs += 60_000;
      jest.advanceTimersByTime(60_000);
    });

    expect(result.current?.automaticResolution.reason).toBe("in-progress");
  });

  it("shows authorized Team Chat with the shared unread count and opens shared chat", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan: null,
      snapshot: null,
    });
    const openChat = jest.fn();
    const closeChat = jest.fn();
    mockedUseChat.mockReturnValue({
      available: true,
      isOpen: false,
      openChat,
      closeChat,
      unreadCount: 3,
    } as unknown as NonNullable<ReturnType<typeof useChat>>);

    renderViewer([morningService]);

    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
    const teamChatButton = screen.getByRole("button", {
      name: "Open Team Chat. 3 unread messages.",
    });
    expect(teamChatButton).toBeInTheDocument();
    expectCurrentServiceToolbar();

    await userEvent.setup().click(teamChatButton);

    expect(openChat).toHaveBeenCalledTimes(1);
  });

  it("does not expose Team Chat when the shared chat surface is unavailable", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-09-13T12:00:00.000Z"));
    jest.mocked(getServicePlanViewer).mockResolvedValue({
      success: true,
      plan: null,
      snapshot: null,
    });
    mockedUseChat.mockReturnValue(null);

    renderViewer([morningService]);

    expect(await screen.findByText("No Service Plan yet")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Open Team Chat/i }),
    ).not.toBeInTheDocument();
  });
});
