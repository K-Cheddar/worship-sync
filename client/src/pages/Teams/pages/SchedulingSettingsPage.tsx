import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Select from "../../../components/Select/Select";
import SchedulingAutomationPanel from "../components/SchedulingAutomationPanel";
import { useTeamsNavigationGuard } from "../TeamsNavigationGuardContext";
import { useTeamsPage } from "../TeamsPageContext";

const getCurrentPeriod = (timeZone: string) => {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(new Date());
  } catch {
    parts = new Intl.DateTimeFormat("en", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(new Date());
  }
  const year = parts.find((part) => part.type === "year")?.value || "2026";
  const month = parts.find((part) => part.type === "month")?.value || "01";
  return `${year}-${month}`;
};

const SchedulingSettingsPage = () => {
  const {
    churchId,
    pageData,
    canEditTeams,
    canEditTeam,
    serviceTimeZone,
  } = useTeamsPage();
  const { setDirtySource, setSavingSource, requestDiscardAction } = useTeamsNavigationGuard();
  const [searchParams, setSearchParams] = useSearchParams();
  const editableTeams = useMemo(
    () => pageData.teams
      .filter((team) => canEditTeams || canEditTeam(team.teamId))
      .sort((left, right) => left.name.localeCompare(right.name)),
    [canEditTeam, canEditTeams, pageData.teams],
  );
  const requestedTeamId = searchParams.get("teamId") || "";
  const [saving, setSavingState] = useState(false);
  const selectedTeam = requestedTeamId
    ? editableTeams.find((team) => team.teamId === requestedTeamId)
    : editableTeams[0];
  const invalidRequestedTeam = Boolean(requestedTeamId && !selectedTeam);
  const churchDefaultsWithoutTeams = canEditTeams && editableTeams.length === 0 && !requestedTeamId;
  const teamId = selectedTeam?.teamId || "";
  const periodId = /^\d{4}-(0[1-9]|1[0-2])$/.test(searchParams.get("period") || "")
    ? searchParams.get("period") as string
    : getCurrentPeriod(serviceTimeZone);

  const updateQuery = useCallback((nextTeamId: string, nextPeriodId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("teamId", nextTeamId);
    next.set("period", nextPeriodId);
    setSearchParams(next);
  }, [searchParams, setSearchParams]);
  const handleTeamChange = (nextTeamId: string) => {
    if (!editableTeams.some((team) => team.teamId === nextTeamId)) return;
    requestDiscardAction(() => updateQuery(nextTeamId, periodId));
  };
  const handlePeriodChange = (nextPeriodId: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(nextPeriodId)) return;
    requestDiscardAction(() => updateQuery(teamId, nextPeriodId));
  };

  const setDirty = useCallback((isDirty: boolean) => setDirtySource("scheduling-settings", isDirty), [setDirtySource]);
  const setSaving = useCallback((isSaving: boolean) => {
    setSavingState(isSaving);
    setSavingSource("scheduling-settings", isSaving);
  }, [setSavingSource]);
  useEffect(() => () => {
    setDirtySource("scheduling-settings", false);
    setSavingSource("scheduling-settings", false);
  }, [setDirtySource, setSavingSource]);

  if (invalidRequestedTeam) {
    return (
      <main className="mx-auto w-full max-w-6xl px-3 py-4 sm:px-6 sm:py-6" role="alert">
        The requested team is unavailable or you don’t have edit access. Choose a team you can manage from Teams and Services.
      </main>
    );
  }

  if (!selectedTeam && !churchDefaultsWithoutTeams) {
    return (
      <main className="p-4" role="alert">
        {requestedTeamId && !canEditTeams
          ? "You don’t have edit access to the requested team’s scheduling settings."
          : "Scheduling automation settings are available to church administrators and authorized team leaders."}
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-3 py-4 sm:px-6 sm:py-6">
      <div className="mb-4 grid grid-cols-1 gap-3 border-b border-gray-700 pb-4 sm:grid-cols-[minmax(12rem,1fr)_minmax(10rem,0.65fr)]">
        {editableTeams.length > 1 ? (
          <Select
            label="Team"
            value={teamId}
            onChange={handleTeamChange}
            disabled={saving}
            options={editableTeams.map((team) => ({ label: team.name, value: team.teamId }))}
          />
        ) : selectedTeam ? (
          <div className="self-end pb-2 text-sm text-gray-200">
            Team settings <span className="font-semibold">{selectedTeam.name}</span>
          </div>
        ) : (
          <p className="self-end pb-2 text-sm text-gray-300">Church defaults · no teams have been created yet</p>
        )}
        <label className="flex flex-col gap-1 text-sm text-gray-200">
          <span>Schedule period</span>
          <input
            type="month"
            aria-label="Schedule period"
            value={periodId}
            disabled={saving}
            onChange={(event) => handlePeriodChange(event.target.value)}
            className="h-10 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
          />
        </label>
      </div>
      <SchedulingAutomationPanel
        churchId={churchId}
        teamId={teamId}
        teamName={selectedTeam?.name || ""}
        periodId={periodId}
        existingScheduleStatus="Open the schedules workspace to review saved assignments for this period."
        serviceTimeZone={serviceTimeZone}
        canManageTeam={selectedTeam ? canEditTeam(teamId) : false}
        canManageDefaults={canEditTeams}
        onUnsavedChangesChange={setDirty}
        onSavingChange={setSaving}
      />
    </main>
  );
};

export default SchedulingSettingsPage;
