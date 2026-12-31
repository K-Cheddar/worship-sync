import { Plus, TriangleAlert, Trash2, UserPlus, UserRound, X } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import Button from "../../components/Button/Button";
import HistorySuggestField from "../../components/HistorySuggestField/HistorySuggestField";
import { ServicePlanMicrophoneChip } from "../../components/ServicePlanMicrophoneChip";
import { ServicePlanMicrophoneIcon } from "../../components/ServicePlanMicrophoneIcon";
import { ServiceEquipmentChip } from "../../components/ServiceEquipmentChip";
import { ServiceEquipmentIcon, getServiceEquipmentSubtypeLabel } from "../../components/ServiceEquipmentIcon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/Popover";
import { cn } from "@/utils/cnHelper";
import generateRandomId from "../../utils/generateRandomId";
import useDebouncedStringCommit from "../../hooks/useDebouncedStringCommit";
import { SERVICE_PLAN_INLINE_INPUT_CLASS } from "./ServicePlanElementRow";
import {
  isUnassignedServicePlanAssignee,
  type ServicePlanAssignee,
  type ServicePlanMicrophone,
  type ServiceEquipment,
} from "../../types/servicePlan";
import { hasServicePlanAssigneeEquipment } from "./servicePlanAssigneeUtils";
import { CurrentUserMemberIndicator } from "../Teams/components/CurrentUserMemberIndicator";

export const createServicePlanAssignee = (
  overrides: Partial<ServicePlanAssignee> = {},
): ServicePlanAssignee => ({ id: generateRandomId(), ...overrides });

/** Microphones already spoken for elsewhere on this item. */
const takenMicrophoneIds = (
  assignees: ServicePlanAssignee[],
  exceptAssigneeId?: string,
): Set<string> => {
  const taken = new Set<string>();
  for (const assignee of assignees) {
    if (assignee.id === exceptAssigneeId) continue;
    for (const microphoneId of assignee.microphoneIds || []) {
      taken.add(microphoneId);
    }
  }
  return taken;
};

/** Names already on other assignee rows — case-insensitive. */
const takenAssigneeNames = (
  assignees: ServicePlanAssignee[],
  exceptAssigneeId?: string,
): Set<string> => {
  const taken = new Set<string>();
  for (const assignee of assignees) {
    if (assignee.id === exceptAssigneeId) continue;
    const name = assignee.name?.trim().toLowerCase();
    if (name) taken.add(name);
  }
  return taken;
};

/**
 * Suggestion list for one assignee field: church history minus people already
 * named on this item (this row keeps its own value so renaming still works).
 */
export const filterAssigneeSuggestions = (
  historyValues: string[],
  assignees: ServicePlanAssignee[],
  exceptAssigneeId: string,
): string[] => {
  const taken = takenAssigneeNames(assignees, exceptAssigneeId);
  if (!taken.size) return historyValues;
  return historyValues.filter(
    (value) => !taken.has(value.trim().toLowerCase()),
  );
};

/**
 * Drops slots that carry neither a person nor a microphone, so removing the
 * last mic from the unassigned slot clears the empty row rather than leaving
 * it behind.
 */
const pruneEmptyAssignees = (
  assignees: ServicePlanAssignee[],
): ServicePlanAssignee[] =>
  assignees.filter(
    (assignee) =>
      assignee.name?.trim()
      || assignee.memberId
      || assignee.microphoneIds?.length
      || assignee.iemIds?.length,
  );

/**
 * Applies an in-place assignee edit. Empty rows are pruned only when
 * microphones change — clearing a name mid-keystroke must keep the row
 * mounted so the input stays focused.
 */
export const applyAssigneeChanges = (
  assignees: ServicePlanAssignee[],
  assigneeId: string,
  changes: Partial<ServicePlanAssignee>,
): ServicePlanAssignee[] => {
  const next = assignees.map((assignee) =>
    assignee.id === assigneeId ? { ...assignee, ...changes } : assignee,
  );
  if (!("microphoneIds" in changes) && !("iemIds" in changes)) return next;
  return pruneEmptyAssignees(next);
};

export const addServicePlanAssignee = (
  assignees: ServicePlanAssignee[],
  overrides: Partial<ServicePlanAssignee> = {},
): ServicePlanAssignee[] => [...assignees, createServicePlanAssignee(overrides)];

