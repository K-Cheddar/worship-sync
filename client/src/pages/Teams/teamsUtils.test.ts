import type {
  TeamBlockoutDateRange,
  TeamRosterMember,
  TeamSchedule,
  TeamScheduleSummary,
  TeamService,
} from "../../api/authTypes";
import {
  buildServiceTimeUpdate,
  buildTeamsDataFromBootstrap,
  buildIntakeAvailabilityServiceOptions,
  filterBlockoutDatesForScheduleRange,
  findBlockoutRangeForDate,
  formatPlainDateRangeLabel,
  formatShortOccurrenceDate,
  getMemberServingHistories,
  isServiceActive,
  isServicePastEnd,
  memberName,
  resolveTeamCreationSelection,
  serviceDateBlockedOut,
  sortTeamRosterMembersAlphabetically,
} from "./teamsUtils";

describe("buildServiceTimeUpdate countdown appearance", () => {
  it("initializes a new service with the Service Times appearance defaults", () => {
    expect(buildServiceTimeUpdate({ name: "Sunday Worship" })).toMatchObject({
      color: "#ffffff",
      background: "#000000a1",
      position: "top-right",
      nameFontSize: 12,
      timeFontSize: 35,
      shouldShowName: true,
    });
  });

  it("preserves the existing appearance values when updating service metadata", () => {
    const existing = {
      id: "service-1",
      name: "Sunday Worship",
      timerType: "countdown" as const,
      reccurence: "weekly" as const,
      color: "#123456",
      background: "transparent",
      position: "center" as const,
      nameFontSize: 18,
      timeFontSize: 42,
      shouldShowName: false,
    };

    expect(buildServiceTimeUpdate({ name: "Updated Worship" }, existing)).toMatchObject({
      color: "#123456",
      background: "transparent",
      position: "center",
      nameFontSize: 18,
      timeFontSize: 42,
      shouldShowName: false,
    });
  });

  it("retains initialized appearance when a failed new service is retried", () => {
    const firstAttempt = buildServiceTimeUpdate({ name: "Retry Service" });
    const retry = buildServiceTimeUpdate({ name: "Retry Service" }, firstAttempt);

    expect(retry).toMatchObject({
      id: firstAttempt.id,
      color: "#ffffff",
      background: "#000000a1",
      position: "top-right",
      nameFontSize: 12,
      timeFontSize: 35,
      shouldShowName: true,
    });
  });
});

describe("Teams bootstrap normalization", () => {
  it("preserves a truncated marker for fail-closed member assignment labels", () => {
    expect(buildTeamsDataFromBootstrap({ truncated: true }).truncated).toBe(true);
    expect(buildTeamsDataFromBootstrap({ truncated: false })).not.toHaveProperty("truncated");
  });
});

const schedule = (
  overrides: Partial<TeamSchedule | TeamScheduleSummary>,
): TeamSchedule => ({
  scheduleId: "schedule-1",
  churchId: "church-1",
  name: "Schedule",
  teamId: "team-1",
  serviceIds: [],
  occurrences: [],
  assignments: {},
  ...overrides,
}) as TeamSchedule;

const service = (overrides: Partial<TeamService>): TeamService => ({
  id: overrides.serviceId || "service",
  serviceId: overrides.serviceId || "service",
  churchId: "church-1",
  name: "Service",
  timerType: "countdown",
  reccurence: "weekly",
  dayOfWeek: 0,
  time: "10:00",
  ...overrides,
});
describe("formatShortOccurrenceDate", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("formats a short date and time separated by @", () => {
    jest
      .spyOn(Date.prototype, "toLocaleDateString")
      .mockReturnValue("Wed, Jul 1, 2026");
    jest.spyOn(Date.prototype, "toLocaleTimeString").mockReturnValue("7:00 PM");

    expect(formatShortOccurrenceDate("2026-07-01T19:00:00")).toBe(
      "Wed, Jul 1, 2026 @ 7:00 PM",
    );
  });
});

describe("formatPlainDateRangeLabel", () => {
  it("formats a single day once", () => {
    expect(formatPlainDateRangeLabel("2026-09-06", "2026-09-06")).toBe(
      "September 06, 2026",
    );
  });

  it("formats distinct dates as a range", () => {
    expect(formatPlainDateRangeLabel("2026-09-06", "2026-09-13")).toBe(
      "September 06, 2026 – September 13, 2026",
    );
  });
});

