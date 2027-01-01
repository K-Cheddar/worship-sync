import type { NotificationIntent } from "../../../api/authTypes";
import {
  isPersistedScheduleId,
  mergeScheduleNotificationIntents,
  scheduleNotificationHistoryScope,
} from "./scheduleNotificationHistory";

describe("schedule notification history scope", () => {
  it("allows persisted schedules and excludes virtual schedules", () => {
    expect(isPersistedScheduleId("schedule-1")).toBe(true);
    expect(isPersistedScheduleId("virtual:team:2026-11-01:2026-11-30")).toBe(false);
    expect(isPersistedScheduleId("local-schedule-new")).toBe(false);
    expect(scheduleNotificationHistoryScope("church-1", "schedule-1", true)).toBe(
      JSON.stringify(["church-1", "schedule-1", "edit"]),
    );
    expect(scheduleNotificationHistoryScope("church-1", "virtual:team:period", true)).toBe("");
    expect(scheduleNotificationHistoryScope("church-1", "schedule-1", false)).toBe("");
  });
});

const intent = (intentId: string, status = "preview", overrides: Partial<NotificationIntent> = {}) => ({
  intentId,
  status,
  ...overrides,
} as NotificationIntent);

describe("mergeScheduleNotificationIntents", () => {
  it("refreshes matching rows without duplicating them or dropping older loaded pages", () => {
    const merged = mergeScheduleNotificationIntents(
      [
        intent("new", "preview", { createdAt: "2026-12-05T12:00:00.000Z", updatedAt: "2026-12-05T12:00:00.000Z" }),
        intent("old-page", "sent", { createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z" }),
      ],
      [
        intent("new", "sent", { createdAt: "2026-12-05T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" }),
        intent("latest", "ready", { createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" }),
      ],
    );

    expect(merged.map(({ intentId }) => intentId)).toEqual(["latest", "new", "old-page"]);
    expect(merged[1].status).toBe("sent");
  });

  it("keeps the newer callback state when an older page or out-of-order refresh arrives", () => {
    const current = [
      intent("callback", "sent", { attemptStatus: "delivered", updatedAt: "2026-12-06T12:02:00.000Z" }),
      intent("older-page", "sent", { createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z" }),
    ];

    const merged = mergeScheduleNotificationIntents(current, [
      intent("callback", "sent", { attemptStatus: "accepted", updatedAt: "2026-12-06T12:01:00.000Z" }),
      intent("oldest-page", "failed", { createdAt: "2026-11-30T12:00:00.000Z", updatedAt: "2026-11-30T12:00:00.000Z" }),
    ]);

    expect(merged).toHaveLength(3);
    expect(merged.filter(({ intentId }) => intentId === "callback")).toHaveLength(1);
    expect(merged.find(({ intentId }) => intentId === "callback")?.attemptStatus).toBe("delivered");
    expect(merged.map(({ intentId }) => intentId)).toEqual(["callback", "older-page", "oldest-page"]);
  });
});
