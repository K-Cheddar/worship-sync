import { useCallback, useEffect, useState } from "react";
import type { ScheduleAssignmentFilter } from "./scheduleRequirements";

type ScopedFilterState = {
  scope: string;
  filter: ScheduleAssignmentFilter;
};

/** Render-only schedule filter that clears when team, period, or saved-schedule context changes. */
const useScheduleAssignmentFilter = (scope: string) => {
  const [state, setState] = useState<ScopedFilterState>({ scope: "", filter: "all" });
  const filter = state.scope === scope ? state.filter : "all";

  const setFilter = useCallback((nextFilter: ScheduleAssignmentFilter) => {
    setState({ scope, filter: nextFilter });
  }, [scope]);

  useEffect(() => {
    setState((current) => current.scope === scope
      ? current
      : { scope, filter: "all" });
  }, [scope]);

  return [filter, setFilter] as const;
};

export default useScheduleAssignmentFilter;