/**
 * A microphone slot still waiting for whoever will carry it — the shape a
 * template's microphone plan arrives in. An empty row the operator just added
 * is not one of these: it holds nothing, so it blocks nothing.
 */
export const hasUnclaimedMicrophoneSlot = (
  assignees: ServicePlanAssignee[],
): boolean =>
  assignees.some(
    (assignee) =>
      isUnassignedServicePlanAssignee(assignee)
      && (assignee.microphoneIds || []).length > 0,
  );

export const hasUnclaimedIemSlot = (
  assignees: ServicePlanAssignee[],
): boolean =>
  assignees.some(
    (assignee) =>
      isUnassignedServicePlanAssignee(assignee)
      && (assignee.iemIds || []).length > 0,
  );

/**
 * Removing a person hands their microphones back to the item rather than
 * deleting them: the mic is still in the service, it just has nobody on it
 * yet. Removing a slot that already has nobody does delete it — that is the
 * second press, and the only way to drop a microphone from the item wholesale.
 */
export const releaseServicePlanAssignee = (
  assignees: ServicePlanAssignee[],
  assigneeId: string,
): ServicePlanAssignee[] =>
  assignees.flatMap((assignee) => {
    if (assignee.id !== assigneeId) return [assignee];
    if (
      isUnassignedServicePlanAssignee(assignee)
      || (!(assignee.microphoneIds || []).length && !(assignee.iemIds || []).length)
    ) {
      return [];
    }
    return [{
      id: assignee.id,
      ...(assignee.microphoneIds?.length ? { microphoneIds: assignee.microphoneIds } : {}),
      ...(assignee.iemIds?.length ? { iemIds: assignee.iemIds } : {}),
    }];
  });

/**
 * Add a microphone to the item as a slot of its own, at the end of the order.
 *
 * A slot is one holder, so each microphone added from the item's "Add →
 * Microphone" menu needs its own — piling them into a single slot would hand
 * every one of them to whoever claims that slot. Microphones that genuinely
 * travel together (a choir's three) are grouped afterwards with the slot's own
 * "+ Mic" control.
 */
export const addMicrophoneSlot = (
  assignees: ServicePlanAssignee[],
  microphoneId: string,
): ServicePlanAssignee[] =>
  addServicePlanAssignee(assignees, { microphoneIds: [microphoneId] });

/** Add an IEM as an unclaimed equipment slot on the service-plan item. */
export const addIemSlot = (
  assignees: ServicePlanAssignee[],
  iemId: string,
): ServicePlanAssignee[] =>
  addServicePlanAssignee(assignees, { iemIds: [iemId] });

/** Promote a named person without moving unnamed microphone slots. */
export const promoteServicePlanAssignee = (
  assignees: ServicePlanAssignee[],
  assigneeId: string,
): ServicePlanAssignee[] => {
  const selected = assignees.find(
    (assignee) => assignee.id === assigneeId && !isUnassignedServicePlanAssignee(assignee),
  );
  if (!selected) return assignees;
  const named = assignees.filter((assignee) => !isUnassignedServicePlanAssignee(assignee));
  if (named[0]?.id === assigneeId) return assignees;
  const reorderedNamed = [selected, ...named.filter((assignee) => assignee.id !== assigneeId)];
  let namedIndex = 0;
  return assignees.map((assignee) =>
    isUnassignedServicePlanAssignee(assignee)
      ? assignee
      : reorderedNamed[namedIndex++],
  );
};

type ServicePlanAssigneeListProps = {
  assignees: ServicePlanAssignee[];
  /** True when the operator may edit (canEdit && isEditing on the row). */
  allowEdit: boolean;
  microphones: ServicePlanMicrophone[];
  iemEquipment?: ServiceEquipment[];
  assignedToHistoryValues: string[];
  onRemoveAssignedToHistoryValue?: (value: string) => void;
  isAssignedToHistoryValueRemovable?: (value: string) => boolean;
  itemLabel: string;
  /**
   * Templates carry a microphone plan but never a person, so the name field is
   * hidden there and each row reads as "this role carries this mic".
   */
  structureOnly?: boolean;
  /** Scheduled holders for the plan date, keyed by church microphone id. */
  scheduledEquipmentHolders?: ReadonlyMap<string, string[]>;
  scheduledEquipmentStatus?: "ready" | "loading" | "unavailable";
  onEdit?: () => void;
  onChange: (next: ServicePlanAssignee[], coalesceKey?: string) => void;
};

