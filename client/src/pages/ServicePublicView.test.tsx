import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ServicePublicView from "./ServicePublicView";
import type { PublicServiceFlowSnapshot } from "../services/serviceFlowTypes";
import { buildServicePlanFlowSnapshot } from "./buildServicePlanFlowSnapshot";
import * as servicePlanResources from "./Services/servicePlanResources";

const detailedSnapshot: PublicServiceFlowSnapshot = {
  success: true,
  churchName: "Grace Chapel",
  churchSecondaryColor: "#f59e0b",
  serverNowMs: Date.now(),
  servingTeams: [
    {
      teamId: "worship",
      teamName: "Worship Team",
      members: [
        {
          positionId: "lead",
          positionName: "Lead vocal",
          memberName: "Avery Stone",
          profileImageUrl: "https://example.com/avery.jpg",
          microphones: [
            { id: "mic-blue", name: "Blue", type: "Handheld", color: "#2563eb" },
          ],
          equipment: [
            { id: "iem-red", name: "Red", category: "iem", subtype: "wireless-beltpack", color: "#ef4444" },
          ],
        },
      ],
    },
  ],
  service: {
    shareId: "team-share",
    viewMode: "team",
    title: "Sunday Service",
    startsAt: "2099-09-06T15:00:00.000Z",
    timezone: "America/New_York",
    revision: 1,
    sections: [
      {
        id: "worship",
        title: "Worship",
        items: [
          {
            id: "opening-song",
            title: "Opening song",
            durationSeconds: 300,
            notes: { blocks: [] },
            microphoneAssignments: [
              {
                microphone: { id: "mic-blue", name: "Blue", type: "Handheld", color: "#2563eb" },
                audiences: [
                  { positionId: "lead", roleName: "Lead vocal", teamId: "worship", teamName: "Worship Team" },
                ],
              },
            ],
          },
        ],
      },
    ],
    live: { mode: "schedule" },
  },
};

