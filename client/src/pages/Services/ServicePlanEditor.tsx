import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type UIEvent } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  LayoutTemplate,
  LocateFixed,
  Maximize2,
  Mail,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Radio,
  Redo2,
  RefreshCw,
  Search,
  Share2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  Button,
  ButtonGroup,
  ButtonGroupItem,
} from "../../components/Button";
import Checkbox from "../../components/Checkbox/Checkbox";
import DebouncedInput from "../../components/DebouncedInput/DebouncedInput";
import Input from "../../components/Input/Input";
import Select from "../../components/Select/Select";
import TimePicker from "../../components/TimePicker/TimePicker";
import ServicePlanRolePickerContent, {
  servicePlanRoleOptionDisplayLabel,
} from "../../components/ServicePlanRolePickerContent";
import NotesFilterIndicator from "../../components/NotesFilterIndicator/NotesFilterIndicator";
import {
  ServicePlanNotesFilterMenuContent,
  ServicePlanNotesMenuItem,
} from "../../components/ServicePlanNotesMenu/ServicePlanNotesMenu";
import { usePageFind } from "../../components/PageFind/PageFind";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  lineTabsListShellClassName,
  lineTabsTriggerSmClassName,
} from "@/components/ui/tabs";
import { cn } from "@/utils/cnHelper";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useChurchServiceTimeZone } from "../../context/churchServiceTimeZone";
import { useChurchBibleVersion } from "../../context/churchBibleVersion";
import { useToast } from "../../context/toastContext";
import { usePageFullscreen } from "../../hooks/usePageFullscreen";
import { useDispatch, useSelector } from "../../hooks";
import { broadcastItemUpdate } from "../../store/store";
import { getYouTubeVideoReference } from "../../utils/youtube";
import { loadSong, saveSong, songToLibraryProjection } from "../../utils/songPersistence";
import type { DBItem } from "../../types";
import { applyItemDocumentChange } from "../../store/allDocsSlice";
import {
  getServicePlan,
  getServicePlanAssignmentHistory,
  getServicePlanMicrophones,
  getServiceEquipment,
  listServicePlanTemplates,
  publishServicePlan,
  saveServicePlan,
  saveServicePlanAssignmentHistory,
  sendServicePlanShareEmail,
  unpublishServicePlan,
  updateServicePlanPublicLive,
  AuthApiError,
  type YouTubeSearchResult,
  type ServicePlanPublicUrls,
  type ServicePlanShareVersion,
} from "../../api/auth";
import { showApiErrorToast } from "../../utils/apiErrorToast";
import { keepElementInView } from "../../utils/generalUtils";
import { serverNow } from "../../utils/serverTime";
import useFollowLiveScroll from "../../hooks/useFollowLiveScroll";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import AnimateCollapse, {
  ANIMATE_COLLAPSE_DURATION_MS,
} from "../../components/AnimateCollapse/AnimateCollapse";
import { useSyncOnReconnect } from "../../hooks/useSyncOnReconnect";
import { getServicePlanKey } from "../../utils/servicePlanKeys";
import {
  calendarDateInTimeZone,
  formatOccurrenceRowLabel,
  getSharedOccurrenceTiming,
  isOccurrenceOnCalendarDay,
} from "../../utils/teamScheduleOccurrences";
import { memberName } from "../Teams/teamsUtils";
import TeamEquipmentPanel from "../Teams/pages/TeamEquipmentPanel";
import {
  getTeamEquipmentRows,
  type TeamsAssignmentSummaryRow,
} from "../Teams/pages/teamsAssignmentsSummary";
import {
  getServicePlanningImportDataFromUrl,
  type ServicePlanningImportData,
} from "../../containers/Overlays/eventParser";
import {
  buildServicePlanSectionsFromImport,
  buildServicePlanSourceImport,
} from "./servicePlanFromImport";
import { parsePlanningCenterPdfText } from "./planningCenterPdfParser";
import { extractTextFromPdfFile } from "./extractPdfText";
import PlanningCenterAccountImportFields from "./PlanningCenterAccountImportFields";
import {
  getPlanningCenterPlanImport,
  listPlanningCenterPlansForDate,
  listPlanningCenterServiceTypes,
  type PlanningCenterPlanSummary,
} from "../../api/planningCenter";
import {
  DEFAULT_SERVICE_PLANNING_REFRESH_OPTIONS,
  getNewServicePlanImportAmbiguityIds,
  preparePlanningCenterPdfImport,
  refreshServicePlanFromImport,
  type ServicePlanningRefreshOptions,
} from "./servicePlanImportSync";
import ServicePlanImportReviewWindow from "./ServicePlanImportReviewWindow";
import ServicePlanAmbiguityReview from "./ServicePlanAmbiguityReview";
import {
  applySelectedServicePlanImportChanges,
  summarizeServicePlanImport,
  type ServicePlanImportSummary,
} from "./servicePlanImportSummary";
import ServicePlanTemplateModal, {
  type ServicePlanTemplateModalMode,
} from "./ServicePlanTemplateModal";
import type { ServicePlanTemplateResource } from "./servicePlanTemplateResource";
import ServicePlanEmailModal, {
  type ServicePlanEmailDraft,
} from "./ServicePlanEmailModal";
import {
  formatPlanStartTimeDisplay,
  servicePlanElementDomId,
  type ServicePlanRoleNoteOption,
  type ServicePlanTeamNoteOption,
} from "./ServicePlanElementRow";
import { servicePlanImportAmbiguityShouldQueue } from "./servicePlanningTitleClassifier";
import {
  isValidPlanningCenterId,
  planningCenterPlanCandidateKey,
  resolvePlanningCenterPlanCandidates,
} from "./planningCenterDiscovery";
import ServicePlanSectionList, {
  servicePlanSectionDomId,
  type ServicePlanSelection,
} from "./ServicePlanSectionList";
import ServicePlanSetlist from "./ServicePlanSetlist";
import ServicePlanLibraryPicker from "./ServicePlanLibraryPicker";
import ViewSongSectionsDrawer from "../../components/SongSections/ViewSongSectionsDrawer";
import ViewPlainLyricsDrawer from "../../components/SongSections/ViewPlainLyricsDrawer";
import {
  applyPlanAnchorStartTime,
  type ServicePlanTimingSource,
} from "./servicePlanTimingUtils";
import {
  getServicePlanLiveProgress,
  getServicePlanLiveStartedAt,
  isServicePlanLiveOverridden,
  isServicePlanManualLive,
  isServicePlanTimelineAdjusted,
} from "./servicePlanLive";
import {
  isServicePlanUpdatedEvent,
  useTeamsLiveSync,
} from "../Teams/hooks/useTeamsLiveSync";
import {
  isMatchingServicePlanWrite,
  useServicePlanAutosave,
} from "./useServicePlanAutosave";
import {
  useServicePlanDraftHistory,
  type ServicePlanDraftSnapshot,
} from "./useServicePlanDraftHistory";
import ServicePlanConflictDialog from "./ServicePlanConflictDialog";
import ConfirmDialog from "../../components/Modal/ConfirmDialog";
import { shareIdFromPublicServiceUrl } from "../shareIdFromPublicServiceUrl";
import { getPublicServiceFlow } from "../../services/serviceFlowApi";
import { exportWorshipSyncPlan, importWorshipSyncPlan, publicServiceFlowToSections } from "./servicePlanNativeTransfer";
import { mergeServicePlan, applyServicePlanMergeChoices, type ServicePlanMergeResult } from "./servicePlanMerge";
import { clearServicePlanRecoveryDraft, readServicePlanRecoveryDraft, saveServicePlanRecoveryDraft } from "./servicePlanRecovery";
import { logAuthDiagnostic } from "../../utils/authDiagnostics";
import {
  readServicePublicNotesTeam,
  writeServicePublicNotesTeam,
} from "../servicePublicNotesTeam";
import {
  readServicePlanHideNotes,
  readServicePlanImportSource,
  readServicePlanTemplateHistory,
  rememberServicePlanTemplate,
  writeServicePlanHideNotes,
  writeServicePlanImportSource,
} from "./servicePlanViewPreferences";
import { resolvePrimaryServicePlanTemplate } from "./servicePlanTemplateResolution";
import type {
  TeamRosterMember,
  TeamPosition,
  TeamRecord,
  TeamScheduleOccurrence,
  TeamService,
} from "../../api/authTypes";
import type {
  ServicePlan,
  ServicePlanImportSource,
  ServicePlanPayload,
  ServicePlanSection,
  ServicePlanSongReference,
  ServicePlanSourceImport,
  ServicePlanMicrophone,
  ServicePlanMicrophoneAudience,
  ServiceEquipment,
  ServicePlanTemplate,
} from "../../types/servicePlan";
import {
  getServicePlanElementAssignees,
  getServicePlanElementAssigneeNames,
  getServicePlanElementSongRefs,
} from "../../types/servicePlan";
import {
  addElement,
  addSection,
  cloneSectionsFromTemplate,
  createEmptyServicePlanSections,
  replaceMatchingPendingSongReferences,
  resolveServicePlanAddTarget,
} from "./servicePlanDraftUtils";
import { resolveServicePlanSongRefs } from "./servicePlanSongResolution";
import {
  collectServicePlanRoleNoteOptions,
  collectServicePlanTeamNoteLabels,
  collectServicePlanTeamNoteOptions,
} from "./servicePlanNoteOptions";
import { roleNoteMatchesServicePlanTeam } from "./servicePlanRoleNoteTeam";

const SERVICE_PLAN_LIST_SCROLL_ID = "service-plan-list";
const SERVICE_PLAN_HEADER_TOP_THRESHOLD = 2;

const servicePlanTimingContentKey = (sections: ServicePlanSection[] | null | undefined) =>
  JSON.stringify(
    (sections || []).map((section) => [
      section.id,
      section.elements.map((element) => [
        element.id,
        element.startTime,
        element.durationSeconds,
        element.durationMinutes,
      ]),
    ]),
  );

const getServicePlanLiveItem = (container: HTMLElement, itemId: string) => {
  const item = document.getElementById(servicePlanElementDomId(itemId));
  return item instanceof HTMLElement && container.contains(item) ? item : null;
};

const isServicePlanLiveItemReady = (item: HTMLElement, container: HTMLElement) => {
  if (item.closest('[aria-hidden="true"]')) return false;
  for (let ancestor = item.parentElement; ancestor && ancestor !== container; ancestor = ancestor.parentElement) {
    if (ancestor.getAnimations?.().some((animation) => animation.playState === "running")) return false;
  }
  const itemRect = item.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  return itemRect.width > 0 && itemRect.height > 0
    && containerRect.width > 0 && containerRect.height > 0;
};

const isServicePlanLiveItemVisible = (item: HTMLElement, container: HTMLElement) => {
  const itemRect = item.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const viewportTop = containerRect.top + container.clientTop;
  const viewportBottom = viewportTop + (container.clientHeight || containerRect.height);
  return itemRect.bottom > viewportTop && itemRect.top < viewportBottom;
};

const centerServicePlanLiveItem = (item: HTMLElement, container: HTMLElement) =>
  keepElementInView({ child: item, parent: container, shouldScrollToCenter: true });

const ALL_TEAMS_FILTER_VALUE = "__everyone__";

const SERVICE_PLAN_IMPORT_SOURCE_OPTIONS = [
  { value: "worshipSync", label: "WorshipSync" },
  { value: "servicePlanning", label: "Service Planning" },
  { value: "planningCenter", label: "Planning Center account" },
  { value: "planningCenterPdf", label: "Planning Center PDF" },
];

const servicePlanImportSourceLabel = (source: ServicePlanImportSource): string => {
  if (source === "worshipSync") return "WorshipSync";
  if (source === "planningCenterPdf") return "Planning Center PDF";
  if (source === "planningCenter") return "Planning Center";
  return "Service Planning";
};

const parseImportSourceValue = (value: string): ServicePlanImportSource => {
  if (value === "worshipSync") return "worshipSync";
  if (value === "planningCenterPdf") return "planningCenterPdf";
  if (value === "planningCenter") return "planningCenter";
  return "servicePlanning";
};
/** Live-row tracking needs second resolution; nothing else here does. */
const LIVE_CLOCK_ACTIVE_MS = 1_000;
/** Enough to catch midnight rollover and the service window opening. */
const LIVE_CLOCK_IDLE_MS = 30_000;
const SERVICE_PLAN_PAUSE_ICON_COLOR = "#fbbf24";
const SERVICE_PLAN_RESUME_ICON_COLOR = "#4ade80";
const SERVICE_PLAN_SCHEDULE_ICON_COLOR = "#22d3ee";

const ServicePlanSkeleton = () => (
  <div
    className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden"
    role="status"
    aria-live="polite"
    aria-busy="true"
    aria-label="Loading service plan"
  >
    {Array.from({ length: 3 }, (_, sectionIndex) => (
      <section
        key={sectionIndex}
        className="overflow-hidden rounded-lg border border-gray-700 bg-gray-900/60"
      >
        <div className="flex items-center gap-3 border-b border-gray-700 bg-gray-800/70 px-3 py-2">
          <div className="h-4 w-4 animate-pulse rounded bg-white/10" />
          <div className="h-4 w-40 animate-pulse rounded bg-white/10" />
        </div>
        <div className="flex flex-col divide-y divide-gray-800">
          {Array.from({ length: sectionIndex === 0 ? 3 : 2 }, (_, rowIndex) => (
            <div key={rowIndex} className="flex items-center gap-3 px-3 py-3">
              <div className="h-3 w-12 animate-pulse rounded bg-white/10" />
              <div className="h-4 flex-1 animate-pulse rounded bg-white/10" />
              <div className="h-3 w-20 animate-pulse rounded bg-white/10" />
            </div>
          ))}
        </div>
      </section>
    ))}
  </div>
);

type ServicePlanImportPreview = {
  currentSections: ServicePlanSection[];
  sections: ServicePlanSection[];
  importedSections: ServicePlanSection[];
  sourceImport: ServicePlanSourceImport;
  summary: ServicePlanImportSummary;
  recalculateTimeline: boolean;
  timelineAnchorStartTime: string;
  editorIdentity: string;
  draftVersion: number;
  baseRevision: number;
  scopeKey: string;
  sourceFingerprint?: string;
  suggestionKey?: string;
  allowSourceLinkOnly: boolean;
};

type PlanningCenterSuggestion = {
  key: string;
  dismissalKey: string;
  scopeKey: string;
  editorIdentity: string;
  draftVersion: number;
  baseRevision: number;
  kind: "checking" | "upToDate" | "available" | "ambiguous" | "updates" | "unavailable";
  serviceTypeId?: string;
  planId?: string;
  candidate?: PlanningCenterPlanSummary;
  candidates?: PlanningCenterPlanSummary[];
  preview?: ServicePlanImportPreview;
  message?: string;
};

type ServicePlanEditorTab = "plan" | "setlist" | "equipment" | "serving";

const formatAdjustedTimelineTime = (timeMs: number, timezone: string): string =>
  new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  }).format(new Date(timeMs));

const formatAdjustedPlanStartTime = (timeMs: number, timezone: string): string =>
  formatPlanStartTimeDisplay(new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: timezone,
  }).format(new Date(timeMs)));

const formatServicePlanEmailDate = (startsAt: string, timezone?: string) => {
  if (!timezone) return "Date unavailable";
  const parsed = new Date(startsAt);
  if (Number.isNaN(parsed.getTime())) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: timezone,
    }).format(parsed);
  } catch {
    return "Date unavailable";
  }
};

const isValidServiceTimeZone = (timeZone: string | null | undefined) => {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
};

const urlsFromPublishResult = (result: {
  publicUrl: string;
  teamPublicUrl?: string;
  generalPublicUrl?: string;
  currentTeamPublicUrl?: string;
  currentGeneralPublicUrl?: string;
}): ServicePlanPublicUrls => {
  const team = result.teamPublicUrl || result.publicUrl;
  return {
    team,
    general: result.generalPublicUrl || team,
    currentTeam: result.currentTeamPublicUrl,
    currentGeneral: result.currentGeneralPublicUrl,
  };
};

/**
 * The occurrence's wall-clock HH:mm *in the plan's own timezone*. Element start
 * times are stored as bare wall-clock strings and rendered to viewers in the
 * plan's timezone, so seeding them from the editor's browser zone would put an
 * operator working from another timezone an hour or more out.
 */
const occurrenceLocalTime = (iso: string, timeZone: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    // An unusable stored zone shouldn't block seeding a time.
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }
};

type ServicePlanEditorProps = {
  /** The service this plan belongs to (already chosen by the Plans list). */
  service: TeamService;
  /** The specific dated occurrence being planned (already chosen by the
   * Plans list) — this editor no longer picks a service/date itself. */
  occurrence: TeamScheduleOccurrence;
  /** Roster, for "Assigned to" suggestions (members + free-text history —
   * not roster-linked/position-ranked; see ServicePlanElementRow). */
  members: TeamRosterMember[];
  /** Roles available for role-specific operational notes. */
  positions?: TeamPosition[];
  teams?: TeamRecord[];
  /** Scheduled team holders for church equipment on this occurrence. */
  scheduledEquipmentHolders?: ReadonlyMap<string, string[]>;
  /** Whether projected holders reflect the loaded schedule data. */
  scheduledEquipmentStatus?: "ready" | "loading" | "unavailable";
  /** Schedule-derived rows shown under linked plan items. */
  scheduledAssignmentRows?: TeamsAssignmentSummaryRow[];
  onOpenScheduledAssignment?: (row: TeamsAssignmentSummaryRow) => void;
  /**
   * Day-level microphone/IEM allocation for this occurrence's scheduled roles.
   * The schedule remains authoritative; this is only the editor's equipment
   * view of those existing assignment maps.
   */
  teamEquipment?: {
    /** Every assignment row for this occurrence; filtered here by capability. */
    rows: TeamsAssignmentSummaryRow[];
    /**
     * Whether `rows` is the whole picture. Schedules outside the bootstrap's
     * hydration window arrive without their cells, and "no scheduled roles"
     * would otherwise be shown for a date whose roster simply isn't loaded.
     */
    assignmentsStatus?: "ready" | "loading" | "unavailable";
    /** Slot key (`scheduleId:occurrenceId:columnKey`) currently saving. */
    savingMicrophoneSlot?: string | null;
    savingIemSlot?: string | null;
    onMicrophoneChange: (
      row: TeamsAssignmentSummaryRow,
      microphoneIds: string[],
    ) => void;
    onIemChange: (row: TeamsAssignmentSummaryRow, iemIds: string[]) => void;
  };
  canEdit: boolean;
  /** Current-service controller surfaces already show live status elsewhere. */
  showSummary?: boolean;
  /** Reclaim running-order space in the live workspace when no footer action is needed. */
  hideIdleViewFooter?: boolean;
  /** When set, renders a shared editor chrome with back control + title. */
  onBack?: () => void;
  backLabel?: string;
  /**
   * Adjacent-plan navigation for the Plans list chrome. When provided, the
   * header shows previous/next controls; omit a callback to disable that side.
   */
  planNavigation?: {
    onPrevious?: () => void;
    onNext?: () => void;
  };
  /** Who's serving content shown as a fourth workspace tab below 1024px. */
  mobileServingContent?: ReactNode;
  /** Initial workspace tab, used when returning from the mobile serving roster. */
  initialTab?: ServicePlanEditorTab;
  /** Whether this entry point should open the plan in edit mode. */
  initialEditing?: boolean;
  /**
   * Lets a surface that picked the occurrence itself — the Controller
   * workspace, which has no Plans list to go back to — offer that switch from
   * the plan actions menu. Options are pre-labelled by the caller.
   */
  occurrenceSwitcher?: {
    options: { occurrenceId: string; label: string }[];
    onSelect: (occurrenceId: string) => void;
  };
  /** Sends the already-loaded/drafted timing source to an embedded surface. */
  onPlanTimingChange?: (source: ServicePlanTimingSource | null) => void;
  /** Optional shared catalog; omitted by standalone Services callers. */
  templateResource?: ServicePlanTemplateResource;
};

type ServicePlanTimingMetadata = Pick<
  ServicePlan,
  "planKey" | "startsAt" | "timezone" | "publicLive"
>;

/**
 * Build or import a service's order-of-service plan for one dated occurrence,
 * then edit every element freely. This is a separate planning document
 * (Firestore-backed ServicePlan) from the live PouchDB outline. Edits autosave
 * here; applying items into the Controller list is a separate, opt-in step
 * for the presentation operator (see servicePlanOutlineBridge.ts).
 *
 * The occurrence itself is chosen up front by the Plans list (see
 * TeamsPlansPage.tsx) — this component is purely "the editor for this one
 * already-chosen date," not a picker.
 */