type DebouncedAssigneeNameFieldProps = {
  value: string;
  onCommit: (value: string) => void;
  historyValues: string[];
  onRemoveHistoryValue?: (value: string) => void;
  isHistoryValueRemovable?: (value: string) => boolean;
  label: string;
  placeholder: string;
  compact?: boolean;
};

/** Keeps assignee typing inside its chip until the plan-wide update settles. */
export const DebouncedAssigneeNameField = ({
  value,
  onCommit,
  historyValues,
  onRemoveHistoryValue,
  isHistoryValueRemovable,
  label,
  placeholder,
  compact = false,
}: DebouncedAssigneeNameFieldProps) => {
  const draft = useDebouncedStringCommit(value, onCommit);

  return (
    <HistorySuggestField
      label={label}
      hideLabel
      placeholder={placeholder}
      multiline={false}
      // Give names room to remain readable before microphone chips wrap.
      className={cn(
        compact
          ? "min-w-0 w-full flex-1"
          : "min-w-[16rem] flex-1 sm:w-48 sm:min-w-0 sm:flex-none",
      )}
      inputClassName={cn(
        SERVICE_PLAN_INLINE_INPUT_CLASS,
        compact && "h-full! max-h-full! min-h-0! rounded-none border-0 max-md:min-h-[2rem]!",
      )}
      value={draft.draftValue}
      onChange={draft.setDraftValue}
      onFieldBlur={draft.flush}
      onClear={draft.flush}
      historyValues={historyValues}
      onRemoveHistoryValue={onRemoveHistoryValue}
      isHistoryValueRemovable={isHistoryValueRemovable}
    />
  );
};

/**
 * Who is doing this item, and what each of them is holding.
 *
 * Microphones live on the person rather than on the item, so "who has the
 * orange handheld" is answerable by looking at one row. A row with no name is
 * the unassigned slot — a stand or spare mic that nobody has picked up yet.
 *
 * People pack left and wrap as compact chips under an "Assignees" label so the
 * group reads like Notes and three people do not burn three full-width rows.
 */
