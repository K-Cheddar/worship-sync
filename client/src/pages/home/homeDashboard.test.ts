import type { MyScheduleOccurrence } from "../../api/auth";
import type { ServiceTime } from "../../types";
import type { ServicePlanSummary } from "../../types/servicePlan";
import {
  formatHomeServiceDate,
  getCurrentServiceCandidate,
  getCurrentServiceWorkspaceCandidate,
  getHomeDashboardOwnerKey,
  getNextUserAssignment,
  getNextUserAssignmentSlots,
  getPendingUserAssignments,
  getPlanForOccurrence,
  homeOccurrenceMatches,
  isServicePlanMarkedLive,
  getUpcomingServicePlan,
} from "./homeDashboard";

const assignment = (
  occurrenceId: string,
  startsAt: string,
  isMe: boolean,
): MyScheduleOccurrence => ({
  occurrenceId,
  name: occurrenceId,
  serviceIds: ["service-1"],
  date: startsAt.slice(0, 10),
  startsAt,
  serving: [{
    memberId: isMe ? "me" : "someone-else",
    name: "Member",
    isMe,
    scheduleId: "schedule-1",
    teamId: "team-1",
    teamName: "Worship",
    positionId: "position-1",
    positionName: "Singer",
    columnKey: "2026-12-08",
    isPrimary: true,
  }],
  plan: null,
});

describe("Home dashboard selectors", () => {
  it("only treats a live service card as a Workspace destination when automatic occurrences match", () => {
    const now = new Date("2026-12-14T15:00:00.000Z");
    const services: ServiceTime[] = [
      { id: "early", name: "Early service", timerType: "countdown", reccurence: "one_time", dateTimeISO: "2026-12-14T13:00:00.000Z" },
      { id: "late", name: "Late service", timerType: "countdown", reccurence: "one_time", dateTimeISO: "2026-12-14T14:30:00.000Z" },
    ];

    const homeOccurrence = getCurrentServiceCandidate(services, now, "UTC");
    const workspaceOccurrence = getCurrentServiceWorkspaceCandidate(services, now, "UTC");

    expect(homeOccurrence?.occurrenceId).toBe(workspaceOccurrence?.occurrenceId);
  });

  it("selects the nearest future plan, including a service dated today in the church timezone", () => {
    const now = new Date("2026-12-06T02:00:00.000Z");
    const plans: ServicePlanSummary[] = [
      { planKey: "future", serviceId: "service-1", date: "2026-12-07", name: "Future" },
      { planKey: "today", serviceId: "service-1", date: "2026-12-05", name: "Today" },
      { planKey: "past", serviceId: "service-1", date: "2026-12-04", name: "Past" },
    ];

    expect(getUpcomingServicePlan(plans, now, "America/Los_Angeles")?.planKey).toBe("today");
    expect(formatHomeServiceDate("2026-12-05", "Pacific/Auckland")).toContain("Dec 5");
  });

  it("shows only the next future assignment explicitly marked as belonging to the user", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const occurrences = [
      assignment("someone-first", "2026-12-07T12:00:00.000Z", false),
      assignment("mine-next", "2026-12-08T12:00:00.000Z", true),
      assignment("mine-past", "2026-12-05T12:00:00.000Z", true),
      assignment("mine-later", "2026-12-09T12:00:00.000Z", true),
    ];

    expect(getNextUserAssignment(occurrences, now)?.occurrenceId).toBe("mine-next");
  });

  it("ignores declined primary slots while retaining shadow and other own positions", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const multiPosition = {
      ...assignment("mine-next", "2026-12-08T12:00:00.000Z", true),
      serving: [
        { ...assignment("declined", "2026-12-08T12:00:00.000Z", true).serving[0], isPrimary: true, response: "declined" as const },
        { ...assignment("shadow", "2026-12-08T12:00:00.000Z", true).serving[0], isPrimary: false },
        { ...assignment("pending", "2026-12-08T12:00:00.000Z", true).serving[0], positionName: "Keys", isPrimary: true, response: "pending" as const },
        { ...assignment("accepted", "2026-12-08T12:00:00.000Z", true).serving[0], positionName: "Vocals", isPrimary: true, response: "accepted" as const },
        { ...assignment("another-person", "2026-12-08T12:00:00.000Z", false).serving[0], response: undefined },
      ],
    };

    expect(getNextUserAssignment([multiPosition], now)?.occurrenceId).toBe("mine-next");
    expect(getNextUserAssignmentSlots(multiPosition).map((slot) => [slot.positionName, slot.isPrimary, slot.response])).toEqual([
      ["Singer", false, undefined],
      ["Keys", true, "pending"],
      ["Vocals", true, "accepted"],
    ]);
    expect(getPendingUserAssignments([multiPosition], now)).toHaveLength(1);
  });

  it("matches a combined service by date and stable service identities, never by its name", () => {
    const service = {
      occurrenceId: "generated-combined-occurrence",
      logicalOccurrenceId: "group:combined@2026-12-13",
      serviceId: "early",
      serviceIds: ["early", "late"],
      groupId: "combined",
      name: "Early & Late",
      startsAt: "2026-12-13T14:00:00.000Z",
      serviceDate: "2026-12-13",
    };
    const assignmentOccurrence = {
      occurrenceId: "team-schedule-occurrence",
      serviceIds: ["late", "early"],
      date: "2026-12-13",
    };
    expect(homeOccurrenceMatches(service, assignmentOccurrence)).toBe(true);
    expect(getPlanForOccurrence([
      { planKey: "group:combined@2026-12-13", serviceId: "early", date: "2026-12-13", name: "Plan" },
    ], service)?.planKey).toBe("group:combined@2026-12-13");
    expect(homeOccurrenceMatches(service, { ...assignmentOccurrence, date: "2026-12-14" })).toBe(false);
    expect(homeOccurrenceMatches(service, { ...assignmentOccurrence, serviceIds: ["different"] })).toBe(false);
  });

  it("requires explicit runtime live state instead of treating schedule timing as active", () => {
    expect(isServicePlanMarkedLive({ service: { live: { mode: "manual" } } })).toBe(true);
    expect(isServicePlanMarkedLive({ service: { live: { mode: "anchored" } } })).toBe(true);
    expect(isServicePlanMarkedLive({ service: { live: { mode: "schedule" } } })).toBe(false);
    expect(isServicePlanMarkedLive(null)).toBe(false);
  });

  it("changes request ownership when account, session, church, or permissions change", () => {
    const identity = {
      loginState: "success",
      sessionKind: "human",
      churchId: "church-1",
      userId: "user-1",
      hostId: "host-1",
      database: "church-db",
      role: "member",
      access: "full",
      controllerAccess: "full",
      canViewTeams: true,
      canViewServices: true,
      permissions: { teams: "view", services: "view", teamScopes: { worship: "view" } },
    };
    const ownerKey = getHomeDashboardOwnerKey(identity);

    expect(getHomeDashboardOwnerKey({ ...identity, userId: "user-2" })).not.toBe(ownerKey);
    expect(getHomeDashboardOwnerKey({ ...identity, sessionKind: "workstation" })).not.toBe(ownerKey);
    expect(getHomeDashboardOwnerKey({ ...identity, churchId: "church-2" })).not.toBe(ownerKey);
    expect(getHomeDashboardOwnerKey({ ...identity, permissions: { teams: "none", services: "none" } })).not.toBe(ownerKey);
  });
});
