import { act, renderHook } from "@testing-library/react";
import type { MyScheduleServing } from "../api/auth";
import { useMyAssignmentResponses } from "./useMyAssignmentResponses";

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
});