describe("getMemberServingHistories", () => {
  it("counts completed assignments and finds the latest served date", () => {
    const histories = getMemberServingHistories(
      "team-1",
      ["member-1"],
      [
        schedule({
          startDate: "2026-08-01",
          endDate: "2026-08-31",
          occurrences: [
            {
              occurrenceId: "service@2026-08-10",
              serviceId: "service",
              name: "Sunday",
              startsAt: "2026-08-10T10:00:00.000Z",
            },
          ],
          assignments: {
            "service@2026-08-10": {
              "position::0": { primaryMemberId: "member-1" },
            },
          },
        }),
        schedule({
          scheduleId: "schedule-old",
          startDate: "2026-07-01",
          endDate: "2026-07-31",
          occurrences: [
            {
              occurrenceId: "service@2026-07-10",
              serviceId: "service",
              name: "Sunday",
              startsAt: "2026-07-10T10:00:00.000Z",
            },
          ],
          assignments: {
            "service@2026-07-10": {
              "position::0": { primaryMemberId: "member-1" },
            },
          },
        }),
        {
          ...schedule({
            scheduleId: "schedule-2",
            startDate: "2026-09-10",
            endDate: "2026-09-30",
          }),
          assignmentsOmitted: true,
          assignmentCounts: {
            byMemberId: { "member-1": 1 },
            byPositionId: {},
            lastAssignmentDateByMemberId: { "member-1": "2026-09-20" },
          },
        },
      ],
      "2026-09-01",
    );

    expect(histories.get("member-1")).toEqual({
      recentAssignmentCount: 1,
      lastServedDate: "2026-08-10",
    });
  });
});

describe("memberName", () => {
  const member = (overrides: Partial<TeamRosterMember>): TeamRosterMember => ({
    memberId: "member-1",
    churchId: "church-1",
    firstName: "Jane",
    lastName: "Smith",
    positionIds: [],
    blockoutDates: [],
    ...overrides,
  });

  it("includes an optional title in formal display names without changing sort order", () => {
    expect(memberName(member({ title: "Dr." }))).toBe("Dr. Jane Smith");
    expect(
      sortTeamRosterMembersAlphabetically([
        member({ memberId: "z", title: "Dr.", firstName: "Zoe" }),
        member({ memberId: "a", firstName: "Amy" }),
      ]).map((item) => item.firstName),
    ).toEqual(["Amy", "Zoe"]);
  });
});

describe("filterBlockoutDatesForScheduleRange", () => {
  const range = (
    startDate: string,
    endDate = startDate,
    notes?: string,
  ): TeamBlockoutDateRange => ({ startDate, endDate, notes });

  it("returns all blockouts when the schedule has no date bounds", () => {
    const blockouts = [range("2026-01-01", "2026-01-31")];
    expect(filterBlockoutDatesForScheduleRange(blockouts, "", "")).toEqual(
      blockouts,
    );
  });

  it("drops blockouts that fall entirely outside the schedule", () => {
    expect(
      filterBlockoutDatesForScheduleRange(
        [range("2025-12-01", "2025-12-31"), range("2026-08-01", "2026-08-31")],
        "2026-07-01",
        "2026-07-31",
      ),
    ).toEqual([]);
  });

  it("keeps blockouts that fall entirely inside the schedule", () => {
    const blockouts = [range("2026-07-10", "2026-07-12", "Vacation")];
    expect(
      filterBlockoutDatesForScheduleRange(
        blockouts,
        "2026-07-01",
        "2026-07-31",
      ),
    ).toEqual(blockouts);
  });

  it("clips blockouts that overlap the schedule on one side", () => {
    expect(
      filterBlockoutDatesForScheduleRange(
        [range("2026-06-15", "2026-07-10", "Away")],
        "2026-07-01",
        "2026-07-31",
      ),
    ).toEqual([range("2026-07-01", "2026-07-10", "Away")]);
  });
});

