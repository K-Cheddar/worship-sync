import Checkbox from "../../../components/Checkbox/Checkbox";
import { useMemo } from "react";
import { Save } from "lucide-react";
import Button from "../../../components/Button/Button";
import Drawer from "../../../components/Drawer";
import Select from "../../../components/Select/Select";
import {
  AuthApiError,
  updateChurchInviteAccess,
  updateChurchMemberAccess,
} from "../../../api/auth";
import type { ServicesPermission, TeamsPermission } from "../../../api/authTypes";
import { ACCOUNT_CONTROL_SELECT_CLASSNAME } from "../../Controller/AccountFormSections";
import { useAccountPage } from "../AccountPageContext";
import {
  inviteAccessDraftFromInvite,
  inviteAccessSelectOptions,
  resolveInviteAccessPayload,
  scopedTeamsHelperText,
} from "../accountInviteAccess";
import { memberAccessOptions, toMemberAccessOption } from "../accountUtils";
import { teamsPageAccessOptions } from "../accountTeamsAccess";
import {
  serviceEditingAccessOptions,
  toServicesAccessOption,
} from "../accountServicesAccess";
import type {
  AccessSheetTarget,
  InviteAccessDraft,
  InviteAccessOption,
  MemberAccessOption,
} from "../accountTypes";
import { cn } from "@/utils/cnHelper";

