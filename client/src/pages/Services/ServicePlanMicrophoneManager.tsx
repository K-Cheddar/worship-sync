import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Eye, Mic2, Pencil, Save, Trash2, X } from "lucide-react";
import Button from "../../components/Button/Button";
import Checkbox from "../../components/Checkbox/Checkbox";
import ColorField from "../../components/ColorField/ColorField";
import Input from "../../components/Input/Input";
import Select from "../../components/Select/Select";
import {
  SERVICE_PLAN_MICROPHONE_CUSTOM_TYPE,
  ServicePlanMicrophoneIcon,
  isPresetServicePlanMicrophoneType,
  servicePlanMicrophoneTypeOptions,
} from "../../components/ServicePlanMicrophoneIcon";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import generateRandomId from "../../utils/generateRandomId";
import PositionIconBadge from "../../components/icons/PositionIconBadge";
import type { PositionIcon } from "../../components/icons/iconTypes";
import {
  teamsRowIconButtonClassName,
  teamsRowIconButtonPadding,
  microphoneCatalogGridClassName,
} from "../Teams/teamsStyles";
import {
  MAX_SERVICE_PLAN_MICROPHONES,
  type ServicePlanMicrophone,
  type ServicePlanMicrophoneAudience,
} from "../../types/servicePlan";
import { cn } from "@/utils/cnHelper";

export type MicrophonePositionOption = {
  positionId: string;
  roleName?: string;
  label: string;
  icon?: PositionIcon;
  teamId?: string;
  teamName?: string;
};

type PositionTeamGroup = {
  heading: string;
  positions: MicrophonePositionOption[];
};

type MicrophoneSaveTarget = "microphones" | "visibility";

export type MicrophoneEditorActions = {
  disabled: boolean;
  editing: boolean;
  saving: boolean;
  saved: boolean;
  hasPendingChanges: boolean;
  canAdd: boolean;
  canSave: boolean;
  hasIncompleteMicrophone: boolean;
  onStartEditing: () => void;
  onAdd: () => void;
  onCancel: () => void;
  onSave: () => void;
};

const MICROPHONE_NOTES_TEAM_FILTER_KEY = "worshipsyncMicrophoneNotesTeamFilter";

const positionOptionLabel = (position: MicrophonePositionOption) =>
  position.roleName?.trim() || position.label;

