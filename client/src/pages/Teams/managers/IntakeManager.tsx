import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clipboard,
  Pencil,
  Plus,
  Undo2,
} from "lucide-react";
import Button from "../../../components/Button/Button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/DropdownMenu";
import SearchInput from "../../../components/Input/SearchInput";
import Input from "../../../components/Input/Input";
import Select from "../../../components/Select/Select";
import TextArea from "../../../components/TextArea/TextArea";
import DateRangePicker from "@/components/ui/DateRangePicker";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { useToast } from "../../../context/toastContext";
import {
  getIntakeFormDefaults,
  saveIntakeFormDefaults,
  applyTeamIntakeSubmission,
  createTeamIntakeRecipients,
  createTeamIntakeForm,
  getTeamIntakeRecipientLink,
  getTeamIntakeFormLink,
  prepareTeamIntakeRecipientSms,
  revokeTeamIntakeRecipient,
  sendNotificationIntent,
  updateTeamIntakeForm,
  type TeamIntakeFormPayload,
} from "../../../api/auth";
import type {
  IntakeFormDefaultsResponse,
  TeamIntakeForm,
  TeamIntakeAvailabilityOccurrence,
  TeamIntakeRecipient,
  TeamIntakeSubmission,
  TeamPosition,
  TeamRecord,
  TeamRosterMember,
  TeamService,
  SmsDeliveryAttempt,
  NotificationIntent,
  NotificationBatch,
  TeamAvailabilityResponse,
  TeamSchedule,
  TeamScheduleSummary,
} from "../../../api/authTypes";
import {
  generateScheduleOccurrences,
  filterServicesWithOccurrencesInRange,
} from "../../../utils/teamScheduleOccurrences";
import { showApiErrorToast } from "../../../utils/apiErrorToast";
import CreatePanel from "../CreatePanel";
import { teamsManagerPageRootClassName } from "../teamsStyles";
import EntityMultiSelect from "../EntityMultiSelect";
import FormActionButtons from "../components/FormActionButtons";
import EntityRow from "../components/EntityRow";
import Checkbox from "../../../components/Checkbox/Checkbox";
import Modal from "../../../components/Modal/Modal";
import {
  DEFAULT_INTAKE_FORM_COPY,
  DEFAULT_TEAM_AVAILABILITY_WELCOME,
} from "../intakeFormCopy";
import {
  recurringAvailabilityLabel,
  servingFrequencyLabel,
} from "../memberPreferences";
import { formatBirthDate } from "../../../utils/birthDate";
import {
  ALL_INTAKE_FORM_FIELDS,
  INTAKE_FORM_FIELD_OPTIONS,
  resolveIntakeFormFields,
  isAvailabilityFocusedForm,
} from "../intakeFormFields";
import { intakeCreationSettings } from "../intakeFormDefaults";
import { emptyData } from "../teamsConstants";
import {
  buildTeamIntakePublicUrl,
  buildIntakeAvailabilityServiceOptions,
  formatPlainDateRangeLabel,
  formatShortOccurrenceDate,
  isActive,
  memberName,
} from "../teamsUtils";
import {
  getUpcomingAvailabilitySuggestions,
  omitRedundantGroupedMemberOccurrences,
} from "../intakeAvailabilitySuggestion";
import { buildTeamSchedulePeriod } from "../schedule/teamSchedulePeriod";
import { loadAvailabilityNotificationHistory } from "../availabilityNotificationHistory";
import AvailabilityFormWorkspace from "../components/AvailabilityFormWorkspace";
import { getAvailabilityFormProgress } from "../availabilityFormProgress";
import AvailabilityFormSendFlow from "../components/AvailabilityFormSendFlow";
import { MemberNameWithIndicator } from "../components/CurrentUserMemberIndicator";
import SmsConfirmationModal from "../components/SmsConfirmationModal";
import { cn } from "@/utils/cnHelper";
import { useTeamsUnsavedChanges } from "../hooks/useTeamsUnsavedChanges";
import { useTeamsNavigationGuard } from "../TeamsNavigationGuardContext";
import { useTeamsPage } from "../TeamsPageContext";
import {
  intakeSubmissionNeedsAction,
  selectAvailabilitySubmissionMemberMatch,
  selectIntakeExactMemberMatch,
  selectIntakeMemberMatch,
  selectNewestIntakeSubmissions,
  submissionMatchesStatusFilter,
  type SubmissionStatusFilter,
} from "../teamsSelectors";

type IntakeManagerProps = {
  availabilityOnly?: boolean;
  managedTeamIds?: string[];
  suggestionTeamIds?: string[];
  availabilityResponses?: TeamAvailabilityResponse[];
  onAvailabilityRefresh?: () => void | Promise<void>;
  availabilityRefreshing?: boolean;
  availabilityRefreshError?: string;
  forms: TeamIntakeForm[];
  displayForms?: TeamIntakeForm[];
  listHeader?: ReactNode;
  submissions: TeamIntakeSubmission[];
  intakeRecipients: TeamIntakeRecipient[];
  smsEligibilityByMemberId?: Record<
    string,
    {
      status?: "no_mobile" | "consent_needed" | "enabled" | "opted_out";
      eligible: boolean;
    }
  >;
  smsDeliveryAttempts?: SmsDeliveryAttempt[];
  services: TeamService[];
  schedules?: Array<TeamSchedule | TeamScheduleSummary>;
  members: TeamRosterMember[];
  positions: TeamPosition[];
  teams: TeamRecord[];
  canEdit: boolean;
  onFormSaved: (form: TeamIntakeForm) => void;
  onSubmissionSaved: (submission: TeamIntakeSubmission) => void;
  onMemberSaved: (member: TeamRosterMember) => void;
  onTeamSaved: (team: TeamRecord) => void;
  onRecipientSaved: (recipient: TeamIntakeRecipient) => void;
  onSmsDeliveryAttemptSaved?: (attempt: SmsDeliveryAttempt) => void;
};

const IntakeFormStatusBadge = ({ active }: { active: boolean }) => (
  <span
    className={cn(
      "shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium",
      active
        ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
        : "border-gray-600 bg-gray-900/60 text-gray-300",
    )}
  >
    {active ? "Open" : "Closed"}
  </span>
);

const messageIntentStatusLabel = (status: NotificationIntent["status"]) => {
  if (status === "sent") return "Sent";
  if (status === "unknown") return "Could not confirm whether it was sent";
  if (status === "failed") return "Failed";
  if (status === "sending") return "Sending";
  if (status === "suppressed") return "Not sent";
  return "Ready to send";
};

const deliveryAttemptStatusLabel = (status: SmsDeliveryAttempt["status"]) => {
  if (status === "delivered") return "Delivered";
  if (status === "pending") return "Waiting for delivery confirmation";
  if (status === "failed" || status === "undelivered") return "Delivery failed";
  if (status === "accepted" || status === "sent") return "Sent · Waiting for delivery confirmation";
  if (status === "sending") return "Sending";
  if (status === "unknown") return "Could not confirm whether this was sent";
  return "";
};

const IntakeFormDetails = ({
  startDate,
  endDate,
  submissionCount,
  countLabel = "Submissions",
}: {
  startDate: string;
  endDate: string;
  submissionCount: number;
  countLabel?: string;
}) => {
  const dateRange = formatPlainDateRangeLabel(startDate, endDate);

  return (
    <div className="mt-1 space-y-0.5 text-sm leading-relaxed text-gray-300">
      <p>
        <span className="font-bold">Dates: </span>
        {dateRange}
      </p>
      <p>
        <span className="font-bold">{countLabel}: </span>
        {submissionCount}
      </p>
    </div>
  );
};

const ReviewQueueCollapsibleSection = ({
  title,
  summary,
  children,
}: {
  title: string;
  summary: string;
  children: ReactNode;
}) => (
  <details className="group mt-3 text-xs">
    <summary className="flex cursor-pointer list-none items-center gap-1.5 font-semibold text-gray-300 [&::-webkit-details-marker]:hidden">
      <ChevronDown
        className="h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform group-open:rotate-0 -rotate-90"
        aria-hidden
      />
      <span>{title}</span>
      <span className="font-normal text-gray-500">({summary})</span>
    </summary>
    <div className="mt-2 pl-5">{children}</div>
  </details>
);

const statusFilterOptions: { value: SubmissionStatusFilter; label: string }[] =
  [
    { value: "needs_action", label: "Needs action" },
    { value: "processed", label: "Processed" },
    { value: "all", label: "All" },
  ];

const emptyDraft = (): TeamIntakeFormPayload => ({
  name: "",
  startDate: "",
  endDate: "",
  responseDeadline: "",
  availabilityServices: [],
  availabilityOccurrences: [],
  teamIds: [],
  active: true,
  enabledFields: [...ALL_INTAKE_FORM_FIELDS],
  requireEmail: false,
  welcomeMessage: "",
  positionsMessage: "",
  availabilityMessage: "",
  notesMessage: "",
});