describe("isServicePastEnd / isServiceActive", () => {
  it("treats a service as past end after its inclusive end date", () => {
    const ended = service({ endDateISO: "2026-07-01" });
    expect(isServicePastEnd(ended, new Date(2026, 6, 1, 23, 59, 59))).toBe(
      false,
    );
    expect(isServicePastEnd(ended, new Date(2026, 6, 2, 0, 0, 0))).toBe(true);
  });

  it("marks ended services inactive while keeping unbounded services active", () => {
    expect(
      isServiceActive(
        service({ endDateISO: "2026-06-01" }),
        new Date(2026, 6, 1),
      ),
    ).toBe(false);
    expect(isServiceActive(service({}), new Date(2026, 6, 1))).toBe(true);
  });

  it("treats archived services as inactive even without an end date", () => {
    expect(
      isServiceActive(
        service({ archivedAt: "2026-01-01T00:00:00.000Z" }),
        new Date(2026, 6, 1),
      ),
    ).toBe(false);
  });

  it("stays safe when used directly with Array.filter (index as 2nd arg)", () => {
    const services = [
      service({ serviceId: "open", endDateISO: undefined }),
      service({ serviceId: "ended", endDateISO: "2020-01-01" }),
    ];
    expect(
      services.filter(isServiceActive as (item: TeamService) => boolean).map((item) => item.serviceId),
    ).toEqual(["open"]);
  });
});
describe("buildIntakeAvailabilityServiceOptions", () => {
  it("groups linked services into one availability option with all service ids", () => {
    const options = buildIntakeAvailabilityServiceOptions([
      service({
        serviceId: "first",
        name: "First Service",
        time: "09:00",
        serviceGroupId: "sunday-am",
      }),
      service({
        serviceId: "second",
        name: "Second Service",
        time: "11:00",
        serviceGroupId: "sunday-am",
      }),
      service({
        serviceId: "evening",
        name: "Evening Service",
        time: "18:00",
      }),
    ]);

    expect(options).toHaveLength(2);
    expect(options[0]).toEqual(
      expect.objectContaining({
        id: "group:sunday-am",
        label: "First Service & Second Service",
        serviceIds: ["first", "second"],
      }),
    );
    expect(options[1]).toEqual(
      expect.objectContaining({
        id: "evening",
        label: "Evening Service",
        serviceIds: ["evening"],
      }),
    );
  });

  it("keeps a service with an orphaned group id as its own option", () => {
    const options = buildIntakeAvailabilityServiceOptions([
      service({
        serviceId: "first",
        name: "First Service",
        serviceGroupId: "sunday-am",
      }),
    ]);

    expect(options).toEqual([
      expect.objectContaining({
        id: "first",
        label: "First Service",
        serviceIds: ["first"],
      }),
    ]);
  });
});

// Shared by the assignment picker, the grid's stale-assignment flag, and the
// volunteer's own schedule page. If these three ever disagree on what "blocked
// out" means, an owner and a volunteer see different truths about one date.
describe("findBlockoutRangeForDate", () => {
  const away: TeamBlockoutDateRange = {
    startDate: "2026-09-06",
    endDate: "2026-09-13",
    notes: "Away",
  };

  it("matches the range's first and last day inclusively", () => {
    expect(findBlockoutRangeForDate([away], "2026-09-06")).toEqual(away);
    expect(findBlockoutRangeForDate([away], "2026-09-13")).toEqual(away);
    expect(findBlockoutRangeForDate([away], "2026-09-10")).toEqual(away);
  });

  it("returns null just outside the range", () => {
    expect(findBlockoutRangeForDate([away], "2026-09-05")).toBeNull();
    expect(findBlockoutRangeForDate([away], "2026-09-14")).toBeNull();
  });

  it("reads an entry with no end date as a single day", () => {
    const single = { startDate: "2026-09-06", endDate: "" };
    expect(findBlockoutRangeForDate([single], "2026-09-06")).toEqual(single);
    expect(findBlockoutRangeForDate([single], "2026-09-07")).toBeNull();
  });

  it("is null for missing input rather than throwing", () => {
    expect(findBlockoutRangeForDate(undefined, "2026-09-06")).toBeNull();
    expect(findBlockoutRangeForDate([away], "")).toBeNull();
    expect(
      findBlockoutRangeForDate([{ startDate: "", endDate: "" }], "2026-09-06"),
    ).toBeNull();
  });

  it("reports blockout state for a member", () => {
    expect(serviceDateBlockedOut({ blockoutDates: [away] }, "2026-09-06")).toBe(
      true,
    );
    expect(serviceDateBlockedOut({ blockoutDates: [away] }, "2026-09-20")).toBe(
      false,
    );
    expect(serviceDateBlockedOut({ blockoutDates: [] }, "2026-09-06")).toBe(
      false,
    );
  });
});
describe("resolveTeamCreationSelection", () => {
  const editable = ["worship", "av"];

  it("prefers an explicitly scoped editable team", () => {
    expect(resolveTeamCreationSelection("av", ["worship"], editable)).toBe("av");
  });

  it("uses a single editable team from the list filter", () => {
    expect(resolveTeamCreationSelection("", ["av"], editable)).toBe("av");
  });

  it("does not choose from multiple filtered teams", () => {
    expect(resolveTeamCreationSelection("", ["worship", "av"], editable)).toBe("");
  });

  it("uses the only editable team when there is no stronger context", () => {
    expect(resolveTeamCreationSelection("", [], ["worship"])).toBe("worship");
  });

  it("rejects archived or unauthorized scoped and filtered teams", () => {
    expect(resolveTeamCreationSelection("archived", [], editable)).toBe("");
    expect(resolveTeamCreationSelection("unauthorized", [], editable)).toBe("");
    expect(resolveTeamCreationSelection("", ["unauthorized"], editable)).toBe("");
  });

  it("requires an explicit choice when no editable teams exist", () => {
    expect(resolveTeamCreationSelection("", ["worship"], [])).toBe("");
  });
});
