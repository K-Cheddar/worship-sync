import { act, renderHook } from "@testing-library/react";
import type { MyScheduleServing } from "../api/auth";
import { resetMyAssignmentResponseRegistryForTests, useMyAssignmentResponses } from "./useMyAssignmentResponses";

const assignment = {
  memberId: "member-1",
  name: "Volunteer",
  isMe: true,
  isPrimary: true,
  response: "pending",
  scheduleId: "schedule-1",
  teamId: "worship",
  teamName: "Worship",
  positionId: "keys",
  positionName: "Keys",
  columnKey: "keys-cell",
} as MyScheduleServing;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
};

const unavailableVerification = async () => ({ status: "unavailable" as const });

describe("useMyAssignmentResponses", () => {
  beforeEach(resetMyAssignmentResponseRegistryForTests);

  it("ignores a saved response that completes after the account and church owner change", async () => {
    const saved = deferred<{ success?: boolean; response?: "accepted" | "declined" }>();
    const respond = jest.fn(() => saved.promise);
    const onReadback = jest.fn();
    const { result, rerender } = renderHook(
      ({ ownerKey, churchId }) => useMyAssignmentResponses({
        ownerKey,
        churchId,
        respond,
        reconcile: unavailableVerification,
        onReadback,
      }),
      { initialProps: { ownerKey: "account-1", churchId: "church-1" } },
    );

    let responsePromise!: Promise<boolean>;
    act(() => {
      responsePromise = result.current.respondToAssignment("occurrence-1", assignment, "accepted");
    });
    rerender({ ownerKey: "account-2", churchId: "church-2" });
    await act(async () => {
      saved.resolve({ success: true, response: "accepted" });
      await responsePromise;
    });

    expect(respond).toHaveBeenCalledTimes(1);
    expect(onReadback).not.toHaveBeenCalled();
    expect(result.current.responseAttempts.size).toBe(0);
  });

  it("blocks a duplicate submission while the first response is pending", async () => {
    const saved = deferred<{ success?: boolean; response?: "accepted" | "declined" }>();
    const respond = jest.fn(() => saved.promise);
    const { result } = renderHook(() => useMyAssignmentResponses({
      ownerKey: "account-1",
      churchId: "church-1",
      respond,
      reconcile: unavailableVerification,
      onReadback: jest.fn(),
    }));

    let firstResponse!: Promise<boolean>;
    let duplicateResponse!: Promise<boolean>;
    act(() => {
      firstResponse = result.current.respondToAssignment("occurrence-1", assignment, "accepted");
      duplicateResponse = result.current.respondToAssignment("occurrence-1", assignment, "accepted");
    });
    await expect(duplicateResponse).resolves.toBe(false);
    expect(respond).toHaveBeenCalledTimes(1);

    await act(async () => {
      saved.resolve({ success: true, response: "accepted" });
      await expect(firstResponse).resolves.toBe(true);
    });
  });

  it("retains an unresolved response across an unmount and recovers it without replaying the write", async () => {
    const ownerKey = "response-recovery-owner";
    const respond = jest.fn().mockRejectedValue(new Error("The response may have been saved"));
    const reconcile = jest.fn()
      .mockResolvedValueOnce({ status: "unavailable" as const })
      .mockResolvedValueOnce({ status: "requested" as const, currentResponse: "declined" as const });
    const { result, unmount } = renderHook(() => useMyAssignmentResponses({
      ownerKey,
      churchId: "response-recovery-church",
      respond,
      reconcile,
      onReadback: jest.fn(),
    }));

    await act(async () => {
      await result.current.respondToAssignment("response-recovery-occurrence", assignment, "declined", {
        date: "2099-09-06",
        name: "Sunday Service",
      });
    });
    expect(result.current.responseAttempts.size).toBe(1);
    unmount();

    const view = renderHook(() => useMyAssignmentResponses({
      ownerKey,
      churchId: "response-recovery-church",
      respond,
      reconcile,
      onReadback: jest.fn(),
    }));
    expect(view.result.current.responseAttempts.size).toBe(1);
    expect([...view.result.current.responseAttempts.values()][0].assignment?.date).toBe("2099-09-06");

    await act(async () => {
      await view.result.current.retryResponseRefresh("response-recovery-occurrence", assignment);
    });
    expect(view.result.current.responseAttempts.size).toBe(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it("keeps recovery feedback when an authoritative readback differs from the rejected response", async () => {
    const respond = jest.fn().mockRejectedValue(new Error("The response may not have saved"));
    const reconcile = jest.fn().mockResolvedValue({
      status: "different" as const,
      currentResponse: "accepted" as const,
    });
    const onReadback = jest.fn();
    const { result } = renderHook(() => useMyAssignmentResponses({
      ownerKey: "different-response-owner",
      churchId: "different-response-church",
      respond,
      reconcile,
      onReadback,
    }));

    await act(async () => {
      await expect(result.current.respondToAssignment("different-response-occurrence", assignment, "declined"))
        .resolves.toBe(false);
    });
    expect(onReadback).toHaveBeenCalledWith("different-response-occurrence", assignment, "accepted", undefined);
    expect([...result.current.responseAttempts.values()]).toEqual([expect.objectContaining({
      response: "declined",
      status: "unverified",
      outcome: "different",
      currentResponse: "accepted",
    })]);

    await act(async () => {
      await expect(result.current.retryResponseRefresh("different-response-occurrence", assignment)).resolves.toBe(true);
    });
    expect(result.current.responseAttempts.size).toBe(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(2);
  });
});