const collectPositionTeams = (options: MicrophonePositionOption[]) => {
  const byId = new Map<string, string>();
  options.forEach((position) => {
    if (position.teamId && position.teamName) byId.set(position.teamId, position.teamName);
  });
  return Array.from(byId, ([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name));
};

const groupPositionsByTeam = (
  options: MicrophonePositionOption[],
): PositionTeamGroup[] => {
  const groups = new Map<string, PositionTeamGroup>();
  options.forEach((position) => {
    const key = position.teamId || position.teamName || "other";
    const heading = position.teamName || "Other positions";
    const existing = groups.get(key) || { heading, positions: [] };
    existing.positions.push(position);
    groups.set(key, existing);
  });
  return Array.from(groups.values())
    .sort((left, right) => left.heading.localeCompare(right.heading))
    .map((group) => ({
      ...group,
      positions: [...group.positions].sort((left, right) =>
        positionOptionLabel(left).localeCompare(positionOptionLabel(right)),
      ),
    }));
};

const readStoredTeamFilter = () => {
  try {
    return window.localStorage.getItem(MICROPHONE_NOTES_TEAM_FILTER_KEY) || "";
  } catch {
    return "";
  }
};

const persistTeamFilter = (teamId: string) => {
  try {
    if (teamId) window.localStorage.setItem(MICROPHONE_NOTES_TEAM_FILTER_KEY, teamId);
    else window.localStorage.removeItem(MICROPHONE_NOTES_TEAM_FILTER_KEY);
  } catch {
    // Storage is optional; filtering still works for this session.
  }
};

const createMicrophone = (): ServicePlanMicrophone => ({
  id: generateRandomId(),
  name: "",
  type: "Handheld",
  color: "#f97316",
});

/**
 * Rebuild selections from the visible position ids without dropping a saved
 * audience that is temporarily unavailable (for example, an archived position).
 */
export const rebuildMicrophoneAudiences = (
  positionIds: string[],
  positionOptions: MicrophonePositionOption[],
  existingAudiences: ServicePlanMicrophoneAudience[],
): ServicePlanMicrophoneAudience[] => {
  const optionsByPositionId = new Map(
    positionOptions.map((position) => [position.positionId, position]),
  );
  const audiencesByPositionId = new Map(
    existingAudiences.map((audience) => [audience.positionId, audience]),
  );
  const seenPositionIds = new Set<string>();

  return positionIds.flatMap((positionId) => {
    if (seenPositionIds.has(positionId)) return [];
    seenPositionIds.add(positionId);

    const position = optionsByPositionId.get(positionId);
    if (!position) {
      const existingAudience = audiencesByPositionId.get(positionId);
      return existingAudience ? [existingAudience] : [];
    }

    return [{
      positionId: position.positionId,
      roleName: position.roleName?.trim() || position.label,
      ...(position.teamId ? { teamId: position.teamId } : {}),
      ...(position.teamName ? { teamName: position.teamName } : {}),
    }];
  });
};

type ServicePlanMicrophoneManagerProps = {
  microphones: ServicePlanMicrophone[];
  microphoneAudiences: ServicePlanMicrophoneAudience[];
  disabled?: boolean;
  isEditing?: boolean;
  saving?: boolean;
  onSave: (
    microphones: ServicePlanMicrophone[],
    microphoneAudiences: ServicePlanMicrophoneAudience[],
    saveTarget: MicrophoneSaveTarget,
  ) => Promise<boolean>;
  onDirtyChange?: (hasUnsavedChanges: boolean) => void;
  onStartEditing?: () => void;
  onCancelEditing?: () => void;
  positionNoteOptions?: MicrophonePositionOption[];
  renderHeader?: (actions: MicrophoneEditorActions) => ReactNode;
  equipmentPageLayout?: boolean;
};

const microphoneTitle = (microphone: ServicePlanMicrophone, index: number) =>
  microphone.name.trim() || `Microphone ${index + 1}`;

/** Church-wide mic catalog. Assignments stay on individual service-plan rows. */
const ServicePlanMicrophoneManager = ({
  microphones,
  microphoneAudiences,
  disabled = false,
  isEditing = false,
  saving = false,
  onSave,
  onDirtyChange,
  onStartEditing,
  onCancelEditing,
  positionNoteOptions = [],
  renderHeader,
  equipmentPageLayout = false,
}: ServicePlanMicrophoneManagerProps) => {
  const [draft, setDraft] = useState<ServicePlanMicrophone[]>(microphones);
  const [audienceDraft, setAudienceDraft] = useState<ServicePlanMicrophoneAudience[]>(
    microphoneAudiences,
  );
  const [visibilityOpen, setVisibilityOpen] = useState(false);
  const [isEditingVisibility, setIsEditingVisibility] = useState(false);
  const [pendingFocusMicrophoneId, setPendingFocusMicrophoneId] = useState<string | null>(null);
  const scrollFrameRef = useRef(0);
  const [visibilityTeamFilter, setVisibilityTeamFilter] = useState(readStoredTeamFilter);
  const normalizeByKey = <T,>(items: T[], getKey: (item: T) => string) =>
    [...items].sort((a, b) => getKey(a).localeCompare(getKey(b)));
  const hasUnsavedMicrophoneChanges =
    JSON.stringify(normalizeByKey(draft, (item) => item.id)) !==
    JSON.stringify(normalizeByKey(microphones, (item) => item.id));
  const hasUnsavedVisibilityChanges =
    JSON.stringify(normalizeByKey(audienceDraft, (item) => item.positionId)) !==
    JSON.stringify(normalizeByKey(microphoneAudiences, (item) => item.positionId));
  const hasUnsavedChanges =
    hasUnsavedMicrophoneChanges || hasUnsavedVisibilityChanges;

  const positionTeams = useMemo(
    () => collectPositionTeams(positionNoteOptions),
    [positionNoteOptions],
  );
  const filteredPositionOptions = useMemo(() => {
    if (!visibilityTeamFilter) return positionNoteOptions;
    return positionNoteOptions.filter((position) => position.teamId === visibilityTeamFilter);
  }, [positionNoteOptions, visibilityTeamFilter]);
  const positionGroups = useMemo(
    () => groupPositionsByTeam(filteredPositionOptions),
    [filteredPositionOptions],
  );
  const selectedPositionOptions = useMemo(
    () => positionNoteOptions.filter((option) =>
      audienceDraft.some((audience) => audience.positionId === option.positionId),
    ),
    [audienceDraft, positionNoteOptions],
  );
  const selectedPositionsByTeam = useMemo(() => {
    const visible = visibilityTeamFilter
      ? selectedPositionOptions.filter((position) => position.teamId === visibilityTeamFilter)
      : selectedPositionOptions;
    return groupPositionsByTeam(visible);
  }, [selectedPositionOptions, visibilityTeamFilter]);

  const toggleAudiencePosition = (positionId: string, checked: boolean) => {
    setAudienceDraft((current) => {
      const selectedIds = current.map((audience) => audience.positionId);
      let nextIds: string[];
      if (checked) {
        nextIds = selectedIds.includes(positionId)
          ? selectedIds
          : [...selectedIds, positionId];
      } else {
        nextIds = selectedIds.filter((id) => id !== positionId);
      }
      return rebuildMicrophoneAudiences(nextIds, positionNoteOptions, current);
    });
  };

  const chooseVisibilityTeam = (teamId: string) => {
    setVisibilityTeamFilter(teamId);
    persistTeamFilter(teamId);
  };

  useEffect(() => {
    if (
      visibilityTeamFilter
      && positionTeams.length > 0
      && !positionTeams.some((team) => team.id === visibilityTeamFilter)
    ) {
      setVisibilityTeamFilter("");
      persistTeamFilter("");
    }
  }, [positionTeams, visibilityTeamFilter]);

  useEffect(() => {
    setDraft(microphones);
  }, [microphones]);

  useEffect(() => {
    setAudienceDraft(microphoneAudiences);
  }, [microphoneAudiences]);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const updateMicrophone = (
    microphoneId: string,
    changes: Partial<ServicePlanMicrophone>,
  ) => {
    setDraft((current) => current.map((microphone) =>
      microphone.id === microphoneId ? { ...microphone, ...changes } : microphone,
    ));
  };

  const removeMicrophone = (microphoneId: string) => {
    setDraft((current) => current.filter((microphone) => microphone.id !== microphoneId));
  };

  const hasIncompleteMicrophone = draft.some((microphone) =>
    !microphone.name.trim() || !microphone.type.trim(),
  );
  const isLocked = disabled || saving || !isEditing;
  const isVisibilityLocked = disabled || saving || !isEditingVisibility;
  const showCompactList = !isEditing;

  const cancelEditing = () => {
    setDraft(microphones);
    onCancelEditing?.();
  };

  const cancelVisibilityEditing = () => {
    setAudienceDraft(microphoneAudiences);
    setIsEditingVisibility(false);
  };

  const saveVisibility = async () => {
    await onSave(microphones, audienceDraft, "visibility");
  };

  const saveMicrophones = async () => {
    await onSave(draft, microphoneAudiences, "microphones");
  };

  const addMicrophone = () => {
    const microphone = createMicrophone();
    setDraft((current) => [...current, microphone]);
    setPendingFocusMicrophoneId(microphone.id);
  };

  useLayoutEffect(() => {
    if (!pendingFocusMicrophoneId) return undefined;
    const input = document.getElementById(`microphone-name-${pendingFocusMicrophoneId}`);
    input?.focus({ preventScroll: true });
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      input?.closest<HTMLElement>("[data-equipment-editor-row]")?.scrollIntoView?.({ block: "nearest" });
      setPendingFocusMicrophoneId(null);
    });
    return () => {
      window.cancelAnimationFrame(scrollFrameRef.current);
    };
  }, [pendingFocusMicrophoneId]);

  const microphoneEditorActions: MicrophoneEditorActions = {
    disabled,
    editing: isEditing,
    saving,
    saved: !hasUnsavedMicrophoneChanges,
    hasPendingChanges: hasUnsavedMicrophoneChanges,
    canAdd: !isLocked && draft.length < MAX_SERVICE_PLAN_MICROPHONES,
    canSave: !isLocked && hasUnsavedMicrophoneChanges && !hasIncompleteMicrophone,
    hasIncompleteMicrophone,
    onStartEditing: () => onStartEditing?.(),
    onAdd: addMicrophone,
    onCancel: cancelEditing,
    onSave: () => void saveMicrophones(),
  };

  const teamFilterControls = positionTeams.length > 1 ? (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-gray-400">Filter by team</p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by team">
        <Button
          type="button"
          variant={!visibilityTeamFilter ? "cta" : "tertiary"}
          aria-pressed={!visibilityTeamFilter}
          className="max-md:min-h-0 rounded-full px-2 py-0.5 text-xs"
          onClick={() => chooseVisibilityTeam("")}
        >
          All teams
        </Button>
        {positionTeams.map((team) => {
          const selected = team.id === visibilityTeamFilter;
          return (
            <Button
              key={team.id}
              type="button"
              variant={selected ? "cta" : "tertiary"}
              aria-pressed={selected}
              className="max-md:min-h-0 rounded-full px-2 py-0.5 text-xs"
              onClick={() => chooseVisibilityTeam(team.id)}
            >
              {team.name}
            </Button>
          );
        })}
      </div>
    </div>
  ) : null;

  const emptyMicrophones = (
    <div className="rounded-lg border border-dashed border-gray-700 px-4 py-8 text-center">
      <Mic2 className="mx-auto size-6 text-gray-500" aria-hidden />
      <p className="mt-2 text-sm font-medium text-gray-200">No microphones yet</p>
      <p className="mt-1 text-xs text-gray-400">
        Add the microphones your teams use, then assign them to plan items.
      </p>
    </div>
  );

  const microphonesContent = showCompactList ? (
    draft.length === 0 ? (
      emptyMicrophones
    ) : (
      <div className={microphoneCatalogGridClassName}>
        {draft.map((microphone, index) => {
          const title = microphoneTitle(microphone, index);
          const typeLabel = microphone.type.trim();
          return (
            <div
              key={microphone.id}
              aria-label={title}
              className="flex items-center gap-2.5 rounded-md border border-gray-800 bg-gray-900/60 px-2.5 py-2"
            >
              <ServicePlanMicrophoneIcon
                microphone={microphone}
                color={microphone.color}
                className="size-7 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-gray-100">{title}</p>
                {typeLabel ? (
                  <p className="truncate text-xs text-gray-400">{typeLabel}</p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    )
  ) : (
    draft.length === 0 ? (
      emptyMicrophones
    ) : (
      <div className={cn(microphoneCatalogGridClassName, "lg:grid-cols-1")}>
        {draft.map((microphone, index) => {
          const title = microphoneTitle(microphone, index);
          const isCustomType = !isPresetServicePlanMicrophoneType(microphone.type);
          return (
            <section
              key={microphone.id}
              data-equipment-editor-row
              aria-label={title}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-gray-800 bg-gray-900/60 p-2 lg:grid-cols-[auto_minmax(12rem,1fr)_minmax(0,18rem)_auto]"
            >
              <div className="col-span-1 flex min-w-0 items-center gap-2 lg:order-1">
                <ServicePlanMicrophoneIcon
                  microphone={microphone}
                  color={microphone.color}
                  className="size-7 shrink-0"
                />
                {isLocked ? (
                  <div
                    className="size-7 shrink-0 rounded-md border-2 border-white/25"
                    style={{ backgroundColor: microphone.color }}
                    aria-label={`Color for ${title}: ${microphone.color}`}
                  />
                ) : (
                  <div className="w-fit shrink-0 [&_button]:w-auto [&_button]:min-w-0 [&_button]:px-2">
                    <ColorField
                      className="w-fit"
                      label={`Color for ${title}`}
                      hideLabel
                      value={microphone.color}
                      onChange={(color) => updateMicrophone(microphone.id, { color })}
                    />
                  </div>
                )}
              </div>
              <Button
                type="button"
                variant="tertiary"
                svg={Trash2}
                className={cn("justify-self-end lg:order-4", teamsRowIconButtonClassName)}
                padding={teamsRowIconButtonPadding}
                disabled={isLocked}
                aria-label={`Remove ${title}`}
                onClick={() => removeMicrophone(microphone.id)}
              />
              <Input
                id={`microphone-name-${microphone.id}`}
                label="Name"
                hideLabel
                placeholder="Name"
                className="col-span-2 min-w-0 w-full lg:order-2 lg:col-span-1"
                value={microphone.name}
                disabled={isLocked}
                onChange={(name) => updateMicrophone(microphone.id, { name: String(name) })}
              />
              <div className="col-span-2 flex min-w-0 gap-2 lg:order-3 lg:col-span-1">
                <Select
                  label="Type"
                  hideLabel
                  className="w-full min-w-0 flex-1"
                  selectClassName="h-10"
                  value={
                    isPresetServicePlanMicrophoneType(microphone.type)
                      ? microphone.type
                      : SERVICE_PLAN_MICROPHONE_CUSTOM_TYPE
                  }
                  options={servicePlanMicrophoneTypeOptions}
                  disabled={isLocked}
                  onChange={(type) => updateMicrophone(microphone.id, {
                    type: type === SERVICE_PLAN_MICROPHONE_CUSTOM_TYPE ? "" : type,
                  })}
                />
                {isCustomType ? (
                  <Input
                    label="Custom type"
                    hideLabel
                    placeholder="Custom type (e.g. Instrument mic)"
                    className="min-w-0 w-full flex-1"
                    value={microphone.type}
                    disabled={isLocked}
                    onChange={(type) => updateMicrophone(microphone.id, {
                      type: String(type),
                    })}
                  />
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
    )
  );

  const visibilityContent = (
    <div className="space-y-3">
      {positionNoteOptions.length ? teamFilterControls : null}
      {isVisibilityLocked ? (
        selectedPositionsByTeam.length ? (
          <div className="space-y-3">
            {selectedPositionsByTeam.map((group) => (
              <div key={group.heading} className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                  {group.heading}
                </p>
                <ul className={microphoneCatalogGridClassName}>
                  {group.positions.map((position) => {
                    return (
                      <li
                        key={position.positionId}
                        className="flex min-h-[32px] items-center gap-2 rounded-md border border-gray-800 bg-gray-900/60 px-2 py-1.5 text-sm text-gray-300"
                      >
                        {position.icon ? (
                          <PositionIconBadge
                            icon={position.icon}
                            className="size-6 rounded"
                            iconClassName="size-4"
                          />
                        ) : (
                          <span className="size-4 shrink-0" aria-hidden />
                        )}
                        <span className="truncate">{positionOptionLabel(position)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-300">
            {selectedPositionOptions.length && visibilityTeamFilter
              ? "No selected positions on this team."
              : "No positions selected"}
          </p>
        )
      ) : positionNoteOptions.length ? (
        positionGroups.length ? (
          <div className="space-y-3">
            {positionGroups.map((group) => (
              <div key={group.heading} className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                  {group.heading}
                </p>
                <div
                  className={cn(
                    microphoneCatalogGridClassName,
                    "rounded-md border border-gray-700 bg-gray-950/60 p-2",
                  )}
                >
                  {group.positions.map((position) => {
                    const checked = audienceDraft.some(
                      (audience) => audience.positionId === position.positionId,
                    );
                    return (
                      <Checkbox
                        key={position.positionId}
                        className="rounded px-2 py-1"
                        checked={checked}
                        onCheckedChange={(nextChecked) =>
                          toggleAudiencePosition(position.positionId, nextChecked)
                        }
                        label={
                          <>
                            {position.icon ? (
                              <PositionIconBadge
                                icon={position.icon}
                                className="size-6 rounded"
                                iconClassName="size-4"
                              />
                            ) : null}
                            <span className="truncate">
                              {positionOptionLabel(position)}
                            </span>
                          </>
                        }
                        labelClassName="gap-2 text-sm"
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-400">No positions on this team.</p>
        )
      ) : (
        <p className="text-sm text-gray-400">
          Add team positions before choosing who can see microphone notes.
        </p>
      )}
    </div>
  );

  return (
    <div className={equipmentPageLayout ? "flex min-h-0 flex-1 flex-col gap-0 lg:contents" : "space-y-3"}>
      {renderHeader ? renderHeader(microphoneEditorActions) : null}
      <div
        data-mobile-header-scroll-owner={equipmentPageLayout ? "page" : undefined}
        data-equipment-scrollport={equipmentPageLayout ? "microphones" : undefined}
        className={equipmentPageLayout ? "scrollbar-variable min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2 lg:overflow-visible" : undefined}
      >
        {isEditing && hasIncompleteMicrophone ? (
          <p className="mb-2 text-xs text-amber-200" role="status">
            Complete each microphone&apos;s name and type before saving.
          </p>
        ) : null}
        {microphonesContent}

        <Button
          type="button"
          variant="tertiary"
          svg={Eye}
          className="mt-3 min-h-[44px]"
          aria-label={
            hasUnsavedVisibilityChanges
              ? "Mic note visibility (unsaved changes)"
              : "Mic note visibility"
          }
          onClick={() => setVisibilityOpen(true)}
        >
          Mic note visibility
          {hasUnsavedVisibilityChanges ? (
            <span className="ml-1 size-1.5 rounded-full bg-amber-400" aria-hidden />
          ) : null}
        </Button>
      </div>

      <Sheet open={visibilityOpen} onOpenChange={setVisibilityOpen}>
        <SheetContent
          side="right"
          className="max-w-xl sm:max-w-2xl"
        >
          <SheetHeader>
            <SheetTitle>Mic note visibility</SheetTitle>
            <SheetDescription>
              Roles selected here can read microphone notes on service plans.
            </SheetDescription>
          </SheetHeader>
          <div className="scrollbar-variable min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {visibilityContent}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-gray-700 px-6 py-4">
            {!isEditingVisibility && !disabled ? (
              <Button
                type="button"
                svg={Pencil}
                className="ml-auto"
                onClick={() => setIsEditingVisibility(true)}
              >
                Edit visibility
              </Button>
            ) : null}
            {isEditingVisibility ? (
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="tertiary"
                  svg={X}
                  disabled={saving}
                  onClick={hasUnsavedVisibilityChanges ? cancelVisibilityEditing : () => setIsEditingVisibility(false)}
                >
                  {hasUnsavedVisibilityChanges ? "Cancel" : "Close"}
                </Button>
                <Button
                  type="button"
                  variant="cta"
                  svg={saving || !hasUnsavedVisibilityChanges ? undefined : Save}
                  aria-busy={saving || undefined}
                  disabled={isVisibilityLocked || !hasUnsavedVisibilityChanges}
                  onClick={() => void saveVisibility()}
                >
                  {saving && isEditingVisibility ? "Saving…" : !hasUnsavedVisibilityChanges ? <><Check aria-hidden="true" data-testid="service-plan-visibility-save-success-icon" className="size-4 shrink-0 text-emerald-300" />Saved</> : "Save visibility"}
                </Button>
              </div>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
};

export default ServicePlanMicrophoneManager;