const ServicePlanEditor = ({
  service,
  occurrence,
  members,
  positions = [],
  teams = [],
  scheduledEquipmentHolders,
  scheduledEquipmentStatus,
  scheduledAssignmentRows,
  onOpenScheduledAssignment,
  teamEquipment,
  canEdit: canEditPermission,
  showSummary = true,
  hideIdleViewFooter = false,
  onBack,
  backLabel = "Back to Plans",
  planNavigation,
  mobileServingContent,
  initialTab = "plan",
  initialEditing = false,
  occurrenceSwitcher,
  onPlanTimingChange,
  templateResource,
}: ServicePlanEditorProps) => {
  const dispatch = useDispatch();
  const { churchId, userId, access, churchBranding, churchIntegrations, canUseTeamsLiveSync } =
    useContext(GlobalInfoContext) || {};
  const churchTimeZoneValue = useChurchServiceTimeZone().timeZone;
  const churchBibleVersion = useChurchBibleVersion();
  const refreshChurchBibleVersion = churchBibleVersion.refresh;
  const churchTimeZone = isValidServiceTimeZone(churchTimeZoneValue)
    ? churchTimeZoneValue
    : "";
  const [plan, setPlan] = useState<ServicePlan | null>(null);
  const planTimezone = isValidServiceTimeZone(plan?.timezone)
    ? String(plan?.timezone)
    : churchTimeZone;
  const canEdit = Boolean(canEditPermission && planTimezone);
  const planningCenterConnected = Boolean(
    churchIntegrations?.planningCenter?.enabled &&
    churchIntegrations?.planningCenter?.connected,
  );
  const planningCenterConnectionKey = JSON.stringify({
    churchId: churchId || "",
    enabled: Boolean(churchIntegrations?.planningCenter?.enabled),
    connected: Boolean(churchIntegrations?.planningCenter?.connected),
    accountIdentity:
      churchIntegrations?.planningCenter?.accountId ||
      churchIntegrations?.planningCenter?.connectionRevision ||
      churchIntegrations?.planningCenter?.accountLabel ||
      "",
    lastError: churchIntegrations?.planningCenter?.lastError || "",
  });
  const { db } = useContext(ControllerInfoContext) || {};
  const { showToast } = useToast();
  const allSongDocs = useSelector((state) => state.allDocs.allSongDocs);
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth,
  );
  const [assignmentHistory, setAssignmentHistory] = useState<string[]>([]);
  const [microphones, setMicrophones] = useState<ServicePlanMicrophone[]>([]);
  const [iemEquipment, setIemEquipment] = useState<ServiceEquipment[]>([]);
  const [microphoneAudiences, setMicrophoneAudiences] = useState<
    ServicePlanMicrophoneAudience[] | undefined
  >();
  const [viewSongRef, setViewSongRef] = useState<ServicePlanSongReference | null>(
    null,
  );
  const [pendingSongCreateRef, setPendingSongCreateRef] = useState<
    Extract<ServicePlanSongReference, { kind: "pending" }> | null
  >(null);

  const planKey = getServicePlanKey(occurrence);
  const editorIdentityKey = `${userId || ""}:${churchId || ""}:${planKey}`;
  const currentEditorIdentityRef = useRef(editorIdentityKey);
  currentEditorIdentityRef.current = editorIdentityKey;
  const [sourceImport, setSourceImport] = useState<ServicePlanSourceImport | undefined>(
    undefined,
  );
  const planningCenterScopeKey = JSON.stringify({
    connection: planningCenterConnectionKey,
    editorIdentity: editorIdentityKey,
    serviceId: service.serviceId,
    serviceIds: [...(occurrence.serviceIds || [occurrence.serviceId])].sort(),
    groupId: occurrence.groupId || "",
    serviceDate: occurrence.serviceDate || "",
    planDate: plan?.date || "",
    startsAt: occurrence.startsAt,
    timeZone: churchTimeZone,
    serviceTypeId: service.planningCenterServiceTypeId || "",
    linkedServiceTypeId: sourceImport?.source === "planningCenter"
      ? sourceImport.planningCenterServiceTypeId || ""
      : "",
    linkedPlanId: sourceImport?.source === "planningCenter"
      ? sourceImport.planningCenterPlanId || ""
      : "",
  });
  const currentPlanningCenterScopeKeyRef = useRef(planningCenterScopeKey);
  currentPlanningCenterScopeKeyRef.current = planningCenterScopeKey;
  const currentPlanningCenterConnectionKeyRef = useRef(planningCenterConnectionKey);
  currentPlanningCenterConnectionKeyRef.current = planningCenterConnectionKey;
  const defaultPlanTemplateId = service.defaultPlanTemplateId?.trim() || "";

  const [planName, setPlanName] = useState("");
  const [sections, setSections] = useState<ServicePlanSection[] | null>(null);
  const [selectedPlanTarget, setSelectedPlanTarget] = useState<ServicePlanSelection | null>(null);
  const lastNotifiedTimingSignatureRef = useRef<string | null | undefined>(undefined);

  const notifyPlanTimingChange = useCallback(
    (
      nextSections: ServicePlanSection[] | null,
      sourcePlan?: ServicePlanTimingMetadata | null,
    ) => {
      if (!onPlanTimingChange) return;
      const timingSignature = nextSections
        ? JSON.stringify({
            planKey: sourcePlan?.planKey || planKey,
            startsAt: sourcePlan?.startsAt || occurrence.startsAt,
            timezone: sourcePlan?.timezone || churchTimeZone,
            publicLive: sourcePlan?.publicLive,
            sections: servicePlanTimingContentKey(nextSections),
          })
        : null;
      if (timingSignature === lastNotifiedTimingSignatureRef.current) return;
      lastNotifiedTimingSignatureRef.current = timingSignature;
      if (!nextSections) {
        onPlanTimingChange(null);
        return;
      }
      const timingTimezone = sourcePlan?.timezone || churchTimeZone;
      if (!timingTimezone) return;
      onPlanTimingChange({
        planKey: sourcePlan?.planKey || planKey,
        startsAt: sourcePlan?.startsAt || occurrence.startsAt,
        timezone: timingTimezone,
        sections: nextSections,
        publicLive: sourcePlan?.publicLive,
      });
    },
    [churchTimeZone, occurrence.startsAt, onPlanTimingChange, planKey],
  );
  // Do not expose the empty-plan actions until the first fetch has answered.
  // Otherwise a fast click can create a local draft that the initial response
  // immediately replaces.
  const [loading, setLoading] = useState(Boolean(churchId && planKey));
  const [standalonePlanTemplates, setStandalonePlanTemplates] = useState<ServicePlanTemplate[]>([]);
  const [standalonePlanTemplatesLoading, setStandalonePlanTemplatesLoading] = useState(false);
  const planTemplates = templateResource?.data ?? standalonePlanTemplates;
  const planTemplatesLoading = templateResource
    ? !templateResource.loaded && templateResource.loading
    : standalonePlanTemplatesLoading;
  const templateResourceLoaded = templateResource?.loaded;
  const ensureTemplateResourceLoaded = templateResource?.ensureLoaded;
  const [lastUsedTemplateIds, setLastUsedTemplateIds] = useState<Record<string, string>>(
    () => readServicePlanTemplateHistory(churchId),
  );
  const [showImport, setShowImport] = useState(false);
  const [importSource, setImportSource] = useState<ServicePlanImportSource>(
    readServicePlanImportSource,
  );
  const [importUrl, setImportUrl] = useState("");
  const [importPcoServiceTypeId, setImportPcoServiceTypeId] = useState("");
  const [importPcoPlanId, setImportPcoPlanId] = useState("");
  const [importing, setImporting] = useState(false);
  const [planningCenterSuggestion, setPlanningCenterSuggestion] =
    useState<PlanningCenterSuggestion | null>(null);
  const [selectedPlanningCenterCandidateKey, setSelectedPlanningCenterCandidateKey] =
    useState("");
  const [planningCenterRetryVersion, setPlanningCenterRetryVersion] = useState(0);
  const planningCenterDiscoveryOperationRef = useRef<symbol | null>(null);
  const planningCenterDiscoveryRequestKeyRef = useRef("");
  const dismissedPlanningCenterSuggestionKeyRef = useRef("");
  const liveImportSafeRef = useRef(true);
  const planningCenterPdfInputRef = useRef<HTMLInputElement>(null);
  const worshipSyncJsonInputRef = useRef<HTMLInputElement>(null);
  const [worshipSyncImportKind, setWorshipSyncImportKind] = useState<"link" | "file">("link");
  const importOperationRef = useRef<symbol | null>(null);
  type NativeImportProposal = {
    sections: ServicePlanSection[];
    editorIdentity: string;
    draftVersion: number;
    operation: symbol;
  };
  const [pendingNativeImport, setPendingNativeImport] = useState<NativeImportProposal | null>(null);
  const [importPreview, setImportPreview] = useState<ServicePlanImportPreview | null>(null);
  const importPreviewRef = useRef(importPreview);
  importPreviewRef.current = importPreview;
  const importPreviewApplyOperationRef = useRef<symbol | null>(null);
  const [isApplyingImportPreview, setIsApplyingImportPreview] = useState(false);
  const [ambiguityDialog, setAmbiguityDialog] = useState<{
    prompt: boolean;
    elementIds: string[];
    batchTotal: number;
    completedCount: number;
  } | null>(null);
  const openAmbiguityDialog = useCallback((elementIds: string[], prompt: boolean) => {
    setAmbiguityDialog({
      prompt,
      elementIds,
      batchTotal: elementIds.length,
      completedCount: 0,
    });
  }, []);
  const handleReviewImportAmbiguity = useCallback((elementId: string) => {
    setIsEditing(true);
    openAmbiguityDialog([elementId], false);
  }, [openAmbiguityDialog]);
  const [refreshOptions, setRefreshOptions] = useState<ServicePlanningRefreshOptions>(
    DEFAULT_SERVICE_PLANNING_REFRESH_OPTIONS,
  );
  const [templateModal, setTemplateModal] =
    useState<ServicePlanTemplateModalMode | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [updatingPublicLive, setUpdatingPublicLive] = useState(false);
  const [publicUrls, setPublicUrls] = useState<ServicePlanPublicUrls | null>(null);
  const [liveClockVersion, setLiveClockVersion] = useState(0);
  const [draftChangeVersion, setDraftChangeVersion] = useState(0);
  const draftChangeVersionRef = useRef(draftChangeVersion);
  const [acknowledgedDraftVersion, setAcknowledgedDraftVersion] = useState(0);
  const [conflictPlan, setConflictPlan] = useState<ServicePlan | null>(null);
  const [mergeReview, setMergeReview] = useState<ServicePlanMergeResult | null>(null);
  const [mergeChoices, setMergeChoices] = useState<Record<string, "local" | "remote">>({});
  const [mergeApplying, setMergeApplying] = useState(false);
  const [restoringRecovery, setRestoringRecovery] = useState(false);
  const mergeApplyingRef = useRef(false);
  const mergeApplyAttemptRef = useRef(0);
  const [recoveryDraft, setRecoveryDraft] = useState<ReturnType<typeof readServicePlanRecoveryDraft>>(null);
  const basePlanRef = useRef<ServicePlan | null>(null);
  const loadedEditorIdentityRef = useRef("");
  const editorInstanceIdRef = useRef(typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  const liveSyncStateRef = useRef("connecting");
  // An SSE message can arrive after our write commits but before its response.
  // Hold a truly newer remote revision until the local acknowledgement lands.
  const pendingRemotePlanRef = useRef<ServicePlan | null>(null);
  // View-only: collapses note chrome so operators can scan structure/timing.
  const [hideNotes, setHideNotes] = useState(readServicePlanHideNotes);
  // Same preference as the public team view — filter team notes by label.
  const [teamNotesFilter, setTeamNotesFilter] = useState(() =>
    readServicePublicNotesTeam(),
  );
  const [roleNotesFilter, setRoleNotesFilter] = useState("");
  const pageFind = usePageFind(planKey);
  const { isFullscreen, canToggleFullscreen, toggleFullscreen } = usePageFullscreen();
  // Compact read layout by default; Edit switches to stacked/editable fields.
  const [isEditing, setIsEditing] = useState(initialEditing);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [compactServiceHeader, setCompactServiceHeader] = useState(false);
  // Service-level equipment lives beside the running order rather than inside it.
  const [planTab, setPlanTab] = useState<ServicePlanEditorTab>(initialTab);
  const servicePlanScrollRef = useRef<HTMLDivElement | null>(null);
  const servicePlanScrollTopRef = useRef(0);
  const servicePlanScrollIntentUntilRef = useRef(0);
  const isDesktopLayout = useMediaQuery("(min-width: 1024px)");
  const showPlanNavigation = Boolean(planNavigation) && (!isEditing || isDesktopLayout);
  const isMobileHeaderCompact = compactServiceHeader && !isDesktopLayout;
  const planTabPlanKeyRef = useRef(planKey);
  const [planActionsOpen, setPlanActionsOpen] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [emailModalInitialVersion, setEmailModalInitialVersion] =
    useState<ServicePlanShareVersion>("detailed");
  const [showServiceDetails, setShowServiceDetails] = useState(false);
  /** Drill-in panels replace side submenus so nested pickers stay on-screen. */
  const [planActionsView, setPlanActionsView] = useState<
    "root" | "notes" | "roleNotes" | "switchService" | "share"
  >("root");

  const handlePlanActionsOpenChange = useCallback((open: boolean) => {
    setPlanActionsOpen(open);
    setPlanActionsView("root");
  }, []);

  const incrementDraftChangeVersion = useCallback(() => {
    const nextVersion = draftChangeVersionRef.current + 1;
    draftChangeVersionRef.current = nextVersion;
    setDraftChangeVersion(nextVersion);
  }, []);

  const markDraftChanged = incrementDraftChangeVersion;

  const restoreDraftSnapshot = useCallback(
    (snapshot: ServicePlanDraftSnapshot) => {
      setSections(snapshot.sections);
      setPlanName(snapshot.planName);
      setSourceImport(snapshot.sourceImport);
      notifyPlanTimingChange(snapshot.sections, plan);
      // An undone plan is still the plan of record — autosave persists it the
      // same way it persists any other edit.
      markDraftChanged();
    },
    [markDraftChanged, notifyPlanTimingChange, plan],
  );

  const {
    canUndo,
    canRedo,
    record: recordDraftHistory,
    undo: undoDraft,
    redo: redoDraft,
    reset: resetDraftHistory,
  } = useServicePlanDraftHistory({
    draft: { sections, planName, sourceImport },
    onRestore: restoreDraftSnapshot,
  });

  /**
   * The single funnel for every draft edit: it records the pre-edit snapshot
   * for undo, applies the change, and marks the draft for autosave. Grouping
   * fields into one call keeps a compound edit (an import, a template) a
   * single undo step. `coalesceKey` names the field being edited so a typing
   * burst collapses instead of costing an undo press per character.
   */
  const updateDraft = useCallback(
    (
      changes: {
        sections?: ServicePlanSection[];
        planName?: string;
        sourceImport?: ServicePlanSourceImport;
      },
      coalesceKey?: string,
    ) => {
      const sectionsChanged =
        changes.sections !== undefined && changes.sections !== sections;
      const planNameChanged =
        changes.planName !== undefined && changes.planName !== planName;
      const sourceImportChanged =
        "sourceImport" in changes && changes.sourceImport !== sourceImport;
      if (!sectionsChanged && !planNameChanged && !sourceImportChanged) return;

      recordDraftHistory(coalesceKey);
      if (sectionsChanged) setSections(changes.sections!);
      if (planNameChanged) setPlanName(changes.planName!);
      if (sourceImportChanged) setSourceImport(changes.sourceImport);
      if (sectionsChanged) notifyPlanTimingChange(changes.sections!, plan);
      markDraftChanged();
    },
    [markDraftChanged, notifyPlanTimingChange, plan, planName, recordDraftHistory, sections, sourceImport],
  );

  const updateDraftSections = useCallback(
    (next: ServicePlanSection[], coalesceKey?: string) => {
      updateDraft({ sections: next }, coalesceKey);
    },
    [updateDraft],
  );

  const updateDraftName = useCallback((next: string) => {
    updateDraft({ planName: next }, "planName");
  }, [updateDraft]);

  // The live clock is started further down, once the plan's live state is
  // known — it only needs to run at second resolution when the timeline is
  // actually moving. See LIVE_CLOCK_* below.

  useEffect(() => {
    if (templateResourceLoaded !== undefined) {
      if (!churchId || !canEdit || templateResourceLoaded) return undefined;
      void ensureTemplateResourceLoaded?.().catch((error: unknown) => {
        showApiErrorToast(
          showToast,
          error,
          "Could not load plan templates. Try again.",
        );
      });
      return undefined;
    }
    if (!churchId || !canEdit) {
      setStandalonePlanTemplates([]);
      setStandalonePlanTemplatesLoading(false);
      return undefined;
    }

    let cancelled = false;
    setStandalonePlanTemplatesLoading(true);
    listServicePlanTemplates(churchId)
      .then((response) => {
        if (!cancelled) setStandalonePlanTemplates(response.templates);
      })
      .catch((error) => {
        if (cancelled) return;
        setStandalonePlanTemplates([]);
        showApiErrorToast(
          showToast,
          error,
          "Could not load plan templates. Try again.",
        );
      })
      .finally(() => {
        if (!cancelled) setStandalonePlanTemplatesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    canEdit,
    churchId,
    ensureTemplateResourceLoaded,
    showToast,
    templateResourceLoaded,
  ]);

  useEffect(() => {
    setLastUsedTemplateIds(readServicePlanTemplateHistory(churchId));
  }, [churchId]);

  useEffect(() => {
    mergeApplyAttemptRef.current += 1;
    mergeApplyingRef.current = false;
    setMergeApplying(false);
    setRestoringRecovery(false);
    loadedEditorIdentityRef.current = "";
    lastNotifiedTimingSignatureRef.current = undefined;
    onPlanTimingChange?.(null);
    setPlan(null);
    setSections(null);
    setPlanName("");
    setSourceImport(undefined);
    setTemplateModal(null);
    setPendingSongCreateRef(null);
    importOperationRef.current = null;
    setImporting(false);
    planningCenterDiscoveryOperationRef.current = null;
    setPlanningCenterSuggestion(null);
    setSelectedPlanningCenterCandidateKey("");
    dismissedPlanningCenterSuggestionKeyRef.current = "";
    setPendingNativeImport(null);
    setShowImport(false);
    setImportUrl("");
    setRefreshOptions(DEFAULT_SERVICE_PLANNING_REFRESH_OPTIONS);
    setImportPreview(null);
    importPreviewRef.current = null;
    importPreviewApplyOperationRef.current = null;
    setIsApplyingImportPreview(false);
    setAmbiguityDialog(null);
    setPublicUrls(null);
    setEmailModalOpen(false);
    setConflictPlan(null);
    setMergeReview(null);
    setMergeChoices({});
    setRecoveryDraft(null);
    basePlanRef.current = null;
    pendingRemotePlanRef.current = null;
    draftChangeVersionRef.current = 0;
    setDraftChangeVersion(0);
    setAcknowledgedDraftVersion(0);
    setIsEditing(initialEditing);
    setShowServiceDetails(false);
    // A different date is a different running order — open on it, not on
    // whichever side tab the previous plan was left on. On first mount, keep
    // the caller's requested tab (used when returning to the mobile roster).
    if (planTabPlanKeyRef.current !== planKey) {
      planTabPlanKeyRef.current = planKey;
      setPlanTab("plan");
    }
    resetDraftHistory();
    if (!planKey || !churchId) return;
    let cancelled = false;
    setLoading(true);
    getServicePlan(churchId, planKey)
      .then((res) => {
        if (cancelled) return;
        loadedEditorIdentityRef.current = editorIdentityKey;
        basePlanRef.current = res.servicePlan;
        setRecoveryDraft(userId && churchId ? readServicePlanRecoveryDraft(userId, churchId, planKey) : null);
        setPlan(res.servicePlan);
        setSections(res.servicePlan?.sections ?? null);
        notifyPlanTimingChange(
          res.servicePlan?.sections ?? null,
          res.servicePlan,
        );
        setPlanName(res.servicePlan?.name || occurrence.name || "");
        setSourceImport(res.servicePlan?.sourceImport);
        draftChangeVersionRef.current = 0;
        setDraftChangeVersion(0);
        // Restores the share links for an already-published plan, so they
        // survive a reload instead of only existing in the publish response.
        setPublicUrls(res.publicUrls ?? null);
      })
      .catch((error) => {
        if (!cancelled) {
          showApiErrorToast(showToast, error, "Could not load this service plan.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [churchId, editorIdentityKey, notifyPlanTimingChange, occurrence.startsAt, planKey, userId]);

  // Assignment suggestions are church-wide, not per-occurrence, so this loads
  // once per church rather than resetting on every occurrence switch.
  useEffect(() => {
    if (!churchId) return;
    let cancelled = false;
    getServicePlanAssignmentHistory(churchId)
      .then((res) => {
        if (!cancelled) setAssignmentHistory(res.values);
      })
      .catch(() => {
        // Suggestions are a nice-to-have — the field still works without them.
      });
    return () => {
      cancelled = true;
    };
  }, [churchId]);

  useEffect(() => {
    if (!churchId) return;
    let cancelled = false;
    getServicePlanMicrophones(churchId)
      .then((res) => {
        if (!cancelled) {
          setMicrophones(res.microphones);
          setMicrophoneAudiences(res.audiences);
        }
      })
      .catch(() => {
        // Microphones are optional operational metadata. The plan remains usable.
      });
    Promise.resolve().then(() => getServiceEquipment(churchId))
      .then((res) => {
        if (!cancelled) setIemEquipment(res.equipment.filter((item) => item.category === "iem"));
      })
      .catch(() => {
        if (!cancelled) setIemEquipment([]);
      });
    return () => {
      cancelled = true;
    };
  }, [churchId]);

  const assignedToSuggestions = useMemo(
    () => Array.from(new Set([...members.map((member) => memberName(member)), ...assignmentHistory])),
    [members, assignmentHistory],
  );

  const removeAssignmentHistoryValue = useCallback((value: string) => {
    const normalized = value.trim().toLowerCase();
    const next = assignmentHistory.filter(
      (entry) => entry.trim().toLowerCase() !== normalized,
    );
    if (next.length === assignmentHistory.length || !churchId) return;
    setAssignmentHistory(next);
    saveServicePlanAssignmentHistory(churchId, next).catch(() => {
      // Best-effort — the current plan remains usable if history saving fails.
    });
  }, [assignmentHistory, churchId]);

  const isAssignmentHistoryValueRemovable = useCallback(
    (value: string) => assignmentHistory.some(
      (entry) => entry.trim().toLowerCase() === value.trim().toLowerCase(),
    ),
    [assignmentHistory],
  );

  // The published timeline renders in this timezone, so it must stay whatever
  // it was first saved as. Re-stamping the current browser's zone on every
  // save would let an editor working from another timezone silently shift the
  // wall-clock times public viewers see.
  /** Best-effort: remembers any newly-typed "Assigned to" names for future
   * suggestions. Never blocks or fails the plan save itself. */
  const rememberAssignmentHistory = (savedSections: ServicePlanSection[]) => {
    if (!churchId) return;
    const usedNames = savedSections.flatMap((section) =>
      section.elements.flatMap(getServicePlanElementAssigneeNames),
    );
    const merged = Array.from(new Set([...assignmentHistory, ...usedNames]));
    if (merged.length === assignmentHistory.length) return;
    setAssignmentHistory(merged);
    saveServicePlanAssignmentHistory(churchId, merged).catch(() => {
      // Best-effort — suggestions just won't include these names yet.
    });
  };

  const buildAutosavePayload = useCallback(() => {
    if (!sections || !planTimezone) return null;
    const serviceDate = occurrence.serviceDate || plan?.date || (
      churchTimeZone
        ? calendarDateInTimeZone(new Date(occurrence.startsAt), churchTimeZone)
        : ""
    );
    if (!serviceDate) return null;
    return {
      serviceId: occurrence.serviceId,
      serviceIds: occurrence.serviceIds || [occurrence.serviceId],
      groupId: occurrence.groupId,
      date: serviceDate,
      name: planName || occurrence.name,
      startsAt: occurrence.startsAt,
      timezone: planTimezone,
      sections,
      ...(sourceImport ? { sourceImport } : {}),
    };
  }, [churchTimeZone, occurrence, plan?.date, planName, planTimezone, sections, sourceImport]);

  const saveAutosavePayload = useCallback(
    (payload: ServicePlanPayload, baseRevision: number, operationId?: string) => {
      if (!churchId) return Promise.reject(new Error("A church is required."));
      // Autosave consumes the saved plan itself, not the response envelope —
      // handing back the wrapper would leave `sections`/`revision` undefined.
      return saveServicePlan(churchId, planKey, { ...payload, baseRevision, saveOperationId: operationId })
        .then((res) => res.servicePlan);
    },
    [churchId, planKey],
  );

  const getConflictPlan = useCallback((error: unknown) => {
    if (!(error instanceof AuthApiError) || error.status !== 409) return null;
    const details = error.details;
    if (!details || typeof details !== "object" || !("servicePlan" in details)) {
      return null;
    }
    const latestPlan = details.servicePlan;
    return latestPlan && typeof latestPlan === "object"
      ? latestPlan as ServicePlan
      : null;
  }, []);

  const loadLatestPlan = useCallback(async () => {
    if (!churchId) return null;
    const response = await getServicePlan(churchId, planKey);
    return response.servicePlan;
  }, [churchId, planKey]);

  const autosave = useServicePlanAutosave({
    enabled: Boolean(canEdit && churchId && sections),
    resetKey: editorIdentityKey,
    changeVersion: draftChangeVersion,
    // The previous occurrence's plan stays in state until its fetch effect
    // clears it. Feeding that revision in as the new plan's base is what
    // made prev/next look like a conflict.
    baseRevision: plan?.planKey === planKey ? plan.revision || 0 : 0,
    buildPayload: buildAutosavePayload,
    save: saveAutosavePayload,
    getConflictPlan,
    isOwnWrite: (doc, payload, operationId) => Boolean(operationId && doc.lastSaveOperationId === operationId) || isMatchingServicePlanWrite(doc, payload),
    loadLatest: loadLatestPlan,
    onSaved: (savedPlan) => {
      // Defence in depth alongside the hook's generation guard: this editor
      // stays mounted across prev/next, so a late response could otherwise
      // describe a plan the operator has already navigated away from.
      if (savedPlan.planKey && savedPlan.planKey !== planKey) return;
      setPlan(savedPlan);
      basePlanRef.current = savedPlan;
      notifyPlanTimingChange(savedPlan.sections, savedPlan);
      rememberAssignmentHistory(savedPlan.sections);
    },
    onSaveAcknowledged: setAcknowledgedDraftVersion,
    onConflict: (latestPlan) => {
      if (loadedEditorIdentityRef.current !== editorIdentityKey) return;
      if (latestPlan.planKey && latestPlan.planKey !== planKey) return;
      pendingRemotePlanRef.current = null;
      const baseline = basePlanRef.current || plan || {
        ...latestPlan, name: occurrence.name || "", sections: [], sourceImport: undefined,
      };
      basePlanRef.current = baseline;
      if (!baseline || !sections) { setConflictPlan(latestPlan); return; }
      const local = { ...baseline, name: planName, sections, sourceImport, timezone: baseline.timezone };
      const result = mergeServicePlan(baseline, local, latestPlan);
      if (!result.conflicts.length) {
        if (userId && churchId) saveServicePlanRecoveryDraft(userId, churchId, planKey, {
          savedAt: Date.now(), base: baseline,
          local: { name: planName, timezone: baseline.timezone, sourceImport, sections },
        });
        basePlanRef.current = latestPlan;
        setPlan(latestPlan);
        setSections(result.plan.sections);
        setPlanName(result.plan.name);
        setSourceImport(result.plan.sourceImport);
        notifyPlanTimingChange(result.plan.sections, latestPlan);
        resetDraftHistory();
        setMergeReview(null);
        setMergeChoices({});
        setConflictPlan(null);
        autosaveRef.current.acceptRemoteRevision(latestPlan);
        incrementDraftChangeVersion();
        return;
      }
      setMergeReview(result);
      setMergeChoices({});
      setConflictPlan(latestPlan);
      logAuthDiagnostic("warn", "service_plan_conflict_confirmed", {
        editorInstanceId: editorInstanceIdRef.current, churchId, planKey,
        expectedRevision: autosaveRef.current.getRevision(), actualRevision: latestPlan.revision,
        eventAt: Date.now(), classification: result.conflicts.length ? "field_conflict" : "revision_race_auto_mergeable",
      });
    },
    onDiagnostic: (event, details) => logAuthDiagnostic(event.includes("conflict") ? "warn" : "debug", event, {
      ...details, editorInstanceId: editorInstanceIdRef.current, churchId, planKey,
      connectionState: liveSyncStateRef.current,
      networkOnline: typeof navigator === "undefined" ? undefined : navigator.onLine,
      visibilityState: typeof document === "undefined" ? undefined : document.visibilityState,
    }),
  });

  // The hook returns a fresh object every render, so an effect depending on
  // `autosave` runs after every render — once a second, thanks to the live
  // clock. These three members are what the deferred-conflict effect actually
  // watches, and the two callbacks are stable.
  const {
    state: autosaveState,
    getRevision: getAutosaveRevision,
  } = autosave;

  const getPlanningCenterBaseRevision = useCallback(
    () => Math.max(
      getAutosaveRevision(),
      Number(basePlanRef.current?.revision) || 0,
      Number(pendingRemotePlanRef.current?.revision) || 0,
      Number(plan?.revision) || 0,
    ),
    [getAutosaveRevision, plan],
  );

  const planRef = useRef<ServicePlan | null>(plan);
  planRef.current = plan;
  const churchIdRef = useRef(churchId);
  churchIdRef.current = churchId;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const planKeyRef = useRef(planKey);
  planKeyRef.current = planKey;
  const autosaveRef = useRef(autosave);
  autosaveRef.current = autosave;
  const isMountedRef = useRef(true);
  const resumeReconciliationInFlightRef = useRef<Promise<void> | null>(null);
  const remotePlanFetchRequestRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const applyRemoteServicePlan = useCallback(
    (servicePlan: ServicePlan) => {
      if (loadedEditorIdentityRef.current !== editorIdentityKey) return;
      if (servicePlan.planKey !== planKeyRef.current) return;
      const currentAutosave = autosaveRef.current;
      const incomingRevision = servicePlan.revision ?? 0;
      const knownRevision = currentAutosave.getRevision();
      if (incomingRevision <= knownRevision) {
        logAuthDiagnostic("debug", "service_plan_remote_event_ignored", {
          editorInstanceId: editorInstanceIdRef.current, churchId: churchIdRef.current,
          planKey: servicePlan.planKey, expectedRevision: knownRevision,
          actualRevision: incomingRevision, eventAt: Date.now(), classification: "stale_or_duplicate",
        });
        // Publishing and live-progress changes share the document but do not
        // alter editable plan content. Keep those controls current without
        // turning a local text edit into a content conflict.
        if (incomingRevision === knownRevision) {
          setPlan((current) => current ? {
            ...current,
            published: servicePlan.published,
            publicLive: servicePlan.publicLive,
            updatedAt: servicePlan.updatedAt,
          } : current);
          notifyPlanTimingChange(servicePlan.sections, servicePlan);
        }
        return;
      }
      const expectedInFlightRevision =
        currentAutosave.getInFlightExpectedRevision();
      if (incomingRevision === expectedInFlightRevision) {
        // This is the broadcast echo of our in-flight save. Its HTTP response
        // carries the same plan and will update the local revision moments later.
        return;
      }
      if (expectedInFlightRevision !== null) {
        // A revision beyond the expected acknowledgement is a real concurrent
        // edit. Defer the conflict until our save response advances its revision.
        if ((pendingRemotePlanRef.current?.revision ?? 0) < incomingRevision) {
          pendingRemotePlanRef.current = servicePlan;
        }
        return;
      }
      if (currentAutosave.state !== "saved") {
        const baseline = basePlanRef.current || {
          ...servicePlan, name: occurrence.name || "", sections: [], sourceImport: undefined,
        };
        const localSections = sections;
        if (baseline && localSections) {
          basePlanRef.current = baseline;
          const result = mergeServicePlan(baseline, {
            ...baseline, name: planName, sections: localSections, sourceImport,
          }, servicePlan);
          if (result.conflicts.length === 0) {
            if (userIdRef.current && churchIdRef.current) saveServicePlanRecoveryDraft(userIdRef.current, churchIdRef.current, servicePlan.planKey, {
              savedAt: Date.now(), base: baseline,
              local: { name: planName, timezone: baseline.timezone, sourceImport, sections: localSections },
            });
            basePlanRef.current = servicePlan;
            setPlan(servicePlan);
            setSections(result.plan.sections);
            setPlanName(result.plan.name);
            setSourceImport(result.plan.sourceImport);
            setMergeReview(null);
            setMergeChoices({});
            setConflictPlan(null);
            resetDraftHistory();
            currentAutosave.acceptRemoteRevision(servicePlan);
            incrementDraftChangeVersion();
            notifyPlanTimingChange(result.plan.sections, servicePlan);
            logAuthDiagnostic("debug", "service_plan_remote_changes_merged", {
              editorInstanceId: editorInstanceIdRef.current, churchId: churchIdRef.current,
              planKey: servicePlan.planKey, expectedRevision: knownRevision,
              actualRevision: incomingRevision, detectedAt: Date.now(), classification: "independent_edits",
            });
            return;
          }
          setMergeReview(result);
          setMergeChoices({});
          logAuthDiagnostic("warn", "service_plan_conflict_confirmed", {
            editorInstanceId: editorInstanceIdRef.current, churchId: churchIdRef.current,
            planKey: servicePlan.planKey, expectedRevision: knownRevision,
            actualRevision: incomingRevision, eventAt: Date.now(),
            classification: result.conflicts.length ? "field_conflict" : "auto_merge_unavailable",
            conflictingFieldCount: result.conflicts.length,
          });
        }
        setConflictPlan(servicePlan);
        currentAutosave.markConflict();
        return;
      }
      basePlanRef.current = servicePlan;
      setPlan(servicePlan);
      setSections(servicePlan.sections);
      setPlanName(servicePlan.name || occurrence.name || "");
      setSourceImport(servicePlan.sourceImport);
      notifyPlanTimingChange(servicePlan.sections, servicePlan);
      resetDraftHistory();
      currentAutosave.acceptRemoteRevision(servicePlan);
    },
    [editorIdentityKey, incrementDraftChangeVersion, notifyPlanTimingChange, occurrence.name, resetDraftHistory, sections, planName, sourceImport],
  );

  const reconcilePlanOnResume = useCallback(async () => {
    if (!isMountedRef.current) return;
    setLiveClockVersion((version) => version + 1);
    if (!churchId || !planKey || !planRef.current) {
      return;
    }
    const existing = resumeReconciliationInFlightRef.current;
    if (existing) return existing;

    const churchIdAtStart = churchId;
    const planKeyAtStart = planKey;
    let request!: Promise<void>;
    request = getServicePlan(churchIdAtStart, planKeyAtStart)
      .then((response) => {
        if (
          !isMountedRef.current ||
          churchIdRef.current !== churchIdAtStart ||
          planKeyRef.current !== planKeyAtStart ||
          !planRef.current ||
          response.servicePlan?.planKey !== planKeyAtStart
        ) {
          return;
        }
        if (response.servicePlan) applyRemoteServicePlan(response.servicePlan);
      })
      .catch((error) => {
        // Resume recovery is best-effort; retain the usable local plan and let
        // the next reconnect or page visit retry it.
        console.error("Could not reconcile the service plan after resume:", error);
      })
      .finally(() => {
        if (resumeReconciliationInFlightRef.current === request) {
          resumeReconciliationInFlightRef.current = null;
        }
      });
    resumeReconciliationInFlightRef.current = request;
    return request;
  }, [applyRemoteServicePlan, churchId, planKey]);

  useSyncOnReconnect(reconcilePlanOnResume);

  // Clean editors follow remote plan changes. Local edits are never silently
  // replaced; the server's revision check turns that situation into a conflict.
  const liveSync = useTeamsLiveSync(churchId, (event) => {
    if (!isServicePlanUpdatedEvent(event)) return;
    if (event.planKey !== planKeyRef.current) return;
    if (event.saveOperationId && event.saveOperationId === autosaveRef.current.getActiveOperationId()) {
      logAuthDiagnostic("debug", "service_plan_self_notification", {
        editorInstanceId: editorInstanceIdRef.current, operationId: event.saveOperationId,
        churchId: churchIdRef.current, planKey: event.planKey,
        eventAt: Date.now(), classification: "self_save",
      });
      return;
    }
    const churchIdAtStart = churchIdRef.current;
    if (!churchIdAtStart) return;
    const planKeyAtStart = event.planKey;
    const requestId = ++remotePlanFetchRequestRef.current;
    void getServicePlan(churchIdAtStart, planKeyAtStart)
      .then(({ servicePlan }) => {
        if (
          !isMountedRef.current ||
          requestId !== remotePlanFetchRequestRef.current ||
          churchIdRef.current !== churchIdAtStart ||
          planKeyRef.current !== planKeyAtStart
        ) return;
        if (servicePlan) applyRemoteServicePlan(servicePlan);
      })
      .catch((error: unknown) => {
        console.error("Could not refresh the service plan after a live update:", error);
      });
  }, Boolean(canUseTeamsLiveSync));
  liveSyncStateRef.current = liveSync.connectionState;

  useEffect(() => {
    if (liveSync.connectionState === "connecting" || liveSync.connectionState === "unavailable") return;
    logAuthDiagnostic("warn", "service_plan_sync_state", {
      editorInstanceId: editorInstanceIdRef.current, churchId, planKey,
      connectionState: liveSync.connectionState, observedAt: Date.now(),
    });
  }, [churchId, planKey, liveSync.connectionState]);

  useEffect(() => {
    const pendingRemotePlan = pendingRemotePlanRef.current;
    if (!pendingRemotePlan || autosaveState !== "saved") return;
    if ((pendingRemotePlan.revision ?? 0) <= getAutosaveRevision()) {
      pendingRemotePlanRef.current = null;
      return;
    }
    pendingRemotePlanRef.current = null;
    applyRemoteServicePlan(pendingRemotePlan);
  }, [autosaveState, getAutosaveRevision, applyRemoteServicePlan]);

  // Undo/redo shortcuts, edit mode only. Fields that own their own undo keep
  // it: TipTap handles the keystroke inside a rich-text field (and marks it
  // handled), and plain inputs carry `data-ignore-undo` so the browser's
  // character-level undo still applies — the same contract the Controller
  // toolbar's undo uses.
  useEffect(() => {
    if (!canEdit || !isEditing) return;
    const handleUndoRedoKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.getAttribute?.("data-ignore-undo") === "true") return;
      event.preventDefault();
      if (key === "y" || event.shiftKey) {
        redoDraft();
        return;
      }
      undoDraft();
    };
    document.addEventListener("keydown", handleUndoRedoKey);
    return () => document.removeEventListener("keydown", handleUndoRedoKey);
  }, [canEdit, isEditing, redoDraft, undoDraft]);

  useEffect(() => {
    if (autosave.state === "saved") return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [autosave.state]);

  const reloadConflictPlan = () => {
    if (!conflictPlan || loadedEditorIdentityRef.current !== editorIdentityKey) return;
    if (loadedEditorIdentityRef.current === editorIdentityKey && userId && churchId && basePlanRef.current && sections) {
      const snapshot = {
        savedAt: Date.now(), base: basePlanRef.current,
        local: { name: planName, timezone: basePlanRef.current.timezone, sourceImport, sections },
      };
      saveServicePlanRecoveryDraft(userId, churchId, planKey, snapshot);
      setRecoveryDraft(snapshot);
    }
    setPlan(conflictPlan);
    setSections(conflictPlan.sections);
    notifyPlanTimingChange(conflictPlan.sections, conflictPlan);
    setPlanName(conflictPlan.name || occurrence.name || "");
    setSourceImport(conflictPlan.sourceImport);
    setConflictPlan(null);
    pendingRemotePlanRef.current = null;
    resetDraftHistory();
    autosave.acceptRemoteRevision(conflictPlan);
    basePlanRef.current = conflictPlan;
    setMergeReview(null);
  };

  const applyReviewedMerge = async () => {
    if (mergeApplyingRef.current || !mergeReview || !conflictPlan || !churchId || !userId || loadedEditorIdentityRef.current !== editorIdentityKey) return;
    const baseline = basePlanRef.current;
    if (!baseline || !sections) return;
    mergeApplyingRef.current = true;
    setMergeApplying(true);
    const attempt = ++mergeApplyAttemptRef.current;
    const identityAtStart = editorIdentityKey;
    if (userId) saveServicePlanRecoveryDraft(userId, churchId, planKey, {
      savedAt: Date.now(), base: baseline,
      local: { name: planName, timezone: baseline.timezone, sourceImport, sections },
    });
    let latest = conflictPlan;
    try {
      const response = await getServicePlan(churchId, planKey);
      if (attempt !== mergeApplyAttemptRef.current || currentEditorIdentityRef.current !== identityAtStart) return;
      if (!response.servicePlan) {
        showToast("This plan is no longer available. Your draft is saved in this tab.", "error");
        return;
      }
      if (response.servicePlan && (response.servicePlan.revision ?? 0) > (conflictPlan.revision ?? 0)) {
        latest = response.servicePlan;
        const refreshed = mergeServicePlan(baseline, {
          ...baseline, name: planName, sections, sourceImport,
        }, latest);
        setConflictPlan(latest);
        setMergeReview(refreshed);
        setMergeChoices({});
        if (!refreshed.conflicts.length) {
          basePlanRef.current = latest;
          setPlan(latest);
          setSections(refreshed.plan.sections);
          setPlanName(refreshed.plan.name);
          setSourceImport(refreshed.plan.sourceImport);
          notifyPlanTimingChange(refreshed.plan.sections, latest);
          resetDraftHistory();
          setMergeReview(null);
          setConflictPlan(null);
          setRecoveryDraft(null);
          autosave.acceptRemoteRevision(latest);
          incrementDraftChangeVersion();
          return;
        }
        logAuthDiagnostic("warn", "service_plan_merge_review_restarted", {
          editorInstanceId: editorInstanceIdRef.current, churchId, planKey,
          expectedRevision: conflictPlan.revision, actualRevision: latest.revision,
          eventAt: Date.now(), classification: "remote_changed_during_review",
        });
        return;
      }
    } catch (error) {
      if (attempt !== mergeApplyAttemptRef.current) return;
      showToast("Could not verify the latest plan. Your draft is saved in this tab; try again.", "error");
      logAuthDiagnostic("error", "service_plan_merge_recheck_failed", {
        editorInstanceId: editorInstanceIdRef.current, churchId, planKey,
        expectedRevision: conflictPlan.revision, eventAt: Date.now(), classification: "revision_recheck_unavailable",
      });
      return;
    } finally {
      if (attempt === mergeApplyAttemptRef.current) {
        mergeApplyingRef.current = false;
        setMergeApplying(false);
      }
    }
    const merged = applyServicePlanMergeChoices(mergeReview.plan, mergeReview.conflicts, mergeChoices);
    basePlanRef.current = latest;
    setPlan(latest);
    setSections(merged.sections);
    setPlanName(merged.name);
    setSourceImport(merged.sourceImport);
    notifyPlanTimingChange(merged.sections, latest);
    resetDraftHistory();
    setMergeReview(null);
    setConflictPlan(null);
    setMergeChoices({});
    setRecoveryDraft(null);
    autosave.acceptRemoteRevision(latest);
    incrementDraftChangeVersion();
  };

  const restoreRecoveryDraft = async () => {
    if (restoringRecovery || !recoveryDraft || !plan || !churchId || !userId || loadedEditorIdentityRef.current !== editorIdentityKey) return;
    const identityAtStart = editorIdentityKey;
    const versionAtStart = draftChangeVersionRef.current;
    setRestoringRecovery(true);
    try {
      // Finish any save already in flight before rebasing the recovered content.
      // This prevents its older response from becoming the accepted baseline.
      const currentSaveFinished = await autosave.flush();
      if (currentEditorIdentityRef.current !== identityAtStart) return;
      if (!currentSaveFinished) throw new Error("The current plan save has not finished.");
      const latest = await loadLatestPlan();
      if (currentEditorIdentityRef.current !== identityAtStart) return;
      if (draftChangeVersionRef.current !== versionAtStart) throw new Error("The current draft changed during recovery.");
      if (!latest) {
        showToast("This plan is no longer available. Your draft is saved in this tab.", "error");
        return;
      }
      const result = mergeServicePlan(recoveryDraft.base, {
        ...recoveryDraft.base, ...recoveryDraft.local,
      }, latest);
      if (result.conflicts.length) {
        setPlan(latest);
        basePlanRef.current = recoveryDraft.base;
        setSections(recoveryDraft.local.sections);
        setPlanName(recoveryDraft.local.name);
        setSourceImport(recoveryDraft.local.sourceImport);
        setConflictPlan(latest);
        setMergeReview(result);
        setMergeChoices({});
        autosave.markConflict();
      } else {
        basePlanRef.current = latest;
        setPlan(latest);
        setSections(result.plan.sections);
        setPlanName(result.plan.name);
        setSourceImport(result.plan.sourceImport);
        notifyPlanTimingChange(result.plan.sections, latest);
        autosave.acceptRemoteRevision(latest);
        markDraftChanged();
        setRecoveryDraft(null);
      }
      setIsEditing(true);
    } catch {
      showToast("Could not restore the saved draft. It is still available in this tab; try again.", "error");
    } finally {
      setRestoringRecovery(false);
    }
  };

  const openMergeReview = () => {
    if (!conflictPlan || !basePlanRef.current || !sections) return;
    const result = mergeServicePlan(basePlanRef.current, {
      ...basePlanRef.current, name: planName, sections, sourceImport,
    }, conflictPlan);
    setMergeReview(result);
    setMergeChoices({});
  };

  const cancelMergeReview = () => {
    mergeApplyAttemptRef.current += 1;
    mergeApplyingRef.current = false;
    setMergeApplying(false);
    setMergeReview(null);
  };

  useEffect(() => {
    if (loadedEditorIdentityRef.current !== editorIdentityKey) return;
    if (userId && churchId && draftChangeVersion > 0 && acknowledgedDraftVersion >= draftChangeVersion && !recoveryDraft) {
      clearServicePlanRecoveryDraft(userId, churchId, planKey);
    }
    if (!userId || !churchId || !sections || !basePlanRef.current || draftChangeVersion === 0) return;
    if (!["dirty", "saving", "retrying", "conflict", "error"].includes(autosaveState)) return;
    saveServicePlanRecoveryDraft(userId, churchId, planKey, {
      savedAt: Date.now(), base: basePlanRef.current,
      local: { name: planName, timezone: basePlanRef.current.timezone, sourceImport, sections },
    });
  }, [acknowledgedDraftVersion, autosaveState, churchId, draftChangeVersion, editorIdentityKey, plan, planKey, planName, recoveryDraft, sections, sourceImport, userId]);

  /** Undo history is scoped to a single editing session: Done commits the
   * plan, so there is nothing left to step back through. */
  const toggleEditing = () => {
    if (isEditing) {
      // Selection is an editing affordance; do not leave a section or item
      // highlighted after returning to the read-only plan view.
      setSelectedPlanTarget(null);
    }
    resetDraftHistory();
    setIsEditing((editing) => !editing);
  };

  const startFromScratch = () => {
    const nextSections = createEmptyServicePlanSections();
    updateDraft({
      sections: nextSections,
      planName: occurrence.name || service.name || "",
    });
    // Sole starter section is the only place items can go — select it so the
    // footer Add item control is immediately usable without an extra click.
    setSelectedPlanTarget({ sectionId: nextSections[0].id });
    setIsEditing(true);
  };

  const applySavedTemplate = (template: ServicePlanTemplate) => {
    updateDraft({
      sections: cloneSectionsFromTemplate(template.sections),
      ...(planName
        ? {}
        : { planName: occurrence.name || service.name || "" }),
    });
    setIsEditing(true);
    if (!templateResource) {
      setStandalonePlanTemplates((current) =>
        current.some((item) => item.templateId === template.templateId)
          ? current
          : [...current, template],
      );
    }
    const nextHistory = rememberServicePlanTemplate(
      churchId,
      service.serviceId,
      template.templateId,
    );
    setLastUsedTemplateIds((current) => ({ ...current, ...nextHistory }));
    showToast(`Applied "${template.name}".`, "success");
  };

  /**
   * An import is meant to be reviewed in full, so it always lands on "All
   * teams" with notes shown. The team filter is shared with the public plan
   * view and persists across sessions, so an operator who once focused a
   * single team there would otherwise open a freshly imported plan and see
   * only that team's notes — looking exactly like every other team's notes
   * failed to import. The stored value has to be cleared too, or the effect
   * that restores the saved preference re-applies it immediately.
   */
  const showAllTeamNotesForReview = () => {
    setTeamNotesFilter("");
    writeServicePublicNotesTeam("");
    setRoleNotesFilter("");
    setHideNotes(false);
    writeServicePlanHideNotes(false);
  };

  const handleHideNotesChange = (checked: boolean) => {
    setHideNotes(checked);
    writeServicePlanHideNotes(checked);
  };

  const handleImportSourceChange = (value: string) => {
    const next = parseImportSourceValue(value);
    setImportSource(next);
    writeServicePlanImportSource(next);
  };

  const openPlanningCenterPdfPicker = () => {
    handleImportSourceChange("planningCenterPdf");
    // Keep this in the same user-gesture turn as the menu click so the OS
    // file dialog is allowed to open.
    planningCenterPdfInputRef.current?.click();
  };

  const openImportSourceForm = (source: ServicePlanImportSource) => {
    handleImportSourceChange(source);
    if (source === "worshipSync") setWorshipSyncImportKind("link");
    if (source === "planningCenterPdf") {
      if (hasPlanContent) setShowImport(true);
      else openPlanningCenterPdfPicker();
      return;
    }
    setShowImport(true);
  };

  const openImportUpdates = () => {
    const preferredSource =
      sourceImport?.source === "planningCenterPdf" ||
        sourceImport?.source === "planningCenter" ||
        sourceImport?.source === "servicePlanning"
        ? sourceImport.source
        : readServicePlanImportSource();
    setImportSource(preferredSource);
    writeServicePlanImportSource(preferredSource);
    setImportUrl(
      preferredSource === "servicePlanning" &&
        sourceImport?.source === "servicePlanning"
        ? sourceImport.sourceUrl
        : preferredSource === "servicePlanning"
          ? importUrl
          : "",
    );
    if (sourceImport?.source === "planningCenter") {
      setImportPcoServiceTypeId(sourceImport.planningCenterServiceTypeId || "");
      setImportPcoPlanId(sourceImport.planningCenterPlanId || "");
    }
    setShowImport(true);
  };

  const prepareImportedPlanData = (
    data: ServicePlanningImportData,
    source: ServicePlanImportSource,
    nextSourceUrl: string,
    sourceExtras: {
      planningCenterServiceTypeId?: string;
      planningCenterPlanId?: string;
    } = {},
    operationScope?: {
      currentSections: ServicePlanSection[] | null;
      editorIdentity: string;
      draftVersion: number;
      baseRevision: number;
      scopeKey: string;
      suggestionKey?: string;
    },
    defaultBibleVersion = churchBibleVersion.defaultBibleVersion,
  ) => {
    const currentSections = operationScope
      ? operationScope.currentSections
      : sections;
    const currentHasPlanContent = Boolean(
      currentSections?.some((section) => section.elements.length > 0),
    );
    const parsedSections = buildServicePlanSectionsFromImport(data, allSongDocs, {
      classifyExternalTitle: source === "servicePlanning",
      preserveSourceTitle: source === "planningCenterPdf",
      defaultBibleVersion,
      knownPeople: [
        ...members.map((member) => memberName(member)),
        ...(churchIntegrations?.servicePlanning?.people || []).flatMap((person) => [
          person.displayName,
          ...person.names,
        ]),
      ],
    });
    const pdfRefreshSections = source === "planningCenterPdf"
      ? preparePlanningCenterPdfImport(currentSections || [], parsedSections)
      : undefined;
    const importedSections = pdfRefreshSections?.importedSections || parsedSections;
    const hasElements = importedSections.some((section) => section.elements.length > 0);
    const hasSourceTiming = importedSections.some((section) =>
      section.elements.some((element) => Boolean(element.startTime)),
    );
    // Preserve the source's actual schedule when the printout provides it.
    // Older printouts without time columns still receive our normal
    // occurrence-time anchor as a useful starting point.
    const freshImportSections =
      hasElements && !hasSourceTiming
        && planTimezone
        ? applyPlanAnchorStartTime(
          importedSections,
          occurrenceLocalTime(occurrence.startsAt, planTimezone),
        )
        : importedSections;
    // A plan with no items yet has nothing to reconcile — a draft started
    // from scratch carries one empty section, which would otherwise survive
    // the refresh and leave a stray blank section above the imported ones.
    let nextSections =
      currentHasPlanContent && currentSections
        ? refreshServicePlanFromImport(
            pdfRefreshSections?.currentSections || currentSections,
            importedSections,
            {
              ...refreshOptions,
              suggestLegacyMatches: true,
              planningCenterPdfMatch: source === "planningCenterPdf",
              trackSameSectionSourceOrder: source === "planningCenter",
              // Only plans imported before item-level provenance existed can have
              // their unmarked items regarded as source-owned, and then only when
              // removal was chosen. PDF refreshes cannot distinguish legacy source
              // rows from manual rows, so leave every unmarked PDF-plan item alone.
              treatUnmarkedItemsAsSource:
                source !== "planningCenterPdf" && refreshOptions.removeMissing && isLegacyUntrackedImport,
            },
        )
        : freshImportSections;
    const recalculateTimeline = source === "planningCenterPdf" && !hasSourceTiming;
    const existingAnchor = currentSections
      ?.flatMap((section) => section.elements)
      .map((element) => element.startTime?.trim() || "")
      .find((startTime) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)) || "";
    const timelineAnchorStartTime = existingAnchor || occurrenceLocalTime(
      occurrence.startsAt,
      planTimezone || "UTC",
    );
    if (source === "planningCenterPdf" && currentHasPlanContent && currentSections) {
      if (recalculateTimeline && timelineAnchorStartTime) {
        nextSections = applyPlanAnchorStartTime(nextSections, timelineAnchorStartTime);
      }
    }
    // One draft update, so undo reverts the whole import rather than peeling
    // it back a field at a time. The occurrence being planned names the plan
    // — the imported source's own plan label (its own date/service, not
    // necessarily this one) is provenance info only, kept on
    // sourceImport.planLabel, never the name.
    const nextSourceImport = buildServicePlanSourceImport(
      data,
      nextSourceUrl,
      source,
      sourceExtras,
    );
    const preview: ServicePlanImportPreview = {
      currentSections: currentSections || [],
      sections: nextSections,
      importedSections,
      sourceImport: nextSourceImport,
      summary: summarizeServicePlanImport(
        currentSections || [],
        nextSections,
        { microphones, iemEquipment },
        {
          dependentTimingShifts: recalculateTimeline,
          trackSameSectionMoves: source === "planningCenterPdf" || source === "planningCenter",
        },
      ),
      recalculateTimeline,
      timelineAnchorStartTime,
      editorIdentity: operationScope?.editorIdentity ?? editorIdentityKey,
      draftVersion: operationScope?.draftVersion ?? draftChangeVersionRef.current,
      baseRevision: operationScope?.baseRevision ?? (
        pendingRemotePlanRef.current?.revision ??
        basePlanRef.current?.revision ??
        plan?.revision ??
        0
      ),
      scopeKey: operationScope?.scopeKey ?? planningCenterScopeKey,
      ...(source === "planningCenter"
        ? { sourceFingerprint: JSON.stringify(data) }
        : {}),
      allowSourceLinkOnly: source === "planningCenter" && (
        sourceImport?.source !== "planningCenter" ||
        sourceImport.planningCenterServiceTypeId !== sourceExtras.planningCenterServiceTypeId ||
        sourceImport.planningCenterPlanId !== sourceExtras.planningCenterPlanId
      ) && isValidPlanningCenterId(sourceExtras.planningCenterServiceTypeId) &&
        isValidPlanningCenterId(sourceExtras.planningCenterPlanId),
      ...(operationScope?.suggestionKey
        ? { suggestionKey: operationScope.suggestionKey }
        : {}),
    };
    return {
      currentHasPlanContent,
      nextSections,
      nextSourceImport,
      preview,
    };
  };
  // Discovery captures the draft identity before its network work. This ref
  // gives it the current shared import pipeline only after that snapshot is
  // revalidated, without rerunning a Planning Center request for each edit.
  const prepareImportedPlanDataRef = useRef(prepareImportedPlanData);
  prepareImportedPlanDataRef.current = prepareImportedPlanData;

  const applyImportedPlanData = (
    data: ServicePlanningImportData,
    source: ServicePlanImportSource,
    nextSourceUrl: string,
    sourceExtras: {
      planningCenterServiceTypeId?: string;
      planningCenterPlanId?: string;
    } = {},
    defaultBibleVersion = churchBibleVersion.defaultBibleVersion,
  ) => {
    const prepared = prepareImportedPlanData(
      data,
      source,
      nextSourceUrl,
      sourceExtras,
      undefined,
      defaultBibleVersion,
    );
    if (prepared.currentHasPlanContent) {
      setImportPreview(prepared.preview);
      setShowImport(false);
      return;
    }
    applyImportedDraft({
      sections: prepared.nextSections,
      planName: occurrence.name || service.name || "",
      sourceImport: prepared.nextSourceImport,
    });
    setPlanningCenterSuggestion(null);
    const newAmbiguities = prepared.nextSections.flatMap((section) =>
      section.elements.filter((element) => element.importAmbiguity && servicePlanImportAmbiguityShouldQueue(element.importAmbiguity)).map((element) => element.id),
    );
    if (newAmbiguities.length) openAmbiguityDialog(newAmbiguities, true);
    setShowImport(false);
    setImportUrl("");
    setIsEditing(true);
    showAllTeamNotesForReview();
    showToast(
      `Imported from ${servicePlanImportSourceLabel(source)}. Review the plan.`,
      "success",
    );
  };

  const beginPlanImport = (options: { planningCenter?: boolean } = {}) => {
    planningCenterDiscoveryOperationRef.current = null;
    setPlanningCenterSuggestion(null);
    const importEditorIdentityKey = editorIdentityKey;
    const draftVersionAtStart = draftChangeVersionRef.current;
    const planningCenterScopeAtStart = planningCenterScopeKey;
    const planningCenterConnectionAtStart = planningCenterConnectionKey;
    const operation = Symbol("plan-import");
    importOperationRef.current = operation;
    setImporting(true);
    const ownsImportOperation = () => isMountedRef.current
      && currentEditorIdentityRef.current === importEditorIdentityKey
      && importOperationRef.current === operation;
    return {
      importEditorIdentityKey, draftVersionAtStart, operation,
      ownsImportOperation,
      isCurrentImport: () => ownsImportOperation()
        && (!options.planningCenter || (
          currentPlanningCenterScopeKeyRef.current === planningCenterScopeAtStart &&
          currentPlanningCenterConnectionKeyRef.current === planningCenterConnectionAtStart
        ))
    };
  };

  const fetchPlanningCenterImport = async (
    serviceTypeId: string,
    planId: string,
  ) => {
    if (!churchId) throw new Error("A church is required to connect Planning Center.");
    const imported = await getPlanningCenterPlanImport(
      churchId,
      serviceTypeId,
      planId,
    );
    if (
      String(imported.serviceTypeId) !== serviceTypeId ||
      String(imported.planId) !== planId
    ) {
      throw new Error("Planning Center returned a different plan than the one selected.");
    }
    return {
      imported,
      data: {
        planLabel: imported.planLabel,
        sections: imported.sections,
        teamAssignments: imported.teamAssignments,
      } satisfies ServicePlanningImportData,
      sourceUrl: imported.sourceUrl,
      sourceExtras: {
        planningCenterServiceTypeId: imported.serviceTypeId,
        planningCenterPlanId: imported.planId,
      },
    };
  };
  const fetchPlanningCenterImportRef = useRef(fetchPlanningCenterImport);
  fetchPlanningCenterImportRef.current = fetchPlanningCenterImport;

  const importPlanningCenterSuggestion = async (
    suggestion: PlanningCenterSuggestion,
    candidate: PlanningCenterPlanSummary,
  ) => {
    if (!canEdit || !churchId || !planningCenterConnected || !liveImportSafeRef.current) {
      if (!liveImportSafeRef.current) {
        showToast("Plan updates are paused while this service is live. Review them after the service.");
      }
      return;
    }
    const currentRevision = getPlanningCenterBaseRevision();
    if (
      suggestion.scopeKey !== planningCenterScopeKey ||
      suggestion.editorIdentity !== editorIdentityKey ||
      suggestion.draftVersion !== draftChangeVersionRef.current ||
      suggestion.baseRevision !== currentRevision ||
      autosaveState !== "saved" ||
      pendingRemotePlanRef.current
    ) {
      showToast("The plan changed. Check Planning Center again before reviewing updates.");
      return;
    }

    const { isCurrentImport, ownsImportOperation } = beginPlanImport({ planningCenter: true });
    setPlanningCenterSuggestion({
      ...suggestion,
      kind: "checking",
      message: "Loading the selected plan from Planning Center.",
    });
    const startingSections = sections;
    const startingDraftVersion = draftChangeVersionRef.current;
    const startingRevision = currentRevision;
    const operationScope = {
      currentSections: startingSections,
      editorIdentity: editorIdentityKey,
      draftVersion: startingDraftVersion,
      baseRevision: startingRevision,
      scopeKey: suggestion.scopeKey,
      suggestionKey: suggestion.key,
    };
    const isCurrentSuggestionImport = () =>
      isCurrentImport() &&
      currentPlanningCenterScopeKeyRef.current === suggestion.scopeKey &&
      draftChangeVersionRef.current === startingDraftVersion &&
      getPlanningCenterBaseRevision() === startingRevision &&
      JSON.stringify(sections) === JSON.stringify(startingSections) &&
      liveImportSafeRef.current;
    try {
      const defaultBibleVersion = await refreshChurchBibleVersion();
      const result = await fetchPlanningCenterImport(
        candidate.serviceTypeId,
        candidate.id,
      );
      if (!isCurrentSuggestionImport()) return;
      const prepared = prepareImportedPlanData(
        result.data,
        "planningCenter",
        result.sourceUrl,
        result.sourceExtras,
        operationScope,
        defaultBibleVersion,
      );
      if (
        prepared.preview.summary.changes.length === 0 &&
        !prepared.preview.allowSourceLinkOnly
      ) {
        setPlanningCenterSuggestion({
          ...suggestion,
          kind: "upToDate",
          candidate,
          preview: undefined,
          message: "This plan is up to date with Planning Center.",
        });
        return;
      }
      if (prepared.currentHasPlanContent) {
        setPlanningCenterSuggestion({
          ...suggestion,
          kind: prepared.preview.summary.changes.length === 0 ? "available" : "updates",
          candidate,
          preview: prepared.preview,
          ...(prepared.preview.summary.changes.length === 0
            ? { message: "The plans already match. Link this Planning Center plan for future update checks." }
            : {}),
        });
        setImportPreview(prepared.preview);
        return;
      }
      applyImportedDraft({
        sections: prepared.nextSections,
        planName: occurrence.name || service.name || "",
        sourceImport: prepared.nextSourceImport,
      });
      const newAmbiguities = prepared.nextSections.flatMap((section) =>
        section.elements
          .filter((element) => element.importAmbiguity && servicePlanImportAmbiguityShouldQueue(element.importAmbiguity))
          .map((element) => element.id),
      );
      if (newAmbiguities.length) openAmbiguityDialog(newAmbiguities, true);
      setPlanningCenterSuggestion(null);
      setIsEditing(true);
      showAllTeamNotesForReview();
      showToast("Imported from Planning Center. Review the plan.", "success");
    } catch (error) {
      if (!isCurrentSuggestionImport()) return;
      setPlanningCenterSuggestion({
        ...suggestion,
        kind: "unavailable",
        message: error instanceof Error
          ? error.message
          : "Could not load this Planning Center plan. Try again.",
      });
    } finally {
      if (ownsImportOperation()) setImporting(false);
    }
  };

  const handlePlanningCenterPdfSelected = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const { draftVersionAtStart, isCurrentImport, ownsImportOperation } = beginPlanImport();
    try {
      const defaultBibleVersion = await refreshChurchBibleVersion();
      const text = await extractTextFromPdfFile(file);
      if (!isCurrentImport()) return;
      if (draftChangeVersionRef.current !== draftVersionAtStart) {
        showToast("The plan changed. Import it again to review the latest draft.");
        return;
      }
      const data = parsePlanningCenterPdfText(text, defaultBibleVersion);
      applyImportedPlanData(data, "planningCenterPdf", "", {}, defaultBibleVersion);
    } catch (error) {
      if (!isCurrentImport()) return;
      showApiErrorToast(
        showToast,
        error,
        "Could not import from Planning Center PDF.",
      );
    } finally {
      if (ownsImportOperation()) setImporting(false);
    }
  };

  const handleImportPlan = async () => {
    const usingPcoAccount = importSource === "planningCenter";
    const trimmedUrl = importUrl.trim();
    if (importSource === "planningCenterPdf") {
      openPlanningCenterPdfPicker();
      return;
    }
    if (usingPcoAccount && (!churchId || !importPcoServiceTypeId || !importPcoPlanId))
      return;
    if (!usingPcoAccount && !trimmedUrl) return;
    const { importEditorIdentityKey, draftVersionAtStart, operation, isCurrentImport, ownsImportOperation } =
      beginPlanImport({ planningCenter: usingPcoAccount });
    const sourceLabel = servicePlanImportSourceLabel(importSource);
    try {
      const defaultBibleVersion = importSource === "worshipSync"
        ? churchBibleVersion.defaultBibleVersion
        : await refreshChurchBibleVersion();
      if (importSource === "worshipSync") {
        const shareId = shareIdFromPublicServiceUrl(trimmedUrl);
        if (!shareId) throw new Error("Enter a public WorshipSync service-plan link.");
        const snapshot = await getPublicServiceFlow(shareId);
        if (!isCurrentImport()) return;
        const proposal: NativeImportProposal = {
          sections: publicServiceFlowToSections(
            snapshot.service,
            allSongDocs,
            defaultBibleVersion,
          ),
          editorIdentity: importEditorIdentityKey, draftVersion: draftVersionAtStart, operation,
        };
        if (!validateNativeImport(proposal)) return;
        if (hasPlanContent) setPendingNativeImport(proposal);
        else applyNativeImportedSections(proposal);
        setShowImport(false);
        return;
      }
      let data: ServicePlanningImportData;
      let nextSourceUrl = "";
      let sourceExtras: {
        planningCenterServiceTypeId?: string;
        planningCenterPlanId?: string;
      } = {};

      if (usingPcoAccount && churchId) {
        const result = await fetchPlanningCenterImport(
          importPcoServiceTypeId,
          importPcoPlanId,
        );
        data = result.data;
        nextSourceUrl = result.sourceUrl;
        sourceExtras = result.sourceExtras;
      } else {
        data = await getServicePlanningImportDataFromUrl(trimmedUrl);
        nextSourceUrl = trimmedUrl;
      }

      if (!isCurrentImport()) return;
      if (draftChangeVersionRef.current !== draftVersionAtStart) {
        showToast("The plan changed. Import it again to review the latest draft.");
        return;
      }
      applyImportedPlanData(
        data,
        importSource,
        nextSourceUrl,
        sourceExtras,
        defaultBibleVersion,
      );
    } catch (error) {
      if (!isCurrentImport()) return;
      showApiErrorToast(showToast, error, `Could not import from ${sourceLabel}.`);
    } finally {
      if (ownsImportOperation()) setImporting(false);
    }
  };

  const validateNativeImport = (proposal: NativeImportProposal) => {
    if (!isMountedRef.current || currentEditorIdentityRef.current !== proposal.editorIdentity
      || importOperationRef.current !== proposal.operation) return false;
    if (draftChangeVersionRef.current !== proposal.draftVersion) {
      setPendingNativeImport(null);
      showToast("The plan changed. Import it again to review the latest draft.");
      return false;
    }
    return true;
  };

  const applyNativeImportedSections = (proposal: NativeImportProposal) => {
    if (!validateNativeImport(proposal)) return;
    updateDraft({ sections: proposal.sections, sourceImport: undefined });
    setPendingNativeImport(null);
    setImportUrl("");
    setShowImport(false);
    setIsEditing(true);
    showAllTeamNotesForReview();
    showToast("Imported WorshipSync plan. Review the content.", "success");
  };

  const handleWorshipSyncJsonSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const { importEditorIdentityKey, draftVersionAtStart, operation, isCurrentImport, ownsImportOperation } = beginPlanImport();
    try {
      const defaultBibleVersion = await refreshChurchBibleVersion();
      const text = await file.text();
      if (!isCurrentImport()) return;
      const parsed: unknown = JSON.parse(text);
      const proposal: NativeImportProposal = {
        sections: importWorshipSyncPlan(parsed, {
          targetChurchId: churchId,
          songs: allSongDocs,
          defaultBibleVersion,
        }),
        editorIdentity: importEditorIdentityKey, draftVersion: draftVersionAtStart, operation,
      };
      if (!validateNativeImport(proposal)) return;
      setShowImport(false);
      if (hasPlanContent) setPendingNativeImport(proposal);
      else applyNativeImportedSections(proposal);
    } catch (error) {
      if (!isCurrentImport()) return;
      showApiErrorToast(showToast, error, "Could not import this WorshipSync plan file.");
    } finally {
      if (ownsImportOperation()) setImporting(false);
    }
  };

  const downloadWorshipSyncPlan = () => {
    if (!sections) return;
    const file = exportWorshipSyncPlan(sections, churchId, allSongDocs);
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `worshipsync-plan-${plan?.date || planKey.split("@").at(-1) || "service"}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const applyImportedDraft = (draft: {
    sections: ServicePlanSection[];
    planName: string;
    sourceImport: ServicePlanSourceImport;
  }) => {
    updateDraft(draft);
  };

  const closeImportPreview = () => {
    importPreviewApplyOperationRef.current = null;
    importPreviewRef.current = null;
    setIsApplyingImportPreview(false);
    setImportPreview(null);
  };

  const requestPlanningCenterRetry = useCallback((message: string) => {
    setPlanningCenterSuggestion({
      key: `${planningCenterScopeKey}:retry`,
      dismissalKey: `${planningCenterScopeKey}:retry`,
      scopeKey: planningCenterScopeKey,
      editorIdentity: editorIdentityKey,
      draftVersion: draftChangeVersionRef.current,
      baseRevision: getPlanningCenterBaseRevision(),
      kind: "unavailable",
      message,
    });
  }, [editorIdentityKey, getPlanningCenterBaseRevision, planningCenterScopeKey]);

  const getSelectedImportSections = (selectedChangeKeys: string[]) => {
    if (!importPreview) return undefined;
    const selected = applySelectedServicePlanImportChanges(
      importPreview.currentSections, importPreview.sections, importPreview.summary, new Set(selectedChangeKeys),
    );
    return selectedChangeKeys.length && importPreview.recalculateTimeline && importPreview.timelineAnchorStartTime
      ? applyPlanAnchorStartTime(selected, importPreview.timelineAnchorStartTime)
      : selected;
  };

  const applyImportPreview = async (selectedChangeKeys: string[]) => {
    const preview = importPreviewRef.current;
    if (!preview || importPreviewApplyOperationRef.current) return;
    const operation = Symbol("service-plan-import-apply");
    importPreviewApplyOperationRef.current = operation;
    setIsApplyingImportPreview(true);
    const isCurrentPreview = () =>
      isMountedRef.current &&
      importPreviewApplyOperationRef.current === operation &&
      importPreviewRef.current === preview &&
      preview.editorIdentity === currentEditorIdentityRef.current &&
      preview.draftVersion === draftChangeVersionRef.current &&
      preview.baseRevision === getPlanningCenterBaseRevision() &&
      (preview.sourceImport.source !== "planningCenter" ||
        preview.scopeKey === currentPlanningCenterScopeKeyRef.current) &&
      (!preview.suggestionKey || (
        planningCenterSuggestion?.key === preview.suggestionKey &&
        planningCenterSuggestion.scopeKey === preview.scopeKey
      )) &&
      (!preview.suggestionKey || liveImportSafeRef.current);
    const closeStalePreview = () => {
      if (
        !isMountedRef.current ||
        importPreviewApplyOperationRef.current !== operation ||
        importPreviewRef.current !== preview
      ) return;
      closeImportPreview();
      if (preview.sourceImport.source === "planningCenter") requestPlanningCenterRetry(
        "The plan changed. Check Planning Center again before applying updates.",
      );
      showToast(!liveImportSafeRef.current && preview.suggestionKey
        ? "Plan updates are paused while this service is live. Review them after the service."
        : preview.sourceImport.source === "planningCenter"
          ? "The plan changed. Check Planning Center again before applying updates."
          : "The plan changed. Import it again to review the latest draft.");
    };

    try {
      if (!isCurrentPreview() || JSON.stringify(sections) !== JSON.stringify(preview.currentSections)) {
        closeImportPreview();
        if (preview.sourceImport.source === "planningCenter") requestPlanningCenterRetry(
          "The plan changed. Check Planning Center again before applying updates.",
        );
        showToast(!liveImportSafeRef.current && preview.suggestionKey
          ? "Plan updates are paused while this service is live. Review them after the service."
          : preview.sourceImport.source === "planningCenter"
            ? "The plan changed. Check Planning Center again before applying updates."
            : "The plan changed. Import it again to review the latest draft.");
        return;
      }

      if (preview.sourceImport.source === "planningCenter") {
        const serviceTypeId = preview.sourceImport.planningCenterServiceTypeId || "";
        const planId = preview.sourceImport.planningCenterPlanId || "";
        if (
          !isValidPlanningCenterId(serviceTypeId) ||
          !isValidPlanningCenterId(planId) ||
          !preview.sourceFingerprint
        ) {
          closeImportPreview();
          requestPlanningCenterRetry("This Planning Center preview is no longer available. Check for updates again.");
          showToast("This Planning Center preview is no longer available. Check for updates again.");
          return;
        }
        const latest = await fetchPlanningCenterImportRef.current(serviceTypeId, planId);
        if (!isCurrentPreview()) {
          closeStalePreview();
          return;
        }
        if (JSON.stringify(latest.data) !== preview.sourceFingerprint) {
          closeImportPreview();
          requestPlanningCenterRetry("Planning Center changed while you were reviewing. Check again to review the latest updates.");
          showToast("Planning Center changed while you were reviewing. Review the latest updates.");
          return;
        }
      }

      if (!isCurrentPreview()) return;
      const actionableKeys = new Set(preview.summary.changes
        .map((change) => `${change.kind}:${change.id}`));
      const hasSelectedChanges = selectedChangeKeys.some((key) => actionableKeys.has(key));
      if (!hasSelectedChanges) {
        if (preview.allowSourceLinkOnly && preview.summary.changes.length === 0) {
          applyImportedDraft({
            sections: preview.currentSections,
            planName: occurrence.name || service.name || "",
            sourceImport: preview.sourceImport,
          });
          closeImportPreview();
          setIsEditing(true);
          showToast("Planning Center plan linked. Future updates can be reviewed here.", "success");
        }
        return;
      }
      const selectedSections = applySelectedServicePlanImportChanges(
        preview.currentSections,
        preview.sections,
        preview.summary,
        new Set(selectedChangeKeys),
      );
      const selectedWithTimeline = selectedChangeKeys.length && preview.recalculateTimeline && preview.timelineAnchorStartTime
        ? applyPlanAnchorStartTime(selectedSections, preview.timelineAnchorStartTime)
        : selectedSections;
      applyImportedDraft({
        sections: selectedWithTimeline,
        planName: occurrence.name || service.name || "",
        sourceImport: preview.sourceImport,
      });
      const newAmbiguities = getNewServicePlanImportAmbiguityIds(
        preview.currentSections,
        selectedWithTimeline,
      );
      if (newAmbiguities.length) openAmbiguityDialog(newAmbiguities, true);
      closeImportPreview();
      setImportUrl("");
      setIsEditing(true);
      showAllTeamNotesForReview();
      showToast(
        `Imported from ${servicePlanImportSourceLabel(preview.sourceImport.source)}. Review the plan.`,
        "success",
      );
      if (preview.suggestionKey) setPlanningCenterSuggestion(null);
    } catch (error) {
      if (isCurrentPreview()) {
        showApiErrorToast(
          showToast,
          error,
          "Could not verify the Planning Center plan. Try again.",
        );
      } else {
        closeStalePreview();
      }
    } finally {
      if (importPreviewApplyOperationRef.current === operation) {
        importPreviewApplyOperationRef.current = null;
        setIsApplyingImportPreview(false);
      }
    }
  };

  const reviewPlanningCenterSuggestion = (suggestion: PlanningCenterSuggestion) => {
    const currentRevision = getPlanningCenterBaseRevision();
    if (
      !liveImportSafeRef.current ||
      suggestion.editorIdentity !== currentEditorIdentityRef.current ||
      suggestion.scopeKey !== currentPlanningCenterScopeKeyRef.current ||
      suggestion.draftVersion !== draftChangeVersionRef.current ||
      suggestion.baseRevision !== currentRevision ||
      autosaveState !== "saved" ||
      pendingRemotePlanRef.current
    ) {
      showToast(!liveImportSafeRef.current
        ? "Plan updates are paused while this service is live. Review them after the service."
        : "The plan changed. Check Planning Center again before reviewing updates.");
      return;
    }
    if (suggestion.preview) {
      setImportPreview(suggestion.preview);
      return;
    }
    if (suggestion.candidate) {
      void importPlanningCenterSuggestion(suggestion, suggestion.candidate);
    }
  };

  const updateRefreshOption = (
    key: keyof Omit<ServicePlanningRefreshOptions, "treatUnmarkedItemsAsSource">,
    checked: boolean,
  ) => {
    setRefreshOptions((current) => ({ ...current, [key]: checked }));
  };

  const handleAddElement = (sectionId: string, insertAfterElementId?: string): string | null => {
    if (!sections || !planTimezone) return null;
    const existingElementIds = new Set(
      sections.flatMap((section) => section.elements.map((element) => element.id)),
    );
    let next = addElement(sections, sectionId, "free", insertAfterElementId);
    const newElement = next
      .find((section) => section.id === sectionId)
      ?.elements.find((element) => !existingElementIds.has(element.id));
    if (!newElement) return null;
    const anchor = next
      .flatMap((section) => section.elements)
      .find((element) => element.startTime)?.startTime
      || occurrenceLocalTime(occurrence.startsAt, planTimezone);
    next = applyPlanAnchorStartTime(next, anchor);
    updateDraftSections(next);
    setSelectedPlanTarget({ sectionId, elementId: newElement.id });
    window.requestAnimationFrame(() => {
      const row = document.getElementById(servicePlanElementDomId(newElement.id));
      row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      row?.querySelector<HTMLInputElement>('input[placeholder="Item name"]')?.focus({ preventScroll: true });
    });
    return newElement.id;
  };

  const handleAddSection = () => {
    if (!sections) return;
    const selectedSectionId = selectedPlanTarget?.sectionId;
    const next = addSection(sections, "New section", selectedSectionId);
    const newSection = next.find(
      (section) => !sections.some((existing) => existing.id === section.id),
    );
    updateDraftSections(next);
    if (!newSection) return;
    setSelectedPlanTarget({ sectionId: newSection.id });
    window.requestAnimationFrame(() => {
      const section = document.getElementById(servicePlanSectionDomId(newSection.id));
      section?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      section?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
    });
  };

  const ensurePublishedUrls = async ({
    flushBeforeReuse = false,
  }: { flushBeforeReuse?: boolean } = {}): Promise<ServicePlanPublicUrls | null> => {
    if (!churchId || !planKey || !plan) return null;
    if (!flushBeforeReuse && plan.published && publicUrls?.team) return publicUrls;
    if (!(await autosave.flush())) return null;
    if (plan.published && publicUrls?.team) return publicUrls;
    const result = await publishServicePlan(churchId, planKey);
    setPlan(result.servicePlan);
    const urls = urlsFromPublishResult(result);
    setPublicUrls(urls);
    return urls;
  };

  const sharePlanLink = async (
    kind: "detailed" | "simple",
    action: "copy" | "view",
  ) => {
    if (!churchId || !planKey || !plan) return;
    setPublishing(true);
    try {
      const urls = await ensurePublishedUrls();
      if (!urls?.team) {
        showToast("Could not get a share link. Try again.", "error");
        return;
      }
      const url =
        kind === "detailed" ? urls.team : urls.general || urls.team;
      const label = kind === "detailed" ? "Detailed view" : "Simple view";
      if (action === "view") {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      try {
        await navigator.clipboard?.writeText(url);
        showToast(`${label} link copied.`, "success");
      } catch {
        showToast(`${label} link is ready. Use Share to copy it again.`, "success");
      }
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not publish this service plan.");
    } finally {
      setPublishing(false);
    }
  };

  const openServicePlanEmailModal = (shareVersion: ServicePlanShareVersion) => {
    setShareMenuOpen(false);
    setPlanActionsOpen(false);
    setPlanActionsView("root");
    setEmailModalInitialVersion(shareVersion);
    setEmailModalOpen(true);
  };

  const handleSendServicePlanEmail = async (draft: ServicePlanEmailDraft) => {
    if (!churchId || !planKey || !plan) {
      throw new Error("This service plan is not ready to email. Try again in a moment.");
    }
    setPublishing(true);
    try {
      const urls = await ensurePublishedUrls({ flushBeforeReuse: true });
      if (!urls?.team) {
        throw new Error("Could not get a share link. Try again in a moment.");
      }
      return await sendServicePlanShareEmail(churchId, planKey, draft);
    } finally {
      setPublishing(false);
    }
  };

  /**
   * Makes this plan reachable through the church's shared links.
   *
   * Distinct from copying a per-plan URL: the current-service link is shared
   * once and resolves to whichever published plan is running or next, so this is
   * a recurring action with no URL to copy. Publishing several plans ahead is
   * expected — eligibility is per plan, and the link picks by time.
   */
  const handlePublish = async () => {
    if (!churchId || !planKey || !plan) return;
    setPublishing(true);
    try {
      if (!(await autosave.flush())) return;
      const result = await publishServicePlan(churchId, planKey);
      setPlan(result.servicePlan);
      setPublicUrls(urlsFromPublishResult(result));
      showToast("Shared links enabled.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not publish this service plan.");
    } finally {
      setPublishing(false);
    }
  };

  const handleUnpublish = async () => {
    if (!churchId || !planKey || !plan) return;
    setPublishing(true);
    try {
      const result = await unpublishServicePlan(churchId, planKey);
      setPlan(result.servicePlan);
      setPublicUrls(null);
      showToast("Shared links disabled.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not unpublish this service plan.");
    } finally {
      setPublishing(false);
    }
  };

  const handleMakePublicLive = useCallback(async (elementId: string) => {
    if (!churchId || !planKey || !plan) return;
    setUpdatingPublicLive(true);
    try {
      const result = await updateServicePlanPublicLive(churchId, planKey, {
        mode: plan.publicLive?.mode === "manual" ? "manual" : "anchored",
        currentElementId: elementId,
      });
      setPlan(result.servicePlan);
      notifyPlanTimingChange(result.servicePlan.sections, result.servicePlan);
      showToast(
        plan.publicLive?.mode === "manual"
          ? "Live item updated. Automatic advance remains paused."
          : "Live timeline updated. Following items will advance automatically.",
        "success",
      );
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update shared service progress.");
    } finally {
      setUpdatingPublicLive(false);
    }
  }, [churchId, notifyPlanTimingChange, plan, planKey, showToast]);

  const handlePauseAutomaticAdvance = async () => {
    if (!churchId || !planKey || !plan || !liveElementId) return;
    setUpdatingPublicLive(true);
    try {
      const result = await updateServicePlanPublicLive(churchId, planKey, {
        mode: "manual",
        currentElementId: liveElementId,
      });
      setPlan(result.servicePlan);
      notifyPlanTimingChange(result.servicePlan.sections, result.servicePlan);
      showToast("Automatic advance paused.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not pause automatic advance.");
    } finally {
      setUpdatingPublicLive(false);
    }
  };

  const handleContinueAutomaticAdvance = async () => {
    if (!churchId || !planKey || !plan || !liveElementId) return;
    setUpdatingPublicLive(true);
    try {
      const result = await updateServicePlanPublicLive(churchId, planKey, {
        mode: "anchored",
        currentElementId: liveElementId,
      });
      setPlan(result.servicePlan);
      notifyPlanTimingChange(result.servicePlan.sections, result.servicePlan);
      showToast("Automatic advance resumed.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not resume automatic advance.");
    } finally {
      setUpdatingPublicLive(false);
    }
  };

  const handleResumePublicSchedule = async () => {
    if (!churchId || !planKey || !plan) return;
    setUpdatingPublicLive(true);
    try {
      const result = await updateServicePlanPublicLive(churchId, planKey, {
        mode: "schedule",
      });
      setPlan(result.servicePlan);
      notifyPlanTimingChange(result.servicePlan.sections, result.servicePlan);
      showToast("Returned to the planned schedule.", "success");
    } catch (error) {
      showApiErrorToast(showToast, error, "Could not update shared service progress.");
    } finally {
      setUpdatingPublicLive(false);
    }
  };

  const anchorStartTime = sections?.[0]?.elements?.[0]?.startTime || "";
  const occurrenceTiming = planTimezone
    ? formatOccurrenceRowLabel(
        occurrence,
        getSharedOccurrenceTiming([occurrence], planTimezone),
        planTimezone,
      )
    : occurrence.serviceDate || plan?.date || "Service date unavailable";
  // Starter actions stay available both before a plan exists and after every
  // section has been removed. A fresh "Start from scratch" draft still has one
  // empty section, so it does not bounce back into this empty state.
  const defaultPlanTemplate =
    planTemplates.find(
      (template) =>
        template.templateId === defaultPlanTemplateId &&
        (!template.serviceId || template.serviceId === service.serviceId),
    ) || null;
  const defaultPlanTemplateMissing = Boolean(
    defaultPlanTemplateId && !planTemplatesLoading && !defaultPlanTemplate,
  );
  const primaryTemplate = resolvePrimaryServicePlanTemplate({
    templates: planTemplates,
    serviceId: service.serviceId,
    defaultTemplateId: defaultPlanTemplateId,
    lastUsedTemplateId: lastUsedTemplateIds[service.serviceId],
  });
  const loadingInitialContent = loading;
  const hasSections = Boolean(sections && sections.length > 0);
  /** Whether the draft holds anything an import would have to reconcile. */
  const hasPlanContent = Boolean(
    sections?.some((section) => section.elements.length > 0),
  );
  const derivedSectionsRef = useRef(sections);
  derivedSectionsRef.current = sections;
  const songReferencesKey = useMemo(
    () => JSON.stringify(
      (sections || []).map((section) =>
        section.elements.map((element) => [
          element.id,
          getServicePlanElementSongRefs(element),
        ]),
      ),
    ),
    [sections],
  );
  const noteAudienceOptionsKey = useMemo(
    () => JSON.stringify(
      (sections || []).map((section) =>
        section.elements.map((element) => [
          element.id,
          (element.teamNotes || []).map((note) => [
            note.scope,
            note.label,
            note.positionId,
            note.positionIds,
            note.teamId,
            note.teamIds,
            note.teamName,
            note.teamNames,
          ]),
          getServicePlanElementAssignees(element).map((assignee) =>
            assignee.microphoneIds || [],
          ),
          (element.microphoneAssignments || []).map((assignment) => [
            assignment.microphoneId,
            (assignment.audiences || []).map((audience) => [
              audience.positionId,
              audience.roleName,
              audience.teamId,
              audience.teamName,
            ]),
          ]),
        ]),
      ),
    ),
    [sections],
  );
  const noteAudienceOptions = useMemo(
    () => ({
      key: noteAudienceOptionsKey,
      labels: collectServicePlanTeamNoteLabels(
        derivedSectionsRef.current,
        microphoneAudiences,
      ),
      roles: collectServicePlanRoleNoteOptions(
        derivedSectionsRef.current,
        positions,
        teams,
        microphoneAudiences,
      ),
    }),
    [microphoneAudiences, noteAudienceOptionsKey, positions, teams],
  );
  const teamNoteLabels = noteAudienceOptions.labels;
  /** Scheduled slots on teams that use either kind of equipment, if any. */
  const equipmentRows = useMemo(
    () =>
      teamEquipment ? getTeamEquipmentRows(teamEquipment.rows, teams) : [],
    [teamEquipment, teams],
  );
  // Keep the workspace stable at three desktop tabs (four on mobile). The
  // equipment panel explains an empty catalog or a service with no eligible
  // scheduled roles, which is more useful than making the tab disappear.
  const showEquipmentTab = Boolean(teamEquipment);
  const showServingTab = Boolean(mobileServingContent);
  const activeTab: ServicePlanEditorTab =
    (planTab === "equipment" && !showEquipmentTab) ||
      (planTab === "serving" && !showServingTab)
      ? "plan"
      : planTab;
  const scheduledRows = useMemo(
    () => scheduledAssignmentRows || [],
    [scheduledAssignmentRows],
  );
  const filledScheduledRows = scheduledRows.filter((row) => Boolean(row.memberName));
  const teamById = useMemo(() => new Map(teams.map((team) => [team.teamId, team])), [teams]);
  const microphoneRows = equipmentRows.filter(
    (row) => teamById.get(row.teamId)?.usesMicrophoneAssignments,
  );
  const iemRows = equipmentRows.filter(
    (row) => teamById.get(row.teamId)?.usesIemAssignments,
  );
  const filledMicrophoneRows = microphoneRows.filter((row) => Boolean(row.memberName));
  const filledIemRows = iemRows.filter((row) => Boolean(row.memberName));
  const micCoveredRows = filledMicrophoneRows.filter((row) => row.microphoneIds.length > 0);
  const iemCoveredRows = filledIemRows.filter((row) => (row.iemIds || []).length > 0);
  const respondedRows = filledScheduledRows.filter((row) => (row.response || "pending") !== "pending");
  // Empty 0/0 fill/response/mic counts are noise — only surface the summary when
  // there is at least one scheduled slot (or mic coverage) worth scanning.
  const hasFillStats = scheduledRows.length > 0;
  const hasResponseStats = filledScheduledRows.length > 0;
  const hasMicStats = micCoveredRows.length > 0 || filledMicrophoneRows.length > 0;
  const hasIemStats = iemCoveredRows.length > 0 || filledIemRows.length > 0;
  const hasUsefulSummary = hasFillStats || hasMicStats || hasIemStats;
  const hasSummaryDetails = hasMicStats || hasIemStats;
  const workspaceSummary = hasUsefulSummary ? (
    <div id="service-plan-summary" className="shrink-0 rounded-lg border border-gray-700/80 bg-gray-900/70 px-2.5 py-1.5 text-xs" aria-label="Service summary">
      <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-gray-100">{plan || hasSections ? "Plan ready" : "Plan needs work"}</span>
        {hasFillStats ? (
          <span className="text-gray-300">{filledScheduledRows.length}/{scheduledRows.length} filled</span>
        ) : null}
        {hasResponseStats ? (
          <span className="text-gray-300">{respondedRows.length}/{filledScheduledRows.length} responses</span>
        ) : null}
        {hasSummaryDetails ? (
          <Button
            type="button"
            variant="none"
            padding="px-1.5 py-0.5"
            className="ml-auto min-h-0 rounded font-normal text-cyan-300 hover:bg-gray-800 hover:text-cyan-100"
            aria-expanded={summaryExpanded}
            onClick={() => setSummaryExpanded((expanded) => !expanded)}
          >
            {summaryExpanded ? "Hide details" : "Details"}
          </Button>
        ) : null}
      </div>
      {summaryExpanded && hasSummaryDetails ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 border-t border-gray-700/70 pt-1 text-gray-400">
          {hasMicStats ? (
            <span>Mics: {micCoveredRows.length}/{filledMicrophoneRows.length} assigned</span>
          ) : null}
          {hasIemStats ? (
            <span>IEMs: {iemCoveredRows.length}/{filledIemRows.length} assigned</span>
          ) : null}
        </div>
      ) : null}
    </div>
  ) : null;
  const roleNoteOptions = noteAudienceOptions.roles;
  const scheduledPositionOptions = useMemo(
    () => {
      const options = new Map<string, ServicePlanRoleNoteOption>();
      positions
        .filter((position) => !position.archivedAt)
        .forEach((position) => options.set(position.positionId, {
          positionId: position.positionId,
          roleName: position.name,
          label: position.name,
          teamId: position.teamId,
          teamName: teams.find((team) => team.teamId === position.teamId)?.name,
          ...(position.icon ? { icon: position.icon } : {}),
        }));
      // Keep the picker useful while a lean/stale bootstrap is being hydrated:
      // schedule rows are authoritative for positions already visible on this
      // date and carry the same stable position IDs.
      scheduledRows.forEach((row) => {
        if (options.has(row.positionId)) return;
        options.set(row.positionId, {
          positionId: row.positionId,
          roleName: row.positionName,
          label: row.positionName,
          teamName: row.teamName,
        });
      });
      return Array.from(options.values());
    },
    [positions, scheduledRows, teams],
  );
  const teamNoteOptions = useMemo<ServicePlanTeamNoteOption[]>(
    () => collectServicePlanTeamNoteOptions(teams),
    [teams],
  );
  const effectiveTeamNotesFilter = teamNoteLabels.includes(teamNotesFilter)
    ? teamNotesFilter
    : "";
  const roleNoteFilterOptions = useMemo(
    () => roleNoteOptions.filter((role) =>
      roleNoteMatchesServicePlanTeam(role, effectiveTeamNotesFilter),
    ),
    [effectiveTeamNotesFilter, roleNoteOptions],
  );
  const selectedRoleNote = roleNoteFilterOptions.find(
    (role) => role.positionId === roleNotesFilter,
  );
  const notesPreferenceLabel = hideNotes
    ? "Hidden"
    : selectedRoleNote
      ? servicePlanRoleOptionDisplayLabel(selectedRoleNote, roleNoteFilterOptions)
      : effectiveTeamNotesFilter || "All";
  const activeNotesFilterLabel = hideNotes
    ? "Notes hidden"
    : selectedRoleNote
      ? `Notes: ${servicePlanRoleOptionDisplayLabel(selectedRoleNote, roleNoteFilterOptions)}`
      : effectiveTeamNotesFilter
        ? `Notes: ${effectiveTeamNotesFilter}`
        : null;
  const activeNotesFilterDescription = hideNotes
    ? "Notes hidden"
    : selectedRoleNote
      ? `Notes filtered by role: ${servicePlanRoleOptionDisplayLabel(selectedRoleNote, roleNoteFilterOptions)}`
      : effectiveTeamNotesFilter
        ? `Notes filtered by team: ${effectiveTeamNotesFilter}`
        : "";
  /**
   * Songs an import couldn't find that the library has since gained. Resolved
   * once for the whole plan rather than per row, since matching runs over the
   * whole library.
   */
  const resolvedSongReferences = useMemo(
    () => ({
      key: songReferencesKey,
      value: resolveServicePlanSongRefs(derivedSectionsRef.current, allSongDocs),
    }),
    [allSongDocs, songReferencesKey],
  );
  const resolvedSongRefs = resolvedSongReferences.value;
  const linkYouTubeVideoToSong = useCallback(
    async (song: DBItem, result: YouTubeSearchResult) => {
      if (!db) throw new Error("The song library is not available. Try again.");
      const existing = await loadSong(db, song._id);
      const currentLinks = existing.songLinks ?? [];
      const existingYouTubeIndex = currentLinks.findIndex(
        (link) => getYouTubeVideoReference(link.url)?.videoId === result.videoId,
      );
      if (existingYouTubeIndex >= 0) return;

      const replacementIndex = currentLinks.findIndex((link) =>
        getYouTubeVideoReference(link.url),
      );
      const nextLink = {
        id:
          replacementIndex >= 0
            ? currentLinks[replacementIndex].id
            : `youtube-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        label: "YouTube",
        url: result.watchUrl,
        ...(result.durationSeconds === undefined
          ? {}
          : { durationSeconds: result.durationSeconds }),
      };
      const nextLinks = [...currentLinks];
      if (replacementIndex >= 0) nextLinks[replacementIndex] = nextLink;
      else nextLinks.push(nextLink);

      const saved = await saveSong(db, { ...existing, songLinks: nextLinks }, existing);
      dispatch(applyItemDocumentChange({ id: saved._id, doc: songToLibraryProjection(saved) }));
      broadcastItemUpdate(saved);
    },
    [db, dispatch],
  );
  const viewLibrarySong = useMemo(() => {
    if (!viewSongRef || viewSongRef.kind !== "library") return null;
    return (
      allSongDocs.find(
        (doc) => doc._id === viewSongRef.songId && doc.type === "song",
      ) ?? null
    );
  }, [viewSongRef, allSongDocs]);
  // Pending ("Not in library") songs open Create song for operators who can
  // create library songs (full or music access) instead of a lyrics viewer.
  const viewPlainLyrics = useMemo(() => {
    if (!viewSongRef) return null;
    if (viewSongRef.kind === "pending") {
      return {
        title: viewSongRef.title,
        lyricsText: viewSongRef.lyricsText,
        emptyMessage:
          "This song is not in the library yet. Add it from Songs, then link it to this service.",
      };
    }
    if (viewLibrarySong) return null;
    return {
      title: viewSongRef.songName,
      lyricsText: "",
      emptyMessage:
        "This song is not in the library right now. Open Songs to restore it, then try again.",
    };
  }, [viewSongRef, viewLibrarySong]);

  const canCreateLibrarySong = Boolean(
    canEdit && (access === "full" || access === "music"),
  );

  const openPendingSongCreator = useCallback(
    (songRef: Extract<ServicePlanSongReference, { kind: "pending" }>) => {
      if (!canCreateLibrarySong) {
        setViewSongRef(songRef);
        return;
      }
      setPendingSongCreateRef(songRef);
    },
    [canCreateLibrarySong],
  );

  const handlePendingSongCreated = useCallback(
    (songRef: ServicePlanSongReference) => {
      if (!pendingSongCreateRef || songRef.kind !== "library" || !sections) {
        return;
      }
      updateDraftSections(
        replaceMatchingPendingSongReferences(
          sections,
          pendingSongCreateRef,
          songRef,
        ),
      );
      setPendingSongCreateRef(null);
    },
    [pendingSongCreateRef, sections, updateDraftSections],
  );

  useEffect(() => {
    if (!teamNoteLabels.length) {
      if (teamNotesFilter) setTeamNotesFilter("");
      return;
    }
    if (teamNotesFilter && teamNoteLabels.includes(teamNotesFilter)) return;
    const stored = readServicePublicNotesTeam();
    if (stored && teamNoteLabels.includes(stored)) {
      setTeamNotesFilter(stored);
      return;
    }
    if (teamNotesFilter) setTeamNotesFilter("");
  }, [teamNoteLabels, teamNotesFilter]);

  const handleTeamNotesFilterChange = (value: string) => {
    const next = value === ALL_TEAMS_FILTER_VALUE ? "" : value;
    setTeamNotesFilter(next);
    writeServicePublicNotesTeam(next);
  };

  useEffect(() => {
    if (!roleNotesFilter) return;
    if (roleNoteFilterOptions.some((option) => option.positionId === roleNotesFilter)) return;
    setRoleNotesFilter("");
  }, [roleNoteFilterOptions, roleNotesFilter]);

  /**
   * True only for plans imported before item-level provenance existed — every
   * item unmarked, so a refresh has nothing but titles to go on. A plan with
   * any marked item is tracked, and its unmarked items are the operator's own
   * additions rather than untracked source items.
   */
  const isLegacyUntrackedImport = Boolean(
    (sourceImport?.source === "servicePlanning" ||
      sourceImport?.source === "planningCenterPdf" ||
      sourceImport?.source === "planningCenter") &&
    sections?.length &&
    !sections.some(
      (section) =>
        section.sourcePlanningManaged ||
        section.elements.some((element) => element.sourcePlanningManaged),
    ),
  );
  const isEmpty = !loadingInitialContent && !hasSections;
  const showChrome = Boolean(onBack);
  const publicSharingEnabled = Boolean(plan?.published);
  const isServiceDay = Boolean(planTimezone && isOccurrenceOnCalendarDay(occurrence, planTimezone));
  const isManualLive = isServicePlanManualLive(plan);
  const isTimelineAdjusted = isServicePlanTimelineAdjusted(plan);
  const isLiveOverridden = isServicePlanLiveOverridden(plan);
  const timingContentKey = useMemo(
    () => servicePlanTimingContentKey(sections),
    [sections],
  );
  const liveTimingKey = JSON.stringify({
    startsAt: plan?.startsAt,
    timezone: plan?.timezone,
    publicLive: plan?.publicLive,
    sections: timingContentKey,
  });
  const livePlanSourceRef = useRef({ plan, sections, occurrence, planTimezone });
  livePlanSourceRef.current = { plan, sections, occurrence, planTimezone };
  const liveProgressSnapshot = useMemo(() => {
    const { plan: currentPlan, sections: currentSections } = livePlanSourceRef.current;
    return {
      key: liveTimingKey,
      clockVersion: liveClockVersion,
      progress: currentPlan && currentSections
        ? getServicePlanLiveProgress(
            { ...currentPlan, sections: currentSections },
            serverNow(),
          )
        : null,
    };
  }, [liveClockVersion, liveTimingKey]);
  const liveProgress = liveProgressSnapshot.progress;
  const liveElementId = liveProgress?.current?.item.id ?? null;
  const previousLiveElementIdRef = useRef(liveElementId);
  previousLiveElementIdRef.current = liveElementId;
  const previousServiceDayRef = useRef(isServiceDay);
  previousServiceDayRef.current = isServiceDay;
  const isLiveImportUnsafe = Boolean(
    liveElementId || isManualLive || isTimelineAdjusted || isLiveOverridden,
  );
  liveImportSafeRef.current = !isLiveImportUnsafe;

  /** Poll live progress at the required cadence, and render only when its item changes. */
  const liveClockIntervalMs =
    isServiceDay || isTimelineAdjusted
      ? LIVE_CLOCK_ACTIVE_MS
      : LIVE_CLOCK_IDLE_MS;

  useEffect(() => {
    const updateLiveElement = () => {
      const {
        plan: currentPlan,
        sections: currentSections,
        occurrence: currentOccurrence,
        planTimezone: currentPlanTimezone,
      } = livePlanSourceRef.current;
      const now = serverNow();
      const nextId = currentPlan && currentSections
        ? getServicePlanLiveProgress(
            { ...currentPlan, sections: currentSections },
            now,
          )?.current?.item.id ?? null
        : null;
      const nextIsServiceDay = Boolean(
        currentPlanTimezone
        && isOccurrenceOnCalendarDay(
          currentOccurrence,
          currentPlanTimezone,
        ),
      );
      if (
        nextId === previousLiveElementIdRef.current
        && nextIsServiceDay === previousServiceDayRef.current
      ) return;
      previousLiveElementIdRef.current = nextId;
      previousServiceDayRef.current = nextIsServiceDay;
      setLiveClockVersion((version) => version + 1);
    };
    const interval = window.setInterval(updateLiveElement, liveClockIntervalMs);
    return () => window.clearInterval(interval);
  }, [liveClockIntervalMs]);

  const adjustedTimelineProgressSnapshot = useMemo(() => {
    const { plan: currentPlan, sections: currentSections } = livePlanSourceRef.current;
    return {
      key: liveTimingKey,
      progress: currentPlan && currentSections
        ? getServicePlanLiveProgress(
            { ...currentPlan, sections: currentSections },
            Date.parse(currentPlan.startsAt || ""),
          )
        : null,
    };
  }, [liveTimingKey]);
  const adjustedTimelineProgress = adjustedTimelineProgressSnapshot.progress;
  const plannedProgressSnapshot = useMemo(() => {
    const { plan: currentPlan, sections: currentSections } = livePlanSourceRef.current;
    return {
      key: liveTimingKey,
      progress: currentPlan && currentSections
        ? getServicePlanLiveProgress(
            { ...currentPlan, sections: currentSections, publicLive: { mode: "schedule" } },
            Date.parse(currentPlan.startsAt || ""),
          )
        : null,
    };
  }, [liveTimingKey]);
  const plannedProgress = plannedProgressSnapshot.progress;
  useEffect(() => {
    if (
      loading ||
      !churchId ||
      !canEdit ||
      loadedEditorIdentityRef.current !== editorIdentityKey
    ) {
      planningCenterDiscoveryOperationRef.current = null;
      setPlanningCenterSuggestion(null);
      return undefined;
    }
    const discoveryChurchId = churchId;
    const discoveryRequestKey = JSON.stringify({
      scope: planningCenterScopeKey,
      retryVersion: planningCenterRetryVersion,
      connected: planningCenterConnected,
      canEdit,
    });
    const hasCheckedThisScope =
      planningCenterDiscoveryRequestKeyRef.current === discoveryRequestKey;

    const linkedToPlanningCenter = sourceImport?.source === "planningCenter";
    const linkedServiceTypeId = sourceImport?.planningCenterServiceTypeId || "";
    const linkedPlanId = sourceImport?.planningCenterPlanId || "";
    const configuredServiceTypeId = String(
      service.planningCenterServiceTypeId || "",
    );
    const hasAssociation = Boolean(configuredServiceTypeId);
    const canShowConnectionState = linkedToPlanningCenter || hasAssociation;

    if (!planningCenterConnected) {
      planningCenterDiscoveryOperationRef.current = null;
      planningCenterDiscoveryRequestKeyRef.current = "";
      setPlanningCenterSuggestion(
        canShowConnectionState
          ? {
              key: planningCenterScopeKey,
              dismissalKey: planningCenterScopeKey,
              scopeKey: planningCenterScopeKey,
              editorIdentity: editorIdentityKey,
              draftVersion: draftChangeVersionRef.current,
              baseRevision: getPlanningCenterBaseRevision(),
              kind: "unavailable",
              message: "Planning Center is disconnected. Reconnect to check this service plan.",
            }
          : null,
      );
      return undefined;
    }

    if (isLiveImportUnsafe) {
      planningCenterDiscoveryOperationRef.current = null;
      setPlanningCenterSuggestion(null);
      if (importPreview?.suggestionKey) closeImportPreview();
      return undefined;
    }

    if (showImport || importPreview || pendingNativeImport) {
      const discoveryWasInFlight = planningCenterDiscoveryOperationRef.current !== null;
      planningCenterDiscoveryOperationRef.current = null;
      if (hasCheckedThisScope && discoveryWasInFlight) {
        requestPlanningCenterRetry("Planning Center check was paused while another import was open. Try again to compare the latest plan.");
      }
      return undefined;
    }

    if (
      autosaveState !== "saved" ||
      draftChangeVersion !== acknowledgedDraftVersion ||
      pendingRemotePlanRef.current
    ) {
      planningCenterDiscoveryOperationRef.current = null;
      setPlanningCenterSuggestion(null);
      return undefined;
    }

    if (hasCheckedThisScope) return undefined;

    planningCenterDiscoveryRequestKeyRef.current = discoveryRequestKey;
    const operation = Symbol("planning-center-discovery");
    planningCenterDiscoveryOperationRef.current = operation;
    const scopeKeyAtStart = planningCenterScopeKey;
    const connectionKeyAtStart = planningCenterConnectionKey;
    const editorIdentityAtStart = editorIdentityKey;
    const draftVersionAtStart = draftChangeVersionRef.current;
    const baseRevisionAtStart = getPlanningCenterBaseRevision();
    const currentSections = sections || [];
    const currentHasPlanContent = currentSections.some(
      (section) => section.elements.length > 0,
    );
    const serviceIds = [...new Set(
      occurrence.serviceIds || [occurrence.serviceId],
    )];
    const isCombinedOccurrence = Boolean(occurrence.groupId) || serviceIds.length > 1;
    const timeZoneAtStart = typeof churchTimeZone === "string" ? churchTimeZone : "";
    const serviceDate = occurrence.serviceDate || plan?.date || (
      timeZoneAtStart && occurrence.startsAt
        ? calendarDateInTimeZone(new Date(occurrence.startsAt), timeZoneAtStart)
        : ""
    );
    let active = true;

    const isScopeCurrent = () =>
      active &&
      isMountedRef.current &&
      currentEditorIdentityRef.current === editorIdentityAtStart &&
      currentPlanningCenterScopeKeyRef.current === scopeKeyAtStart &&
      currentPlanningCenterConnectionKeyRef.current === connectionKeyAtStart &&
      planningCenterDiscoveryOperationRef.current === operation;
    const isCurrent = () =>
      isScopeCurrent() &&
      loadedEditorIdentityRef.current === editorIdentityAtStart &&
      draftChangeVersionRef.current === draftVersionAtStart &&
      getPlanningCenterBaseRevision() === baseRevisionAtStart;
    const showStaleResult = () => {
      if (
        !isScopeCurrent() ||
        loadedEditorIdentityRef.current !== editorIdentityAtStart
      ) return;
      setPlanningCenterSuggestion(null);
    };
    const setCurrentSuggestion = (
      kind: PlanningCenterSuggestion["kind"],
      details: Partial<PlanningCenterSuggestion> = {},
    ) => {
      if (!isCurrent()) return;
      setPlanningCenterSuggestion({
        key: `${scopeKeyAtStart}:${kind}`,
        dismissalKey: `${scopeKeyAtStart}:${kind}`,
        scopeKey: scopeKeyAtStart,
        editorIdentity: editorIdentityAtStart,
        draftVersion: draftVersionAtStart,
        baseRevision: baseRevisionAtStart,
        kind,
        ...details,
      });
    };
    const setCurrentPrompt = (
      kind: "available" | "updates" | "ambiguous",
      dismissalKey: string,
      details: Partial<PlanningCenterSuggestion> = {},
    ) => {
      if (!isCurrent()) return;
      if (dismissedPlanningCenterSuggestionKeyRef.current === dismissalKey) {
        setPlanningCenterSuggestion(null);
        return;
      }
      setPlanningCenterSuggestion({
        key: `${scopeKeyAtStart}:${kind}:${dismissalKey}`,
        dismissalKey,
        scopeKey: scopeKeyAtStart,
        editorIdentity: editorIdentityAtStart,
        draftVersion: draftVersionAtStart,
        baseRevision: baseRevisionAtStart,
        kind,
        ...details,
      });
    };

    setPlanningCenterSuggestion({
      key: `${scopeKeyAtStart}:checking`,
      dismissalKey: `${scopeKeyAtStart}:checking`,
      scopeKey: scopeKeyAtStart,
      editorIdentity: editorIdentityAtStart,
      draftVersion: draftVersionAtStart,
      baseRevision: baseRevisionAtStart,
      kind: "checking",
    });
    setSelectedPlanningCenterCandidateKey("");

    const runDiscovery = async () => {
      try {
        const defaultBibleVersion = await refreshChurchBibleVersion();
        if (!isCurrent()) return;
        if (linkedToPlanningCenter) {
          if (
            !isValidPlanningCenterId(linkedServiceTypeId) ||
            !isValidPlanningCenterId(linkedPlanId)
          ) {
            setCurrentSuggestion("unavailable", {
              serviceTypeId: linkedServiceTypeId,
              planId: linkedPlanId,
              message: "The saved Planning Center link is incomplete. Choose a plan in Import updates to reconnect it.",
            });
            return;
          }
          const fetched = await fetchPlanningCenterImportRef.current(
            linkedServiceTypeId,
            linkedPlanId,
          );
          if (!isCurrent()) {
            showStaleResult();
            return;
          }
          const prepared = prepareImportedPlanDataRef.current(
            fetched.data,
            "planningCenter",
            fetched.sourceUrl,
            fetched.sourceExtras,
            {
              currentSections,
              editorIdentity: editorIdentityAtStart,
              draftVersion: draftVersionAtStart,
              baseRevision: baseRevisionAtStart,
              scopeKey: scopeKeyAtStart,
            },
            defaultBibleVersion,
          );
          const candidate: PlanningCenterPlanSummary = {
            id: fetched.imported.planId,
            serviceTypeId: fetched.imported.serviceTypeId,
            dates: serviceDate,
            title: fetched.imported.planLabel,
            label: fetched.imported.planLabel,
            itemsCount: fetched.imported.sections.reduce(
              (total, section) => total + section.rows.length,
              0,
            ),
            sortDate: "",
            sourceUrl: fetched.sourceUrl,
          };
          const dataFingerprint = JSON.stringify(fetched.data);
          if (!prepared.currentHasPlanContent) {
            setCurrentPrompt(
              "available",
              `${scopeKeyAtStart}:${linkedServiceTypeId}:${linkedPlanId}:${dataFingerprint}`,
              {
                serviceTypeId: linkedServiceTypeId,
                planId: linkedPlanId,
                candidate,
              },
            );
            return;
          }
          if (
            prepared.preview.summary.changes.length === 0 &&
            !prepared.preview.allowSourceLinkOnly
          ) {
            setCurrentSuggestion("upToDate", { candidate });
            return;
          }
          const kind = prepared.preview.summary.changes.length > 0 ? "updates" : "available";
          const dismissalKey = `${scopeKeyAtStart}:${linkedServiceTypeId}:${linkedPlanId}:${dataFingerprint}:${JSON.stringify(prepared.preview.summary.changes)}`;
          const suggestionKey = `${scopeKeyAtStart}:${kind}:${dismissalKey}`;
          setCurrentPrompt(
            kind,
            dismissalKey,
            {
              serviceTypeId: linkedServiceTypeId,
              planId: linkedPlanId,
              candidate,
              preview: { ...prepared.preview, suggestionKey },
              ...(kind === "available"
                ? { message: "The plans already match. Link this Planning Center plan for future update checks." }
                : {}),
            },
          );
          return;
        }

        if (!/^(\d{4})-(\d{2})-(\d{2})$/.test(serviceDate) || !timeZoneAtStart) {
          if (hasAssociation) {
            setCurrentSuggestion("unavailable", {
              message: "The service date or church time zone is unavailable, so Planning Center plans could not be checked.",
            });
          } else {
            setPlanningCenterSuggestion(null);
          }
          return;
        }

        let serviceTypes: Array<{ id: string; name: string }>;
        if (hasAssociation && !isCombinedOccurrence) {
          if (!isValidPlanningCenterId(configuredServiceTypeId)) {
            setCurrentSuggestion("unavailable", {
              serviceTypeId: configuredServiceTypeId,
              message: "The saved Planning Center service type is invalid. Update it in Service setup.",
            });
            return;
          }
          serviceTypes = [{ id: configuredServiceTypeId, name: "" }];
        } else {
          const response = await listPlanningCenterServiceTypes(discoveryChurchId);
          if (!isCurrent()) {
            showStaleResult();
            return;
          }
          if (response.items.some((item) => !isValidPlanningCenterId(item.id))) {
            throw new Error("Planning Center returned an invalid service type.");
          }
          serviceTypes = response.items.map(({ id, name }) => ({ id, name }));
        }
        if (!serviceTypes.length) {
          setPlanningCenterSuggestion(null);
          return;
        }

        const plans: PlanningCenterPlanSummary[] = [];
        for (let index = 0; index < serviceTypes.length; index += 6) {
          const batch = serviceTypes.slice(index, index + 6);
          const planResponses = await Promise.all(
            batch.map(async (serviceType) => {
              const response = await listPlanningCenterPlansForDate(
                discoveryChurchId,
                serviceType.id,
                serviceDate,
              );
              if (response.items.some((item) => item.serviceTypeId !== serviceType.id)) {
                throw new Error("Planning Center returned plans for a different service type.");
              }
              return response.items.map((item) => ({
                ...item,
                serviceTypeName: serviceType.name,
              }));
            }),
          );
          if (!isCurrent()) {
            showStaleResult();
            return;
          }
          plans.push(...planResponses.flat());
        }
        const resolved = resolvePlanningCenterPlanCandidates(
          plans,
          {
            serviceDate,
            startsAt: occurrence.startsAt,
            combined: isCombinedOccurrence,
          },
          timeZoneAtStart,
        );
        if (!resolved.candidates.length) {
          setPlanningCenterSuggestion(null);
          return;
        }
        if (!resolved.uniqueCandidate) {
          const dismissalKey = `${scopeKeyAtStart}:${JSON.stringify(
            resolved.candidates.map((candidate) => ({
              id: candidate.id,
              serviceTypeId: candidate.serviceTypeId,
              updatedAt: candidate.updatedAt,
              itemsCount: candidate.itemsCount,
              sortDate: candidate.sortDate,
              dates: candidate.dates,
              title: candidate.title,
              serviceTimes: candidate.serviceTimes,
            })),
          )}`;
          setSelectedPlanningCenterCandidateKey("");
          setCurrentPrompt("ambiguous", dismissalKey, {
            candidates: resolved.candidates,
          });
          return;
        }

        const candidate = resolved.uniqueCandidate;
        const candidateKey = planningCenterPlanCandidateKey(candidate);
        if (!currentHasPlanContent) {
          const dismissalKey = `${scopeKeyAtStart}:${candidateKey}:${candidate.updatedAt || ""}:${candidate.itemsCount}:${candidate.sortDate}:${candidate.dates}:${candidate.title}:${JSON.stringify(candidate.serviceTimes || [])}`;
          setCurrentPrompt("available", dismissalKey, {
            candidate,
            serviceTypeId: candidate.serviceTypeId,
            planId: candidate.id,
          });
          return;
        }

        const fetched = await fetchPlanningCenterImportRef.current(
          candidate.serviceTypeId,
          candidate.id,
        );
        if (!isCurrent()) {
          showStaleResult();
          return;
        }
        const prepared = prepareImportedPlanDataRef.current(
          fetched.data,
          "planningCenter",
          fetched.sourceUrl,
          fetched.sourceExtras,
          {
            currentSections,
            editorIdentity: editorIdentityAtStart,
            draftVersion: draftVersionAtStart,
            baseRevision: baseRevisionAtStart,
            scopeKey: scopeKeyAtStart,
          },
          defaultBibleVersion,
        );
        const dataFingerprint = JSON.stringify(fetched.data);
        const kind = prepared.preview.summary.changes.length > 0 ? "updates" : "available";
        const dismissalKey = `${scopeKeyAtStart}:${candidateKey}:${dataFingerprint}:${JSON.stringify(prepared.preview.summary.changes)}`;
        const suggestionKey = `${scopeKeyAtStart}:${kind}:${dismissalKey}`;
        if (kind === "available" && !prepared.preview.allowSourceLinkOnly) {
          setCurrentSuggestion("upToDate", {
            candidate,
            message: "No Planning Center changes need review.",
          });
          return;
        }
        setCurrentPrompt(kind, dismissalKey, {
          candidate,
          serviceTypeId: candidate.serviceTypeId,
          planId: candidate.id,
          preview: { ...prepared.preview, suggestionKey },
          ...(kind === "available"
            ? { message: "The plans already match. Link this Planning Center plan for future update checks." }
            : {}),
        });
      } catch (error) {
        if (!isScopeCurrent()) return;
        const staleDraft =
          draftChangeVersionRef.current !== draftVersionAtStart ||
          getPlanningCenterBaseRevision() !== baseRevisionAtStart;
        if (staleDraft) {
          setPlanningCenterSuggestion(null);
        } else {
          setPlanningCenterSuggestion({
            key: `${scopeKeyAtStart}:unavailable`,
            dismissalKey: `${scopeKeyAtStart}:unavailable`,
            scopeKey: scopeKeyAtStart,
            editorIdentity: editorIdentityAtStart,
            draftVersion: draftChangeVersionRef.current,
            baseRevision: getPlanningCenterBaseRevision(),
            kind: "unavailable",
            message: error instanceof Error
              ? error.message
              : "Could not check Planning Center. Try again.",
          });
        }
      } finally {
        if (planningCenterDiscoveryOperationRef.current === operation) {
          planningCenterDiscoveryOperationRef.current = null;
        }
      }
    };

    void runDiscovery();
    return () => {
      active = false;
      if (planningCenterDiscoveryOperationRef.current === operation) {
        planningCenterDiscoveryOperationRef.current = null;
      }
    };
  }, [
    canEdit,
    refreshChurchBibleVersion,
    acknowledgedDraftVersion,
    autosaveState,
    churchId,
    churchTimeZone,
    editorIdentityKey,
    getPlanningCenterBaseRevision,
    loading,
    draftChangeVersion,
    importPreview,
    occurrence.groupId,
    occurrence.serviceDate,
    occurrence.serviceId,
    occurrence.serviceIds,
    occurrence.startsAt,
    plan?.date,
    plan?.revision,
    planningCenterConnected,
    planningCenterConnectionKey,
    planningCenterRetryVersion,
    requestPlanningCenterRetry,
    planningCenterScopeKey,
    isLiveImportUnsafe,
    service.planningCenterServiceTypeId,
    sections,
    showImport,
    pendingNativeImport,
    sourceImport,
  ]);

  const {
    isFollowingLive,
    pauseLiveFollow,
    handleScroll: handleFollowLiveScroll,
    notePointerScrollIntent,
    handleKeyDown,
    resumeFollowing,
  } = useFollowLiveScroll({
    itemId: liveElementId,
    resetKey: planKey,
    enabled: !isEditing && activeTab === "plan",
    suspensionReason: isEditing
      ? "editing"
      : activeTab === "plan"
        ? null
        : "inactive",
    settleDelayMs: ANIMATE_COLLAPSE_DURATION_MS,
    containerRef: servicePlanScrollRef,
    getItem: getServicePlanLiveItem,
    isItemReady: isServicePlanLiveItemReady,
    isItemVisible: isServicePlanLiveItemVisible,
    scrollToItem: centerServicePlanLiveItem,
  });

  useEffect(() => {
    setCompactServiceHeader(false);
    servicePlanScrollTopRef.current = servicePlanScrollRef.current?.scrollTop ?? 0;
  }, [planKey]);

  const noteServicePlanScrollIntent = () => {
    servicePlanScrollIntentUntilRef.current = Date.now() + 1_000;
  };

  const handlePlanScroll = (event: UIEvent<HTMLDivElement>) => {
    handleFollowLiveScroll(event);
    const scrollport = servicePlanScrollRef.current;
    if (!scrollport || event.target !== scrollport) return;

    const next = Math.max(0, scrollport.scrollTop);
    const delta = next - servicePlanScrollTopRef.current;
    servicePlanScrollTopRef.current = next;
    if (activeTab !== "plan" || isDesktopLayout) return;

    const hasFocusedEditor = document.activeElement?.matches(
      'input, textarea, select, [contenteditable="true"]',
    );
    const hasOpenOverlay = document.querySelector(
      '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
    );
    if (hasFocusedEditor || hasOpenOverlay) return;

    if (next <= SERVICE_PLAN_HEADER_TOP_THRESHOLD) {
      if (compactServiceHeader) setCompactServiceHeader(false);
      return;
    }

    if (Date.now() > servicePlanScrollIntentUntilRef.current) return;
    if (delta > 0 && next > 48 && !compactServiceHeader) {
      setCompactServiceHeader(true);
    }
  };

  const handlePlanPointerDown = (event: { target: EventTarget | null }) => {
    noteServicePlanScrollIntent();
    notePointerScrollIntent(event);
  };

  const handlePlanWheel = (event: { target: EventTarget | null }) => {
    noteServicePlanScrollIntent();
    pauseLiveFollow(event);
  };

  const handlePlanTouchMove = (event: { target: EventTarget | null }) => {
    noteServicePlanScrollIntent();
    pauseLiveFollow(event);
  };

  const handlePlanKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)) {
      noteServicePlanScrollIntent();
    }
    handleKeyDown(event);
  };

  const liveStartedAt = getServicePlanLiveStartedAt(plan);
  const liveStartedAtLabel = liveStartedAt && planTimezone
    ? formatAdjustedTimelineTime(Date.parse(liveStartedAt), planTimezone)
    : null;
  const { adjustedStartTimes, plannedStartTimes } = useMemo(() => {
    if (!planTimezone || !isTimelineAdjusted || !adjustedTimelineProgress?.isAdjusted || !plannedProgress) {
      return {
        adjustedStartTimes: new Map<string, string>(),
        plannedStartTimes: new Map<string, string>(),
      };
    }
    const plannedItemsById = new Map(
      plannedProgress.items.map((timed) => [timed.item.id, timed]),
    );
    const adjustedTimes = new Map<string, string>();
    const plannedTimes = new Map<string, string>();
    adjustedTimelineProgress.items.forEach((timed) => {
      const planned = plannedItemsById.get(timed.item.id);
      if (!planned) return;
      const adjustedTime = formatAdjustedPlanStartTime(timed.startsAtMs, planTimezone);
      const plannedTime = formatAdjustedPlanStartTime(planned.startsAtMs, planTimezone);
      if (adjustedTime === plannedTime) return;
      adjustedTimes.set(timed.item.id, adjustedTime);
      plannedTimes.set(timed.item.id, plannedTime);
    });
    return { adjustedStartTimes: adjustedTimes, plannedStartTimes: plannedTimes };
  }, [adjustedTimelineProgress, isTimelineAdjusted, planTimezone, plannedProgress]);
  const shareActionsDisabled = !canEdit || publishing || !hasSections;
  const showLiveToolbarActions = Boolean(
    canEdit && !isEditing && isServiceDay && liveElementId,
  );

  const closeShareMenus = useCallback(() => {
    setShareMenuOpen(false);
    setPlanActionsOpen(false);
    setPlanActionsView("root");
  }, []);

  const shareViewActions = (
    kind: "detailed" | "simple",
    label: string,
  ) => (
    <div className="space-y-1.5 px-2 py-1.5">
      <DropdownMenuLabel className="p-0 text-xs font-medium text-gray-300">
        {label}
      </DropdownMenuLabel>
      <ButtonGroup className="w-full border-gray-500" display="flex">
        <ButtonGroupItem
          type="button"
          variant="primary"
          iconSize="sm"
          svg={Copy}
          color="#22d3ee"
          disabled={shareActionsDisabled}
          className="max-md:min-h-0 max-md:min-w-0"
          aria-label={`Copy ${label.toLowerCase()} link`}
          onClick={() => {
            closeShareMenus();
            void sharePlanLink(kind, "copy");
          }}
        >
          Copy
        </ButtonGroupItem>
        <ButtonGroupItem
          type="button"
          variant="primary"
          iconSize="sm"
          svg={ExternalLink}
          color="#22d3ee"
          disabled={shareActionsDisabled}
          className="max-md:min-h-0 max-md:min-w-0"
          aria-label={`View ${label.toLowerCase()}`}
          onClick={() => {
            closeShareMenus();
            void sharePlanLink(kind, "view");
          }}
        >
          View
        </ButtonGroupItem>
        <ButtonGroupItem
          type="button"
          variant="primary"
          iconSize="sm"
          svg={Mail}
          color="#22d3ee"
          disabled={shareActionsDisabled}
          className="max-md:min-h-0 max-md:min-w-0"
          aria-label={`Email ${label.toLowerCase()}`}
          onClick={() => openServicePlanEmailModal(kind)}
        >
          Email
        </ButtonGroupItem>
      </ButtonGroup>
    </div>
  );

  // Publishing is its own action, not a by-product of copying a link: the
  // church's current-service link is shared once and resolves to whichever
  // published plan is running or next, so making a plan reachable meant
  // copying a URL you did not want. Paired with Disable so the control is
  // symmetric — sharing could previously be turned off but never explicitly on.
  //
  // Worded as enable/disable rather than "live": any number of plans can be
  // published at once, and the current-service link picks by time. A plan
  // published for next month is eligible, not live.
  const renderSharePublishingItems = () =>
    publicSharingEnabled ? (
      <>
        <DropdownMenuItem disabled>
          <Check aria-hidden />
          Shared links enabled
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          disabled={!canEdit || publishing}
          onSelect={() => {
            void handleUnpublish();
          }}
        >
          Disable shared links
        </DropdownMenuItem>
      </>
    ) : (
      <DropdownMenuItem
        disabled={shareActionsDisabled}
        onSelect={() => {
          void handlePublish();
        }}
      >
        <Share2 aria-hidden />
        Enable shared links
      </DropdownMenuItem>
    );

  const renderShareMenuBody = () => (
    <>
      {shareViewActions("detailed", "Detailed view")}
      {shareViewActions("simple", "Simple view")}
      <DropdownMenuSeparator className="my-1 bg-gray-600" />
      {renderSharePublishingItems()}
    </>
  );

  const canSwitchOccurrence = Boolean(
    occurrenceSwitcher && occurrenceSwitcher.options.length > 1,
  );

  const planActionsBackItem = (
    <DropdownMenuItem
      onSelect={(event) => {
        event.preventDefault();
        setPlanActionsView("root");
      }}
    >
      <span className="flex items-center gap-1.5">
        <ChevronLeft aria-hidden className="size-4 text-gray-400" />
        Back
      </span>
    </DropdownMenuItem>
  );

  // Prefer a header Share control when the toolbar has room; fall back to the
  // overflow menu below md (same pattern as live pause/resume actions).
  const shareToolbar =
    plan || hasSections ? (
      <DropdownMenu open={shareMenuOpen} onOpenChange={setShareMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            svg={Share2}
            iconSize="sm"
            className="hidden max-md:min-h-0 md:inline-flex"
            disabled={publishing}
            aria-label={publishing ? "Updating share options" : "Share"}
            aria-haspopup="menu"
          >
            Share
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {renderShareMenuBody()}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const planActionsMenu =
    plan || hasSections || canSwitchOccurrence ? (
      <DropdownMenu open={planActionsOpen} onOpenChange={handlePlanActionsOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            svg={MoreHorizontal}
            iconSize="sm"
            className="max-md:min-h-0"
            disabled={publishing}
            aria-label={publishing ? "Updating plan actions" : "Plan actions"}
            aria-haspopup="menu"
          onClick={() => {
            if (!planActionsOpen) setPlanActionsView("root");
          }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className={cn(
            planActionsView === "roleNotes" || planActionsView === "switchService"
              ? "w-72 max-w-[calc(100vw-1rem)]"
              : "w-80 max-w-[calc(100vw-1rem)] md:w-64",
            // Role notes already scrolls its own team-filter and role list
            // internally (see ServicePlanRolePickerContent); capping the
            // outer menu too nests a second scrollbar inside the first.
            planActionsView === "switchService" && "max-h-80 overflow-y-auto",
          )}
        >
          {planActionsView === "notes" ? (
            <ServicePlanNotesFilterMenuContent
              teamValue={effectiveTeamNotesFilter || ALL_TEAMS_FILTER_VALUE}
              teamOptions={[
                { value: ALL_TEAMS_FILTER_VALUE, label: "All teams" },
                ...teamNoteLabels.map((team) => ({ value: team, label: team })),
              ]}
              hideNotes={hideNotes}
              showRoleNotes={roleNoteFilterOptions.length > 0}
              onTeamChange={handleTeamNotesFilterChange}
              onHideNotesChange={handleHideNotesChange}
              onAllNotes={showAllTeamNotesForReview}
              onBack={() => setPlanActionsView("root")}
              onOpenRoleNotes={() => setPlanActionsView("roleNotes")}
            />
          ) : planActionsView === "roleNotes" ? (
            <>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  setPlanActionsView("notes");
                }}
              >
                <ChevronLeft aria-hidden className="size-4 text-gray-400" />
                Back
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 bg-gray-600" />
              <ServicePlanRolePickerContent
                value={roleNotesFilter}
                onValueChange={setRoleNotesFilter}
                onSelectionComplete={() => setPlanActionsOpen(false)}
                options={roleNoteFilterOptions}
                scrollbarWidth={scrollbarWidth}
                teamFilterStorageKey="worshipsyncServicePlanRoleTeamFilter"
                lockedTeamName={effectiveTeamNotesFilter || undefined}
              />
            </>
          ) : planActionsView === "share" ? (
            <>
              {planActionsBackItem}
              <DropdownMenuSeparator className="my-1 bg-gray-600" />
              {renderShareMenuBody()}
            </>
          ) : planActionsView === "switchService" && occurrenceSwitcher ? (
            <>
              {planActionsBackItem}
              <DropdownMenuSeparator className="my-1 bg-gray-600" />
              <DropdownMenuLabel className="text-xs font-normal text-gray-400">
                Switch service
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={occurrence.occurrenceId}
                onValueChange={(value) => {
                  occurrenceSwitcher.onSelect(value);
                  setPlanActionsOpen(false);
                }}
                aria-label="Switch service"
              >
                {occurrenceSwitcher.options.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.occurrenceId}
                    value={option.occurrenceId}
                  >
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          ) : (
            <>
              <DropdownMenuItem
                disabled={!canEdit}
                onSelect={() => setShowServiceDetails(true)}
              >
                <Pencil aria-hidden />
                Edit service details
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 bg-gray-600" />
              <DropdownMenuItem
                disabled={!canEdit || !hasSections}
                onSelect={() => setTemplateModal("save")}
              >
                <LayoutTemplate aria-hidden />
                Save as template
              </DropdownMenuItem>
              {isServiceDay && liveElementId ? (
                <>
                  <DropdownMenuSeparator
                    className={cn(
                      "my-1 bg-gray-600",
                      showLiveToolbarActions && "lg:hidden",
                    )}
                  />
                  <DropdownMenuItem
                    className={showLiveToolbarActions ? "lg:hidden" : undefined}
                    disabled={!canEdit || updatingPublicLive}
                    onSelect={() => {
                      if (isManualLive) {
                        void handleContinueAutomaticAdvance();
                        return;
                      }
                      void handlePauseAutomaticAdvance();
                    }}
                  >
                    <Radio aria-hidden />
                    {isManualLive
                      ? "Continue automatic timing"
                      : "Pause automatic advance"}
                  </DropdownMenuItem>
                  {isLiveOverridden ? (
                    <DropdownMenuItem
                      className={showLiveToolbarActions ? "lg:hidden" : undefined}
                      disabled={!canEdit || updatingPublicLive}
                      onSelect={() => {
                        void handleResumePublicSchedule();
                      }}
                    >
                      <Radio aria-hidden />
                      Return to planned schedule
                    </DropdownMenuItem>
                  ) : null}
                </>
              ) : null}
              {occurrenceSwitcher && canSwitchOccurrence ? (
                <DropdownMenuItem
                  onSelect={(event) => {
                    event.preventDefault();
                    setPlanActionsView("switchService");
                  }}
                >
                  Switch service
                  <ChevronRight aria-hidden className="ml-auto size-4 text-gray-400" />
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator className="my-1 bg-gray-600" />
              {canEdit && hasSections ? (
                <DropdownMenuItem onSelect={downloadWorshipSyncPlan}>
                  <Upload aria-hidden className="rotate-180" />
                  Export WorshipSync plan
                </DropdownMenuItem>
              ) : null}
              {canEdit && hasSections ? (
                <DropdownMenuItem disabled={importing} onSelect={openImportUpdates}>
                  <RefreshCw aria-hidden />
                  Import updates
                </DropdownMenuItem>
              ) : null}
              {canEdit && planningCenterConnected ? (
                <DropdownMenuItem
                  disabled={importing || isLiveImportUnsafe}
                  onSelect={() => setPlanningCenterRetryVersion((version) => version + 1)}
                >
                  <RefreshCw aria-hidden />
                  Check Planning Center
                </DropdownMenuItem>
              ) : null}
              {(plan || hasSections) ? (
                <DropdownMenuItem
                  className="md:hidden"
                  onSelect={(event) => {
                    event.preventDefault();
                    setPlanActionsView("share");
                  }}
                >
                  <Share2 aria-hidden />
                  Share
                  <ChevronRight aria-hidden className="ml-auto size-4 text-gray-400" />
                </DropdownMenuItem>
              ) : null}
              {hasSections ? (
                <>
                  <DropdownMenuSeparator className="my-1 bg-gray-600" />
                  <ServicePlanNotesMenuItem
                    summary={notesPreferenceLabel}
                    onOpen={() => setPlanActionsView("notes")}
                  />
                </>
              ) : null}
              {pageFind.isSupported || canToggleFullscreen || isFullscreen ? (
                <DropdownMenuSeparator className="my-1 bg-gray-600" />
              ) : null}
              {pageFind.isSupported ? (
                <DropdownMenuItem onSelect={pageFind.openFind}>
                  <Search aria-hidden />
                  Find on page
                </DropdownMenuItem>
              ) : null}
              {canToggleFullscreen || isFullscreen ? (
                <DropdownMenuItem onSelect={toggleFullscreen}>
                  {isFullscreen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
                  {isFullscreen ? "Exit full screen" : "Full screen"}
                </DropdownMenuItem>
              ) : null}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const planBody = (
    <>
      {pageFind.overlay}
      <Sheet open={showServiceDetails} onOpenChange={setShowServiceDetails}>
        <SheetContent side="right" className="w-full max-w-md gap-0">
          <SheetHeader>
            <SheetTitle>Edit service details</SheetTitle>
            <SheetDescription>
              Update the name or planned start time for this service.
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-6 py-5">
            <DebouncedInput
              key={`plan-name:${planKey}`}
              label="Plan name"
              value={planName}
              disabled={!canEdit}
              onChange={updateDraftName}
            />
            <TimePicker
              label="Service start time"
              labelLayout="stacked"
              portal={false}
              value={anchorStartTime}
              disabled={!canEdit || !sections || sections.every((section) => section.elements.length === 0)}
              onChange={(value) => {
                if (!value || !sections) return;
                updateDraftSections(
                  applyPlanAnchorStartTime(sections, String(value)),
                  "anchorStartTime",
                );
              }}
            />
            <p className="text-xs text-gray-400">Changes save automatically.</p>
          </div>
        </SheetContent>
      </Sheet>
      {loadingInitialContent ? <ServicePlanSkeleton /> : null}

      {!loadingInitialContent && canEdit && planningCenterSuggestion &&
      planningCenterSuggestion.kind !== "checking" ? (
        <section
          aria-live="polite"
          className={cn(
            "mb-3 flex flex-col gap-2 rounded-lg border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between",
            planningCenterSuggestion.kind === "unavailable"
              ? "border-amber-700/60 bg-amber-950/20"
              : "border-cyan-800/70 bg-cyan-950/20",
          )}
          aria-label="Planning Center plan discovery"
        >
          <div className="min-w-0">
            <p className="text-sm font-medium text-gray-100">
              {planningCenterSuggestion.kind === "upToDate"
                ? "Planning Center plan is up to date"
                : planningCenterSuggestion.kind === "ambiguous"
                  ? "More than one Planning Center plan matches this service"
                  : planningCenterSuggestion.kind === "updates"
                    ? "Planning Center updates available"
                    : planningCenterSuggestion.kind === "unavailable"
                      ? "Planning Center check unavailable"
                      : "Planning Center plan found"}
            </p>
            {planningCenterSuggestion.kind === "upToDate" ? (
              <p className="mt-0.5 text-xs text-gray-400">{planningCenterSuggestion.message}</p>
            ) : null}
            {planningCenterSuggestion.kind === "updates" && planningCenterSuggestion.preview ? (
              <p className="mt-0.5 text-xs text-gray-400">
                {planningCenterSuggestion.preview.summary.added} added, {planningCenterSuggestion.preview.summary.updated} updated, {planningCenterSuggestion.preview.summary.moved} moved, {planningCenterSuggestion.preview.summary.removed} removed.
              </p>
            ) : null}
            {planningCenterSuggestion.kind === "unavailable" ? (
              <p className="mt-0.5 text-xs text-amber-100/90">{planningCenterSuggestion.message}</p>
            ) : null}
            {isLiveImportUnsafe && planningCenterSuggestion.kind !== "unavailable" ? (
              <p className="mt-0.5 text-xs text-amber-100/90">Plan suggestions are paused during the live service.</p>
            ) : null}
            {planningCenterSuggestion.kind === "available" && planningCenterSuggestion.candidate ? (
              <>
                <p className="mt-0.5 truncate text-xs text-gray-400">{planningCenterSuggestion.candidate.label}</p>
                {planningCenterSuggestion.message ? (
                  <p className="mt-0.5 text-xs text-gray-400">{planningCenterSuggestion.message}</p>
                ) : null}
              </>
            ) : null}
          </div>
          {planningCenterSuggestion.kind === "ambiguous" && planningCenterSuggestion.candidates ? (
            <div className="flex min-w-0 flex-col gap-2 sm:w-80">
              <Select
                aria-label="Choose a Planning Center plan"
                placeholder="Choose a plan"
                options={planningCenterSuggestion.candidates.map((candidate) => ({
                  value: `${candidate.serviceTypeId}:${candidate.id}`,
                  label: [candidate.serviceTypeName, candidate.label]
                    .filter(Boolean)
                    .join(" · "),
                }))}
                value={selectedPlanningCenterCandidateKey}
                disabled={importing || isLiveImportUnsafe}
                onChange={setSelectedPlanningCenterCandidateKey}
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    dismissedPlanningCenterSuggestionKeyRef.current = planningCenterSuggestion.dismissalKey;
                    setPlanningCenterSuggestion(null);
                  }}
                  disabled={importing}
                >
                  Not now
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={
                    importing || isLiveImportUnsafe || !selectedPlanningCenterCandidateKey ||
                    !planningCenterSuggestion.candidates.some((candidate) =>
                      `${candidate.serviceTypeId}:${candidate.id}` === selectedPlanningCenterCandidateKey,
                    )
                  }
                  onClick={() => reviewPlanningCenterSuggestion({
                    ...planningCenterSuggestion,
                    candidate: planningCenterSuggestion.candidates?.find((candidate) =>
                      `${candidate.serviceTypeId}:${candidate.id}` === selectedPlanningCenterCandidateKey,
                    ),
                  })}
                >
                  {planningCenterSuggestion.preview?.allowSourceLinkOnly &&
                  planningCenterSuggestion.preview.summary.changes.length === 0
                    ? "Review import"
                    : hasPlanContent
                      ? "Check updates"
                      : "Import plan"}
                </Button>
              </div>
            </div>
          ) : null}
          {["available", "updates", "unavailable"].includes(planningCenterSuggestion.kind) ? (
            <div className="flex shrink-0 items-center justify-end gap-2">
              {planningCenterSuggestion.kind === "unavailable" && planningCenterConnected ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={importing || isLiveImportUnsafe}
                  onClick={() => setPlanningCenterRetryVersion((value) => value + 1)}
                >
                  Try again
                </Button>
              ) : null}
              {planningCenterSuggestion.kind !== "unavailable" ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={importing || isLiveImportUnsafe}
                  onClick={() => {
                    dismissedPlanningCenterSuggestionKeyRef.current = planningCenterSuggestion.dismissalKey;
                    setPlanningCenterSuggestion(null);
                  }}
                >
                  Not now
                </Button>
              ) : null}
              {planningCenterSuggestion.kind === "updates" ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={importing || isLiveImportUnsafe}
                  onClick={() => reviewPlanningCenterSuggestion(planningCenterSuggestion)}
                >
                  Review updates
                </Button>
              ) : null}
              {planningCenterSuggestion.kind === "available" && planningCenterSuggestion.candidate ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={importing || isLiveImportUnsafe}
                  onClick={() => reviewPlanningCenterSuggestion(planningCenterSuggestion)}
                >
                  {planningCenterSuggestion.preview?.allowSourceLinkOnly &&
                  planningCenterSuggestion.preview.summary.changes.length === 0
                    ? "Review import"
                    : hasPlanContent
                      ? "Check updates"
                      : "Import plan"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {!loadingInitialContent && isEmpty && canEdit ? (
        <div
          className={cn(
            "flex flex-col gap-3",
            showChrome &&
            "flex-1 items-center justify-center rounded-lg border border-dashed border-gray-700 bg-black/20 px-4 py-8 text-center",
          )}
        >
          {showChrome ? (
            <>
              <p className="text-sm font-medium text-gray-200">
                {plan ? "This plan is empty" : "No plan yet"}
              </p>
              <p className="max-w-md text-sm text-gray-400">
                {defaultPlanTemplateMissing
                  ? "The default template is unavailable. Choose another template here or update Service setup."
                  : "Apply a saved template, build from a blank plan, or import from Service Planning or Planning Center."}
              </p>
            </>
          ) : null}
          <div className="flex flex-wrap justify-center gap-2">
            <div className="inline-flex">
              <Button
                type="button"
                variant="primary"
                className="min-w-0 max-w-[min(28rem,calc(100vw-2rem))] rounded-r-none border-r-0"
                disabled={planTemplatesLoading}
                onClick={() => {
                  if (primaryTemplate) {
                    applySavedTemplate(primaryTemplate);
                    return;
                  }
                  setTemplateModal("apply");
                }}
                title={
                  primaryTemplate
                    ? `Apply ${primaryTemplate.name}`
                    : "Choose a template"
                }
              >
                <span className="min-w-0 truncate">
                  {primaryTemplate
                    ? `Apply ${primaryTemplate.name}`
                    : "Choose a template"}
                </span>
              </Button>
              <Button
                type="button"
                variant="primary"
                className="rounded-l-none border-l-2 border-l-gray-500 px-2"
                svg={ChevronDown}
                iconSize="sm"
                disabled={planTemplatesLoading}
                aria-haspopup="dialog"
                aria-label="Choose a template"
                onClick={() => setTemplateModal("apply")}
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={startFromScratch}
            >
              Start from scratch
            </Button>
            <DropdownMenu>
              <div className="inline-flex">
                <Button
                  type="button"
                  variant="secondary"
                  className="rounded-r-none border-r-0"
                  isSelected={showImport || importing}
                  disabled={importing}
                  onClick={() => openImportSourceForm(importSource)}
                >
                  {importing
                    ? "Importing…"
                    : `Import from ${servicePlanImportSourceLabel(importSource)}`}
                </Button>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    className="rounded-l-none border-l-2 border-l-gray-400 px-2"
                    svg={ChevronDown}
                    iconSize="sm"
                    isSelected={showImport || importing}
                    disabled={importing}
                    aria-haspopup="menu"
                    aria-label="Choose import source"
                  />
                </DropdownMenuTrigger>
              </div>
              <DropdownMenuContent align="center" className="min-w-56">
                <DropdownMenuLabel className="text-xs font-normal text-gray-400">
                  Import from
                </DropdownMenuLabel>
                {SERVICE_PLAN_IMPORT_SOURCE_OPTIONS.map((option) => (
                  <DropdownMenuItem
                    key={option.value}
                    onSelect={() => {
                      openImportSourceForm(
                        parseImportSourceValue(option.value),
                      );
                    }}
                  >
                    {option.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      ) : null}
      {isEmpty && !canEdit ? (
        <p className="text-xs text-gray-500">
          You don&apos;t have permission to create a plan for this service.
        </p>
      ) : null}

      {hasSections && sections ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div
            className="relative flex min-h-0 min-w-0 flex-1"
            onScrollCapture={handlePlanScroll}
            onWheel={handlePlanWheel}
            onTouchMove={handlePlanTouchMove}
            onPointerDown={handlePlanPointerDown}
            onKeyDown={handlePlanKeyDown}
          >
            <ServicePlanSectionList
              sections={sections}
              attachmentScopeKey={`${churchId}:${userId}:${planKey}`}
              canEdit={canEdit}
              isEditing={isEditing}
              sectionLabelColor={churchBranding?.colors?.[1]?.value}
              sectionBorderColor={churchBranding?.colors?.[0]?.value}
              onSectionsChange={updateDraftSections}
              selection={selectedPlanTarget}
              onSelectionChange={setSelectedPlanTarget}
              scrollId={SERVICE_PLAN_LIST_SCROLL_ID}
              mobileHeaderScrollOwner={activeTab === "plan"}
              scrollContainerRef={servicePlanScrollRef}
              reviewingElementId={ambiguityDialog?.elementIds[0] ?? null}
              isFollowingLive={isFollowingLive}
              header={
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-gray-100">
                    {planName.trim() || occurrence.name || service.name}
                  </p>
                  {anchorStartTime ? (
                    <p className="mt-0.5 text-xs text-gray-400">
                      Starts {formatPlanStartTimeDisplay(anchorStartTime)}
                    </p>
                  ) : null}
                </div>
              }
              assignedToHistoryValues={assignedToSuggestions}
              onRemoveAssignedToHistoryValue={removeAssignmentHistoryValue}
              isAssignedToHistoryValueRemovable={isAssignmentHistoryValueRemovable}
              roleNoteOptions={roleNoteOptions}
              scheduledPositionOptions={scheduledPositionOptions}
              teamNoteOptions={teamNoteOptions}
              microphones={microphones}
              iemEquipment={iemEquipment}
              microphoneAudiences={microphoneAudiences}
              scheduledEquipmentHolders={scheduledEquipmentHolders}
              scheduledEquipmentStatus={scheduledEquipmentStatus}
              scheduledAssignmentRows={scheduledAssignmentRows}
              onOpenScheduledAssignment={onOpenScheduledAssignment}
              isServiceDay={isServiceDay}
              liveElementId={liveElementId}
              isManualLive={isManualLive}
              isTimelineAdjusted={isTimelineAdjusted}
              adjustedStartTimes={adjustedStartTimes}
              plannedStartTimes={plannedStartTimes}
              liveStartedAtLabel={liveStartedAtLabel}
              publicLiveBusy={updatingPublicLive}
              onMakePublicLive={handleMakePublicLive}
              hideNotes={hideNotes}
              teamNotesFilter={teamNotesFilter}
              roleNotesFilter={roleNotesFilter}
              onViewSongLyrics={setViewSongRef}
              allSongDocs={allSongDocs}
              canCreateLibrarySong={canCreateLibrarySong}
              onCreatePendingSong={openPendingSongCreator}
              resolvedSongRefs={resolvedSongRefs}
              onReviewImportAmbiguity={handleReviewImportAmbiguity}
            />
          </div>

        </div>
      ) : null}
    </>
  );

  /**
   * Keep edit actions, pending saves, save recovery and Follow live reachable
   * across tabs. In the live workspace, omit the idle view-mode footer entirely.
   */
  const planAddTarget = sections
    ? resolveServicePlanAddTarget(sections, selectedPlanTarget)
    : null;
  const showFollowLiveAction =
    Boolean(liveElementId) && !isEditing && activeTab === "plan" && !isFollowingLive;
  const showPlanFooter =
    !hideIdleViewFooter || isEditing || autosave.state !== "saved" || showFollowLiveAction;
  const planToolbar =
    hasSections && sections && showPlanFooter ? (
      <div className="flex min-h-9 shrink-0 flex-wrap gap-2" role="group" aria-label="Plan controls">
        {canEdit && isEditing && activeTab === "plan" ? (
          <>
            <Button
              type="button"
              variant="tertiary"
              svg={Plus}
              iconSize="sm"
              className="max-md:min-h-0"
              onClick={() =>
                planAddTarget &&
                handleAddElement(
                  planAddTarget.sectionId,
                  planAddTarget.insertAfterElementId,
                )
              }
            >
              Add item
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="tertiary"
                  svg={ChevronDown}
                  iconSize="sm"
                  className="max-md:min-h-0"
                  aria-label="Choose item destination"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-56">
                {sections.map((section) => (
                  <DropdownMenuItem
                    key={section.id}
                    onSelect={() => void handleAddElement(section.id)}
                  >
                    Add to {section.name.trim() || "Untitled section"}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="flex items-center border-l border-gray-600 pl-2">
              <Button
                type="button"
                variant="tertiary"
                svg={Plus}
                iconSize="sm"
                className="max-md:min-h-0"
                onClick={handleAddSection}
              >
                Add section
              </Button>
            </div>
          </>
        ) : null}
        <div
          className={cn(
            "ml-auto flex min-h-9 items-center gap-2 rounded-md px-2.5 text-xs font-medium",
            autosave.state === "conflict"
              ? "bg-amber-950/50 text-amber-100"
              : autosave.state === "error"
                ? "bg-red-950/50 text-red-100"
                : "text-gray-400",
          )}
          role={autosave.state === "error" || autosave.state === "conflict" ? "alert" : "status"}
          aria-live="polite"
        >
          {autosave.state === "saved" ? "Synced" : null}
          {autosave.state === "dirty" ? "Saving soon" : null}
          {autosave.state === "saving" ? "Saving…" : null}
          {autosave.state === "retrying" ? "Retrying save…" : null}
          {autosave.state === "error" ? "Could not save" : null}
          {autosave.state === "conflict" ? "Plan changed elsewhere" : null}
          {autosave.state === "error" ? (
            <Button variant="tertiary" className="h-auto min-h-0 px-0 py-0 text-xs" onClick={autosave.retry}>
              Retry
            </Button>
          ) : null}
          {autosave.state === "conflict" ? (
            <Button variant="tertiary" className="h-auto min-h-0 px-0 py-0 text-xs" onClick={openMergeReview}>
              Review changes
            </Button>
          ) : null}
        </div>
        {showFollowLiveAction ? (
          <Button
            type="button"
            variant="cta"
            svg={LocateFixed}
            className="max-md:min-h-0"
            onClick={resumeFollowing}
          >
            Follow live
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-700/80 bg-gray-950/70">
      {showChrome || plan || hasSections || canSwitchOccurrence ? (
        <header
          className={cn(
            "shrink-0 space-y-2 border-b border-gray-800 px-3 py-2",
            isMobileHeaderCompact && "max-md:space-y-0 max-md:py-1",
          )}
        >
          {showChrome && !isMobileHeaderCompact ? (
            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="tertiary"
                svg={ArrowLeft}
                iconSize="sm"
                className="max-md:min-h-0"
                onClick={onBack}
              >
                {backLabel}
              </Button>
              {showPlanNavigation && planNavigation ? (
                <div
                  className="flex shrink-0 items-center gap-1"
                  role="group"
                  aria-label="Plan navigation"
                >
                  <Button
                    type="button"
                    variant="secondary"
                    svg={ChevronLeft}
                    iconSize="sm"
                    className="max-md:min-h-0"
                    aria-label="Previous plan"
                    disabled={!planNavigation.onPrevious}
                    onClick={planNavigation.onPrevious}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    svg={ChevronRight}
                    iconSize="sm"
                    className="max-md:min-h-0"
                    aria-label="Next plan"
                    disabled={!planNavigation.onNext}
                    onClick={planNavigation.onNext}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          <div className={cn("flex justify-between gap-2", isMobileHeaderCompact ? "items-center" : "items-start")}>
            {showChrome && isMobileHeaderCompact ? (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="tertiary"
                  svg={ArrowLeft}
                  iconSize="sm"
                  className="max-md:min-h-0 max-md:min-w-0 max-md:px-2"
                  aria-label={backLabel}
                  title={backLabel}
                  onClick={onBack}
                >
                  <span className="sr-only">{backLabel}</span>
                </Button>
                {showPlanNavigation && planNavigation ? (
                  <div className="flex items-center gap-0.5" role="group" aria-label="Plan navigation">
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={ChevronLeft}
                      iconSize="sm"
                      className="max-md:min-h-0 max-md:min-w-0 max-md:px-1.5"
                      aria-label="Previous plan"
                      disabled={!planNavigation.onPrevious}
                      onClick={planNavigation.onPrevious}
                    />
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={ChevronRight}
                      iconSize="sm"
                      className="max-md:min-h-0 max-md:min-w-0 max-md:px-1.5"
                      aria-label="Next plan"
                      disabled={!planNavigation.onNext}
                      onClick={planNavigation.onNext}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-gray-50 sm:text-lg">
                  {occurrence.name || service.name}
                </h2>
                {isMobileHeaderCompact ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    svg={ChevronDown}
                    iconSize="sm"
                    className="shrink-0 max-md:min-h-0"
                    aria-controls="service-plan-full-details service-plan-summary"
                    aria-expanded={false}
                    aria-label="Show service details"
                    onClick={() => setCompactServiceHeader(false)}
                  >
                    Details
                  </Button>
                ) : null}
              </div>
              <AnimateCollapse open={!isMobileHeaderCompact}>
                <div id="service-plan-full-details">
                  <p className="mt-0.5 text-xs text-gray-400">{occurrenceTiming}</p>
                  {!planTimezone ? (
                    <p className="mt-1 text-xs text-amber-200" role="note">
                      Plan dates and new service-date actions are unavailable until a valid church time zone is set.
                    </p>
                  ) : null}
                </div>
              </AnimateCollapse>
            </div>
            {plan || hasSections || canSwitchOccurrence ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {canEdit && isEditing && hasSections ? (
                  <div
                    className="flex shrink-0 items-center"
                    role="group"
                    aria-label="Undo and redo"
                  >
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={Undo2}
                      iconSize="sm"
                      className="max-md:min-h-0"
                      aria-label="Undo"
                      disabled={!canUndo}
                      onClick={undoDraft}
                    />
                    <Button
                      type="button"
                      variant="tertiary"
                      svg={Redo2}
                      iconSize="sm"
                      className="max-md:min-h-0"
                      aria-label="Redo"
                      disabled={!canRedo}
                      onClick={redoDraft}
                    />
                  </div>
                ) : null}
                {showLiveToolbarActions ? (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      svg={Radio}
                      iconSize="sm"
                      color={
                        isManualLive
                          ? SERVICE_PLAN_RESUME_ICON_COLOR
                          : SERVICE_PLAN_PAUSE_ICON_COLOR
                      }
                      className="hidden max-md:min-h-0 lg:inline-flex"
                      disabled={updatingPublicLive}
                      title={
                        isManualLive
                          ? "Continue automatic timing"
                          : "Pause automatic advance"
                      }
                      onClick={() => {
                        if (isManualLive) {
                          void handleContinueAutomaticAdvance();
                          return;
                        }
                        void handlePauseAutomaticAdvance();
                      }}
                    >
                      {isManualLive
                        ? "Resume auto-advance"
                        : "Pause auto-advance"}
                    </Button>
                    {isLiveOverridden ? (
                      <Button
                        type="button"
                        variant="primary"
                        svg={Radio}
                        iconSize="sm"
                        color={SERVICE_PLAN_SCHEDULE_ICON_COLOR}
                        className="hidden max-md:min-h-0 lg:inline-flex"
                        disabled={updatingPublicLive}
                        onClick={() => void handleResumePublicSchedule()}
                        title="Return to planned schedule"
                      >
                        Resume schedule
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {canEdit && hasSections ? (
                  <Button
                    type="button"
                    variant={isEditing ? "secondary" : "primary"}
                    svg={isEditing ? undefined : Pencil}
                    iconSize="sm"
                    className="max-md:min-h-0"
                    onClick={toggleEditing}
                  >
                    {isEditing ? "Done" : "Edit"}
                  </Button>
                ) : null}
                {shareToolbar}
                {planActionsMenu}
              </div>
            ) : null}
          </div>
        </header>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 sm:gap-3 sm:p-3">
        {showSummary && !isMobileHeaderCompact ? workspaceSummary : null}
        <Tabs
          value={activeTab}
          onValueChange={(next) => setPlanTab(next as ServicePlanEditorTab)}
          className="min-h-0 flex-1 gap-2"
        >
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
            <TabsList
              variant="line"
              className={cn(lineTabsListShellClassName, "min-w-0 w-auto flex-1")}
              aria-label="Plan view"
            >
              <TabsTrigger
                value="plan"
                className={lineTabsTriggerSmClassName}
                aria-label="Plan / Order of service"
              >
                Plan
              </TabsTrigger>
              <TabsTrigger
                value="setlist"
                className={lineTabsTriggerSmClassName}
                aria-label="Rehearse"
              >
                Rehearse
              </TabsTrigger>
              {showEquipmentTab ? (
                <TabsTrigger
                  value="equipment"
                  className={lineTabsTriggerSmClassName}
                  aria-label="Equipment assignments"
                >
                  Equipment
                </TabsTrigger>
              ) : null}
              {showServingTab ? (
                <TabsTrigger
                  value="serving"
                  className={lineTabsTriggerSmClassName}
                  aria-label="People / Who's serving"
                >
                  People
                </TabsTrigger>
              ) : null}
            </TabsList>
            {activeNotesFilterLabel ? (
              <NotesFilterIndicator
                label={activeNotesFilterLabel}
                description={activeNotesFilterDescription}
                hidden={hideNotes}
                onOpen={() => {
                  setPlanActionsView("notes");
                  setPlanActionsOpen(true);
                }}
                onClear={showAllTeamNotesForReview}
              />
            ) : null}
          </div>
          {/* The running order stays mounted so switching tabs never
              remounts the list or loses where the operator was. */}
          <TabsContent
            value="plan"
            forceMount
            className="flex min-h-0 flex-1 flex-col gap-2 data-[state=inactive]:hidden sm:gap-3"
          >
            {planBody}
          </TabsContent>
          <TabsContent
            value="setlist"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <ServicePlanSetlist
              planKey={planKey}
              sections={sections}
              songs={allSongDocs}
              resolvedSongRefs={resolvedSongRefs}
              onViewSong={setViewSongRef}
              onCreatePendingSong={
                canCreateLibrarySong ? openPendingSongCreator : undefined
              }
              onLinkYouTubeVideo={
                canEdit ? linkYouTubeVideoToSong : undefined
              }
            />
          </TabsContent>
          {showEquipmentTab ? (
            <TabsContent
              value="equipment"
            data-mobile-header-scroll-owner={activeTab === "equipment" ? "page" : undefined}
            className="scrollbar-variable min-h-0 flex-1 overflow-y-auto"
            >
              <TeamEquipmentPanel
                rows={equipmentRows}
                microphones={microphones}
                iems={iemEquipment}
                teams={teams}
                canEdit={canEdit}
                assignmentsStatus={teamEquipment?.assignmentsStatus}
                savingMicrophoneSlot={teamEquipment?.savingMicrophoneSlot}
                savingIemSlot={teamEquipment?.savingIemSlot}
                onMicrophoneChange={(row, microphoneIds) =>
                  teamEquipment?.onMicrophoneChange(row, microphoneIds)
                }
                onIemChange={(row, iemIds) =>
                  teamEquipment?.onIemChange(row, iemIds)
                }
              />
            </TabsContent>
          ) : null}
          {showServingTab ? (
            <TabsContent
              value="serving"
            data-mobile-header-scroll-owner={activeTab === "serving" ? "page" : undefined}
              className="scrollbar-variable min-h-0 flex-1 overflow-y-auto rounded-lg border border-gray-700 bg-black/20 p-3"
            >
              {mobileServingContent}
            </TabsContent>
          ) : null}
        </Tabs>
        {planToolbar}
      </div>

      {canEdit ? (
        <Sheet open={showImport} onOpenChange={setShowImport}>
          <SheetContent side="right" className="w-full max-w-lg gap-0">
            <SheetHeader>
              <SheetTitle className="flex items-center gap-2">
                <RefreshCw className="size-5 text-cyan-400" aria-hidden />
                {hasPlanContent ? "Import updates" : "Import plan"}
              </SheetTitle>
              <SheetDescription>
                {hasPlanContent
                  ? `Choose what to refresh from ${servicePlanImportSourceLabel(importSource)}. Local item order, roster links, and outline history stay in place.`
                  : `Import from ${servicePlanImportSourceLabel(importSource)}. Review everything before saving.`}
              </SheetDescription>
            </SheetHeader>
            <div className="scrollbar-variable flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-5">
              <Select
                label="Import from"
                options={SERVICE_PLAN_IMPORT_SOURCE_OPTIONS}
                value={importSource}
                disabled={importing}
                onChange={(value) => {
                  const next = parseImportSourceValue(value);
                  if (next === "planningCenterPdf") {
                    handleImportSourceChange(next);
                    if (hasPlanContent) {
                      setShowImport(true);
                    } else {
                      openPlanningCenterPdfPicker();
                      setShowImport(false);
                    }
                    return;
                  }
                  handleImportSourceChange(next);
                }}
              />
              {importSource === "worshipSync" ? (
                <>
                  <ButtonGroup aria-label="WorshipSync import type">
                    <ButtonGroupItem
                      isActive={worshipSyncImportKind === "link"}
                      onClick={() => setWorshipSyncImportKind("link")}
                    >
                      Paste public link
                    </ButtonGroupItem>
                    <ButtonGroupItem
                      isActive={worshipSyncImportKind === "file"}
                      onClick={() => {
                        setWorshipSyncImportKind("file");
                        worshipSyncJsonInputRef.current?.click();
                      }}
                    >
                      Upload JSON file
                    </ButtonGroupItem>
                  </ButtonGroup>
                  {worshipSyncImportKind === "link" ? (
                    <Input
                      label="Public service-plan link"
                      placeholder="https://.../services/..."
                      value={importUrl}
                      disabled={importing}
                      onChange={(value) => setImportUrl(String(value))}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleImportPlan();
                        }
                      }}
                    />
                  ) : (
                    <p className="text-xs text-gray-400">Choose a WorshipSync JSON plan file to import.</p>
                  )}
                </>
              ) : importSource === "planningCenterPdf" ? (
                <div className="space-y-2">
                  <p className="text-xs text-gray-400">
                    Choose a Planning Center order-of-service PDF. WorshipSync
                    reads the plan text from the file.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    svg={Upload}
                    iconSize="sm"
                    disabled={importing}
                    onClick={openPlanningCenterPdfPicker}
                  >
                    {importing ? "Importing…" : "Choose PDF"}
                  </Button>
                </div>
              ) : importSource === "planningCenter" ? (
                churchId && planningCenterConnected ? (
                  <PlanningCenterAccountImportFields
                    churchId={churchId}
                    connectionKey={planningCenterConnectionKey}
                    disabled={importing}
                    serviceTypeId={importPcoServiceTypeId}
                    planId={importPcoPlanId}
                    onServiceTypeIdChange={setImportPcoServiceTypeId}
                    onPlanIdChange={setImportPcoPlanId}
                  />
                ) : (
                  <p className="text-xs text-amber-100/90">
                    Connect Planning Center in Integrations first, then return
                    here to import a plan.
                  </p>
                )
              ) : (
                <Input
                  label="Planning URL"
                  placeholder="https://..."
                  value={importUrl}
                  disabled={importing}
                  onChange={(value) => setImportUrl(String(value))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleImportPlan();
                    }
                  }}
                />
              )}
              {hasPlanContent && importSource !== "planningCenterPdf" && importSource !== "worshipSync" ? (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-gray-100">
                    Update from {servicePlanImportSourceLabel(importSource)}
                  </legend>
                  <div className="grid gap-2 pt-1 sm:grid-cols-2">
                    <Checkbox
                      label="Titles and content"
                      checked={refreshOptions.updateTitles}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("updateTitles", checked)}
                    />
                    <Checkbox
                      label="Assigned to"
                      checked={refreshOptions.updateAssignments}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("updateAssignments", checked)}
                    />
                    <Checkbox
                      label="Start times and durations"
                      checked={refreshOptions.updateTiming}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("updateTiming", checked)}
                    />
                    <Checkbox
                      label="Notes"
                      checked={refreshOptions.updateNotes}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("updateNotes", checked)}
                    />
                    <Checkbox
                      label="Add new source items"
                      checked={refreshOptions.addMissing}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("addMissing", checked)}
                    />
                    <Checkbox
                      label="Remove source items no longer listed"
                      checked={refreshOptions.removeMissing}
                      disabled={importing}
                      onCheckedChange={(checked) => updateRefreshOption("removeMissing", checked)}
                    />
                  </div>
                </fieldset>
              ) : null}
              {hasPlanContent && importSource === "planningCenterPdf" ? (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-gray-100">
                    Update from Planning Center PDF
                  </legend>
                  <Checkbox
                    label="Remove source items no longer listed"
                    checked={refreshOptions.removeMissing}
                    disabled={importing}
                    onCheckedChange={(checked) => updateRefreshOption("removeMissing", checked)}
                  />
                  <p className="text-xs text-gray-400">
                    Missing source items appear in the import review. Items without source tracking stay in the plan.
                  </p>
                </fieldset>
              ) : null}
              {hasPlanContent && importSource !== "planningCenterPdf" && importSource !== "worshipSync" ? (
                <p className="text-xs text-gray-400">
                  Removing items is off by default. Turn it on only when this
                  imported plan is the source of truth.
                </p>
              ) : null}
              {hasPlanContent && isLegacyUntrackedImport ? (
                <p className="text-xs text-amber-200">
                  This plan predates source tracking. Possible cross-section
                  matches are offered one item at a time for your confirmation.
                  {importSource === "planningCenterPdf"
                    ? " Unmarked items stay in the plan because their source cannot be confirmed."
                    : " If you remove missing items, unmarked items are treated as source items."}
                </p>
              ) : null}
              {importSource !== "planningCenterPdf" && !(importSource === "worshipSync" && worshipSyncImportKind === "file") ? (
                <Button
                  variant="cta"
                  svg={hasPlanContent ? RefreshCw : Upload}
                  iconSize="sm"
                  color={hasPlanContent ? "#22d3ee" : undefined}
                  className="w-full justify-center"
                  onClick={() => void handleImportPlan()}
                  disabled={
                    importing ||
                    (importSource === "planningCenter"
                      ? !planningCenterConnected ||
                      !importPcoServiceTypeId ||
                      !importPcoPlanId
                      : !importUrl.trim())
                  }
                >
                  {importing
                    ? "Importing…"
                    : hasPlanContent && importSource !== "worshipSync"
                      ? "Apply updates"
                      : "Import plan"}
                </Button>
              ) : null}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}

      <input
        ref={planningCenterPdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        aria-label="Planning Center PDF"
        onChange={(event) => void handlePlanningCenterPdfSelected(event)}
      />
      <input
        ref={worshipSyncJsonInputRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="WorshipSync JSON plan"
        onChange={(event) => void handleWorshipSyncJsonSelected(event)}
      />

      <ConfirmDialog
        open={Boolean(pendingNativeImport)}
        title="Replace this plan's content?"
        confirmLabel="Replace content"
        destructive
        onCancel={() => setPendingNativeImport(null)}
        onConfirm={() => pendingNativeImport && applyNativeImportedSections(pendingNativeImport)}
      >
        <p className="text-sm text-gray-200">
          This service already has plan items. Importing will replace its sections and items. The service date, occurrence, and publishing settings will stay the same.
        </p>
      </ConfirmDialog>

      {importPreview ? (
        <ServicePlanImportReviewWindow
          summary={importPreview.summary}
          currentSections={importPreview.currentSections}
          proposedSections={importPreview.sections}
          importedSections={importPreview.importedSections}
          importLabel={importPreview.sourceImport.source === "planningCenter"
            ? "Planning Center"
            : importPreview.sourceImport.source === "planningCenterPdf"
              ? "Updated PDF"
              : "Updated import"}
          reviewTitle={importPreview.sourceImport.source === "planningCenter"
            ? "Review Planning Center updates"
            : undefined}
          noChangeApplyLabel={importPreview.allowSourceLinkOnly
            ? "Link Planning Center plan"
            : undefined}
          applying={isApplyingImportPreview}
          getSelectedSections={getSelectedImportSections}
          onApply={applyImportPreview}
          onClose={closeImportPreview}
        />
      ) : null}
      {ambiguityDialog ? (
        <ServicePlanAmbiguityReview
          sections={sections || []}
          elementIds={ambiguityDialog.elementIds}
          batchTotal={ambiguityDialog.batchTotal}
          completedCount={ambiguityDialog.completedCount}
          prompt={ambiguityDialog.prompt}
          updatedNoteLabel={sourceImport?.source === "planningCenterPdf" ? "Updated PDF note" : "Updated source note"}
          onLater={() => {
            if (!sections) { setAmbiguityDialog(null); return; }
            const ids = new Set(ambiguityDialog.elementIds);
            updateDraftSections(sections.map((section) => ({
              ...section,
              elements: section.elements.map((element) => ids.has(element.id) && element.importAmbiguity
                ? { ...element, importAmbiguity: { ...element.importAmbiguity, status: "deferred" } }
                : element),
            })));
            setAmbiguityDialog(null);
          }}
          onResolve={(elementId, changes) => {
            if (!sections) return;
            updateDraftSections(sections.map((section) => ({
              ...section,
              elements: section.elements.map((element) => element.id === elementId ? { ...element, ...changes } : element),
            })));
            setAmbiguityDialog((current) => {
              if (!current) return null;
              const remainingIds = current.elementIds.filter((id) => id !== elementId);
              return remainingIds.length
                ? {
                  ...current,
                  prompt: false,
                  elementIds: remainingIds,
                  completedCount: Math.min(current.completedCount + 1, current.batchTotal),
                }
                : null;
            });
          }}
        />
      ) : null}

      {templateModal && churchId ? (
        <ServicePlanTemplateModal
          mode={templateModal}
          churchId={churchId}
          serviceId={service.serviceId}
          serviceName={service.name}
          sections={sections || []}
          templateResource={templateResource}
          onClose={() => setTemplateModal(null)}
          onApply={applySavedTemplate}
        />
      ) : null}

      {emailModalOpen ? (
        <ServicePlanEmailModal
          serviceName={planName.trim() || occurrence.name || service.name || "Service"}
          dateLabel={formatServicePlanEmailDate(occurrence.startsAt, planTimezone || undefined)}
          initialShareVersion={emailModalInitialVersion}
          onClose={() => setEmailModalOpen(false)}
          onSend={handleSendServicePlanEmail}
        />
      ) : null}

      {pendingSongCreateRef ? (
        <ServicePlanLibraryPicker
          isOpen
          initialQuery={pendingSongCreateRef.title}
          initialLyrics={pendingSongCreateRef.lyricsText}
          startInCreate
          onClose={() => setPendingSongCreateRef(null)}
          onSelectSong={handlePendingSongCreated}
        />
      ) : null}

      {recoveryDraft && plan && loadedEditorIdentityRef.current === editorIdentityKey ? (
        <div className="fixed bottom-[calc(1rem+var(--teams-bottom-navigation-height,0px))] left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-amber-700/70 bg-gray-900 px-4 py-3 text-sm text-white shadow-xl" role="status">
          <span>{restoringRecovery ? "Restoring saved changes…" : "Unsaved plan changes are available from this tab."}</span>
          <Button variant="cta" disabled={restoringRecovery} onClick={() => { void restoreRecoveryDraft(); }}>{restoringRecovery ? "Restoring…" : "Restore draft"}</Button>
          <Button variant="tertiary" disabled={restoringRecovery} onClick={() => { if (userId && churchId) clearServicePlanRecoveryDraft(userId, churchId, planKey); setRecoveryDraft(null); }}>Discard draft</Button>
        </div>
      ) : null}

      {mergeReview && conflictPlan ? (
        <ServicePlanConflictDialog
          conflicts={mergeReview.conflicts}
          choices={mergeChoices}
          onChoose={(path, choice) => setMergeChoices((current) => ({ ...current, [path]: choice }))}
          onApply={() => { void applyReviewedMerge(); }}
          applying={mergeApplying}
          onUseLatest={() => { if (!mergeApplying) reloadConflictPlan(); }}
          onCancel={cancelMergeReview}
        />
      ) : null}

      <ViewSongSectionsDrawer
        song={viewLibrarySong}
        isOpen={Boolean(viewSongRef?.kind === "library" && viewLibrarySong)}
        onClose={() => setViewSongRef(null)}
      />
      <ViewPlainLyricsDrawer
        title={viewPlainLyrics?.title ?? null}
        lyricsText={viewPlainLyrics?.lyricsText ?? ""}
        emptyMessage={viewPlainLyrics?.emptyMessage}
        isOpen={Boolean(viewPlainLyrics)}
        onClose={() => setViewSongRef(null)}
      />
    </div>
  );
};

export default ServicePlanEditor;
