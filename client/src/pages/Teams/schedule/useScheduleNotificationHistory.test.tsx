import { act, renderHook, waitFor } from "@testing-library/react";
import { getNotificationIntents } from "../../../api/auth";
import type { NotificationIntent, ScheduleCommunicationCoverage } from "../../../api/authTypes";
import { useScheduleNotificationHistory } from "./useScheduleNotificationHistory";
import { scheduleNotificationPollInterval } from "./scheduleNotificationHistory";

jest.mock("../../../api/auth", () => ({
  AuthApiError: class AuthApiError extends Error {},
  getNotificationIntents: jest.fn(),
}));

const mockGetNotificationIntents = jest.mocked(getNotificationIntents);
const showToast = jest.fn();
const notification = (intentId: string) => ({ intentId } as NotificationIntent);
const page = (intentIds: string[], nextCursor = "", scheduleCoverage?: ScheduleCommunicationCoverage) => ({
  success: true,
  intents: intentIds.map(notification),
  nextCursor,
  limit: 10,
  scheduleCoverage,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

describe("useScheduleNotificationHistory", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    showToast.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("loads a small first page, pages history without coverage, and requests coverage only on refresh", async () => {
    const coverage: ScheduleCommunicationCoverage = { complete: true, issuesComplete: true, rows: [] };
    mockGetNotificationIntents
      .mockResolvedValueOnce(page(["first"], "older-cursor"))
      .mockResolvedValueOnce(page(["older"]))
      .mockResolvedValueOnce(page(["refreshed"], "older-cursor", coverage));
    const { result, rerender } = renderHook(
      ({ scheduleId, communicationCenterOpen }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId, canEdit: true, showToast,
        communicationCenterOpen, assignmentSnapshotKey: "snapshot-a",
      }),
      { initialProps: { scheduleId: "virtual:team:period", communicationCenterOpen: false } },
    );

    expect(mockGetNotificationIntents).not.toHaveBeenCalled();
    rerender({ scheduleId: "saved-december", communicationCenterOpen: false });
    await waitFor(() => expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(["first"]));
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(1, "church-1", {
      scheduleId: "saved-december", limit: 10,
    });
    expect(result.current.scheduleCoverage).toBeNull();

    await act(async () => { await result.current.loadOlder(); });
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(2, "church-1", {
      scheduleId: "saved-december", cursor: "older-cursor", limit: 10, includeReplacementClaims: false,
    });
    expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(expect.arrayContaining(["older", "first"]));
    expect(result.current.scheduleCoverage).toBeNull();

    await act(async () => { await result.current.refresh("saved-december", { includeCoverage: true }); });
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(3, "church-1", {
      scheduleId: "saved-december", limit: 10, includeCoverage: true,
    });
    expect(result.current.scheduleCoverage).toBe(coverage);
    expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(expect.arrayContaining(["refreshed", "older", "first"]));
  });

  it("refreshes coverage when the center opens and when assignment identity changes while open", async () => {
    mockGetNotificationIntents
      .mockResolvedValueOnce(page(["first"], "older"))
      .mockResolvedValueOnce(page(["open"], "older", { complete: true, issuesComplete: true, rows: [] }))
      .mockResolvedValueOnce(page(["changed"], "older", { complete: false, issuesComplete: false, rows: [] }));
    const { result, rerender } = renderHook(
      ({ open, snapshot }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
        communicationCenterOpen: open, assignmentSnapshotKey: snapshot,
      }),
      { initialProps: { open: false, snapshot: "snapshot-a" } },
    );
    await waitFor(() => expect(result.current.intents).toHaveLength(1));
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(1);
    rerender({ open: true, snapshot: "snapshot-a" });
    await waitFor(() => expect(result.current.scheduleCoverage?.complete).toBe(true));
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(2, "church-1", {
      scheduleId: "saved-december", limit: 10, includeCoverage: true,
    });
    rerender({ open: true, snapshot: "snapshot-b" });
    await waitFor(() => expect(result.current.scheduleCoverage?.complete).toBe(false));
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(3);
    rerender({ open: false, snapshot: "snapshot-b" });
    expect(result.current.scheduleCoverage).toMatchObject({ complete: false });
  });

  it("uses lightweight status polling while the center is open instead of repeating full coverage aggregation", async () => {
    jest.useFakeTimers();
    const acceptedAt = new Date().toISOString();
    const activeSms = { intentId: "active-sms", channel: "sms", status: "sent", attemptStatus: "accepted",
      providerAcceptedAt: acceptedAt, updatedAt: acceptedAt } as NotificationIntent;
    const activePage = { ...page([]), intents: [activeSms] };
    mockGetNotificationIntents.mockResolvedValue(activePage);
    const { result, rerender, unmount } = renderHook(
      ({ open }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
        communicationCenterOpen: open, assignmentSnapshotKey: "snapshot",
      }),
      { initialProps: { open: false } },
    );

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.loading).toBe(false);
    await act(async () => { jest.advanceTimersByTime(30_000); await Promise.resolve(); await Promise.resolve(); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(2);
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(2, "church-1", {
      scheduleId: "saved-december", limit: 10, includeCoverage: false,
    });

    rerender({ open: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(3);
    await act(async () => { jest.advanceTimersByTime(30_000); await Promise.resolve(); await Promise.resolve(); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(4);
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(4, "church-1", {
      scheduleId: "saved-december", limit: 10, includeCoverage: false,
    });
    unmount();
    jest.useRealTimers();
  });

  it("does not poll unresolved manual-review or terminal failure states", () => {
    const now = Date.parse("2026-12-06T12:00:00.000Z");
    expect(scheduleNotificationPollInterval([
      { intentId: "review", status: "review_required" } as NotificationIntent,
      { intentId: "unknown", status: "unknown" } as NotificationIntent,
      { intentId: "failed", status: "failed" } as NotificationIntent,
    ], "review_required", now)).toBeNull();
    expect(scheduleNotificationPollInterval([
      { intentId: "review", status: "review_required" } as NotificationIntent,
    ], "completed", now)).toBeNull();
  });

  it("respects scheduled retry timing and bounds SMS callback polling with backoff", () => {
    const now = Date.parse("2026-12-06T12:00:00.000Z");
    expect(scheduleNotificationPollInterval([
      { intentId: "retry", status: "retryable_failure", nextAttemptAt: "2026-12-06T12:08:00.000Z" } as NotificationIntent,
    ], "", now)).toBe(8 * 60_000);
    expect(scheduleNotificationPollInterval([
      { intentId: "sms", channel: "sms", status: "sent", attemptStatus: "accepted",
        providerAcceptedAt: "2026-12-06T11:57:00.000Z" } as NotificationIntent,
    ], "", now)).toBe(2 * 60_000);
    expect(scheduleNotificationPollInterval([
      { intentId: "sms-old", channel: "sms", status: "sent", attemptStatus: "sent",
        providerAcceptedAt: "2026-12-06T11:49:00.000Z" } as NotificationIntent,
    ], "", now)).toBeNull();
  });

  it("ignores an older page after a refresh and ignores results from a prior schedule", async () => {
    const oldPage = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    mockGetNotificationIntents
      .mockResolvedValueOnce(page(["first"], "older-cursor"))
      .mockReturnValueOnce(oldPage.promise)
      .mockResolvedValueOnce(page(["fresh"], "fresh-cursor", { complete: true, rows: [] }))
      .mockResolvedValueOnce(page(["new-schedule"], "next"));
    const { result, rerender } = renderHook(
      ({ scheduleId }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId, canEdit: true, showToast, assignmentSnapshotKey: "snapshot",
      }),
      { initialProps: { scheduleId: "saved-december" } },
    );
    await waitFor(() => expect(result.current.nextCursor).toBe("older-cursor"));
    let older: Promise<void> = Promise.resolve();
    act(() => { older = result.current.loadOlder(); });
    await waitFor(() => expect(mockGetNotificationIntents).toHaveBeenCalledTimes(2));
    await act(async () => { await result.current.refresh("saved-december", { includeCoverage: true }); });
    await act(async () => { oldPage.resolve(page(["late-older"], "late-cursor")); await older; });
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("fresh");
    expect(result.current.intents.map(({ intentId }) => intentId)).not.toContain("late-older");
    expect(result.current.nextCursor).toBe("fresh-cursor");

    rerender({ scheduleId: "saved-january" });
    await waitFor(() => expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(["new-schedule"]));
    expect(result.current.scheduleCoverage).toBeNull();
  });

  it("preserves the last successful coverage when a later refresh fails", async () => {
    const coverage: ScheduleCommunicationCoverage = { complete: true, issuesComplete: true, rows: [] };
    mockGetNotificationIntents
      .mockResolvedValueOnce(page(["first"]))
      .mockResolvedValueOnce(page(["covered"], "", coverage))
      .mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useScheduleNotificationHistory({
      churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
      assignmentSnapshotKey: "snapshot",
    }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.refresh("saved-december", { includeCoverage: true }); });
    expect(result.current.scheduleCoverage).toBe(coverage);
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("covered");

    let failedRefresh: Promise<unknown> = Promise.resolve();
    act(() => { failedRefresh = result.current.refresh("saved-december", { includeCoverage: true }); });
    await act(async () => { await expect(failedRefresh).rejects.toThrow("offline"); });
    expect(result.current.scheduleCoverage).toBe(coverage);
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("covered");
    expect(result.current.coverageError).toBe(true);
    expect(result.current.coverageRefreshing).toBe(false);
  });

  it("does not start older-page pagination during refresh", async () => {
    const refreshResponse = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    mockGetNotificationIntents.mockResolvedValueOnce(page(["first"], "older-cursor"))
      .mockReturnValueOnce(refreshResponse.promise)
      .mockResolvedValueOnce(page(["older"]));
    const { result } = renderHook(() => useScheduleNotificationHistory({
      churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
      assignmentSnapshotKey: "snapshot",
    }));
    await waitFor(() => expect(result.current.nextCursor).toBe("older-cursor"));

    let refresh: Promise<unknown> = Promise.resolve();
    act(() => { refresh = result.current.refresh("saved-december"); });
    await waitFor(() => expect(result.current.refreshing).toBe(true));
    await act(async () => { await result.current.loadOlder(); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(2);

    await act(async () => {
      refreshResponse.resolve(page(["fresh"], "fresh-cursor"));
      await refresh;
    });
    await act(async () => { await result.current.loadOlder(); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(3);
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("older");
  });

  it("deduplicates equivalent refreshes and lets a coverage refresh supersede a history-only refresh", async () => {
    const historyResponse = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    const coverageResponse = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    mockGetNotificationIntents.mockResolvedValueOnce(page([]));
    const { result } = renderHook(() => useScheduleNotificationHistory({
      churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
      assignmentSnapshotKey: "snapshot",
    }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockGetNotificationIntents.mockReturnValueOnce(historyResponse.promise);
    let first: Promise<unknown> = Promise.resolve();
    let same: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.refresh("saved-december");
      same = result.current.refresh("saved-december");
    });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(2);
    expect(mockGetNotificationIntents).toHaveBeenNthCalledWith(2, "church-1", {
      scheduleId: "saved-december", limit: 10, includeCoverage: false,
    });
    mockGetNotificationIntents.mockReturnValueOnce(coverageResponse.promise);
    let coverageRefresh: Promise<unknown> = Promise.resolve();
    act(() => { coverageRefresh = result.current.refresh("saved-december", { includeCoverage: true }); });
    expect(mockGetNotificationIntents).toHaveBeenCalledTimes(3);
    await act(async () => {
      historyResponse.resolve(page(["stale-history"]));
      await first;
      coverageResponse.resolve(page(["current-history"], "", { complete: true, issuesComplete: true, rows: [] }));
      await Promise.all([same, coverageRefresh]);
    });
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("current-history");
    expect(result.current.intents.map(({ intentId }) => intentId)).not.toContain("stale-history");
    expect(result.current.scheduleCoverage?.complete).toBe(true);
  });

  it("retires schedule history when its permission scope changes", async () => {
    const prior = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    mockGetNotificationIntents.mockReturnValueOnce(prior.promise).mockResolvedValueOnce(page(["team-current"]));
    const { result, rerender } = renderHook(
      ({ permissionScope }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
        permissionScope,
      }),
      { initialProps: { permissionScope: "team:one:edit" } },
    );
    await waitFor(() => expect(mockGetNotificationIntents).toHaveBeenCalledTimes(1));
    rerender({ permissionScope: "team:two:edit" });
    await waitFor(() => expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(["team-current"]));
    await act(async () => { prior.resolve(page(["stale-team"])); });
    expect(result.current.intents.map(({ intentId }) => intentId)).toEqual(["team-current"]);
    expect(result.current.scheduleCoverage).toBeNull();
  });

  it("does not reuse coverage requested for an earlier assignment snapshot", async () => {
    const oldCoverage = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    const currentCoverage = deferred<Awaited<ReturnType<typeof getNotificationIntents>>>();
    mockGetNotificationIntents.mockResolvedValueOnce(page(["first"]))
      .mockReturnValueOnce(oldCoverage.promise)
      .mockReturnValueOnce(currentCoverage.promise);
    const { result, rerender } = renderHook(
      ({ snapshot }) => useScheduleNotificationHistory({
        churchId: "church-1", scheduleId: "saved-december", canEdit: true, showToast,
        communicationCenterOpen: true, assignmentSnapshotKey: snapshot,
      }),
      { initialProps: { snapshot: "generation-one" } },
    );
    await waitFor(() => expect(mockGetNotificationIntents).toHaveBeenCalledTimes(2));
    rerender({ snapshot: "generation-two" });
    await waitFor(() => expect(mockGetNotificationIntents).toHaveBeenCalledTimes(3));
    await act(async () => {
      currentCoverage.resolve(page(["current"], "", { complete: false, issuesComplete: false, rows: [] }));
    });
    expect(result.current.scheduleCoverage).toMatchObject({ complete: false });
    await act(async () => { oldCoverage.resolve(page(["old"], "", { complete: true, rows: [] })); });
    expect(result.current.scheduleCoverage).toMatchObject({ complete: false });
    expect(result.current.intents.map(({ intentId }) => intentId)).toContain("current");
    expect(result.current.intents.map(({ intentId }) => intentId)).not.toContain("old");
  });
});
