import { act, renderHook } from "@testing-library/react";
import useScheduleAssignmentFilter from "./useScheduleAssignmentFilter";

describe("useScheduleAssignmentFilter", () => {
  it("keeps the selected filter in one context and resets it when schedule or period scope changes", () => {
    const { result, rerender } = renderHook(
      ({ scope }: { scope: string }) => useScheduleAssignmentFilter(scope),
      { initialProps: { scope: "church:team:month:virtual" } },
    );

    act(() => result.current[1]("open"));
    expect(result.current[0]).toBe("open");

    rerender({ scope: "church:team:next-month:virtual" });
    expect(result.current[0]).toBe("all");
    act(() => result.current[1]("declined"));
    expect(result.current[0]).toBe("declined");

    rerender({ scope: "church:team:next-month:saved-schedule" });
    expect(result.current[0]).toBe("all");
    act(() => result.current[1]("accepted"));
    rerender({ scope: "church:team:next-month:saved-schedule" });
    expect(result.current[0]).toBe("accepted");
  });

  it("keeps the current filter when only the grid layout changes", () => {
    const { result, rerender } = renderHook(
      ({ layout }: { layout: string }) => {
        const [filter, setFilter] = useScheduleAssignmentFilter("church:team:month:saved");
        return { layout, filter, setFilter };
      },
      { initialProps: { layout: "grid" } },
    );

    act(() => result.current.setFilter("awaiting-response"));
    rerender({ layout: "transpose" });
    expect(result.current.filter).toBe("awaiting-response");
  });
});
