import type { MyScheduleOccurrence } from "../../api/auth";
import type { ServiceTime } from "../../types";
import type { ServicePlanSummary } from "../../types/servicePlan";
import {
  formatHomeServiceDate,
  getAdditionalHomeAssignments,
  getCurrentServiceCandidate,
  getCurrentServiceWorkspaceCandidate,
  getHomePendingAssignmentKeys,
  getHomeServiceAssignments,
  getHomeDashboardOwnerKey,
  getPlanForOccurrence,
  homeOccurrenceMatches,
  isServicePlanMarkedLive,
  getUpcomingServicePlan,
} from "./homeDashboard";
import { getMyAssignmentIdentityKey } from "../../utils/myAssignmentIdentity";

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
    expect(homeOccurrenceMatches(service, { ...assignmentOccurrence, occurrenceId: service.occurrenceId, date: "2026-12-14" })).toBe(true);
  });

  it("deduplicates displayed assignment cells and prioritizes pending assignments beyond the current month", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const service = {
      occurrenceId: "service-occurrence",
      logicalOccurrenceId: "group:combined@2026-12-27",
      serviceId: "early",
      serviceIds: ["early", "late"],
      name: "Early and late services",
      startsAt: "2026-12-27T14:00:00.000Z",
      serviceDate: "2026-12-27",
    };
    const combined = {
      ...assignment("schedule-combined", "2026-12-27T14:00:00.000Z", true),
      name: "Early & late",
      serviceIds: ["late", "early"],
      date: "2026-12-27",
      serving: [
        { ...assignment("schedule-combined", "2026-12-27T14:00:00.000Z", true).serving[0], scheduleId: "schedule-a", columnKey: "keys", positionName: "Keys", response: "pending" as const },
        { ...assignment("schedule-combined", "2026-12-27T14:00:00.000Z", true).serving[0], scheduleId: "schedule-a", columnKey: "vocals", positionName: "Vocals", response: "accepted" as const },
      ],
    };
    const duplicate = { ...combined, serving: [{ ...combined.serving[0] }] };
    const nearerAccepted = {
      ...assignment("nearer-accepted", "2027-01-05T14:00:00.000Z", true),
      serviceIds: ["later-service"],
      serving: [{ ...assignment("nearer-accepted", "2027-01-05T14:00:00.000Z", true).serving[0], response: "accepted" as const }],
    };
    const laterPending = {
      ...assignment("later-pending", "2027-03-15T14:00:00.000Z", true),
      serviceIds: ["other-service"],
      serving: [{ ...assignment("later-pending", "2027-03-15T14:00:00.000Z", true).serving[0], scheduleId: "schedule-pending", columnKey: "keys-later", response: "pending" as const }],
    };
    const serviceAssignments = getHomeServiceAssignments(service, [combined, duplicate]);
    const represented = new Set(serviceAssignments.flatMap((row) =>
      row.slots.map((slot) => getMyAssignmentIdentityKey(row.occurrence.occurrenceId, slot)),
    ));
    const additional = getAdditionalHomeAssignments([nearerAccepted, laterPending, combined, duplicate], represented, now);

    expect(serviceAssignments).toHaveLength(1);
    expect(serviceAssignments[0]?.slots.map((slot) => slot.positionName)).toEqual(["Keys", "Vocals"]);
    expect(additional.map((row) => row.occurrence.occurrenceId)).toEqual(["later-pending", "nearer-accepted"]);
    expect(additional[0]?.occurrence.startsAt).toBe("2027-03-15T14:00:00.000Z");
  });

  it("keeps a just-answered assignment visible until the next authoritative summary refresh", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const pending = {
      ...assignment("recently-answered", "2027-01-05T14:00:00.000Z", true),
      serving: [{ ...assignment("recently-answered", "2027-01-05T14:00:00.000Z", true).serving[0], response: "pending" as const }],
    };
    const laterPending = {
      ...assignment("later-pending", "2027-03-15T14:00:00.000Z", true),
      serving: [{ ...assignment("later-pending", "2027-03-15T14:00:00.000Z", true).serving[0], response: "pending" as const }],
    };
    const pendingPriority = getHomePendingAssignmentKeys([pending, laterPending]);
    const accepted = {
      ...pending,
      serving: pending.serving.map((slot) => ({ ...slot, response: "accepted" as const })),
    };

    const rows = getAdditionalHomeAssignments([accepted, laterPending], new Set(), now, pendingPriority);

    expect(rows.map((row) => row.occurrence.occurrenceId)).toEqual(["recently-answered", "later-pending"]);
    expect(rows[0]?.slots[0]?.response).toBe("accepted");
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
