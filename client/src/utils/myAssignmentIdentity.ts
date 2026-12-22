import type { MyScheduleServing } from "../api/auth";

/** Stable identity for one of the current user's assignment cells. */
export const getMyAssignmentIdentityKey = (
  occurrenceId: string,
  slot: Pick<MyScheduleServing, "scheduleId" | "columnKey">,
) => `${slot.scheduleId}\u0000${occurrenceId}\u0000${slot.columnKey}`;
