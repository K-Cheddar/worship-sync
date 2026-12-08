import type { MyScheduleOccurrence } from "../../api/auth";
import type { ServicePlanSummary } from "../../types/servicePlan";
import {
  formatHomeServiceDate,
  getHomeDashboardOwnerKey,
  getNextUserAssignment,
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