const ServicePlanAssigneeList = ({
  assignees,
  allowEdit,
  microphones,
  iemEquipment = [],
  assignedToHistoryValues,
  onRemoveAssignedToHistoryValue,
  isAssignedToHistoryValueRemovable,
  itemLabel,
  structureOnly = false,
  scheduledEquipmentHolders,
  scheduledEquipmentStatus,
  onEdit,
  onChange,
}: ServicePlanAssigneeListProps) => {
  const [openEquipmentMenu, setOpenEquipmentMenu] = useState<string | null>(null);
  // Adding a person is the most common edit on a row, so the affordance stays
  // in place rather than living only behind the Add menu. Nothing renders for
  // a viewer looking at an item nobody is assigned to.
  const canAddPerson = allowEdit && !structureOnly;

  const equipmentByAssignee = useMemo(() => {
    const microphonesById = new Map(
      microphones.map((microphone) => [microphone.id, microphone]),
    );
    const iems = iemEquipment.filter((item) => item.category === "iem");
    const iemsById = new Map(iems.map((item) => [item.id, item]));
    return new Map(assignees.map((assignee) => {
      const takenMicrophones = takenMicrophoneIds(assignees, assignee.id);
      const takenIems = new Set(
        assignees.filter((candidate) => candidate.id !== assignee.id)
          .flatMap((candidate) => candidate.iemIds || []),
      );
      return [assignee.id, {
        assigneeMicrophones: (assignee.microphoneIds || [])
          .map((id) => microphonesById.get(id))
          .filter((microphone): microphone is ServicePlanMicrophone => Boolean(microphone)),
        availableMicrophones: microphones.filter((microphone) =>
          !takenMicrophones.has(microphone.id)
          && !(assignee.microphoneIds || []).includes(microphone.id),
        ),
        assigneeIems: (assignee.iemIds || [])
          .map((id) => iemsById.get(id))
          .filter((item): item is ServiceEquipment => Boolean(item)),
        availableIems: iems.filter((item) =>
          !takenIems.has(item.id) && !(assignee.iemIds || []).includes(item.id),
        ),
      }] as const;
    }));
  }, [assignees, iemEquipment, microphones]);
  const itemHasEquipment = useMemo(
    () => assignees.some(hasServicePlanAssigneeEquipment),
    [assignees],
  );
  if (!assignees.length && !canAddPerson) return null;
  const scheduleAvailabilityHint = scheduledEquipmentStatus === "loading"
    ? "Checking schedule…"
    : scheduledEquipmentStatus === "unavailable"
      ? "Schedule availability couldn't be confirmed"
      : null;

  const updateAssignee = (
    assigneeId: string,
    changes: Partial<ServicePlanAssignee>,
    coalesceKey?: string,
  ) => {
    onChange(applyAssigneeChanges(assignees, assigneeId, changes), coalesceKey);
  };

  return (
    <div
      className={cn(
        "service-plan-assignee-list space-y-1 px-1.5 pb-1.5 md:pb-1",
        allowEdit && "pl-9",
        onEdit && "cursor-pointer rounded-md hover:bg-gray-800/60",
      )}
      role={onEdit ? "button" : "group"}
      tabIndex={onEdit ? 0 : undefined}
      onClick={onEdit}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (!onEdit || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        onEdit();
      }}
      aria-label={
        structureOnly
          ? `Equipment plan for ${itemLabel}`
          : `Assignees for ${itemLabel}`
      }
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-0.5 py-0.5">
        {/* Same chrome as Notes: icon + title so chips read as a named group. */}
        <div className="flex shrink-0 items-center gap-1.5">
          <UserRound className="size-3.5 shrink-0 text-gray-300" aria-hidden />
          <span className="shrink-0 text-xs font-medium text-white">
            {structureOnly ? "Equipment plan" : "Assignees"}
          </span>
        </div>
        {assignees.map((assignee, assigneeIndex) => {
          const isUnassigned = isUnassignedServicePlanAssignee(assignee);
          const equipment = equipmentByAssignee.get(assignee.id);
          if (!equipment) return null;
          const {
            assigneeMicrophones,
            availableMicrophones,
            assigneeIems,
            availableIems,
          } = equipment;
          // In a template an unnamed row is a position in the order the dated
          // plan hands microphones out in; a named one is a standing group.
          const label =
            assignee.name?.trim()
            || (structureOnly ? `Slot ${assigneeIndex + 1}` : "Unassigned");
          const namedAssigneeIndex = assignees
            .slice(0, assigneeIndex + 1)
            .filter((candidate) => !isUnassignedServicePlanAssignee(candidate)).length - 1;
          const isLead = namedAssigneeIndex === 0 && !isUnassigned;
          // Quiet, not an alarm: only say something when this item already has
          // an equipment plan for the other assignees.
          const showMissingEquipmentHint =
            !structureOnly
            && !isUnassigned
            && itemHasEquipment
            && !hasServicePlanAssigneeEquipment(assignee);

          return (
            <div
              key={assignee.id}
              className={cn(
                "relative inline-flex min-w-0 w-full max-w-full items-center gap-1.5 rounded-md border py-1.5 pl-2 md:w-auto md:gap-1 md:py-1 md:pl-1.5",
                allowEdit ? "pr-10 md:pr-9" : "pr-2 md:pr-1.5",
                "flex-wrap",
                isUnassigned
                  ? "border-gray-700/50 bg-gray-900/40"
                  : "border-gray-700/60 bg-gray-950/50",
              )}
            >
              {allowEdit ? (
                <>
                  <DebouncedAssigneeNameField
                    label="Assigned to"
                    // A template names standing groups, never this week's people
                    // — "Audience", "Chorale", whoever always carries the mic.
                    placeholder={structureOnly ? "Assignees" : "Assigned to"}
                    value={assignee.name || ""}
                    onCommit={(value) =>
                      updateAssignee(
                        assignee.id,
                        { name: value },
                        `assignee:${assignee.id}:name`,
                      )
                    }
                    historyValues={
                      structureOnly
                        ? []
                        : filterAssigneeSuggestions(
                          assignedToHistoryValues,
                          assignees,
                          assignee.id,
                        )
                    }
                    onRemoveHistoryValue={onRemoveAssignedToHistoryValue}
                    isHistoryValueRemovable={isAssignedToHistoryValueRemovable}
                  />
                  {!structureOnly ? (
                    <CurrentUserMemberIndicator memberId={assignee.memberId} />
                  ) : null}
                </>
              ) : (
                <>
                  <span
                    className={cn(
                      "min-w-0 text-xs font-medium",
                      allowEdit
                        ? "max-w-36 truncate"
                        : "max-w-full break-words whitespace-normal",
                      isUnassigned ? "text-gray-400" : "text-gray-100",
                    )}
                  >
                    {label}
                  </span>
                  {!structureOnly ? (
                    <CurrentUserMemberIndicator memberId={assignee.memberId} />
                  ) : null}
                </>
              )}

              {!structureOnly && !isUnassigned ? (
                <span className="sr-only">
                  {isLead ? "Led by" : "Additional assignees"}
                </span>
              ) : null}
              {allowEdit && !structureOnly && !isUnassigned && !isLead ? (
                <Button
                  type="button"
                  variant="tertiary"
                  padding="px-1 py-0.5"
                  className="h-6 text-[10px] text-cyan-200"
                  onClick={() => onChange(promoteServicePlanAssignee(assignees, assignee.id))}
                >
                  Make lead
                </Button>
              ) : null}

              {showMissingEquipmentHint ? (
                <span className="shrink-0 text-[10px] text-gray-400">
                  No equipment
                </span>
              ) : null}

              {assigneeMicrophones.map((microphone) => {
                const scheduledHolders =
                  scheduledEquipmentHolders?.get(microphone.id) || [];
                const replaceableMicrophones = availableMicrophones;
                const replaceMenuKey = `replace:${assignee.id}:${microphone.id}`;
                const replaceMenuOpen = openEquipmentMenu === replaceMenuKey;
                const microphoneChip = (
                  <ServicePlanMicrophoneChip
                    microphone={microphone}
                    className="gap-1 rounded-full px-2 py-1"
                  />
                );
                const removeMicrophoneButton = allowEdit ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    iconSize="sm"
                    padding="p-1"
                    className="size-8 shrink-0 justify-center rounded-full"
                    svg={X}
                    aria-label={`Remove ${microphone.name} from ${label}`}
                    onClick={() =>
                      updateAssignee(assignee.id, {
                        microphoneIds: (assignee.microphoneIds || []).filter(
                          (id) => id !== microphone.id,
                        ),
                      })
                    }
                  />
                ) : null;
                return (
                  <span
                    key={microphone.id}
                    className="inline-flex min-w-0 max-w-full items-center gap-0.5"
                  >
                    {allowEdit && replaceableMicrophones.length > 0 ? (
                      <DropdownMenu
                        open={replaceMenuOpen}
                        onOpenChange={(open) => setOpenEquipmentMenu(open ? replaceMenuKey : null)}
                      >
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="none"
                            className="min-w-0 max-w-full rounded p-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-300"
                            aria-label={`Change ${microphone.name} for ${label}`}
                          >
                            {microphoneChip}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="min-w-52 overflow-hidden p-0">
                          {scheduleAvailabilityHint ? (
                            <DropdownMenuLabel className="whitespace-normal px-3 text-xs font-normal text-amber-200">
                              {scheduleAvailabilityHint}
                            </DropdownMenuLabel>
                          ) : null}
                          <div className="scrollbar-portal max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height,24rem))] overflow-x-hidden overflow-y-auto overscroll-contain p-1">
                            {replaceMenuOpen ? replaceableMicrophones.map((candidate) => {
                              const candidateHolders = scheduledEquipmentHolders?.get(candidate.id) || [];
                              return (
                                <DropdownMenuItem
                                  key={candidate.id}
                                  onSelect={() =>
                                    updateAssignee(assignee.id, {
                                      microphoneIds: (assignee.microphoneIds || []).map((id) =>
                                        id === microphone.id ? candidate.id : id,
                                      ),
                                    })
                                  }
                                >
                                  <ServicePlanMicrophoneIcon
                                    microphone={candidate}
                                    color={candidate.color}
                                    className="size-4 shrink-0"
                                  />
                                  <span className="truncate">{candidate.name}</span>
                                  {candidateHolders.length ? (
                                    <span className="ml-auto shrink-0 text-[10px] text-amber-300">
                                      Assigned: {candidateHolders.join(", ")}
                                    </span>
                                  ) : (
                                    <span className="ml-auto shrink-0 text-xs text-gray-400">
                                      {candidate.type}
                                    </span>
                                  )}
                                </DropdownMenuItem>
                              );
                            }) : null}
                          </div>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : microphoneChip}
                    {removeMicrophoneButton}
                    {scheduledHolders.length ? (
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="tertiary"
                            iconSize="sm"
                            padding="p-0.5"
                            className="inline-flex cursor-pointer items-center rounded p-0.5 text-amber-300 hover:bg-amber-400/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300"
                            svg={TriangleAlert}
                            aria-label={`Microphone conflict for ${microphone.name}`}
                            onClick={(event) => event.stopPropagation()}
                          />
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-72 border-amber-700/60 bg-gray-900 p-3 text-gray-100">
                          <p className="text-xs font-semibold text-amber-200">Microphone conflict</p>
                          <p className="mt-1 text-xs text-gray-300">
                            {microphone.name} · {microphone.type} is scheduled to {scheduledHolders.join(", ")}.
                          </p>
                        </PopoverContent>
                      </Popover>
                    ) : null}
                  </span>
                );
              })}

              {assigneeIems.map((iem) => (
                <span key={iem.id} className="inline-flex items-center gap-0.5">
                  <ServiceEquipmentChip
                    equipment={iem}
                    iconClassName="size-3.5"
                    className="gap-1 rounded-full px-2 py-1"
                  >
                    {allowEdit ? (
                      <Button
                        type="button"
                        variant="tertiary"
                        iconSize="sm"
                        padding="p-0"
                        className="h-6 w-6 justify-center"
                        svg={X}
                        aria-label={`Remove ${iem.name} from ${label}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          updateAssignee(assignee.id, {
                            iemIds: (assignee.iemIds || []).filter((id) => id !== iem.id),
                          });
                        }}
                      />
                    ) : null}
                  </ServiceEquipmentChip>
                  {(scheduledEquipmentHolders?.get(iem.id) || []).length ? (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="tertiary"
                          iconSize="sm"
                          padding="p-0.5"
                          className="inline-flex cursor-pointer items-center rounded p-0.5 text-amber-300 hover:bg-amber-400/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300"
                          svg={TriangleAlert}
                          aria-label={`IEM conflict for ${iem.name}`}
                          onClick={(event) => event.stopPropagation()}
                        />
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-72 border-amber-700/60 bg-gray-900 p-3 text-gray-100">
                        <p className="text-xs font-semibold text-amber-200">IEM conflict</p>
                        <p className="mt-1 text-xs text-gray-300">
                          {iem.name} is scheduled to {(scheduledEquipmentHolders?.get(iem.id) || []).join(", ")}.
                        </p>
                      </PopoverContent>
                    </Popover>
                  ) : null}
                </span>
              ))}

              {allowEdit && availableMicrophones.length > 0 ? (
                // Default modal menu + inner scroller: wheel works under Sheet
                // RemoveScroll, and scrollbar-portal matches app chrome.
                <DropdownMenu
                  open={openEquipmentMenu === `add-mic:${assignee.id}`}
                  onOpenChange={(open) => setOpenEquipmentMenu(open ? `add-mic:${assignee.id}` : null)}
                >
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={Plus}
                      iconSize="xs"
                      padding="px-1 py-0.5"
                      className="h-7 max-md:min-h-[2rem] max-md:px-2 border border-dashed border-violet-500/40 text-xs text-violet-200"
                      aria-haspopup="menu"
                      aria-label={`Add microphone for ${label}`}
                    >
                      Mic
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="min-w-52 overflow-hidden p-0"
                  >
                    {scheduleAvailabilityHint ? (
                      <DropdownMenuLabel className="whitespace-normal px-3 text-xs font-normal text-amber-200">
                        {scheduleAvailabilityHint}
                      </DropdownMenuLabel>
                    ) : null}
                    <div className="scrollbar-portal max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height,24rem))] overflow-x-hidden overflow-y-auto overscroll-contain p-1">
                      {openEquipmentMenu === `add-mic:${assignee.id}` ? availableMicrophones.map((microphone) => {
                        const scheduledHolders =
                          scheduledEquipmentHolders?.get(microphone.id) || [];
                        const scheduledLabel = scheduledHolders.length
                          ? `Assigned: ${scheduledHolders.join(", ")}`
                          : null;
                        return (
                          <DropdownMenuItem
                            key={microphone.id}
                            onSelect={() =>
                              updateAssignee(assignee.id, {
                                microphoneIds: [
                                  ...(assignee.microphoneIds || []),
                                  microphone.id,
                                ],
                              })
                            }
                          >
                            <ServicePlanMicrophoneIcon
                              microphone={microphone}
                              color={microphone.color}
                              className="size-4 shrink-0"
                            />
                            <span className="truncate">{microphone.name}</span>
                            {scheduledLabel ? (
                              <span className="ml-auto shrink-0 text-[10px] text-amber-300">
                                {scheduledLabel}
                              </span>
                            ) : (
                              <span className="ml-auto shrink-0 text-xs text-gray-400">
                                {microphone.type}
                              </span>
                            )}
                          </DropdownMenuItem>
                        );
                      }) : null}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}

              {allowEdit && availableIems.length ? (
                <DropdownMenu
                  open={openEquipmentMenu === `add-iem:${assignee.id}`}
                  onOpenChange={(open) => setOpenEquipmentMenu(open ? `add-iem:${assignee.id}` : null)}
                >
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={Plus}
                      iconSize="xs"
                      padding="px-1 py-0.5"
                      className="h-7 max-md:min-h-[2rem] max-md:px-2 border border-dashed border-fuchsia-500/40 text-xs text-fuchsia-200"
                      aria-label={`Add IEM for ${label}`}
                    >IEM</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-40">
                    {scheduleAvailabilityHint ? (
                      <DropdownMenuLabel className="max-w-64 whitespace-normal text-xs font-normal text-amber-200">
                        {scheduleAvailabilityHint}
                      </DropdownMenuLabel>
                    ) : null}
                    {openEquipmentMenu === `add-iem:${assignee.id}` ? availableIems.map((iem) => {
                      const scheduledHolders = scheduledEquipmentHolders?.get(iem.id) || [];
                      return (
                        <DropdownMenuItem
                          key={iem.id}
                          onSelect={() => updateAssignee(assignee.id, {
                            iemIds: [...(assignee.iemIds || []), iem.id],
                          })}
                        >
                          <ServiceEquipmentIcon equipment={iem} color={iem.color} className="size-4 shrink-0" />
                          <span className="truncate">{iem.name}</span>
                          <span className={cn("ml-auto shrink-0 text-xs", scheduledHolders.length ? "text-amber-300" : "text-gray-400")}>
                            {scheduledHolders.length ? `Assigned: ${scheduledHolders.join(", ")}` : getServiceEquipmentSubtypeLabel(iem.subtype)}
                          </span>
                        </DropdownMenuItem>
                      );
                    }) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}

              {allowEdit ? (
                <Button
                  type="button"
                  variant="tertiary"
                  iconSize="sm"
                  padding="p-0.5"
                  className="absolute right-1 top-1 h-7 w-7 shrink-0 justify-center max-md:min-h-[2rem] max-md:min-w-8"
                  svg={Trash2}
                  aria-label={
                    isUnassigned
                      ? `Remove ${label} from ${itemLabel}`
                      : `Remove ${label} from ${itemLabel}, keeping their equipment`
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onChange(releaseServicePlanAssignee(assignees, assignee.id));
                  }}
                />
              ) : null}
            </div>
          );
        })}

        {canAddPerson ? (
          <Button
            type="button"
            variant="tertiary"
            svg={UserPlus}
            iconSize="xs"
            padding="px-2 py-1"
            className="h-7 max-md:mt-0.5 max-md:basis-full max-md:justify-start max-md:min-h-0 border border-dashed border-gray-600/80 text-xs text-gray-300"
            onClick={() => onChange(addServicePlanAssignee(assignees))}
          >
            Add person
          </Button>
        ) : null}
      </div>
    </div>
  );
};

export default ServicePlanAssigneeList;