describe("ServicePublicView equipment assignments", () => {
  let originalScrollIntoView: PropertyDescriptor | undefined;
  let scrollIntoViewWasPatched = false;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (scrollIntoViewWasPatched) {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
      originalScrollIntoView = undefined;
      scrollIntoViewWasPatched = false;
    }
  });

  it("scrolls the live item below a supplied sticky page header", async () => {
    originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    scrollIntoViewWasPatched = true;
    const scrollIntoView = jest.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-current-service-toolbar")) {
        return { height: 132 } as DOMRect;
      }
      return { height: 0 } as DOMRect;
    });

    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          service: {
            ...detailedSnapshot.service,
            live: { mode: "manual", currentItemId: "opening-song" },
          },
        }}
        pageHeader={
          <div role="toolbar" aria-label="Current service toolbar" data-current-service-toolbar />
        }
      />,
    );

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(screen.getAllByRole("listitem")[0]).toHaveStyle({ scrollMarginTop: "148px" });
    const equipmentPanel = screen.getByRole("complementary", { name: "Equipment assignments" });
    expect(equipmentPanel).toHaveClass(
      "lg:max-h-[calc(100dvh-6rem)]",
    );
    // The separate sticky wrapper reserves room for the current-service toolbar.
    // eslint-disable-next-line testing-library/no-node-access
    expect(equipmentPanel.parentElement).toHaveClass("lg:top-20");
  });

  it("toggles between dark and light service plan themes and remembers the choice", async () => {
    const user = userEvent.setup();
    render(<ServicePublicView snapshot={detailedSnapshot} />);

    const toggle = screen.getByRole("button", { name: "Switch to light mode" });
    expect(screen.getByRole("button", { name: "Service options" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("bg-neutral-950");

    await user.click(toggle);

    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("bg-slate-50");
    expect(localStorage.getItem("worshipsyncServicePublicTheme")).toBe("light");
  });

  it("keeps a strong, layout-stable live accent around long item content in both themes", async () => {
    const nowMs = Date.parse("2026-09-25T18:01:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(nowMs);
    const longTitle = "Opening song with a deliberately long title that wraps on narrow screens";
    const snapshotFor = (currentItemId: string): PublicServiceFlowSnapshot => ({
      ...detailedSnapshot,
      churchPrimaryColor: "#f59e0b",
      serverNowMs: nowMs,
      service: {
        ...detailedSnapshot.service,
        startsAt: "2026-09-25T18:00:00.000Z",
        timelineStartsAt: "2026-09-25T18:00:00.000Z",
        timezone: "UTC",
        sections: [{
          id: "worship",
          title: "Worship",
          items: [
            {
              ...detailedSnapshot.service.sections[0].items[0],
              title: longTitle,
              notes: {
                blocks: [{ type: "paragraph", spans: [{ text: "Keep the intro brief." }] }],
              },
              resources: [
                { type: "song", title: "Opening Song" },
                { type: "scripture", title: "Psalm 100:1–5" },
                { type: "text", title: "Call sheet", detail: "Bring the spare cable." },
              ],
            },
            { id: "closing-song", title: "Closing song", durationSeconds: 180, notes: { blocks: [] } },
          ],
        }],
        live: { mode: "manual", currentItemId },
      },
    });
    const user = userEvent.setup();
    const { rerender } = render(<ServicePublicView snapshot={snapshotFor("opening-song")} />);
    const findServiceItem = (title: string) => {
      const serviceList = screen.getAllByRole("list").find((list) =>
        within(list).queryByRole("heading", { name: title }),
      );
      expect(serviceList).toBeDefined();
      return within(serviceList!).getAllByRole("listitem").find((item) =>
        within(item).queryByRole("heading", { name: title }),
      )!;
    };
    const openingItem = findServiceItem(longTitle);

    expect(openingItem).toHaveClass(
      "border-l-2",
      "border-l-transparent",
      "bg-emerald-500/15",
      "ring-emerald-400/40",
      "before:w-[5px]",
      "before:bg-emerald-400",
    );
    expect(within(openingItem).getByText("Opening Song")).toBeInTheDocument();
    expect(within(openingItem).getByText("Psalm 100:1–5")).toBeInTheDocument();
    expect(within(openingItem).getByRole("button", { name: "View Notes: Call sheet" })).toBeInTheDocument();
    expect(within(openingItem).getByText("Keep the intro brief.")).toBeInTheDocument();
    const liveBadge = within(openingItem).getByText("LIVE");
    expect(liveBadge).toHaveClass("text-xs", "font-semibold", "leading-none");
    expect(liveBadge).toContainHTML(
      'class="size-1.5 shrink-0 rounded-full bg-emerald-300" aria-hidden="true"',
    );

    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(openingItem).toHaveClass(
      "border-l-2",
      "bg-emerald-100/70",
      "ring-emerald-600/40",
      "before:w-[5px]",
      "before:bg-emerald-700",
    );
    expect(within(openingItem).getByText("LIVE")).toHaveClass("bg-emerald-100", "text-emerald-800");
    expect(within(openingItem).getByText("LIVE")).toContainHTML(
      'class="size-1.5 shrink-0 rounded-full bg-emerald-700" aria-hidden="true"',
    );

    rerender(<ServicePublicView snapshot={snapshotFor("closing-song")} />);
    const closingItem = findServiceItem("Closing song");
    expect(within(closingItem).getByText("LIVE")).toBeInTheDocument();
    expect(closingItem).toHaveClass("border-l-2", "bg-emerald-100/70", "before:w-[5px]");
    expect(openingItem).not.toHaveClass("before:w-[5px]", "bg-emerald-100/70");
    expect(openingItem).toHaveStyle({ borderLeftColor: "#f59e0b" });
  });

  it("shows remote live-adjusted times in both themes and keeps planned times neutral", async () => {
    const nowMs = Date.parse("2026-09-25T18:01:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(nowMs);
    const snapshotFor = (live: PublicServiceFlowSnapshot["service"]["live"]): PublicServiceFlowSnapshot => ({
      ...detailedSnapshot,
      serverNowMs: nowMs,
      service: {
        ...detailedSnapshot.service,
        startsAt: "2026-09-25T18:00:00.000Z",
        timelineStartsAt: "2026-09-25T18:00:00.000Z",
        timezone: "UTC",
        sections: [{
          id: "worship",
          title: "Worship",
          items: [
            { id: "welcome", title: "Welcome", durationSeconds: 120, notes: { blocks: [] } },
            { id: "song", title: "Song", durationSeconds: 300, notes: { blocks: [] } },
            { id: "closing", title: "Closing", durationSeconds: 60, notes: { blocks: [] } },
          ],
        }],
        live,
      },
    });
    const user = userEvent.setup();
    const { rerender } = render(
      <ServicePublicView snapshot={snapshotFor({ mode: "schedule" })} />,
    );

    expect(screen.getByText("6:00 PM", { selector: "time" })).toHaveClass("text-neutral-300");
    expect(screen.getByText("6:02 PM", { selector: "time" })).toHaveClass("text-neutral-300");

    // A snapshot refresh carries the Make Live update from another browser.
    rerender(
      <ServicePublicView
        snapshot={snapshotFor({
          mode: "anchored",
          currentItemId: "song",
          startedAt: "2026-09-25T17:58:00.000Z",
        })}
      />,
    );

    expect(screen.getByText("6:00 PM", { selector: "time" })).toHaveClass("text-neutral-300");
    const adjustedSongTime = screen.getByLabelText(
      "Live-adjusted time 5:58 PM; planned 6:02 PM",
    );
    const adjustedClosingTime = screen.getByLabelText(
      "Live-adjusted time 6:03 PM; planned 6:07 PM",
    );
    expect(adjustedSongTime).toHaveClass("text-blue-300");
    expect(adjustedSongTime).toHaveAttribute("title", "Planned time: 6:02 PM");
    expect(adjustedClosingTime).toHaveClass("text-blue-300");
    expect(within(screen.getAllByRole("listitem")[1]).getByRole("heading", { name: "Song" }))
      .toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(adjustedSongTime).toHaveClass("text-blue-700");
    expect(screen.getByText("6:00 PM", { selector: "time" })).toHaveClass("text-slate-600");

    rerender(
      <ServicePublicView
        snapshot={snapshotFor({
          mode: "anchored",
          currentItemId: "song",
          startedAt: "2026-09-25T18:02:00.000Z",
        })}
      />,
    );
    expect(screen.getByText("6:02 PM", { selector: "time" })).toHaveClass("text-slate-600");
    expect(screen.queryByLabelText(/Live-adjusted time/)).not.toBeInTheDocument();
  });

  it("keeps first-match progress timing when item IDs repeat across sections", () => {
    const nowMs = Date.parse("2026-09-25T18:05:00.000Z");
    jest.spyOn(Date, "now").mockReturnValue(nowMs);
    const snapshot: PublicServiceFlowSnapshot = {
      ...detailedSnapshot,
      serverNowMs: nowMs,
      service: {
        ...detailedSnapshot.service,
        startsAt: "2026-09-25T18:00:00.000Z",
        timelineStartsAt: "2026-09-25T18:00:00.000Z",
        timezone: "UTC",
        sections: [
          {
            id: "first-section",
            title: "First section",
            items: [
              { id: "repeat", title: "First repeat", durationSeconds: 60, notes: { blocks: [] } },
              { id: "middle", title: "Middle", durationSeconds: 60, notes: { blocks: [] } },
            ],
          },
          {
            id: "second-section",
            title: "Second section",
            items: [
              { id: "repeat", title: "Second repeat", durationSeconds: 600, notes: { blocks: [] } },
              { id: "live-now", title: "Live now", durationSeconds: 300, notes: { blocks: [] } },
            ],
          },
        ],
        live: { mode: "manual", currentItemId: "live-now" },
      },
    };

    render(<ServicePublicView snapshot={snapshot} />);

    const lists = screen.getAllByRole("list");
    const firstSectionList = lists.find((list) =>
      within(list).queryByRole("heading", { name: "First repeat" }),
    );
    const secondSectionList = lists.find((list) =>
      within(list).queryByRole("heading", { name: "Second repeat" }),
    );
    expect(firstSectionList).toBeDefined();
    expect(secondSectionList).toBeDefined();
    expect(within(firstSectionList!).getAllByRole("listitem")[0]).toHaveClass("bg-neutral-950/40");
    expect(within(secondSectionList!).getAllByRole("listitem")[0]).toHaveClass("bg-neutral-950/40");
  });

  it("keeps static resource rendering out of the one-second progress updates", () => {
    const nowMs = Date.parse("2026-09-25T18:01:00.000Z");
    jest.useFakeTimers().setSystemTime(nowMs);
    const resourceDefinition = jest.spyOn(
      servicePlanResources,
      "getServicePlanResourceDefinition",
    );
    const snapshot: PublicServiceFlowSnapshot = {
      ...detailedSnapshot,
      serverNowMs: nowMs,
      service: {
        ...detailedSnapshot.service,
        startsAt: "2026-09-25T18:00:00.000Z",
        timelineStartsAt: "2026-09-25T18:00:00.000Z",
        timezone: "UTC",
        sections: [{
          id: "worship",
          title: "Worship",
          items: [{
            ...detailedSnapshot.service.sections[0].items[0],
            resources: [servicePlanResources.createServicePlanTextResource({ title: "Call sheet", text: { blocks: [] } })],
          }],
        }],
        live: { mode: "schedule" },
      },
    };

    render(<ServicePublicView snapshot={snapshot} />);
    const initialCalls = resourceDefinition.mock.calls.length;
    expect(initialCalls).toBe(1);

    act(() => jest.advanceTimersByTime(1_000));

    expect(resourceDefinition).toHaveBeenCalledTimes(initialCalls);
    expect(screen.getByTitle("Notes: Call sheet")).toBeInTheDocument();
  });

  it("keeps the anonymous public plan's equipment panel below its existing page top", () => {
    render(<ServicePublicView snapshot={detailedSnapshot} />);

    const equipmentPanel = screen.getByRole("complementary", { name: "Equipment assignments" });
    expect(screen.queryByRole("toolbar", { name: "Current service toolbar" })).not.toBeInTheDocument();
    expect(equipmentPanel).toHaveClass("lg:max-h-[calc(100dvh-2rem)]");
    // Anonymous public pages have no added sticky toolbar.
    // eslint-disable-next-line testing-library/no-node-access
    expect(equipmentPanel.parentElement).toHaveClass("lg:top-4");
  });

  it("restores the selected role-note filter from local storage", async () => {
    localStorage.setItem("worshipsyncServicePublicNotesRole", "lead");
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          roles: [{ positionId: "lead", label: "Lead vocal", teamId: "worship", teamName: "Worship Team" }],
          service: {
            ...detailedSnapshot.service,
            sections: [{
              ...detailedSnapshot.service.sections[0],
              items: [{
                ...detailedSnapshot.service.sections[0].items[0],
                teamNotes: [{
                  scope: "role",
                  positionId: "lead",
                  label: "Worship Team · Lead vocal",
                  notes: { blocks: [{ type: "paragraph", spans: [{ text: "Check the monitor mix." }] }] },
                }],
              }],
            }],
          },
        }}
      />,
    );

    const user = userEvent.setup();
    const filterIndicator = screen.getByRole("button", {
      name: "Open Notes filters: Notes filtered by role: Lead vocal",
    });
    expect(filterIndicator).toHaveAttribute("title", "Notes filtered by role: Lead vocal");
    await user.click(filterIndicator);
    expect(
      await screen.findByRole("menuitemcheckbox", { name: "Hide notes" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Service options" }));
    expect(screen.getByRole("menuitem", { name: "Notes: Lead vocal" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by role: Lead vocal",
    }));
    expect(screen.queryByRole("button", { name: /^Open Notes filters:/ })).not.toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePublicNotesRole")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Service options" }));
    expect(screen.getByRole("menuitem", { name: "Notes: All" })).toBeInTheDocument();
    expect(screen.getByText("Check the monitor mix.")).toBeInTheDocument();
  });

  it("does not show an active chip for stale persisted team or role filters", async () => {
    localStorage.setItem("worshipsyncServicePublicNotesTeam", "Archived Team");
    localStorage.setItem("worshipsyncServicePublicNotesRole", "archived-role");
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          roles: [{ positionId: "lead", label: "Lead vocal", teamId: "worship", teamName: "Worship Team" }],
        }}
      />,
    );

    expect(screen.queryByRole("button", { name: /^Open Notes filters:/ })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(localStorage.getItem("worshipsyncServicePublicNotesTeam")).toBeNull();
    });
    await waitFor(() => {
      expect(localStorage.getItem("worshipsyncServicePublicNotesRole")).toBeNull();
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "Service options" }));
    expect(screen.getByRole("menuitem", { name: "Notes: All" })).toBeInTheDocument();
  });

  it("shows the selected team, opens Notes from its chip, and clears the persisted preference", async () => {
    const user = userEvent.setup();
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          roles: [{ positionId: "lead", label: "Lead vocal", teamId: "worship", teamName: "Worship Team" }],
          service: {
            ...detailedSnapshot.service,
            sections: [{
              ...detailedSnapshot.service.sections[0],
              items: [{
                ...detailedSnapshot.service.sections[0].items[0],
                notes: { blocks: [{ type: "paragraph", spans: [{ text: "Shared cue" }] }] },
                teamNotes: [{
                  teamId: "worship",
                  label: "Worship Team",
                  notes: { blocks: [{ type: "paragraph", spans: [{ text: "Team cue" }] }] },
                }],
              }],
            }],
          },
        }}
      />,
    );

    expect(screen.queryByRole("button", { name: /^Open Notes filters:/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Service options" }));
    await user.click(screen.getByRole("menuitem", { name: "Notes: All" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Worship Team" }));

    const indicator = await screen.findByRole("button", {
      name: "Open Notes filters: Notes filtered by team: Worship Team",
    });
    expect(indicator).toHaveTextContent("Notes: Worship Team");
    expect(localStorage.getItem("worshipsyncServicePublicNotesTeam")).toBe("Worship Team");
    await user.click(indicator);
    expect(await screen.findByRole("menuitemcheckbox", { name: "Hide notes" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Service options" }));
    expect(screen.getByRole("menuitem", { name: "Notes: Worship Team" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by team: Worship Team",
    }));
    expect(screen.queryByRole("button", { name: /^Open Notes filters:/ })).not.toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePublicNotesTeam")).toBeNull();
    expect(screen.getByText("Shared cue")).toBeInTheDocument();
    expect(screen.getByText("Team cue")).toBeInTheDocument();
  });

  it("keeps team microphones and equipment visible when notes are hidden", async () => {
    const user = userEvent.setup();
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          roles: [{ positionId: "lead", label: "Lead vocal", teamId: "worship", teamName: "Worship Team" }],
          service: {
            ...detailedSnapshot.service,
            sections: [{
              ...detailedSnapshot.service.sections[0],
              items: [{
                ...detailedSnapshot.service.sections[0].items[0],
                notes: { blocks: [{ type: "paragraph", spans: [{ text: "Shared cue" }] }] },
                teamNotes: [{
                  teamId: "worship",
                  label: "Worship Team",
                  notes: { blocks: [{ type: "paragraph", spans: [{ text: "Team cue" }] }] },
                }],
              }],
            }],
          },
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Service options" }));
    await user.click(screen.getByRole("menuitem", { name: "Notes: All" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Hide notes" }));

    expect(screen.queryByText("Shared cue")).not.toBeInTheDocument();
    expect(screen.queryByText("Team cue")).not.toBeInTheDocument();
    expect(screen.getAllByText("Blue").length).toBeGreaterThan(0);
    expect(screen.getByText("Red")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Notes filters: Notes hidden" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear Notes filter: Notes hidden" }));
    expect(screen.getByText("Shared cue")).toBeInTheDocument();
    expect(screen.getByText("Team cue")).toBeInTheDocument();
    expect(localStorage.getItem("worshipsyncServicePlanHideNotes")).toBeNull();
  });

  it("shows scheduled team equipment beside the detailed plan", () => {
    render(<ServicePublicView snapshot={detailedSnapshot} embedded />);

    const panel = screen.getByRole("complementary", {
      name: "Equipment assignments",
    });
    // Embedded views have no page toolbar and retain their existing sticky offset.
    // eslint-disable-next-line testing-library/no-node-access
    expect(panel.parentElement).toHaveClass("lg:top-4");
    expect(panel).toHaveClass(
      "lg:max-h-[calc(100dvh-2rem)]",
      "lg:overflow-y-auto",
      "lg:overscroll-contain",
    );
    expect(within(panel).getByRole("heading", { name: "Worship Team" }))
      .toHaveStyle({ color: "#f59e0b" });
    expect(within(panel).getByText("Equipment in use for this service.")).toBeInTheDocument();
    expect(within(panel).getByText("Avery Stone")).toBeInTheDocument();
    expect(within(panel).getByText("Lead vocal")).toBeInTheDocument();
    expect(within(panel).getByText("Blue")).toBeInTheDocument();
    expect(within(panel).getByText("Red")).toBeInTheDocument();
  });

  it("centers embedded reading widths and can defer service identity to its parent", () => {
    render(
      <ServicePublicView
        snapshot={detailedSnapshot}
        embedded
        hideServiceIdentity
      />,
    );

    expect(screen.queryByRole("heading", { name: detailedSnapshot.service.title })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /switch to/i })).toBeInTheDocument();
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByRole("complementary", { name: "Equipment assignments" }).parentElement?.parentElement?.parentElement).toHaveClass("mx-auto", "w-full", "max-w-6xl");
  });

  it("shows songs and scripture beneath the item title", () => {
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          service: {
            ...detailedSnapshot.service,
            sections: [{
              ...detailedSnapshot.service.sections[0],
              items: [{
                ...detailedSnapshot.service.sections[0].items[0],
                songs: ["Opening Song"],
                scriptureRefs: ["Psalm 100:1–5", "John 4:23–24"],
              }],
            }],
          },
        }}
      />,
    );

    const item = within(screen.getByRole("main")).getAllByRole("listitem")[0];
    expect(within(item).getByText("Opening Song")).toBeInTheDocument();
    expect(within(item).getByText("Psalm 100:1–5")).toBeInTheDocument();
    expect(within(item).getByText("John 4:23–24")).toBeInTheDocument();
  });

  it("shows title-only and notes-only resources and previews their rich notes", async () => {
    const notes = { blocks: [{ type: "paragraph" as const, spans: [{ text: "Formatted cue", bold: true, italic: true }] }] };
    const snapshot = buildServicePlanFlowSnapshot({
      plan: {
        planId: "resources", churchId: "church-1", planKey: "resources", serviceId: "service-1", date: "2099-09-06",
        name: "Service", sections: [{ id: "main", name: "Main", elements: [{
          id: "cues", type: "free", title: { blocks: [] },
          resources: [
            servicePlanResources.createServicePlanTextResource({ title: "Title only", text: { blocks: [] } }),
            servicePlanResources.createServicePlanTextResource({ title: "", text: notes }),
          ],
        }] }],
      },
      startsAt: "2099-09-06T15:00:00.000Z",
    });
    render(<ServicePublicView snapshot={snapshot} />);
    expect(screen.getByText("Title only")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "View Notes: Notes" }));
    expect(screen.getByText("Formatted cue")).toHaveClass("font-bold", "italic");
  });

  it("shows every resource type with wrapped titles, details, and safe links", async () => {
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          service: {
            ...detailedSnapshot.service,
            sections: [{
              ...detailedSnapshot.service.sections[0],
              items: [{
                ...detailedSnapshot.service.sections[0].items[0],
                resources: [
                  { type: "song", title: "Opening Song with a deliberately long title that should wrap on narrow screens" },
                  { type: "scripture", title: "Psalm 100:1–5" },
                  {
                    type: "url",
                    title: "Rehearsal video",
                    url: "https://example.com/rehearsal",
                  },
                  { type: "youtube", title: "Sermon video", url: "https://youtube.com/watch?v=abc123" },
                  { type: "audio", title: "Reference audio" },
                  { type: "document", title: "Private church document" },
                  { type: "custom-document", title: "Presentation Notes" },
                  {
                    type: "text",
                    title: "Call notes",
                    detail: "Bring the spare cable.",
                  },
                  { type: "unrecognized-type", title: "Future resource", detail: "Future details" },
                ],
              }],
            }],
          },
        }}
      />,
    );

    const item = within(screen.getByRole("main")).getAllByRole("listitem")[0];
    expect(within(item).getByRole("button", { name: "View Web link: Rehearsal video" })).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "View YouTube: Sermon video" })).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "View Notes: Call notes" })).toBeInTheDocument();
    expect(within(item).getByText("Opening Song with a deliberately long title that should wrap on narrow screens")).toBeInTheDocument();
    expect(within(item).getByText("Psalm 100:1–5")).toBeInTheDocument();
    expect(within(item).getByText("Reference audio")).toBeInTheDocument();
    expect(within(item).getByText("Private church document")).toBeInTheDocument();
    expect(within(item).getByText("Presentation Notes")).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "View Other: Future resource" })).toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: /Private church document/i })).not.toBeInTheDocument();
    expect(within(item).getByText(/Opening Song with a deliberately long title/)).toHaveClass("break-words");

    await userEvent.setup().click(within(item).getByRole("button", { name: "View Notes: Call notes" }));
    expect(await screen.findByText("Bring the spare cable.")).toBeInTheDocument();
  });

  it("opens a serving member image in a viewport-constrained modal", async () => {
    const user = userEvent.setup();
    render(<ServicePublicView snapshot={detailedSnapshot} embedded />);

    await user.click(
      screen.getByRole("button", { name: "View profile image of Avery Stone" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Avery Stone profile image",
    });
    expect(within(dialog).getByRole("img", { name: "Avery Stone profile" }))
      .toHaveClass("max-h-[calc(100vh-8rem)]", "max-w-[calc(100vw-2rem)]");
  });

  it("keeps scheduled teams visible when plan items have no microphone assignments", () => {
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          service: {
            ...detailedSnapshot.service,
            sections: detailedSnapshot.service.sections.map((section) => ({
              ...section,
              items: section.items.map((item) => ({
                ...item,
                microphoneAssignments: [],
              })),
            })),
          },
        }}
        embedded
      />,
    );

    expect(
      screen.getByRole("complementary", { name: "Equipment assignments" }),
    ).toBeInTheDocument();
  });

  it("renders an IEM-only scheduled member and item-level IEM assignment", () => {
    const iemSnapshot: PublicServiceFlowSnapshot = {
      ...detailedSnapshot,
      servingTeams: [{
        teamId: "worship",
        teamName: "Worship Team",
        members: [{
          positionId: "lead",
          positionName: "Lead vocal",
          memberName: "Clover Palmer",
          microphones: [],
          equipment: [{ id: "iem-red", name: "Red", category: "iem", subtype: "wireless-beltpack", color: "#ef4444" }],
        }],
      }],
      service: {
        ...detailedSnapshot.service,
        sections: [{
          ...detailedSnapshot.service.sections[0],
          items: [{
            ...detailedSnapshot.service.sections[0].items[0],
            equipmentAssignments: [{
              equipment: { id: "iem-red", name: "Red", category: "iem", subtype: "wireless-beltpack", color: "#ef4444" },
              holderName: "Clover Palmer",
            }],
          }],
        }],
      },
    };
    render(<ServicePublicView snapshot={iemSnapshot} embedded />);

    expect(screen.getByLabelText("Red · Wireless beltpack · Clover Palmer")).toBeInTheDocument();
    expect(screen.getByLabelText("Red · Wireless beltpack")).toBeInTheDocument();
  });

  it("continues when the browser blocks theme storage", async () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage is unavailable");
    });
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage is unavailable");
    });
    const user = userEvent.setup();
    render(<ServicePublicView snapshot={detailedSnapshot} />);

    expect(screen.getByRole("main")).toHaveClass("bg-neutral-950");
    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(screen.getByRole("main")).toHaveClass("bg-slate-50");
  });

  it("does not show scheduled teams on the simple public link", () => {
    render(
      <ServicePublicView
        snapshot={{
          ...detailedSnapshot,
          service: { ...detailedSnapshot.service, viewMode: "general" },
        }}
        embedded
      />,
    );

    expect(
      screen.queryByRole("complementary", { name: "Equipment assignments" }),
    ).not.toBeInTheDocument();
  });
});