const IntakeManager = ({
  availabilityOnly = false,
  managedTeamIds = [],
  suggestionTeamIds,
  availabilityResponses = [],
  onAvailabilityRefresh,
  availabilityRefreshing = false,
  availabilityRefreshError = "",
  forms,
  displayForms,
  listHeader,
  submissions,
  intakeRecipients,
  smsEligibilityByMemberId,
  smsDeliveryAttempts: initialSmsDeliveryAttempts = [],
  services,
  schedules = [],
  members,
  positions,
  teams,
  canEdit,
  onFormSaved,
  onSubmissionSaved,
  onMemberSaved,
  onTeamSaved,
  onRecipientSaved,
  onSmsDeliveryAttemptSaved,
}: IntakeManagerProps) => {
  const visibleForms = displayForms ?? forms;
  const context = useContext(GlobalInfoContext);
  const { serviceTimeZone } = useTeamsPage();
  const canCalculateServiceDates = Boolean(serviceTimeZone);
  const { showToast } = useToast();
  const { requestDiscardAction } = useTeamsNavigationGuard();
  const churchId = context?.churchId || "";
  const [defaultsState, setDefaultsState] = useState<{ churchId: string; value: IntakeFormDefaultsResponse } | null>(null);
  const [defaultsError, setDefaultsError] = useState("");
  const [defaultsReload, setDefaultsReload] = useState(0);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const defaultsSaveLock = useRef(false);
  const defaultsOwnerRef = useRef<object | null>(null);
  const defaultsOwner = useMemo(() => ({ churchId }), [churchId]);
  defaultsOwnerRef.current = defaultsOwner;
  useEffect(() => {
    let active = true;
    defaultsOwnerRef.current = defaultsOwner;
    setDefaultsState(null);
    setDefaultsError("");
    if (churchId && canEdit) {
      getIntakeFormDefaults(churchId).then((value) => {
        if (active) setDefaultsState({ churchId, value });
      }).catch(() => {
        if (active) setDefaultsError("Could not load form defaults. Try again before creating a form.");
      });
    }
    return () => { active = false; defaultsOwnerRef.current = null; };
  }, [canEdit, churchId, defaultsOwner, defaultsReload]);
  const loadedDefaults = defaultsState?.churchId === churchId ? defaultsState.value : null;
  const makeEmptyDraft = () => availabilityOnly
    ? {
        ...emptyDraft(),
        purpose: "team_availability" as const,
        teamIds: managedTeamIds.length === 1 ? [managedTeamIds[0]] : [],
        enabledFields: ["availability"] as TeamIntakeFormPayload["enabledFields"],
      }
    : emptyDraft();
  const [draft, setDraft] = useState<TeamIntakeFormPayload>(makeEmptyDraft);
  const creationBaselineRef = useRef(draft);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const editorSessionRef = useRef(0);
  const submitDraftSnapshotsRef = useRef(new Map<number, typeof draft>());
  const [editing, setEditing] = useState<TeamIntakeForm | null>(null);
  const [selectedForm, setSelectedForm] = useState<TeamIntakeForm | null>(null);
  const [smsDeliveryAttempts, setSmsDeliveryAttempts] = useState<
    SmsDeliveryAttempt[]
  >(initialSmsDeliveryAttempts);
  const [formNotificationIntents, setFormNotificationIntents] = useState<NotificationIntent[]>([]);
  const [messageHistoryFormId, setMessageHistoryFormId] = useState("");
  const [messageHistoryError, setMessageHistoryError] = useState<{ formId: string; message: string } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [showSendForm, setShowSendForm] = useState(false);
  const [refreshingAvailability, setRefreshingAvailability] = useState(false);
  const [preserveSuggestedOccurrences, setPreserveSuggestedOccurrences] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastCreatedPublicUrl, setLastCreatedPublicUrl] = useState("");
  const [selectedMemberBySubmission, setSelectedMemberBySubmission] = useState<
    Record<string, string>
  >({});
  const [submissionUpdatingKey, setSubmissionUpdatingKey] = useState("");
  const [bulkLinking, setBulkLinking] = useState(false);
  const [showBulkLinkConfirm, setShowBulkLinkConfirm] = useState(false);
  const [expandedSubmissionIds, setExpandedSubmissionIds] = useState<
    Set<string>
  >(new Set());
  const [statusFilter, setStatusFilter] =
    useState<SubmissionStatusFilter>("needs_action");
  const [recipientMemberIds, setRecipientMemberIds] = useState<Set<string>>(
    new Set(),
  );
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientBusy, setRecipientBusy] = useState(false);
  const [recipientActionKey, setRecipientActionKey] = useState("");
  const [recipientSmsPreview, setRecipientSmsPreview] = useState<{
    intentId: string;
    approvalVersion: string;
    recipientName: string;
    phoneNumberSnapshot: string;
    message: string;
    segmentCount: number;
    recipient?: TeamIntakeRecipient;
  } | null>(null);
  const recipientSmsSendLockRef = useRef(false);
  const editingFormHasIssuedRequests = Boolean(editing && (
    intakeRecipients.some((recipient) => recipient.formId === editing.formId) ||
    editing.hasIssuedRecipientRequests ||
    submissions.some((submission) => submission.formId === editing.formId) ||
    (editing.submissionCount || 0) > 0
  ));
  const editingTeamScopeLocked = Boolean(
    editing?.purpose === "team_availability" && editingFormHasIssuedRequests,
  );

  const panelOpen = selectedForm !== null || showCreate;
  const showingEditForm = showCreate || showEditForm;
  const isAvailabilityFormEditor = availabilityOnly || Boolean(
    showingEditForm && (
      editing?.purpose === "team_availability" ||
      (!editing && draft.purpose === "team_availability")
    ),
  );
  const resetRecipientSelection = () => {
    setRecipientMemberIds(new Set());
    setRecipientSearch("");
  };
  const normalizeDraft = (value: typeof draft) => ({
    ...value,
    availabilityServices: [...value.availabilityServices].sort((a, b) => a.serviceId.localeCompare(b.serviceId)),
    availabilityOccurrences: [...value.availabilityOccurrences].sort((a, b) => a.occurrenceId.localeCompare(b.occurrenceId)),
    teamIds: [...value.teamIds].sort(),
    enabledFields: [...(value.enabledFields || [])].sort(),
  });
  const hasPendingChanges = editing
    ? JSON.stringify(normalizeDraft(draft)) !==
      JSON.stringify(normalizeDraft({
        name: editing.name,
        startDate: editing.startDate,
        endDate: editing.endDate,
        responseDeadline: editing.responseDeadline || editing.endDate,
        availabilityServices: editing.availabilityServices || [],
        availabilityOccurrences: editing.availabilityOccurrences || [],
        teamIds: editing.teamIds || [],
        active: editing.active,
        enabledFields: resolveIntakeFormFields(editing),
        purpose: editing.purpose || "general_intake",
        requireEmail: Boolean(editing.requireEmail),
        welcomeMessage: editing.welcomeMessage || "",
        positionsMessage: editing.positionsMessage || "",
        availabilityMessage: editing.availabilityMessage || "",
        notesMessage: editing.notesMessage || "",
      }))
    : JSON.stringify(normalizeDraft(draft)) !== JSON.stringify(normalizeDraft(creationBaselineRef.current));
  const submittedDraftForSession = submitDraftSnapshotsRef.current.get(editorSessionRef.current);
  const hasUnsubmittedChanges = showingEditForm && hasPendingChanges && !(
    submittedDraftForSession &&
    JSON.stringify(normalizeDraft(draft)) === JSON.stringify(normalizeDraft(submittedDraftForSession))
  );
  useTeamsUnsavedChanges(hasUnsubmittedChanges);

  const closePanel = () => {
    editorSessionRef.current += 1;
    resetRecipientSelection();
    setSelectedForm(null);
    setShowCreate(false);
    setShowEditForm(false);
    setShowSendForm(false);
    setPreserveSuggestedOccurrences(false);
    setEditing(null);
    setDraft(makeEmptyDraft());
  };

  const openCreate = () => {
    if (!loadedDefaults) { showToast(defaultsError || "Loading form defaults. Try again in a moment.", "neutral"); return; }
    editorSessionRef.current += 1;
    resetRecipientSelection();
    setSelectedForm(null);
    setShowCreate(true);
    setShowEditForm(false);
    setShowSendForm(false);
    setPreserveSuggestedOccurrences(false);
    setEditing(null);
    const initialDraft = { ...makeEmptyDraft(), ...intakeCreationSettings(loadedDefaults.defaults, availabilityOnly ? "team_availability" : "general_intake") };
    creationBaselineRef.current = initialDraft;
    setDraft(initialDraft);
  };

  const openFormSubmissions = (form: TeamIntakeForm) => {
    editorSessionRef.current += 1;
    resetRecipientSelection();
    setSelectedForm(form);
    setShowCreate(false);
    setShowEditForm(false);
    setShowSendForm(false);
    setPreserveSuggestedOccurrences(false);
    setEditing(null);
    setDraft(makeEmptyDraft());
  };

  const openFormEditor = (form: TeamIntakeForm) => {
    editorSessionRef.current += 1;
    resetRecipientSelection();
    setSelectedForm(form);
    setShowCreate(false);
    setShowEditForm(true);
    setShowSendForm(false);
    setPreserveSuggestedOccurrences(false);
    setEditing(form);
    setDraft({
      name: form.name,
      startDate: form.startDate,
      endDate: form.endDate,
      responseDeadline: form.responseDeadline || form.endDate,
      availabilityServices: form.availabilityServices || [],
      availabilityOccurrences: form.availabilityOccurrences || [],
      teamIds: form.teamIds || [],
      active: form.active,
      enabledFields: resolveIntakeFormFields(form),
      requireEmail: Boolean(form.requireEmail),
      welcomeMessage: form.welcomeMessage || "",
      positionsMessage: form.positionsMessage || "",
      availabilityMessage: form.availabilityMessage || "",
      notesMessage: form.notesMessage || "",
      purpose: form.purpose || "general_intake",
    });
  };

  const cancelFormEdit = () => {
    editorSessionRef.current += 1;
    if (showCreate) {
      closePanel();
      return;
    }
    setShowEditForm(false);
    setPreserveSuggestedOccurrences(false);
    setEditing(null);
    setDraft(makeEmptyDraft());
  };

  const handlePanelBack = () => {
    if (showEditForm) {
      cancelFormEdit();
      return;
    }
    closePanel();
  };

  const teamNameById = useMemo(
    () => new Map(teams.map((team) => [team.teamId, team.name])),
    [teams],
  );

  const positionNameById = useMemo(
    () =>
      new Map(
        positions.map((position) => [position.positionId, position.name]),
      ),
    [positions],
  );

  // Archived members must not be offered as link targets in the match dropdown
  // (or auto-suggested), though they stay searchable for already-linked rows.
  const activeMembers = useMemo(() => members.filter(isActive), [members]);
  const describeTeamScope = (ids: string[]) =>
    ids.length === 0
      ? "All teams"
      : ids.map((id) => teamNameById.get(id) || "Unknown team").join(", ");

  const relevantAvailabilityPeriod = useMemo(
    () => canCalculateServiceDates && isAvailabilityFormEditor && draft.startDate && draft.endDate
      ? buildTeamSchedulePeriod({
          services,
          positions,
          teamIds: draft.teamIds,
          schedules,
          startDate: draft.startDate,
          endDate: draft.endDate,
          timeZone: serviceTimeZone,
        })
      : null,
    [
      draft.endDate,
      draft.startDate,
      draft.teamIds,
      canCalculateServiceDates,
      isAvailabilityFormEditor,
      positions,
      schedules,
      serviceTimeZone,
      services,
    ],
  );

  const applicableServices = useMemo(() => {
    if (!canCalculateServiceDates || !draft.startDate || !draft.endDate) return [];
    const inRange = filterServicesWithOccurrencesInRange({
      // A service remains discoverable after its recurrence ends. Its own date
      // bounds decide whether it can produce an occurrence in this form.
      services: services.filter(isActive),
      startDate: draft.startDate,
      endDate: draft.endDate,
      timeZone: serviceTimeZone,
    });
    if (!isAvailabilityFormEditor) return inRange;

    const relevantServiceIds = new Set(
      (relevantAvailabilityPeriod?.occurrences || []).flatMap((occurrence) =>
        occurrence.serviceIds?.length ? occurrence.serviceIds : [occurrence.serviceId],
      ),
    );
    const savedServiceIds = new Set(draft.availabilityServices.map(({ serviceId }) => serviceId));
    return inRange.filter((service) =>
      relevantServiceIds.has(service.serviceId) || savedServiceIds.has(service.serviceId),
    );
  }, [
    draft.availabilityServices,
    canCalculateServiceDates,
    draft.endDate,
    draft.startDate,
    isAvailabilityFormEditor,
    relevantAvailabilityPeriod,
    serviceTimeZone,
    services,
  ]);

  const availabilityServiceOptions = useMemo(
    () => canCalculateServiceDates
      ? buildIntakeAvailabilityServiceOptions(applicableServices, serviceTimeZone)
      : [],
    [applicableServices, canCalculateServiceDates, serviceTimeZone],
  );

  const selectedAvailabilityServiceOptionIds = useMemo(() => {
    const selectedServiceIds = new Set(
      draft.availabilityServices.map((item) => item.serviceId),
    );
    return availabilityServiceOptions
      .filter((option) =>
        option.serviceIds.every((serviceId) =>
          selectedServiceIds.has(serviceId),
        ),
      )
      .map((option) => option.id);
  }, [availabilityServiceOptions, draft.availabilityServices]);

  const pruneAvailabilityServices = (
    availabilityServices: TeamIntakeFormPayload["availabilityServices"],
    startDate: string,
    endDate: string,
  ) => {
    if (!canCalculateServiceDates) return [];
    const applicableIds = new Set(
      filterServicesWithOccurrencesInRange({
        services,
        startDate,
        endDate,
        timeZone: serviceTimeZone,
      }).map((service) => service.serviceId),
    );
    return availabilityServices.filter((item) =>
      applicableIds.has(item.serviceId),
    );
  };

  const updateDraftDates = (patch: { startDate?: string; endDate?: string }) => {
    const hasServiceDateCoverage = isAvailabilityFormEditor || draft.availabilityServices.length > 0;
    if (!canCalculateServiceDates && hasServiceDateCoverage) {
      showToast("Load the church time zone before changing service dates.", "neutral");
      return;
    }
    setPreserveSuggestedOccurrences(false);
    setDraft((current) => {
      const next = { ...current, ...patch };
      if (next.startDate && next.endDate) {
        next.availabilityServices = pruneAvailabilityServices(
          next.availabilityServices,
          next.startDate,
          next.endDate,
        );
      }
      return next;
    });
  };

  const updateDraftTeamIds = (teamIds: string[]) => {
    if (isAvailabilityFormEditor && !canCalculateServiceDates) {
      showToast("Load the church time zone before changing availability service dates.", "neutral");
      return;
    }
    if (isAvailabilityFormEditor) setPreserveSuggestedOccurrences(false);
    setDraft((current) => {
      const next = { ...current, teamIds };
      if (
        !isAvailabilityFormEditor ||
        editingFormHasIssuedRequests ||
        !current.startDate ||
        !current.endDate
      ) return next;

      const relevantServiceIds = new Set(
        buildTeamSchedulePeriod({
          services,
          positions,
          teamIds,
          schedules,
          startDate: current.startDate,
          endDate: current.endDate,
          timeZone: serviceTimeZone,
        }).occurrences.flatMap((occurrence) =>
          occurrence.serviceIds?.length ? occurrence.serviceIds : [occurrence.serviceId],
        ),
      );
      next.availabilityServices = current.availabilityServices.filter(({ serviceId }) =>
        relevantServiceIds.has(serviceId),
      );
      return next;
    });
  };

  const buildPayload = (): TeamIntakeFormPayload => {
    const serviceIds = draft.availabilityServices.map(
      (service) => service.serviceId,
    );
    const unchangedExistingCoverage = Boolean(editing &&
      draft.startDate === editing.startDate &&
      draft.endDate === editing.endDate &&
      JSON.stringify(serviceIds.slice().sort()) === JSON.stringify((editing.availabilityServices || []).map(({ serviceId }) => serviceId).slice().sort()) &&
      editing.availabilityOccurrences?.length
    );
    const preserveOccurrences = editingFormHasIssuedRequests || unchangedExistingCoverage || preserveSuggestedOccurrences;
    const availabilityForm = editing?.purpose === "team_availability" || isAvailabilityFormEditor;
    let availabilityOccurrences = draft.availabilityOccurrences;
    if (preserveSuggestedOccurrences) {
      availabilityOccurrences = draft.availabilityOccurrences;
    } else if (preserveOccurrences) {
      availabilityOccurrences = editing?.availabilityOccurrences?.length
        ? editing.availabilityOccurrences
        : draft.availabilityOccurrences;
    } else if (!canCalculateServiceDates && !serviceIds.length) {
      availabilityOccurrences = [];
    } else if (draft.startDate && draft.endDate && (canCalculateServiceDates || !serviceIds.length)) {
      const occurrences = availabilityForm
        ? omitRedundantGroupedMemberOccurrences(
          relevantAvailabilityPeriod?.occurrences || [],
          services.filter((service) => !service.archivedAt),
          serviceTimeZone,
        ).filter((occurrence) => {
            const occurrenceServiceIds = occurrence.serviceIds?.length
              ? occurrence.serviceIds
              : [occurrence.serviceId];
            return occurrenceServiceIds.some((serviceId) => serviceIds.includes(serviceId));
          })
        : generateScheduleOccurrences({
            services,
            serviceIds,
            startDate: draft.startDate,
            endDate: draft.endDate,
            timeZone: serviceTimeZone,
          });
      availabilityOccurrences = occurrences.map((occurrence) => ({
        occurrenceId: occurrence.occurrenceId,
        serviceId: occurrence.serviceId,
        name: occurrence.name,
        startsAt: occurrence.startsAt,
        serviceDate: occurrence.serviceDate,
      }));
    } else {
      availabilityOccurrences = [];
    }
    let purpose = draft.purpose || "general_intake";
    if (availabilityForm) purpose = "team_availability";
    if (editing) purpose = editing.purpose || "general_intake";
    return {
      ...draft,
      purpose,
      enabledFields: availabilityForm ? ["availability"] : draft.enabledFields,
      requireEmail: availabilityForm ? false : draft.requireEmail,
      responseDeadline: draft.responseDeadline || draft.endDate,
      availabilityOccurrences,
    };
  };

  const submit = async () => {
    if (!canEdit) return;
    if (!draft.name.trim() || !draft.startDate || !draft.endDate) {
      showToast("Name and date range are required.", "neutral");
      return;
    }
    if (isAvailabilityFormEditor && !draft.teamIds.length) {
      showToast("Choose at least one Team for this availability form.", "neutral");
      return;
    }
    const serviceIds = draft.availabilityServices.map(({ serviceId }) => serviceId).sort();
    const existingServiceIds = (editing?.availabilityServices || []).map(({ serviceId }) => serviceId).sort();
    const unchangedExistingCoverage = Boolean(editing &&
      draft.startDate === editing.startDate &&
      draft.endDate === editing.endDate &&
      JSON.stringify(serviceIds) === JSON.stringify(existingServiceIds) &&
      editing.availabilityOccurrences?.length
    );
    const preservesOccurrences = editingFormHasIssuedRequests || unchangedExistingCoverage || preserveSuggestedOccurrences;
    const needsChurchTimeZone = !preservesOccurrences && Boolean(draft.startDate && draft.endDate) &&
      (isAvailabilityFormEditor || serviceIds.length > 0);
    if (!canCalculateServiceDates && needsChurchTimeZone) {
      showToast("Load a valid church time zone before changing service-date coverage.", "neutral");
      return;
    }
    const payload = buildPayload();
    if (isAvailabilityFormEditor && !payload.availabilityOccurrences.length) {
      showToast("Choose at least one service date for this availability form.", "neutral");
      return;
    }
    const editingAtSubmit = editing;
    const submittedDraft = draft;
    const editorSession = editorSessionRef.current;
    submitDraftSnapshotsRef.current.set(editorSession, submittedDraft);
    setSaving(true);
    try {
      let savedForm: TeamIntakeForm;
      if (editingAtSubmit) {
        const response = await updateTeamIntakeForm(
          churchId,
          editingAtSubmit.formId,
          payload,
        );
        savedForm = editingAtSubmit.purpose === "team_availability"
          ? {
              ...response.form,
              hasIssuedRecipientRequests: Boolean(
                editingAtSubmit.hasIssuedRecipientRequests ||
                response.form.hasIssuedRecipientRequests,
              ),
            }
          : response.form;
        onFormSaved(savedForm);
      } else {
        const response = await createTeamIntakeForm(churchId, payload);
        savedForm = response.form;
        onFormSaved(response.form);
        if (editorSessionRef.current === editorSession && response.publicToken) {
          setLastCreatedPublicUrl(
            response.publicUrl ||
              buildTeamIntakePublicUrl(response.publicToken),
          );
        }
      }
      if (editorSessionRef.current === editorSession) {
        const hasNewerEdits = JSON.stringify(normalizeDraft(draftRef.current)) !==
          JSON.stringify(normalizeDraft(submittedDraft));
        setSelectedForm(savedForm);
        setShowSendForm(false);
        if (hasNewerEdits) {
          // Rebase post-submit edits on the confirmed record and keep them
          // available for another save.
          setShowCreate(false);
          setShowEditForm(true);
          setEditing(savedForm);
        } else {
          editorSessionRef.current += 1;
          setShowCreate(false);
          setShowEditForm(false);
          setEditing(null);
          setDraft(makeEmptyDraft());
        }
      }
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not save this intake form.");
    } finally {
      submitDraftSnapshotsRef.current.delete(editorSession);
      setSaving(false);
    }
  };

  const newestSubmissions = useMemo(
    () =>
      selectNewestIntakeSubmissions({
        ...emptyData,
        intakeSubmissions: submissions || [],
      }),
    [submissions],
  );

  const activeSelectedForm = useMemo(() => {
    if (!selectedForm) return null;
    return (
      forms.find((form) => form.formId === selectedForm.formId) ?? selectedForm
    );
  }, [forms, selectedForm]);
  const activeSelectedFormId = activeSelectedForm?.formId || "";
  const activeSelectedFormIdRef = useRef(activeSelectedFormId);
  const churchIdRef = useRef(churchId);
  const messageStateRefreshSequenceRef = useRef(0);
  const messageStateMountedRef = useRef(true);
  activeSelectedFormIdRef.current = activeSelectedFormId;
  churchIdRef.current = churchId;
  useEffect(() => {
    messageStateMountedRef.current = true;
    return () => {
      messageStateMountedRef.current = false;
      messageStateRefreshSequenceRef.current += 1;
    };
  }, []);
  const upcomingAvailabilitySuggestions = useMemo(
    () => canCalculateServiceDates && loadedDefaults ? getUpcomingAvailabilitySuggestions({
      defaults: loadedDefaults.defaults,
      services,
      forms,
      positions,
      schedules,
      teamIds: suggestionTeamIds ?? (availabilityOnly
        ? managedTeamIds
        : teams.filter((team) => !team.archivedAt).map((team) => team.teamId)),
      teamScheduleScope: true,
      issuedFormIds: [...new Set([
        ...intakeRecipients.map((recipient) => recipient.formId),
        ...submissions.map((submission) => submission.formId),
      ])],
      timeZone: serviceTimeZone,
    }) : null,
    [availabilityOnly, canCalculateServiceDates, forms, intakeRecipients, loadedDefaults, managedTeamIds, positions, schedules, serviceTimeZone, services, submissions, suggestionTeamIds, teams],
  );

  const openUpcomingAvailabilityDraft = (suggestion: NonNullable<typeof upcomingAvailabilitySuggestions>[number]) => {
    if (suggestion.kind === "review") {
      const existingForm = forms.find((form) => form.formId === suggestion.formId);
      if (existingForm) openFormEditor(existingForm);
      return;
    }
    if (suggestion.kind === "update") {
      const existingForm = forms.find((form) => form.formId === suggestion.formId);
      if (!existingForm) return;
      openFormEditor(existingForm);
      setPreserveSuggestedOccurrences(true);
      setDraft(availabilityOnly ? {
        ...suggestion.draft,
        purpose: "team_availability",
        teamIds: suggestion.draft.teamIds.length
          ? suggestion.draft.teamIds.filter((teamId) => managedTeamIds.includes(teamId))
          : [...managedTeamIds],
        enabledFields: ["availability"],
      } : suggestion.draft);
      return;
    }
    editorSessionRef.current += 1;
    resetRecipientSelection();
    setSelectedForm(null);
    setShowCreate(true);
    setShowEditForm(false);
    setShowSendForm(false);
    setPreserveSuggestedOccurrences(true);
    setEditing(null);
    setDraft(availabilityOnly ? {
      ...suggestion.draft,
      purpose: "team_availability",
      teamIds: suggestion.draft.teamIds.length
        ? suggestion.draft.teamIds.filter((teamId) => managedTeamIds.includes(teamId))
        : [...managedTeamIds],
      enabledFields: ["availability"],
    } : suggestion.draft);
  };

  const handleSaveDefaults = async () => {
    if (!showingEditForm || !canEdit || !loadedDefaults?.canEdit || defaultsSaveLock.current) return;
    const owner = defaultsOwner;
    const session = editorSessionRef.current;
    const isCurrent = () => defaultsOwnerRef.current === owner;
    const purpose = isAvailabilityFormEditor ? "team_availability" : "general_intake";
    const wording = { welcomeMessage: draft.welcomeMessage || "", availabilityMessage: draft.availabilityMessage || "" };
    defaultsSaveLock.current = true;
    setSavingDefaults(true);
    try {
      const value = await saveIntakeFormDefaults(churchId, purpose === "team_availability"
        ? { purpose, revision: loadedDefaults.revisions[purpose], settings: wording }
        : { purpose, revision: loadedDefaults.revisions[purpose], settings: {
            ...wording, enabledFields: resolveIntakeFormFields(draft),
            positionsMessage: draft.positionsMessage || "", notesMessage: draft.notesMessage || "",
          } });
      if (isCurrent()) {
        setDefaultsState({ churchId, value });
        if (session === editorSessionRef.current) showToast("Form defaults saved.", "success");
      }
    } catch (error) {
      if (isCurrent()) showApiErrorToast(showToast, error, "Could not save form defaults.");
    } finally {
      if (isCurrent()) { defaultsSaveLock.current = false; setSavingDefaults(false); }
    }
  };

  const refreshFormMessageState = useCallback((formId: string) => {
    if (!churchId || !formId) return;
    const requestedChurchId = churchId;
    const refreshSequence = ++messageStateRefreshSequenceRef.current;
    const isCurrentForm = () => messageStateMountedRef.current && churchIdRef.current === requestedChurchId && activeSelectedFormIdRef.current === formId && messageStateRefreshSequenceRef.current === refreshSequence;
    setMessageHistoryFormId("");
    setMessageHistoryError(null);
    void loadAvailabilityNotificationHistory(requestedChurchId, formId)
      .then(({ attempts, intents }) => {
        if (!isCurrentForm()) return;
        setSmsDeliveryAttempts(attempts);
        setFormNotificationIntents(intents);
        setMessageHistoryFormId(formId);
      })
      .catch((error) => {
        if (!isCurrentForm()) return;
        setMessageHistoryError({ formId, message: "Could not load message history. Retry the status check before reviewing or sending." });
        showApiErrorToast(showToast, error, "Could not load message history.");
      });
  }, [churchId, showToast]);

  useEffect(() => {
    setSmsDeliveryAttempts([]);
    setFormNotificationIntents([]);
    setMessageHistoryFormId("");
    setMessageHistoryError(null);
    refreshFormMessageState(activeSelectedFormId);
  }, [activeSelectedFormId, refreshFormMessageState]);

  const handleAvailabilityBatchUpdated = (batch: NotificationBatch) => {
    if (!messageStateMountedRef.current || batch.churchId !== churchIdRef.current || !batch.formId) return;
    batch.intakeRecipients?.forEach(onRecipientSaved);
    const hasOutcome = batch.summary.sent > 0 || batch.summary.failed > 0 || batch.summary.uncertain > 0 || (batch.summary.sending || 0) > 0;
    if (batch.status !== "prepared" || hasOutcome) refreshFormMessageState(batch.formId);
  };

  const openSendForm = () => {
    if (!activeSelectedForm?.active) return;
    refreshFormMessageState(activeSelectedForm.formId);
    setShowSendForm(true);
  };

  const selectedFormSubmissions = useMemo(
    () =>
      activeSelectedForm
        ? newestSubmissions.filter(
            (submission) => submission.formId === activeSelectedForm.formId,
          )
        : [],
    [newestSubmissions, activeSelectedForm],
  );

  const selectedFormRecipients = useMemo(
    () =>
      activeSelectedForm
        ? (intakeRecipients || []).filter(
            (recipient) => recipient.formId === activeSelectedForm.formId,
          )
        : [],
    [activeSelectedForm, intakeRecipients],
  );

  const recipientByMemberId = useMemo(
    () =>
      new Map(
        selectedFormRecipients.map((recipient) => [
          recipient.memberId,
          recipient,
        ]),
      ),
    [selectedFormRecipients],
  );

  const latestSmsAttemptByRecipientId = useMemo(() => {
    const latest = new Map<string, SmsDeliveryAttempt>();
    smsDeliveryAttempts.forEach((attempt) => {
      const current = latest.get(attempt.recipientId);
      if (!current || attempt.createdAt > current.createdAt) {
        latest.set(attempt.recipientId, attempt);
      }
    });
    return latest;
  }, [smsDeliveryAttempts]);

  const notificationIntentsByRecipientId = useMemo(() => {
    const grouped = new Map<string, NotificationIntent[]>();
    formNotificationIntents.forEach((intent) => {
      if (!intent.recipientId) return;
      grouped.set(intent.recipientId, [...(grouped.get(intent.recipientId) || []), intent]);
    });
    grouped.forEach((items) => items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    return grouped;
  }, [formNotificationIntents]);

  const intakeMessageCounts = useMemo(() => {
    const latestByRecipient = new Map<string, NotificationIntent>();
    formNotificationIntents.forEach((intent) => {
      if (!intent.recipientId) return;
      const current = latestByRecipient.get(intent.recipientId);
      if (!current || intent.createdAt > current.createdAt) latestByRecipient.set(intent.recipientId, intent);
    });
    const latestFor = (recipientId: string) => latestByRecipient.get(recipientId);
    const invitedRecipientIds = new Set(selectedFormRecipients
      .filter(({ recipientId }) => {
        const intent = latestFor(recipientId);
        const attempt = latestSmsAttemptByRecipientId.get(recipientId);
        return intent?.status === "sent" || ["accepted", "sent", "delivered"].includes(intent?.attemptStatus || "") || ["accepted", "sent", "delivered"].includes(attempt?.status || "");
      })
      .map(({ recipientId }) => recipientId));
    const latestAttempts = selectedFormRecipients.map(({ recipientId }) => latestFor(recipientId)).filter((intent): intent is NotificationIntent => Boolean(intent));
    return {
      invited: invitedRecipientIds.size,
      delivered: selectedFormRecipients.filter(({ recipientId }) => latestFor(recipientId)?.attemptStatus === "delivered" || latestSmsAttemptByRecipientId.get(recipientId)?.status === "delivered").length,
      failed: latestAttempts.filter((intent) => intent.status === "failed" || ["failed", "undelivered"].includes(intent.attemptStatus || "") || ["failed", "undelivered"].includes(latestSmsAttemptByRecipientId.get(intent.recipientId || "")?.status || "")).length,
      uncertain: latestAttempts.filter((intent) => intent.status === "unknown" || intent.attemptOutcome === "unknown" || latestSmsAttemptByRecipientId.get(intent.recipientId || "")?.outcome === "unknown").length,
      responded: selectedFormRecipients.filter((recipient) => Boolean(recipient.respondedAt)).length,
      waiting: selectedFormRecipients.filter((recipient) => invitedRecipientIds.has(recipient.recipientId) && !recipient.respondedAt && !recipient.revokedAt).length,
      optedOut: selectedFormRecipients.filter((recipient) => smsEligibilityByMemberId?.[recipient.memberId]?.status === "opted_out").length,
    };
  }, [formNotificationIntents, latestSmsAttemptByRecipientId, selectedFormRecipients, smsEligibilityByMemberId]);

  const applicableMembers = useMemo(() => {
    if (!activeSelectedForm) return [];
    const scope = new Set(activeSelectedForm.teamIds || []);
    const positionTeamById = new Map(
      positions.map((position) => [position.positionId, position.teamId]),
    );
    return activeMembers.filter((member) => {
      if (scope.size === 0) return true;
      const memberTeamIds = new Set([
        ...Object.keys(member.teamMemberships || {}),
        ...(member.positionIds || [])
          .map((positionId) => positionTeamById.get(positionId))
          .filter(Boolean),
        ...teams
          .filter((team) => (team.memberIds || []).includes(member.memberId))
          .map((team) => team.teamId),
      ]);
      return [...scope].some((teamId) => memberTeamIds.has(teamId));
    });
  }, [activeMembers, activeSelectedForm, positions, teams]);

  const filteredApplicableMembers = useMemo(() => {
    const query = recipientSearch.trim().toLowerCase();
    if (!query) return applicableMembers;
    return applicableMembers.filter((member) =>
      memberName(member).toLowerCase().includes(query),
    );
  }, [applicableMembers, recipientSearch]);

  const createRecipientRequests = async () => {
    if (!canEdit || !activeSelectedForm || recipientBusy) return;
    const memberIds = applicableMembers
      .filter((member) => recipientMemberIds.has(member.memberId))
      .map((member) => member.memberId);
    if (memberIds.length === 0) {
      showToast("Choose at least one member.", "neutral");
      return;
    }
    setRecipientBusy(true);
    try {
      const response = await createTeamIntakeRecipients(
        churchId,
        activeSelectedForm.formId,
        memberIds,
      );
      response.recipients.forEach(onRecipientSaved);
      setRecipientMemberIds(new Set());
      showToast(
        `${response.recipients.length} individual request${response.recipients.length === 1 ? "" : "s"} ready to share.`,
        "success",
      );
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not create individual requests.");
    } finally {
      setRecipientBusy(false);
    }
  };

  const getRecipientLink = async (
    recipient: TeamIntakeRecipient,
    { copy = false } = {},
  ) => {
    if (recipientActionKey || !canEdit || recipient.revokedAt) return;
    const requestedChurchId = churchId;
    const isCurrent = () => messageStateMountedRef.current && churchIdRef.current === requestedChurchId && activeSelectedFormIdRef.current === recipient.formId;
    setRecipientActionKey(recipient.recipientId);
    try {
      const response = await getTeamIntakeRecipientLink(
        requestedChurchId,
        recipient.recipientId,
        { markCopied: copy },
      );
      if (!isCurrent()) return;
      onRecipientSaved(response.recipient);
      if (copy) {
        await navigator.clipboard?.writeText(response.publicUrl);
        if (isCurrent()) showToast("Individual link copied.", "success");
      } else {
        window.open(response.publicUrl, "_blank", "noopener,noreferrer");
      }
    } catch (error) {
      if (isCurrent()) showApiErrorToast(showToast, error, "Could not prepare this individual link.");
    } finally {
      setRecipientActionKey("");
    }
  };

  const sendRecipientSms = async (recipient: TeamIntakeRecipient) => {
    if (!canEdit || recipientActionKey || recipient.revokedAt) return;
    setRecipientActionKey(`${recipient.recipientId}:sms`);
    let awaitingConfirmation = false;
    try {
      const prepared = await prepareTeamIntakeRecipientSms(
        churchId,
        activeSelectedFormId,
        recipient.recipientId,
      );
      if (!prepared.preview.eligible) {
        showToast("This volunteer can't receive a text message right now. Check the phone number and consent.", "error");
        return;
      }
      const recipientName = memberName(activeMembers.find((item) => item.memberId === recipient.memberId) || null);
      setRecipientSmsPreview({
        intentId: prepared.preview.intentId,
        approvalVersion: prepared.preview.approvalVersion,
        recipientName,
        phoneNumberSnapshot: prepared.preview.phoneNumberSnapshot,
        message: prepared.preview.message,
        segmentCount: prepared.preview.segmentCount,
        recipient: prepared.recipient,
      });
      awaitingConfirmation = true;
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not prepare this text message.");
    } finally {
      if (!awaitingConfirmation) setRecipientActionKey("");
    }
  };

  const confirmRecipientSms = async () => {
    const preview = recipientSmsPreview;
    if (!preview || recipientSmsSendLockRef.current) return;
    recipientSmsSendLockRef.current = true;
    setRecipientSmsPreview(null);
    try {
      const response = await sendNotificationIntent(churchId, preview.intentId, preview.approvalVersion);
      if (preview.recipient) onRecipientSaved(preview.recipient);
      const attempt = response.attempt;
      if (!attempt || attempt.outcome === "unknown" || (attempt.status === "pending" && attempt.outcome !== "confirmed")) {
        throw new Error("We couldn't confirm whether this text was sent. Refresh delivery history before trying again.");
      }
      setSmsDeliveryAttempts((current) => [
        ...current.filter((currentAttempt) => currentAttempt.attemptId !== attempt.attemptId),
        attempt,
      ]);
      onSmsDeliveryAttemptSaved?.(attempt);
      const confirmedSent = attempt.outcome === "confirmed" || ["accepted", "sent", "delivered", "undelivered"].includes(attempt.status);
      showToast(
        confirmedSent ? "Your text message was sent. Delivery updates may take a moment." : "This text message wasn't sent. Review delivery history before preparing a retry.",
        confirmedSent ? "success" : "error",
      );
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not send this text message. Check delivery history before trying again.");
    } finally {
      recipientSmsSendLockRef.current = false;
      setRecipientActionKey("");
    }
  };

  const cancelRecipientSms = () => {
    if (recipientSmsSendLockRef.current) return;
    setRecipientSmsPreview(null);
    setRecipientActionKey("");
  };

  const revokeRecipient = async (recipient: TeamIntakeRecipient) => {
    if (!canEdit || recipientActionKey) return;
    const requestedChurchId = churchId;
    const isCurrent = () => messageStateMountedRef.current && churchIdRef.current === requestedChurchId && activeSelectedFormIdRef.current === recipient.formId;
    setRecipientActionKey(recipient.recipientId);
    try {
      const response = await revokeTeamIntakeRecipient(
        requestedChurchId,
        recipient.recipientId,
      );
      if (!isCurrent()) return;
      onRecipientSaved(response.recipient);
      showToast("Individual request revoked.", "success");
    } catch (error) {
      if (isCurrent()) showApiErrorToast(showToast, error, "Could not revoke this request.");
    } finally {
      setRecipientActionKey("");
    }
  };

  const selectedFormReviewSubmissions = useMemo(() => {
    if (activeSelectedForm?.purpose !== "team_availability") {
      return selectedFormSubmissions;
    }
    const personalSubmissionIds = new Set(
      selectedFormRecipients.map((recipient) => recipient.submissionId).filter(Boolean),
    );
    return selectedFormSubmissions.filter(
      (submission) => !personalSubmissionIds.has(submission.submissionId),
    );
  }, [activeSelectedForm, selectedFormRecipients, selectedFormSubmissions]);

  const filteredSubmissions = useMemo(
    () =>
      selectedFormReviewSubmissions.filter((submission) =>
        submissionMatchesStatusFilter(submission.status, statusFilter),
      ),
    [selectedFormReviewSubmissions, statusFilter],
  );

  const selectedFormNeedsActionCount = useMemo(
    () => selectedFormReviewSubmissions.filter(intakeSubmissionNeedsAction).length,
    [selectedFormReviewSubmissions],
  );

  // Open submissions whose name exactly matches one active member; these are
  // the only ones safe to link without a person reviewing each match.
  const exactMatchTargets = useMemo(
    () =>
      activeSelectedForm?.purpose === "team_availability"
        ? []
        : selectedFormReviewSubmissions
        .filter(intakeSubmissionNeedsAction)
        .flatMap((submission) => {
          const member = selectIntakeExactMemberMatch(
            submission,
            activeMembers,
          );
          return member ? [{ submission, member }] : [];
        }),
    [activeSelectedForm, selectedFormReviewSubmissions, activeMembers],
  );

  // Aggregate views so an admin can scan every submitter's notes or blockout
  // dates at once instead of expanding each card. Covers all submissions for
  // the form regardless of the status filter.
  const allSubmissionNotes = useMemo(
    () =>
      selectedFormReviewSubmissions.flatMap((submission) => {
        const notes = (submission.notes || "").trim();
        return notes
          ? [
              {
                submissionId: submission.submissionId,
                name: `${submission.firstName} ${submission.lastName}`.trim(),
                notes,
              },
            ]
          : [];
      }),
    [selectedFormReviewSubmissions],
  );

  const allSubmissionBlockouts = useMemo(
    () =>
      selectedFormReviewSubmissions.flatMap((submission) => {
        const labels = (submission.blockoutRanges || [])
          .map((range) =>
            formatPlainDateRangeLabel(range.startDate, range.endDate),
          )
          .filter(Boolean);
        return labels.length > 0
          ? [
              {
                submissionId: submission.submissionId,
                name: `${submission.firstName} ${submission.lastName}`.trim(),
                labels,
              },
            ]
          : [];
      }),
    [selectedFormReviewSubmissions],
  );

  // occurrenceId (`serviceId@startsAt`) -> the form's label/date for it, so the
  // review queue can show which services a submitter is (un)available for.
  const occurrenceLabelById = useMemo(() => {
    const map = new Map<string, { name: string; startsAt: string; serviceDate?: string }>();
    forms.forEach((form) => {
      (form.availabilityOccurrences || []).forEach((occurrence) => {
        map.set(occurrence.occurrenceId, {
          name: occurrence.name,
          startsAt: occurrence.startsAt,
          serviceDate: occurrence.serviceDate,
        });
      });
    });
    return map;
  }, [forms]);

  // Turn a set of occurrence ids into human labels sorted by date. Falls back to
  // the date encoded in the id when the form/occurrence is no longer available.
  const describeOccurrences = (occurrenceIds: string[]) =>
    occurrenceIds
      .map((id) => {
        const known = occurrenceLabelById.get(id);
        const startsAt = known?.startsAt || id.split("@")[1] || "";
        return {
          name: known?.name || "Service",
          startsAt,
          serviceDate: known?.serviceDate,
        };
      })
      .sort((a, b) => (a.serviceDate || a.startsAt).localeCompare(b.serviceDate || b.startsAt))
      .map(({ name, startsAt, serviceDate }) =>
        serviceDate
          ? `${name} · ${formatPlainDateRangeLabel(serviceDate, serviceDate)}`
          : startsAt && canCalculateServiceDates
            ? `${name} · ${formatShortOccurrenceDate(startsAt, serviceTimeZone)}`
            : `${name} · Date unavailable`,
      );

  const copyPublicUrl = async (url: string) => {
    await navigator.clipboard?.writeText(url);
    showToast("Intake link copied.", "success");
  };

  const copyFormLink = async (form: TeamIntakeForm) => {
    if (!canEdit) return;
    const requestedChurchId = churchId;
    try {
      if (form.publicUrl) {
        await copyPublicUrl(form.publicUrl);
        return;
      }
      const response = await getTeamIntakeFormLink(requestedChurchId, form.formId);
      if (!messageStateMountedRef.current || churchIdRef.current !== requestedChurchId) return;
      onFormSaved(response.form);
      await copyPublicUrl(
        response.publicUrl || buildTeamIntakePublicUrl(response.publicToken),
      );
    } catch (error) {
      showApiErrorToast(
        showToast,
        error,
        "Could not create a new intake link.",
      );
    }
  };

  const submissionActionKey = (
    submissionId: string,
    kind: "link" | "create" | "dismiss" | "restore",
  ) => `${submissionId}:${kind}`;

  const updateSubmission = async (
    submission: TeamIntakeSubmission,
    action: "new" | "applied" | "dismissed",
    memberId?: string,
    createMember = false,
  ) => {
    if (!canEdit) return;
    const updatingKey =
      action === "applied"
        ? submissionActionKey(
            submission.submissionId,
            createMember ? "create" : "link",
          )
        : action === "dismissed"
          ? submissionActionKey(submission.submissionId, "dismiss")
          : submissionActionKey(submission.submissionId, "restore");
    setSubmissionUpdatingKey(updatingKey);
    try {
      const response = await applyTeamIntakeSubmission(
        churchId,
        submission.submissionId,
        {
          action,
          memberId,
          createMember,
        },
      );
      onSubmissionSaved(response.submission);
      if (response.member) onMemberSaved(response.member);
      // Reflect roster changes locally so a created/linked member appears on
      // their team's schedule right away (no full reload needed).
      response.teams?.forEach((team) => onTeamSaved(team));
      // Dismiss hides the row from the default "Needs action" view, so point the
      // admin to where it went and that it can be brought back.
      if (action === "dismissed") {
        showToast(
          "Submission dismissed. Find it under Processed to restore.",
          "success",
        );
      } else if (action === "new") {
        showToast("Submission restored to Needs action.", "success");
      }
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update this submission.");
    } finally {
      setSubmissionUpdatingKey("");
    }
  };

  const bulkLinkExactMatches = async () => {
    setShowBulkLinkConfirm(false);
    if (!canEdit || bulkLinking || exactMatchTargets.length === 0) return;
    setBulkLinking(true);
    let linked = 0;
    let failed = 0;
    try {
      // Sequential on purpose: each apply can touch the same roster/teams, and
      // the per-row spinner tracks whichever submission is in flight.
      for (const { submission, member } of exactMatchTargets) {
        setSubmissionUpdatingKey(
          submissionActionKey(submission.submissionId, "link"),
        );
        try {
          const response = await applyTeamIntakeSubmission(
            churchId,
            submission.submissionId,
            { action: "applied", memberId: member.memberId },
          );
          onSubmissionSaved(response.submission);
          if (response.member) onMemberSaved(response.member);
          response.teams?.forEach((team) => onTeamSaved(team));
          linked += 1;
        } catch {
          failed += 1;
        }
      }
    } finally {
      setSubmissionUpdatingKey("");
      setBulkLinking(false);
    }
    if (failed === 0) {
      showToast(
        `Linked ${linked} submission${linked === 1 ? "" : "s"} to matching members.`,
        "success",
      );
    } else {
      showToast(
        `Linked ${linked} of ${exactMatchTargets.length} submissions. Link the rest from their cards.`,
        "neutral",
      );
    }
  };

  const panelTitle = showCreate
    ? "Create intake form"
    : showingEditForm
      ? "Edit intake form"
      : activeSelectedForm?.name || "Intake form";

  const renderSubmissionCard = (submission: TeamIntakeSubmission) => {
    const availabilitySubmission = activeSelectedForm?.purpose === "team_availability";
    const matchCandidates = availabilitySubmission ? applicableMembers : activeMembers;
    const suggestedMember = availabilitySubmission
      ? selectAvailabilitySubmissionMemberMatch(submission, matchCandidates)
      : selectIntakeMemberMatch(submission, matchCandidates);
    const selectedMemberId =
      selectedMemberBySubmission[submission.submissionId] ??
      suggestedMember?.memberId ??
      "";
    const canLinkSubmission = submission.status !== "applied";
    const needsAction = submission.status === "new";
    const isUpdatingThisSubmission =
      bulkLinking ||
      submissionUpdatingKey.startsWith(`${submission.submissionId}:`);
    const linkedMember = submission.appliedMemberId
      ? members.find((member) => member.memberId === submission.appliedMemberId)
      : undefined;
    const requestedPositions = (submission.positionIds || [])
      .map((positionId) => positionNameById.get(positionId))
      .filter((name): name is string => Boolean(name));
    const blockoutLabels = (submission.blockoutRanges || [])
      .map((range) => formatPlainDateRangeLabel(range.startDate, range.endDate))
      .filter(Boolean);
    const availabilityEntries = Object.entries(
      submission.occurrenceAvailability || {},
    );
    const availableDates = describeOccurrences(
      availabilityEntries
        .filter(([, status]) => status === "available")
        .map(([occurrenceId]) => occurrenceId),
    );
    const unavailableDates = describeOccurrences(
      availabilityEntries
        .filter(([, status]) => status === "unavailable")
        .map(([occurrenceId]) => occurrenceId),
    );
    const submissionName =
      `${submission.title || ""} ${submission.firstName} ${submission.lastName}`.trim() ||
      "Anonymous response";
    const duplicateSubmission = Boolean(
      availabilitySubmission &&
        submission.email?.trim() &&
        selectedFormReviewSubmissions.some(
          (other) =>
            other.submissionId !== submission.submissionId &&
            other.normalizedName === submission.normalizedName &&
            other.email?.trim().toLowerCase() === submission.email?.trim().toLowerCase(),
        ),
    );
    const isExpanded = expandedSubmissionIds.has(submission.submissionId);

    return (
      <article
        key={submission.submissionId}
        className="rounded-md border border-gray-700 bg-gray-950/60"
      >
        <button
          type="button"
          className="flex min-h-0 w-full items-center gap-2 rounded-md p-3 text-left hover:bg-gray-900/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? "Collapse" : "Expand"} submission from ${submissionName}`}
          onClick={() =>
            setExpandedSubmissionIds((current) => {
              const next = new Set(current);
              if (next.has(submission.submissionId)) {
                next.delete(submission.submissionId);
              } else {
                next.add(submission.submissionId);
              }
              return next;
            })
          }
        >
          <span className="min-w-0 flex-1 truncate font-semibold">
            {submissionName}
          </span>
          <span className="shrink-0 text-xs text-gray-400">
            {submission.status === "applied" && linkedMember
              ? <>
                  {submission.appliedMemberCreated
                    ? "Created "
                    : availabilitySubmission
                      ? "Applied to "
                      : "Linked to "}
                  <MemberNameWithIndicator
                    name={memberName(linkedMember)}
                    memberId={linkedMember.memberId}
                  />
                </>
              : submission.status}
          </span>
          <span className="hidden shrink-0 text-xs text-gray-500 sm:inline">
            {new Date(submission.submittedAt).toLocaleString()}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-gray-500 transition-transform ${isExpanded ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
        {isExpanded ? (
          <div className="space-y-4 border-t border-gray-700 px-4 pb-4 pt-3">
            <div>
              <h3 className="font-semibold">{submissionName}</h3>
              <p className="text-xs text-gray-400">
                Submitted {new Date(submission.submittedAt).toLocaleString()}
              </p>
              {suggestedMember && canLinkSubmission ? (
                <p className="mt-1 text-xs text-emerald-200">
                  Suggested match:{" "}
                  <MemberNameWithIndicator
                    name={memberName(suggestedMember)}
                    memberId={suggestedMember.memberId}
                  />
                </p>
              ) : null}
              {duplicateSubmission ? (
                <p className="mt-1 text-xs text-amber-200" role="note">
                  Another response has the same name and email. Review both before applying one.
                </p>
              ) : null}
            </div>
            {submission.email || submission.birthDate ? (
              <dl className="grid gap-2 text-xs text-gray-300 sm:grid-cols-2">
                {submission.email ? (
                  <div>
                    <dt className="font-semibold text-gray-400">Email</dt>
                    <dd>{submission.email}</dd>
                  </div>
                ) : null}
                {submission.birthDate ? (
                  <div>
                    <dt className="font-semibold text-gray-400">Birthday</dt>
                    <dd>{formatBirthDate(submission.birthDate)}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {submission.servingFrequency || submission.recurringAvailability ? (
              <ReviewQueueCollapsibleSection
                title="Scheduling preferences"
                summary={servingFrequencyLabel(submission.servingFrequency)}
              >
                <p className="text-gray-300">
                  {servingFrequencyLabel(submission.servingFrequency)}. Usually
                  available:{" "}
                  {recurringAvailabilityLabel(submission.recurringAvailability)}
                  .
                </p>
              </ReviewQueueCollapsibleSection>
            ) : null}
            {requestedPositions.length > 0 ? (
              <ReviewQueueCollapsibleSection
                title="Requested positions"
                summary={`${requestedPositions.length} position${requestedPositions.length === 1 ? "" : "s"}`}
              >
                <p className="text-gray-300">{requestedPositions.join(", ")}</p>
              </ReviewQueueCollapsibleSection>
            ) : null}
            {blockoutLabels.length > 0 ? (
              <ReviewQueueCollapsibleSection
                title="Blockout dates"
                summary={`${blockoutLabels.length} range${blockoutLabels.length === 1 ? "" : "s"}`}
              >
                <p className="text-gray-300">{blockoutLabels.join("; ")}</p>
              </ReviewQueueCollapsibleSection>
            ) : null}
            {availableDates.length > 0 || unavailableDates.length > 0 ? (
              <ReviewQueueCollapsibleSection
                title="Service availability"
                summary={[
                  availableDates.length > 0
                    ? `${availableDates.length} available`
                    : null,
                  unavailableDates.length > 0
                    ? `${unavailableDates.length} unavailable`
                    : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                <div className="space-y-1">
                  {availableDates.length > 0 ? (
                    <p className="text-emerald-200">
                      Available: {availableDates.join(", ")}
                    </p>
                  ) : null}
                  {unavailableDates.length > 0 ? (
                    <p className="text-gray-400">
                      Unavailable: {unavailableDates.join(", ")}
                    </p>
                  ) : null}
                </div>
              </ReviewQueueCollapsibleSection>
            ) : null}
            {submission.notes ? (
              <TextArea
                label="Notes"
                value={submission.notes}
                disabled
                onChange={() => {}}
                textareaClassName="mt-3 min-h-16"
              />
            ) : null}
            {canEdit && needsAction ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-gray-700 pt-3">
                {canLinkSubmission ? (
                  <>
                    <Select
                       label={availabilitySubmission ? "Match existing member" : "Match member"}
                      hideLabel
                      className="min-w-48"
                      value={selectedMemberId}
                      onChange={(memberId) =>
                        setSelectedMemberBySubmission((current) => ({
                          ...current,
                          [submission.submissionId]: String(memberId),
                        }))
                      }
                       options={matchCandidates.map((member) => ({
                        label: (
                          <MemberNameWithIndicator
                            name={memberName(member)}
                            memberId={member.memberId}
                          />
                        ),
                        value: member.memberId,
                        textValue: memberName(member),
                      }))}
                    />
                    <Button
                      variant="secondary"
                      svg={Check}
                      iconSize="sm"
                      padding="px-2 py-1"
                      disabled={!selectedMemberId || isUpdatingThisSubmission}
                      isLoading={
                        submissionUpdatingKey ===
                        submissionActionKey(submission.submissionId, "link")
                      }
                      onClick={() =>
                        void updateSubmission(
                          submission,
                          "applied",
                          selectedMemberId,
                        )
                      }
                    >
                      {availabilitySubmission ? "Apply to member" : "Link to member"}
                    </Button>
                    {!availabilitySubmission ? <Button
                      variant="tertiary"
                      svg={Plus}
                      iconSize="sm"
                      padding="px-2 py-1"
                      disabled={
                        isUpdatingThisSubmission ||
                        !submission.firstName ||
                        !submission.lastName
                      }
                      isLoading={
                        submissionUpdatingKey ===
                        submissionActionKey(submission.submissionId, "create")
                      }
                      onClick={() =>
                        void updateSubmission(
                          submission,
                          "applied",
                          undefined,
                          true,
                        )
                      }
                    >
                      Create member
                    </Button> : null}
                  </>
                ) : null}
                <Button
                  variant="textLink"
                  padding="px-1 py-0.5"
                  disabled={isUpdatingThisSubmission}
                  isLoading={
                    submissionUpdatingKey ===
                    submissionActionKey(submission.submissionId, "dismiss")
                  }
                  onClick={() => void updateSubmission(submission, "dismissed")}
                >
                  Dismiss
                </Button>
              </div>
            ) : null}
            {canEdit && submission.status === "dismissed" ? (
              <div className="border-t border-gray-700 pt-3">
                <Button
                  variant="secondary"
                  svg={Undo2}
                  iconSize="sm"
                  padding="px-2 py-1"
                  disabled={isUpdatingThisSubmission}
                  isLoading={
                    submissionUpdatingKey ===
                    submissionActionKey(submission.submissionId, "restore")
                  }
                  onClick={() => void updateSubmission(submission, "new")}
                >
                  Restore
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

  const renderEditForm = () => (
    <>
      <Input
        label="Name"
        value={draft.name}
        onChange={(name) => setDraft((d) => ({ ...d, name: String(name) }))}
      />
      {editing ? (
        <p className="px-1 text-sm text-gray-300">
          <span className="font-bold">{isAvailabilityFormEditor ? "Responses: " : "Submissions: "}</span>
          {editing.submissionCount || 0}
        </p>
      ) : null}
      <DateRangePicker
        label="Date range"
        value={{ startDate: draft.startDate, endDate: draft.endDate }}
        disabled={editingFormHasIssuedRequests || (!canCalculateServiceDates && (isAvailabilityFormEditor || draft.availabilityServices.length > 0))}
        onChange={({ startDate, endDate }) =>
          updateDraftDates({ startDate, endDate })
        }
      />
      {!canCalculateServiceDates && (isAvailabilityFormEditor || draft.availabilityServices.length > 0) ? (
        <p className="px-1 text-sm text-amber-200" role="note">
          Service dates need the church time zone. You can review this form and edit its wording while date selection is unavailable.
        </p>
      ) : null}
      {editingFormHasIssuedRequests ? (
        <p className="text-sm text-sky-200">This form already has private links or responses. Existing service dates are saved; newly suggested dates will be added when you save.</p>
      ) : null}
      <Input
        label="Response deadline"
        type="date"
        value={draft.responseDeadline || draft.endDate}
        onChange={(responseDeadline) =>
          setDraft((current) => ({ ...current, responseDeadline: String(responseDeadline) }))
        }
      />
      <Checkbox
        label="Open for submissions"
        checked={draft.active}
        onCheckedChange={(active) => setDraft((d) => ({ ...d, active }))}
        labelClassName="text-sm"
      />
      {!isAvailabilityFormEditor ? (
        <EntityMultiSelect
          label="Fields to include"
          description="Choose exactly what people will see on this public form."
          showSearch={false}
          options={INTAKE_FORM_FIELD_OPTIONS.map((field) => ({
            id: field.id,
            label: field.label,
          }))}
          value={draft.enabledFields || []}
          onChange={(enabledFields) =>
            setDraft((current) => ({
              ...current,
              enabledFields:
                enabledFields as TeamIntakeFormPayload["enabledFields"],
            }))
          }
          emptyText="No fields selected."
        />
      ) : null}
      {editingTeamScopeLocked ? (
        <fieldset
          className="min-w-0"
          aria-label="Teams to collect for"
        >
          <legend className="p-1 text-sm font-semibold">
            Teams to collect for ({draft.teamIds.length} selected)
          </legend>
          <p className="mb-2 px-1 text-xs text-gray-400">
            Team selection is locked because availability requests have already been issued.
          </p>
          <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-gray-700 bg-gray-950/60 p-2">
            {draft.teamIds.map((teamId) => {
              const team = teams.find((item) => item.teamId === teamId);
              return (
                <div
                  key={teamId}
                  className="rounded-md border border-cyan-400/60 bg-cyan-400/10 px-2.5 py-2 text-sm text-cyan-50"
                >
                  {team?.name || teamId}
                </div>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <EntityMultiSelect
          label="Teams to collect for"
          description={isAvailabilityFormEditor
            ? "Choose one or more Teams. Availability forms always need an explicit Team scope."
            : "Leave empty to collect for every team. The public form only shows the selected teams' positions, grouped by team."}
          options={teams.filter((team) => !availabilityOnly || managedTeamIds.includes(team.teamId)).map((team) => ({
            id: team.teamId,
            label: team.name,
            archived: Boolean(team.archivedAt),
          }))}
          value={draft.teamIds}
          onChange={updateDraftTeamIds}
          disabled={!canCalculateServiceDates && isAvailabilityFormEditor}
          emptyText="No teams yet."
        />
      )}
      {editingFormHasIssuedRequests ? (
        <p className="text-sm text-gray-300">Availability services: {draft.availabilityServices.map(({ name }) => name).join(", ") || "None"}</p>
      ) : (
        <EntityMultiSelect
          label={isAvailabilityFormEditor ? "Service dates" : "Show services for availability"}
          description={isAvailabilityFormEditor
            ? "Choose upcoming service dates. People will mark whether they are available for each date."
            : "Select services that fall within this form's date range. Combined services appear together, and people will mark one availability date for the group."}
          options={availabilityServiceOptions.map((option) => ({
            id: option.id,
            label: option.label,
            sublabel: option.sublabel,
          }))}
          value={selectedAvailabilityServiceOptionIds}
          disabled={!canCalculateServiceDates}
          onChange={(optionIds) => {
            setPreserveSuggestedOccurrences(false);
            const serviceIds = availabilityServiceOptions
              .filter((option) => optionIds.includes(option.id))
              .flatMap((option) => option.serviceIds);
            setDraft((current) => ({
              ...current,
              availabilityServices: serviceIds.map((serviceId) => {
                const service = services.find(
                  (item) => item.serviceId === serviceId,
                );
                return {
                  serviceId,
                  name: service?.name || "",
                };
              }),
            }));
          }}
          emptyText={!canCalculateServiceDates
            ? "Load the church time zone before choosing service dates."
            :
            draft.startDate && draft.endDate
              ? "No services fall in this date range."
              : "Set the form start and end dates first."
          }
        />
      )}
      <fieldset className="space-y-3">
        <legend className="p-1 text-sm font-semibold">Form wording</legend>
        <p className="px-1 text-xs text-gray-400">
          Customize what people read on the public form. Leave a field blank to
          use the default wording shown below.
        </p>
        <TextArea
          label="Welcome message"
          value={draft.welcomeMessage || ""}
          maxLength={500}
          placeholder={isAvailabilityFormEditor
            ? DEFAULT_TEAM_AVAILABILITY_WELCOME
            : DEFAULT_INTAKE_FORM_COPY.welcome}
          textareaClassName="min-h-16"
          onChange={(welcomeMessage) =>
            setDraft((d) => ({ ...d, welcomeMessage }))
          }
        />
        {!isAvailabilityFormEditor ? <Input
          label="Positions message"
          value={draft.positionsMessage || ""}
          maxLength={500}
          placeholder={DEFAULT_INTAKE_FORM_COPY.positions}
          onChange={(positionsMessage) =>
            setDraft((d) => ({
              ...d,
              positionsMessage: String(positionsMessage),
            }))
          }
        />
        : null}
        <Input
          label={isAvailabilityFormEditor ? "Availability instructions" : "Availability message"}
          value={draft.availabilityMessage || ""}
          maxLength={500}
          placeholder={DEFAULT_INTAKE_FORM_COPY.availability}
          onChange={(availabilityMessage) =>
            setDraft((d) => ({
              ...d,
              availabilityMessage: String(availabilityMessage),
            }))
          }
        />
        {!isAvailabilityFormEditor ? <Input
          label="Notes message"
          value={draft.notesMessage || ""}
          maxLength={500}
          placeholder={DEFAULT_INTAKE_FORM_COPY.notes}
          onChange={(notesMessage) =>
            setDraft((d) => ({ ...d, notesMessage: String(notesMessage) }))
          }
        />
        : null}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-xs text-gray-400">
            Default: {isAvailabilityFormEditor
              ? DEFAULT_TEAM_AVAILABILITY_WELCOME
              : DEFAULT_INTAKE_FORM_COPY.welcome}
          </p>
          <Button
            type="button"
            variant="textLink"
            padding="px-1 py-0.5"
            disabled={!draft.welcomeMessage}
            onClick={() => setDraft((current) => ({ ...current, welcomeMessage: "" }))}
          >
            Reset to default
          </Button>
        </div>
      </fieldset>
      {!loadedDefaults && showingEditForm ? <div role={defaultsError ? "alert" : "status"}>
        {defaultsError || "Loading form defaults..."}
        {defaultsError ? <Button variant="textLink" onClick={() => setDefaultsReload((value) => value + 1)}>Try again</Button> : null}
      </div> : null}
      {showingEditForm && canEdit && loadedDefaults?.canEdit ? <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={savingDefaults} onClick={() => void handleSaveDefaults()}>
          {savingDefaults ? "Saving defaults..." : "Save as default"}
        </Button>
        <Button variant="textLink" disabled={savingDefaults} onClick={() => setDefaultsReload((value) => value + 1)}>Reload defaults</Button>
        <p className="text-xs text-gray-400">Use these settings for future forms. This draft stays unchanged.</p>
      </div> : null}
      {editing && canEdit && !isAvailabilityFormEditor ? (
        <Button
          variant="secondary"
          svg={Clipboard}
          iconSize="sm"
          onClick={() => void copyFormLink(editing)}
        >
          Copy public link
        </Button>
      ) : null}
    </>
  );

  const renderFilteredSubmissionsEmptyState = () => {
    const filterLabel =
      statusFilterOptions.find((option) => option.value === statusFilter)
        ?.label ?? "this filter";

    if (statusFilter === "needs_action") {
      return (
        <div className="space-y-2 text-sm text-gray-300">
          <p>No submissions need action for this form.</p>
          <Button
            variant="textLink"
            padding="px-0 py-0"
            onClick={() => setStatusFilter("all")}
          >
            View all submissions
          </Button>
        </div>
      );
    }

    if (statusFilter === "processed") {
      return (
        <div className="space-y-2 text-sm text-gray-300">
          <p>No processed submissions for this form.</p>
          <Button
            variant="textLink"
            padding="px-0 py-0"
            onClick={() => setStatusFilter("needs_action")}
          >
            View submissions that need action
          </Button>
        </div>
      );
    }

    return (
      <div className="space-y-2 text-sm text-gray-300">
        <p>No submissions match the {filterLabel} filter.</p>
        <Button
          variant="textLink"
          padding="px-0 py-0"
          onClick={() => setStatusFilter("all")}
        >
          View all submissions
        </Button>
      </div>
    );
  };

  const renderRecipientSection = () => {
    if (!activeSelectedForm) return null;
    const allVisibleSelected =
      filteredApplicableMembers.length > 0 &&
      filteredApplicableMembers.every((member) =>
        recipientMemberIds.has(member.memberId),
      );
    const toggleMember = (memberId: string, checked: boolean) => {
      setRecipientMemberIds((current) => {
        const next = new Set(current);
        if (checked) next.add(memberId);
        else next.delete(memberId);
        return next;
      });
    };

    return (
      <section className="space-y-3 rounded-md border border-gray-700 bg-gray-950/60 p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-gray-100">
              {availabilityOnly ? "Personalized availability links" : "Individual links and text messages"}
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-gray-400">
              {availabilityOnly
                ? "Create private links to share, or use Send form to review and send text messages."
                : "For offline sharing or one-off text messages. Use Send form above for the normal invitation workflow."}
            </p>
          </div>
          <Button
            variant="secondary"
            disabled={!canEdit || recipientBusy || recipientMemberIds.size === 0}
            isLoading={recipientBusy}
            onClick={() => void createRecipientRequests()}
          >
            Create {recipientMemberIds.size || ""} private link
            {recipientMemberIds.size === 1 ? "" : "s"}
          </Button>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-400" aria-label="Intake message and response counts">
          <span>Invited <strong className="text-gray-200">{intakeMessageCounts.invited}</strong></span>
          <span>Delivered <strong className="text-gray-200">{intakeMessageCounts.delivered}</strong></span>
          <span>Responded <strong className="text-gray-200">{intakeMessageCounts.responded}</strong></span>
          <span>Waiting for a response <strong className="text-gray-200">{intakeMessageCounts.waiting}</strong></span>
        </div>
        {intakeMessageCounts.failed || intakeMessageCounts.uncertain || (!availabilityOnly && intakeMessageCounts.optedOut) ? (
          <p className="text-xs text-amber-200">{[
            intakeMessageCounts.failed ? `${intakeMessageCounts.failed} failed` : "",
            intakeMessageCounts.uncertain ? `${intakeMessageCounts.uncertain} message${intakeMessageCounts.uncertain === 1 ? "" : "s"} could not be confirmed` : "",
            !availabilityOnly && intakeMessageCounts.optedOut ? `${intakeMessageCounts.optedOut} opted out` : "",
          ].filter(Boolean).join(" · ")}</p>
        ) : null}
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <SearchInput
            label="Search members"
            value={recipientSearch}
            onChange={(value) => setRecipientSearch(String(value))}
          />
          <Button
            variant="textLink"
            padding="px-0 py-2"
            disabled={filteredApplicableMembers.length === 0}
            onClick={() => {
              setRecipientMemberIds((current) => {
                const next = new Set(current);
                filteredApplicableMembers.forEach((member) => {
                  if (allVisibleSelected) next.delete(member.memberId);
                  else next.add(member.memberId);
                });
                return next;
              });
            }}
          >
            {allVisibleSelected ? "Clear visible" : "Select visible"}
          </Button>
        </div>
        {filteredApplicableMembers.length === 0 ? (
          <p className="text-sm text-gray-400">
            No active roster members match this form&apos;s scope.
          </p>
        ) : (
          <div className="space-y-2">
            {filteredApplicableMembers.map((member) => {
              const recipient = recipientByMemberId.get(member.memberId);
              const smsEligibility = smsEligibilityByMemberId?.[member.memberId] || {
                status: member.phoneNumber ? "consent_needed" : "no_mobile",
                eligible: false,
              };
              const latestSmsAttempt = recipient
                ? latestSmsAttemptByRecipientId.get(recipient.recipientId)
                : undefined;
              const recipientIntents = recipient
                ? notificationIntentsByRecipientId.get(recipient.recipientId) || []
                : [];
              const reminderCount = recipientIntents.filter(
                (intent) => intent.intentType === "availability_reminder",
              ).length;
              const latestIntent = recipientIntents[0];
              const latestDeliveryStatus = latestSmsAttempt?.status || latestIntent?.attemptStatus;
              const latestDeliveryOutcome = latestSmsAttempt?.outcome || latestIntent?.attemptOutcome;
              const deliveryStatus = latestDeliveryStatus === "delivered"
                ? "Delivered"
                : latestDeliveryStatus === "failed" ||
                    latestDeliveryStatus === "undelivered" || latestIntent?.status === "failed"
                  ? "Failed"
                  : latestDeliveryOutcome === "unknown" || latestIntent?.status === "unknown"
                    ? "Could not confirm whether this was sent"
                    : latestDeliveryStatus === "pending"
                      ? "Waiting for delivery confirmation"
                      : latestSmsAttempt || latestIntent?.status === "sent"
                        ? "Sent"
                        : "";
              let smsStatus = "Ready to send";
              if (availabilityOnly) {
                smsStatus = deliveryStatus || (smsEligibility.eligible ? "Text message ready" : "Not eligible to receive text messages");
              } else if (recipient?.respondedAt) {
                smsStatus = "Responded";
              } else if (smsEligibility.status === "no_mobile") {
                smsStatus = "No mobile number";
              } else if (smsEligibility.status === "consent_needed") {
                smsStatus = "Text message consent needed";
              } else if (smsEligibility.status === "opted_out") {
                smsStatus = "This phone number opted out";
              } else {
                smsStatus = deliveryStatus || smsStatus;
              }
              const status = recipient?.revokedAt
                ? "Revoked"
                : recipient?.respondedAt
                  ? "Responded"
                  : recipient
                    ? "Waiting"
                    : "Not requested";
              return (
                <div
                  key={member.memberId}
                  className="flex flex-col gap-2 rounded border border-gray-700/70 px-2 py-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <Checkbox
                    label={
                      <MemberNameWithIndicator
                        name={memberName(member)}
                        memberId={member.memberId}
                      />
                    }
                    checked={recipientMemberIds.has(member.memberId)}
                    onCheckedChange={(checked) =>
                      toggleMember(member.memberId, checked)
                    }
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {!availabilityOnly ? <span
                      className={cn(
                        "rounded border px-1.5 py-0.5",
                        status === "Responded"
                          ? "border-emerald-500/40 text-emerald-200"
                          : status === "Revoked"
                            ? "border-red-500/40 text-red-200"
                            : "border-gray-600 text-gray-300",
                      )}
                    >
                      {status}
                    </span> : null}
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5",
                        smsStatus === "Delivered" || smsStatus === "Responded"
                          ? "border-emerald-500/40 text-emerald-200"
                          : smsStatus === "Failed" ||
                              smsStatus === "This phone number opted out"
                            ? "border-red-500/40 text-red-200"
                            : smsStatus === "Ready to send"
                              ? "border-sky-500/40 text-sky-200"
                              : "border-gray-600 text-gray-300",
                      )}
                    >
                      {recipient?.respondedAt
                        ? `Responded ${new Date(recipient.respondedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
                        : `${status} · ${smsStatus}`}
                    </span>
                    {reminderCount > 0 ? <span className="text-gray-400">{reminderCount} reminder{reminderCount === 1 ? "" : "s"}</span> : null}
                    {latestIntent?.status === "unknown" ? <span className="text-amber-200">Could not confirm whether this was sent</span> : null}
                    {recipient && !recipient.revokedAt ? (
                      <>
                        {!availabilityOnly ? <Button
                          variant="textLink"
                          padding="px-0 py-0"
                          disabled={
                            Boolean(recipientActionKey) ||
                            !smsEligibility.eligible ||
                            Boolean(recipient.respondedAt)
                          }
                          isLoading={recipientActionKey === `${recipient.recipientId}:sms`}
                          title={
                            recipient.respondedAt
                              ? "This member has already responded"
                              : smsEligibility.eligible
                              ? "Send this intake request by text message"
                              : smsStatus
                          }
                          onClick={() => void sendRecipientSms(recipient)}
                        >
                          Send text message
                        </Button> : null}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="textLink" isLoading={recipientActionKey === recipient.recipientId}>More</Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)]">
                            <DropdownMenuItem disabled={Boolean(recipientActionKey)} onSelect={() => void getRecipientLink(recipient, { copy: true })}>Copy private link</DropdownMenuItem>
                            <DropdownMenuItem disabled={Boolean(recipientActionKey)} onSelect={() => void getRecipientLink(recipient)}>Open form</DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" disabled={Boolean(recipientActionKey)} onSelect={() => void revokeRecipient(recipient)}>Revoke request</DropdownMenuItem>
                            {recipientIntents.length ? <>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel className="text-xs text-gray-300">Message history</DropdownMenuLabel>
                              <ul className="space-y-1 px-2 pb-1 text-xs text-gray-400">{recipientIntents.map((intent) => <li key={intent.intentId}>{new Date(intent.createdAt).toLocaleDateString()} · {intent.intentType === "availability_reminder" ? "Reminder" : "Form request"} · {messageIntentStatusLabel(intent.status)}{intent.attemptStatus ? ` · ${deliveryAttemptStatusLabel(intent.attemptStatus)}` : ""}</li>)}</ul>
                            </> : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  const renderSubmissionsPanel = (availabilityDetail = false) => (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-gray-400">Submissions for this form</p>
          {selectedFormNeedsActionCount > 0 ? (
            <p className="mt-1 text-xs text-amber-200">
              {selectedFormNeedsActionCount} need
              {selectedFormNeedsActionCount === 1 ? "s" : ""} action
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Hidden on "Processed" so the bulk action only appears when its
              target submissions are visible in the list below. */}
          {canEdit &&
          exactMatchTargets.length > 0 &&
          statusFilter !== "processed" ? (
            <Button
              variant="secondary"
              svg={Check}
              iconSize="sm"
              padding="px-2 py-1"
              disabled={bulkLinking}
              isLoading={bulkLinking}
              onClick={() => setShowBulkLinkConfirm(true)}
            >
              Link {exactMatchTargets.length} exact match
              {exactMatchTargets.length === 1 ? "" : "es"}
            </Button>
          ) : null}
          {selectedFormReviewSubmissions.length > 0 ? (
            <>
              <Button
                variant="textLink"
                padding="px-1 py-0.5"
                onClick={() =>
                  setExpandedSubmissionIds(
                    new Set(
                      filteredSubmissions.map(
                        ({ submissionId }) => submissionId,
                      ),
                    ),
                  )
                }
              >
                Expand all
              </Button>
              <Button
                variant="textLink"
                padding="px-1 py-0.5"
                onClick={() => setExpandedSubmissionIds(new Set())}
              >
                Collapse all
              </Button>
              <Select
                label="Status"
                hideLabel
                className="min-w-40"
                value={statusFilter}
                onChange={(value) =>
                  setStatusFilter(value as SubmissionStatusFilter)
                }
                options={statusFilterOptions}
              />
            </>
          ) : null}
        </div>
      </div>
      {!availabilityDetail && activeSelectedForm?.active && showSendForm ? (
        <AvailabilityFormSendFlow
          key={`${churchId}:${activeSelectedForm.formId}`}
          churchId={churchId}
          form={activeSelectedForm}
          members={members}
          positions={positions}
          teams={teams}
          recipients={intakeRecipients}
          eligibilityByMemberId={smsEligibilityByMemberId}
          notificationIntents={formNotificationIntents}
          smsDeliveryAttempts={smsDeliveryAttempts}
          historyLoaded={messageHistoryFormId === activeSelectedForm.formId}
          historyError={messageHistoryError?.formId === activeSelectedForm.formId ? messageHistoryError.message : ""}
          onRetryHistory={() => refreshFormMessageState(activeSelectedForm.formId)}
          onBatchUpdated={handleAvailabilityBatchUpdated}
          onClose={() => setShowSendForm(false)}
        />
      ) : null}
      {!availabilityDetail ? renderRecipientSection() : null}
      {allSubmissionBlockouts.length > 0 || allSubmissionNotes.length > 0 ? (
        <div className="rounded-md border border-gray-700 bg-gray-950/60 px-3 pb-3">
          {allSubmissionBlockouts.length > 0 ? (
            <ReviewQueueCollapsibleSection
              title="All blockout dates"
              summary={`${allSubmissionBlockouts.length} ${allSubmissionBlockouts.length === 1 ? "person" : "people"}`}
            >
              <ul className="space-y-1 text-gray-300">
                {allSubmissionBlockouts.map((entry) => (
                  <li key={entry.submissionId}>
                    <span className="font-semibold">{entry.name}: </span>
                    {entry.labels.join("; ")}
                  </li>
                ))}
              </ul>
            </ReviewQueueCollapsibleSection>
          ) : null}
          {allSubmissionNotes.length > 0 ? (
            <ReviewQueueCollapsibleSection
              title="All notes"
              summary={`${allSubmissionNotes.length} note${allSubmissionNotes.length === 1 ? "" : "s"}`}
            >
              <ul className="space-y-2 text-gray-300">
                {allSubmissionNotes.map((entry) => (
                  <li key={entry.submissionId}>
                    <span className="font-semibold">{entry.name}: </span>
                    <span className="whitespace-pre-wrap">{entry.notes}</span>
                  </li>
                ))}
              </ul>
            </ReviewQueueCollapsibleSection>
          ) : null}
        </div>
      ) : null}
      <div className="space-y-3">
        {selectedFormReviewSubmissions.length === 0 ? (
          <p className="text-sm text-gray-300">No submissions yet.</p>
        ) : filteredSubmissions.length === 0 ? (
          renderFilteredSubmissionsEmptyState()
        ) : (
          filteredSubmissions.map(renderSubmissionCard)
        )}
      </div>
      <Modal
        isOpen={showBulkLinkConfirm}
        onClose={() => setShowBulkLinkConfirm(false)}
        title="Link exact matches?"
        size="sm"
      >
        <div className="space-y-3 text-sm text-gray-200">
          <p>
            This links {exactMatchTargets.length} submission
            {exactMatchTargets.length === 1 ? "" : "s"} to the member with the
            same name:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-gray-300">
            {exactMatchTargets.map(({ submission, member }) => (
              <li key={submission.submissionId}>
                <MemberNameWithIndicator
                  name={memberName(member)}
                  memberId={member.memberId}
                />
              </li>
            ))}
          </ul>
          <p>Linked submissions move to Processed.</p>
        </div>
        <div className="mt-6 flex w-full gap-3">
          <Button
            className="flex-1 justify-center"
            type="button"
            variant="tertiary"
            onClick={() => setShowBulkLinkConfirm(false)}
          >
            Cancel
          </Button>
          <Button
            className="flex-1 justify-center"
            type="button"
            variant="secondary"
            onClick={() => void bulkLinkExactMatches()}
          >
            Link members
          </Button>
        </div>
      </Modal>
    </>
  );

  if (!showingEditForm && activeSelectedForm && isAvailabilityFocusedForm(activeSelectedForm)) {
    // Legacy forms can store service selections without an occurrence snapshot.
    // This read projection does not change their purpose or saved fields.
    const workspaceForm = activeSelectedForm.availabilityOccurrences?.length || !canCalculateServiceDates
      ? activeSelectedForm
      : {
          ...activeSelectedForm,
          availabilityOccurrences: generateScheduleOccurrences({
            services,
            serviceIds: (activeSelectedForm.availabilityServices || []).map(({ serviceId }) => serviceId),
            startDate: activeSelectedForm.startDate,
            endDate: activeSelectedForm.endDate,
            timeZone: serviceTimeZone,
          }),
        };
    const persistedOccurrences = activeSelectedForm.availabilityOccurrences || [];
    const retainedOccurrenceIds = new Set(omitRedundantGroupedMemberOccurrences(
      persistedOccurrences,
      services,
      serviceTimeZone,
    ).map(({ occurrenceId }) => occurrenceId));
    const groupedMemberOccurrencesForReview: TeamIntakeAvailabilityOccurrence[] = persistedOccurrences
      .filter(({ occurrenceId }) => !retainedOccurrenceIds.has(occurrenceId));
    const rows = getAvailabilityFormProgress({
      members: applicableMembers, positions, teams, recipients: selectedFormRecipients,
      eligibilityByMemberId: smsEligibilityByMemberId, notificationIntents: formNotificationIntents,
      smsDeliveryAttempts, form: activeSelectedForm, intentType: "availability_request",
    }, availabilityResponses, selectedFormSubmissions);
    const createPersonalLink = async (memberId: string) => {
      if (!canEdit || recipientBusy || recipientActionKey) return;
      const requestedChurchId = churchId;
      const requestedFormId = activeSelectedForm.formId;
      setRecipientBusy(true);
      try {
        const response = await createTeamIntakeRecipients(requestedChurchId, requestedFormId, [memberId]);
        if (!messageStateMountedRef.current || churchIdRef.current !== requestedChurchId || activeSelectedFormIdRef.current !== requestedFormId) return;
        response.recipients.forEach(onRecipientSaved);
        showToast("Personal link created. Use the recipient menu to copy it.", "success");
      } catch (error) {
        if (churchIdRef.current === requestedChurchId && activeSelectedFormIdRef.current === requestedFormId) showApiErrorToast(showToast, error, "Could not create this personal link.");
      } finally { setRecipientBusy(false); }
    };
    const refreshAvailability = async () => {
      if (refreshingAvailability || availabilityRefreshing) return;
      setRefreshingAvailability(true);
      refreshFormMessageState(activeSelectedForm.formId);
      try { await onAvailabilityRefresh?.(); }
      catch (error) { showApiErrorToast(showToast, error, "Could not refresh availability. Try again."); }
      finally { setRefreshingAvailability(false); }
    };
    return <div className={`${teamsManagerPageRootClassName} max-lg:min-h-fit max-lg:flex-none`}>
      <AvailabilityFormWorkspace
        key={`${churchId}:${activeSelectedForm.formId}`}
        rows={rows}
        canEdit={canEdit}
        canCopyGeneralLink={canEdit && !availabilityOnly}
        linkBusy={recipientBusy || Boolean(recipientActionKey)}
        serviceTimeZone={serviceTimeZone}
        groupedMemberOccurrencesForReview={groupedMemberOccurrencesForReview}
        sendOpen={showSendForm}
        onSend={openSendForm}
        onEdit={() => openFormEditor(activeSelectedForm)}
        onBack={handlePanelBack}
        onCopyGeneralLink={() => copyFormLink(activeSelectedForm)}
        onRefresh={() => void refreshAvailability()}
        refreshing={refreshingAvailability || availabilityRefreshing}
        refreshError={availabilityRefreshError}
        recipientActions={{
          onCreateLink: (memberId) => void createPersonalLink(memberId),
          onCopyLink: (recipient) => void getRecipientLink(recipient, { copy: true }),
          onOpenLink: (recipient) => void getRecipientLink(recipient),
          onRevoke: (recipient) => void revokeRecipient(recipient),
        }}
        sendFlowProps={{
          churchId, form: workspaceForm, members, positions, teams, recipients: intakeRecipients,
          eligibilityByMemberId: smsEligibilityByMemberId, notificationIntents: formNotificationIntents,
          smsDeliveryAttempts, historyLoaded: messageHistoryFormId === activeSelectedForm.formId,
          historyError: messageHistoryError?.formId === activeSelectedForm.formId ? messageHistoryError.message : "",
          onRetryHistory: () => refreshFormMessageState(activeSelectedForm.formId),
          privacySafe: availabilityOnly, onBatchUpdated: handleAvailabilityBatchUpdated,
          onClose: () => setShowSendForm(false),
        }}
        submissionReview={!availabilityOnly && selectedFormReviewSubmissions.length ? <details className="mt-5 border-t border-gray-700 pt-3"><summary className="cursor-pointer text-sm text-gray-300">{activeSelectedForm.purpose === "team_availability" ? "Review availability link responses" : "Review intake submissions"} ({selectedFormReviewSubmissions.length})</summary><div className="mt-4 space-y-3">{renderSubmissionsPanel(true)}</div></details> : null}
      />
    </div>;
  }

  return (
    <div className={teamsManagerPageRootClassName}>
      <CreatePanel
        open={panelOpen}
        onOpenCreate={openCreate}
        canEdit={canEdit}
        title={panelTitle}
        sectionTitle={availabilityOnly ? "Availability" : "Intake forms"}
        description={availabilityOnly
          ? "Collect Team availability for upcoming services."
          : "Share intake forms and review submissions."}
        createLabel={availabilityOnly ? "Create availability form" : "Create intake form"}
        formHeaderActions={
          panelOpen ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="tertiary"
                svg={ArrowLeft}
                iconSize="sm"
                padding="px-2 py-1"
                onClick={handlePanelBack}
              >
                Back
              </Button>
              {activeSelectedForm?.active && !showingEditForm && canEdit ? (
                <>
                  <Button variant="secondary" padding="px-2 py-1" onClick={openSendForm}>
                    Send form
                  </Button>
                  <Button
                    variant="tertiary"
                    svg={Pencil}
                    iconSize="sm"
                    padding="px-2 py-1"
                    onClick={() => openFormEditor(activeSelectedForm)}
                  >
                    Edit
                  </Button>
                </>
              ) : null}
            </div>
          ) : null
        }
        list={
          <>
            {listHeader}
            {canEdit && !loadedDefaults ? <div className="mb-3 text-sm" role={defaultsError ? "alert" : "status"}>
              {defaultsError || "Loading form defaults..."}
              {defaultsError ? <Button variant="textLink" onClick={() => setDefaultsReload((value) => value + 1)}>Try again</Button> : null}
            </div> : null}
            {lastCreatedPublicUrl && canEdit && !availabilityOnly && !panelOpen ? (
              <div className="mb-3 rounded-md border border-emerald-400/40 bg-emerald-950/30 p-3 text-sm text-emerald-100">
                <p className="font-semibold">New public link ready.</p>
                <Button
                  className="mt-2"
                  variant="secondary"
                  svg={Clipboard}
                  iconSize="sm"
                  onClick={() => void copyPublicUrl(lastCreatedPublicUrl)}
                >
                  Copy public link
                </Button>
              </div>
            ) : null}
            {upcomingAvailabilitySuggestions?.length && !panelOpen && canEdit ? (
              <div className="mb-4 space-y-2" aria-label="Upcoming availability suggestions">
                {upcomingAvailabilitySuggestions.map((suggestion, index) => {
                  const teamNames = suggestion.teamIds.map((teamId) => teams.find((team) => team.teamId === teamId)?.name || teamId);
                  const teamLabel = suggestion.teamIds.length === 0 ? "All teams" : teamNames.join(", ");
                  const isReview = suggestion.kind === "review";
                  return (
                    <section key={`${suggestion.kind}:${("formId" in suggestion ? suggestion.formId : "") || suggestion.teamIds.join("|")}:${suggestion.startDate}:${index}`} className="flex flex-col gap-2 rounded-md border border-sky-700/60 bg-sky-950/25 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between" aria-label={`${teamLabel} availability`}>
                      <div className="min-w-0 text-sm">
                        <p className="font-medium text-sky-100">
                          {isReview ? `${suggestion.name} needs review` : `Availability needed for ${teamLabel}`}
                        </p>
                        <p className="text-gray-300">
                          {isReview
                            ? `This form is ${suggestion.reason} for ${teamLabel} · ${formatPlainDateRangeLabel(suggestion.startDate, suggestion.endDate)} · ${suggestion.occurrenceCount} upcoming ${suggestion.occurrenceCount === 1 ? "date" : "dates"} affected. Review it before creating another request.`
                            : `${formatPlainDateRangeLabel(suggestion.startDate, suggestion.endDate)} · ${suggestion.occurrenceCount} upcoming ${suggestion.occurrenceCount === 1 ? "date" : "dates"} missing`}
                        </p>
                      </div>
                      <Button variant="secondary" className="w-full shrink-0 justify-center sm:w-auto" onClick={() => openUpcomingAvailabilityDraft(suggestion)}>Review form</Button>
                    </section>
                  );
                })}
              </div>
            ) : null}
            {forms.length === 0 ? (
              <p className="text-sm text-gray-300">{availabilityOnly ? "No availability forms yet." : "No intake forms yet."}</p>
            ) : null}
            {forms.length > 0 && visibleForms.length === 0 ? (
              <p className="text-sm text-gray-300">{availabilityOnly ? "No availability forms match this date range." : "No intake forms match this date range."}</p>
            ) : null}
            {visibleForms.map((form) => (
              <EntityRow
                key={form.formId}
                title={form.name}
                showChevron={false}
                headerBadge={<IntakeFormStatusBadge active={form.active} />}
                headerBadgePlacement="top-end"
                actionsPlacement="footer-end"
                details={
                  form.active ? (
                    <IntakeFormDetails
                      startDate={form.startDate}
                      endDate={form.endDate}
                      submissionCount={form.submissionCount || 0}
                      countLabel={availabilityOnly ? "Responses" : "Submissions"}
                    />
                  ) : undefined
                }
                note={
                  form.active
                    ? [
                        describeTeamScope(form.teamIds || []),
                        form.availabilityOccurrences?.length
                          ? `${form.availabilityOccurrences.length} availability dates`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined
                }
                archived={Boolean(form.archivedAt)}
                actions={
                  form.active && canEdit && !availabilityOnly ? (
                    <Button
                      variant="tertiary"
                      svg={Clipboard}
                      iconSize="sm"
                      padding="px-2 py-1"
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyFormLink(form);
                      }}
                    >
                      Copy link
                    </Button>
                  ) : null
                }
                canEdit={canEdit || isAvailabilityFocusedForm(form)}
                onTitleClick={() => {
                  if (selectedForm?.formId === form.formId) return;
                  requestDiscardAction(() => openFormSubmissions(form));
                }}
              />
            ))}
          </>
        }
        formFooter={
          showingEditForm ? (
            <FormActionButtons
              pinFooter
              entityLabel="form"
              isCreate={!editing}
              isSaving={saving}
              onSave={() => void submit()}
              onCancel={cancelFormEdit}
              hasPendingChanges={hasPendingChanges}
              disabled={!canEdit || saving}
            />
          ) : undefined
        }
      >
        {showingEditForm
          ? renderEditForm()
          : activeSelectedForm
            ? renderSubmissionsPanel()
            : null}
      </CreatePanel>
      {recipientSmsPreview ? <SmsConfirmationModal
        isOpen
        recipientName={recipientSmsPreview.recipientName}
        recipientMemberId={recipientSmsPreview.recipient?.memberId}
        phoneNumberSnapshot={recipientSmsPreview.phoneNumberSnapshot}
        message={recipientSmsPreview.message}
        segmentCount={recipientSmsPreview.segmentCount}
        onCancel={cancelRecipientSms}
        onSend={() => void confirmRecipientSms()}
      /> : null}
    </div>
  );
};

export default IntakeManager;