const MemberAccessSheet = () => {
  const {
    context,
    churchId,
    teams,
    memberActionLoading,
    accessSheetTarget,
    inviteAccessDraft,
    setMemberAccessDrafts,
    setMemberTeamsAccessDrafts,
    setMemberServicesAccessDrafts,
    setMemberTeamScopeDrafts,
    setMemberBoardModerationDrafts,
    setInviteAccessDraft,
    setInvitePendingAccessDrafts,
    runMemberAction,
    showStatus,
    refresh,
    closeAccessSheet,
    getMemberAccessValue,
    getMemberTeamsAccessValue,
    getMemberServicesAccessValue,
    getMemberTeamScopeValue,
    getMemberBoardModerationValue,
    getInvitePendingAccessValue,
    toTeamsAccessOption,
    buildTeamScopesPermissions,
    getEditableTeamScopeIds,
  } = useAccountPage();

  const target = accessSheetTarget;
  const isOpen = target !== null;

  const isMemberTarget = target?.kind === "member";
  const isInviteTarget = target?.kind === "invite";
  const member = isMemberTarget && target ? target.member : null;
  const invite = isInviteTarget && target ? target.invite : null;
  const isExistingAdmin = isMemberTarget && member?.role === "admin";
  const inviteDraft = invite ? getInvitePendingAccessValue(invite) : inviteAccessDraft;
  const draftTeamScopeIds = member
    ? getMemberTeamScopeValue(member)
    : inviteDraft.teamScopeIds;
  const selectedTeamScopeIds = draftTeamScopeIds;
  const selectedBoardModeration = member
    ? getMemberBoardModerationValue(member)
    : inviteDraft.boardModeration;
  const currentTeamScopeIds = member
    ? getEditableTeamScopeIds(member.permissions)
    : inviteDraft.teamScopeIds;
  const inviteBaseline = invite ? inviteAccessDraftFromInvite(invite) : null;

  const memberTeamScopesChanged =
    isMemberTarget &&
    [...selectedTeamScopeIds].sort().join("|") !==
      [...currentTeamScopeIds].sort().join("|");
  const inviteAccessChanged = useMemo(
    () =>
      isInviteTarget &&
      inviteBaseline !== null &&
      JSON.stringify(inviteDraft) !== JSON.stringify(inviteBaseline),
    [isInviteTarget, inviteDraft, inviteBaseline],
  );

  if (!target) {
    return (
      <Drawer
        isOpen={false}
        onClose={closeAccessSheet}
        title="Edit access"
        position="right"
        size="lg"
        showBackdrop
        contentPadding="p-0"
        contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {null}
      </Drawer>
    );
  }

  const isInviteDraftTarget = target.kind === "invite-draft";

  const memberUser = member?.user;
  const memberEmail = memberUser?.primaryEmail || memberUser?.email || "";
  const memberLabel = memberUser?.displayName || memberEmail || "Unknown user";
  const targetUserId = memberUser?.uid || member?.userId || "";

  const selectedMemberAccess =
    member && !isExistingAdmin ? getMemberAccessValue(member) : "full";
  const selectedInviteAccess = inviteDraft.controllerAccess;
  const selectedAccess = isMemberTarget ? selectedMemberAccess : selectedInviteAccess;
  const isAdminInviteAccess = !isMemberTarget && inviteDraft.role === "admin";
  const isAdminAccess = isExistingAdmin || isAdminInviteAccess;
  const currentMemberAccess =
    member && !isExistingAdmin
      ? toMemberAccessOption(member.controllerAccess ?? member.appAccess)
      : "full";
  const currentTeamsAccess = member
    ? toTeamsAccessOption(member.permissions, member.role)
    : inviteDraft.teamsAccess;
  const draftTeamsAccess = member
    ? getMemberTeamsAccessValue(member)
    : inviteDraft.teamsAccess;
  const draftServicesAccess = member
    ? getMemberServicesAccessValue(member)
    : inviteDraft.servicesAccess;
  const selectedTeamsAccess = isAdminAccess ? "edit" : draftTeamsAccess;
  const selectedServicesAccess = isAdminAccess ? "edit" : draftServicesAccess;
  const currentServicesAccess = member
    ? toServicesAccessOption(member.permissions, member.role)
    : inviteDraft.servicesAccess;

  const memberAccessChanged =
    isMemberTarget && selectedMemberAccess !== currentMemberAccess;
  const memberTeamsAccessChanged =
    isMemberTarget && selectedTeamsAccess !== currentTeamsAccess;
  const memberServicesAccessChanged =
    isMemberTarget && selectedServicesAccess !== currentServicesAccess;
  const memberBoardModerationChanged =
    isMemberTarget &&
    selectedBoardModeration !== (member?.permissions?.boards?.moderate === true);

  const hasChanges = isInviteDraftTarget
    ? true
    : isMemberTarget
      ? memberAccessChanged ||
      memberTeamsAccessChanged ||
      memberServicesAccessChanged ||
      memberBoardModerationChanged ||
      memberTeamScopesChanged
      : inviteAccessChanged;

  const saveAccessKey = member
    ? `save-access:${member.membershipId}`
    : invite
      ? `save-invite-access:${invite.inviteId}`
      : "save-invite-draft";
  const isSaving = Boolean(memberActionLoading[saveAccessKey]);
  const showPerTeamSection = teams.length > 0;
  const servicesEditingIncluded = isAdminAccess || selectedTeamsAccess === "edit";
  const hasInheritedBoardModeration = isAdminAccess || selectedAccess === "full";

  const headerTitle = isMemberTarget
    ? memberLabel
    : isInviteTarget
      ? invite?.email || "Pending invite"
      : "New invite";
  const headerEmail = isMemberTarget ? memberEmail : "";
  const headerDescription = isMemberTarget
    ? "Set Controller, Teams, Services, and Board Moderation access for this member."
    : isInviteTarget
      ? "Update access before this invite is accepted."
      : "Choose Controller, Teams, Services, and Board Moderation access for the new invite.";

  const clearMemberDrafts = (membershipId: string) => {
    setMemberAccessDrafts((prev) => {
      const next = { ...prev };
      delete next[membershipId];
      return next;
    });
    setMemberTeamsAccessDrafts((prev) => {
      const next = { ...prev };
      delete next[membershipId];
      return next;
    });
    setMemberServicesAccessDrafts((prev) => {
      const next = { ...prev };
      delete next[membershipId];
      return next;
    });
    setMemberTeamScopeDrafts((prev) => {
      const next = { ...prev };
      delete next[membershipId];
      return next;
    });
    setMemberBoardModerationDrafts((prev) => {
      const next = { ...prev };
      delete next[membershipId];
      return next;
    });
  };

  const handleClose = () => {
    if (isSaving) return;
    if (member) {
      clearMemberDrafts(member.membershipId);
    }
    if (invite) {
      setInvitePendingAccessDrafts((prev) => {
        const next = { ...prev };
        delete next[invite.inviteId];
        return next;
      });
    }
    closeAccessSheet();
  };

  const updateInviteDraft = (patch: Partial<InviteAccessDraft>) => {
    if (isInviteDraftTarget) {
      setInviteAccessDraft((prev) => ({ ...prev, ...patch }));
      return;
    }
    if (invite) {
      setInvitePendingAccessDrafts((prev) => ({
        ...prev,
        [invite.inviteId]: {
          ...(prev[invite.inviteId] || getInvitePendingAccessValue(invite)),
          ...patch,
        },
      }));
    }
  };

  const handleSave = () => {
    if (isInviteDraftTarget) {
      closeAccessSheet();
      return;
    }

    if (isMemberTarget) {
      if (!targetUserId) {
        return;
      }
      void runMemberAction(saveAccessKey, async () => {
        try {
          await updateChurchMemberAccess(churchId, targetUserId, selectedMemberAccess, {
            ...member?.permissions,
            teams: selectedTeamsAccess,
            services: selectedServicesAccess,
            teamScopes: buildTeamScopesPermissions(selectedTeamScopeIds, member?.permissions),
            boards: {
              ...member?.permissions?.boards,
              moderate: selectedBoardModeration,
            },
          }, member?.accessRevision);
        } catch (error) {
          if (error instanceof AuthApiError && error.code === "MEMBER_ACCESS_CONFLICT") await refresh();
          throw error;
        }
        let authRefreshFailed = false;
        try {
          if (context?.userId === targetUserId) {
            authRefreshFailed = !await context.refreshAuthBootstrap({ requireFresh: true });
          }
        } catch {
          authRefreshFailed = true;
        }
        await refresh();
        closeAccessSheet();
        clearMemberDrafts(member!.membershipId);
        if (authRefreshFailed) throw new Error("Access was saved. Reload the app to refresh your notification settings.");
        showStatus(`Updated access for ${memberLabel}.`);
      });
      return;
    }

    if (invite) {
      void runMemberAction(saveAccessKey, async () => {
        await updateChurchInviteAccess(
          churchId,
          invite.inviteId,
          resolveInviteAccessPayload(inviteDraft),
        );
        showStatus(`Updated access for ${invite.email}.`);
        await refresh();
        closeAccessSheet();
        setInvitePendingAccessDrafts((prev) => {
          const next = { ...prev };
          delete next[invite.inviteId];
          return next;
        });
      });
    }
  };

  const handleControllerAccessChange = (value: string) => {
    if (isExistingAdmin) {
      return;
    }

    if (isMemberTarget && member) {
      setMemberAccessDrafts((prev) => ({
        ...prev,
        [member.membershipId]: value as MemberAccessOption,
      }));
      return;
    }

    updateInviteDraft({ controllerAccess: value as InviteAccessOption });
  };

  const handleRoleChange = (value: "admin" | "member") => {
    updateInviteDraft(value === "admin"
      ? {
          role: "admin",
          controllerAccess: "full",
          teamsAccess: "edit",
          servicesAccess: "edit",
        }
      : {
          role: "member",
          controllerAccess: "full",
          teamsAccess: "none",
          servicesAccess: "view",
        });
  };

  const handleTeamsAccessChange = (value: TeamsPermission) => {
    if (isMemberTarget && member) {
      setMemberTeamsAccessDrafts((prev) => ({
        ...prev,
        [member.membershipId]: value,
      }));
      return;
    }

    updateInviteDraft({
      teamsAccess: value,
    });
  };

  const handleServicesAccessChange = (value: ServicesPermission) => {
    if (isMemberTarget && member) {
      setMemberServicesAccessDrafts((prev) => ({
        ...prev,
        [member.membershipId]: value,
      }));
      return;
    }
    updateInviteDraft({ servicesAccess: value });
  };

  const handleTeamScopeToggle = (
    teamId: string,
    checked: boolean,
    baselineTeamScopeIds: string[],
  ) => {
    if (isMemberTarget && member) {
      setMemberTeamScopeDrafts((prev) => {
        const current = prev[member.membershipId] || baselineTeamScopeIds;
        const next = checked
          ? Array.from(new Set([...current, teamId]))
          : current.filter((id) => id !== teamId);
        return {
          ...prev,
          [member.membershipId]: next,
        };
      });
      return;
    }

    updateInviteDraft({
      teamScopeIds: checked
        ? Array.from(new Set([...selectedTeamScopeIds, teamId]))
        : selectedTeamScopeIds.filter((id) => id !== teamId),
    });
  };

  const handleBoardModerationChange = (checked: boolean) => {
    if (isMemberTarget && member) {
      setMemberBoardModerationDrafts((prev) => ({
        ...prev,
        [member.membershipId]: checked,
      }));
      return;
    }
    updateInviteDraft({ boardModeration: checked });
  };

  const controllerAccessFieldId = getAppAccessFieldId(target);
  const teamsAccessFieldId = getTeamsAccessFieldId(target);

  return (
    <Drawer
      isOpen={isOpen}
      onClose={handleClose}
      title="Edit access"
      position="right"
      size="lg"
      showBackdrop
      contentPadding="p-0"
      contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="space-y-1 border-b border-gray-700 px-5 py-4">
          <p className="text-base font-semibold text-white">{headerTitle}</p>
          {headerEmail ? (
            <p className="text-sm text-gray-400">{headerEmail}</p>
          ) : null}
          <p className="text-sm text-gray-300">{headerDescription}</p>
        </div>

        <div className="scrollbar-variable min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {!isMemberTarget ? (
            <section className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Role</h3>
                <p className="mt-1 text-xs text-gray-400">
                  Controls church administration privileges.
                </p>
              </div>
              <Select
                id={getRoleFieldId(target)}
                label="Role"
                value={inviteDraft.role}
                options={[{ value: "member", label: "Member" }, { value: "admin", label: "Admin" }]}
                selectClassName={ACCOUNT_CONTROL_SELECT_CLASSNAME}
                onChange={(value) => handleRoleChange(value as "admin" | "member")}
                disabled={isSaving}
              />
            </section>
          ) : null}

          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Controller &amp; presentation</h3>
              <p className="mt-1 text-xs text-gray-400">
                Controls presentation and operator surfaces.
              </p>
            </div>
            <Select
              id={controllerAccessFieldId}
              label="Controller access"
              value={selectedAccess}
              options={
                isMemberTarget ? memberAccessOptions : inviteAccessSelectOptions
              }
              selectClassName={ACCOUNT_CONTROL_SELECT_CLASSNAME}
              disabled={isAdminAccess || isSaving}
              onChange={handleControllerAccessChange}
            />
          </section>

          <section className="space-y-3 border-t border-gray-700/70 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Board access</h3>
              <p className="mt-1 text-xs text-gray-400">
                Allows access to discussion boards and moderation tools without requiring access to presentation controllers, teams or service planning.
              </p>
            </div>
            <Checkbox
              label="Board Moderation"
              checked={selectedBoardModeration}
              disabled={isSaving}
              onCheckedChange={handleBoardModerationChange}
              className="inline-flex items-center gap-2 rounded-md border border-gray-700 px-3 py-2 text-sm text-gray-200"
            />
            {hasInheritedBoardModeration ? (
              <p className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-3 py-2 text-xs text-cyan-100/90">
                Admin and Full Controller access already include board moderation. This setting records the independent grant and does not remove inherited access.
              </p>
            ) : null}
          </section>

          <section className="space-y-3 border-t border-gray-700/70 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Teams</h3>
              <p className="mt-1 text-xs text-gray-400">
                Global access applies to the whole Teams area. Per-team checkboxes
                can grant edit access to specific teams without opening all of Teams.
                Edit all teams also includes service plans and service settings.
              </p>
            </div>

            <Select
              id={teamsAccessFieldId}
              label="Global Teams access"
              value={
                isAdminAccess ? "edit" : selectedTeamsAccess
              }
              options={teamsPageAccessOptions}
              selectClassName={ACCOUNT_CONTROL_SELECT_CLASSNAME}
              disabled={isAdminAccess || isSaving}
              onChange={(value) =>
                handleTeamsAccessChange(value as TeamsPermission)
              }
            />
            {selectedTeamsAccess === "edit" || isAdminAccess ? (
              <p className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-3 py-2 text-xs text-cyan-100/90">
                {isAdminAccess
                  ? "Admins can already edit all teams. Team Lead selections determine which routine team updates they receive."
                  : "Edit all teams includes service plans and service settings. Team Lead selections determine which routine team updates this person receives."}
              </p>
            ) : null}

            {showPerTeamSection ? (
              <fieldset className="space-y-3 rounded-lg border border-gray-700 px-4 py-3">
                <legend className="px-1 text-sm font-medium text-gray-200">
                  Team leads
                </legend>
                <p className="text-xs text-gray-400">
                  {scopedTeamsHelperText(
                    selectedTeamsAccess,
                    selectedTeamScopeIds.length > 0,
                  )}
                </p>
                <div className="flex flex-wrap gap-3">
                  {teams.map((team) => {
                    const checked = selectedTeamScopeIds.includes(team.teamId);
                    return (
                      <Checkbox
                        key={team.teamId}
                        label={team.name}
                        checked={checked}
                        disabled={isSaving}
                        onCheckedChange={(next) => handleTeamScopeToggle(team.teamId, next, currentTeamScopeIds)}
                        className={cn(
                          "inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
                          checked
                            ? "border-cyan-500/40 bg-cyan-950/25 text-cyan-50"
                            : "border-gray-700 text-gray-200",
                        )}
                      />
                    );
                  })}
                </div>
              </fieldset>
            ) : null}
          </section>

          <section className="space-y-3 border-t border-gray-700/70 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Services</h3>
              <p className="mt-1 text-xs text-gray-400">
                Allows service settings, service plans, publishing, imports, and live plan controls. It does not allow team, people, or position management.
              </p>
            </div>
            <Select
              id={getServicesAccessFieldId(target)}
              label="Service access"
              value={servicesEditingIncluded ? "edit" : selectedServicesAccess}
              options={serviceEditingAccessOptions}
              selectClassName={ACCOUNT_CONTROL_SELECT_CLASSNAME}
              disabled={isAdminAccess || servicesEditingIncluded || isSaving}
              onChange={(value) =>
                handleServicesAccessChange(value as ServicesPermission)
              }
            />
            {servicesEditingIncluded ? (
              <p className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-3 py-2 text-xs text-cyan-100/90">
                {isAdminAccess
                  ? "Admin access includes service editing."
                  : "Edit all teams includes service editing."}
              </p>
            ) : null}
          </section>
        </div>

        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-gray-700 px-5 py-4">
          <Button type="button" variant="tertiary" onClick={handleClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="cta"
            svg={Save}
            iconSize="sm"
            isLoading={isSaving}
            disabled={isSaving || !hasChanges}
            onClick={handleSave}
          >
            {isInviteDraftTarget ? "Apply access" : "Save access"}
          </Button>
        </div>
      </div>
    </Drawer>
  );
};

const getAppAccessFieldId = (target: AccessSheetTarget) => {
  if (target.kind === "member") {
    return `member-access-sheet-${target.member.membershipId}`;
  }
  if (target.kind === "invite") {
    return `invite-access-sheet-${target.invite.inviteId}`;
  }
  return "invite-draft-access-sheet";
};

const getRoleFieldId = (target: AccessSheetTarget) => {
  if (target.kind === "invite") return `invite-role-access-sheet-${target.invite.inviteId}`;
  return "invite-draft-role-access-sheet";
};

const getTeamsAccessFieldId = (target: AccessSheetTarget) => {
  if (target.kind === "member") {
    return `member-teams-access-sheet-${target.member.membershipId}`;
  }
  if (target.kind === "invite") {
    return `invite-teams-access-sheet-${target.invite.inviteId}`;
  }
  return "invite-draft-teams-access-sheet";
};

const getServicesAccessFieldId = (target: AccessSheetTarget) => {
  if (target.kind === "member") {
    return `member-services-access-sheet-${target.member.membershipId}`;
  }
  if (target.kind === "invite") {
    return `invite-services-access-sheet-${target.invite.inviteId}`;
  }
  return "invite-draft-services-access-sheet";
};

export default MemberAccessSheet;
