import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Eye, LocateFixed, Maximize2, Mic2, Minimize2, Moon, MoreHorizontal, Music, Radio, RefreshCw, Search, Sun } from "lucide-react";
import type { ReactNode } from "react";
import Button from "../components/Button/Button";
import { ChurchLogoImg } from "../components/ChurchLogoImg";
import ContentPreviewDialog from "../components/ContentPreview/ContentPreviewDialog";
import type { ContentPreviewResource } from "../components/ContentPreview/contentPreview";
import ProfileImagePreview from "../components/ProfileImagePreview/ProfileImagePreview";
import NotesFilterIndicator from "../components/NotesFilterIndicator/NotesFilterIndicator";
import ServicePlanRolePickerContent, { servicePlanRoleOptionDisplayLabel } from "../components/ServicePlanRolePickerContent";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/DropdownMenu";
import {
  ServicePlanNotesFilterMenuContent,
  ServicePlanNotesMenuItem,
} from "../components/ServicePlanNotesMenu/ServicePlanNotesMenu";
import ServiceFlowRichText from "../components/ServiceFlowRichText/ServiceFlowRichText";
import { getServiceFlowProgress, type TimedServiceFlowItem } from "../services/serviceFlowProgress";
import type {
  PublicServiceFlowEquipmentAssignment,
  PublicServiceFlowItem,
  PublicServiceFlowResource,
  PublicServiceFlowServingTeam,
  PublicServiceFlowSnapshot,
} from "../services/serviceFlowTypes";
import type { PublicServiceConnection } from "../services/usePublicServiceFlow";
import type { ScrollbarWidth } from "../types";
import { cn } from "../utils/cnHelper";
import { formatServicePlanDuration } from "./Services/servicePlanDuration";
import {
  SERVICE_PLAN_RESOURCE_CHIP_CLASS,
  SERVICE_PLAN_RESOURCE_ICON_CLASS,
  SERVICE_PLAN_SONG_ICON_CLASS,
} from "./Services/servicePlanChipStyles";
import { SERVICE_PLAN_SCRIPTURE_ICON_CLASS } from "./Services/ServicePlanScripturePopover";
import { getServicePlanResourceDefinition } from "./Services/servicePlanResources";
import { ServicePlanMicrophoneChip } from "../components/ServicePlanMicrophoneChip";
import { ServiceEquipmentChip } from "../components/ServiceEquipmentChip";
import {
  readServicePublicNotesTeam,
  writeServicePublicNotesTeam,
} from "./servicePublicNotesTeam";
import {
  readServicePublicNotesRole,
  writeServicePublicNotesRole,
} from "./servicePublicNotesRole";
import { publicPageScrollClassName } from "./Teams/teamsStyles";
import { normalizeHexColor } from "../utils/richTextColorContrast";
import useFollowLiveScroll from "../hooks/useFollowLiveScroll";
import { usePageFullscreen } from "../hooks/usePageFullscreen";
import { usePageFind } from "../components/PageFind/PageFind";
import {
  readServicePlanHideNotes,
  writeServicePlanHideNotes,
} from "./Services/servicePlanViewPreferences";
import {
  buildServiceFlowRoleOptions,
  buildServiceFlowTeamLabels,
  filterServiceFlowRoleOptions,
  selectedServiceFlowRoleTeamNames,
  serviceFlowItemHasVisibleAudienceContent,
  visibleServiceFlowMicrophoneAssignmentsForItem,
  visibleServiceFlowNotesForItem,
  type ServiceFlowFilterPreference,
} from "../services/serviceFlowAudience";

const servicePublicItemDomId = (itemId: string) => `service-item-${itemId}`;

/** Shared by the standalone Current Service Viewer and its loading frame. */
export const CURRENT_SERVICE_VIEWER_READING_WIDTH_CLASS =
  "max-w-3xl lg:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl";

/**
 * Ignore scroll events from our own smooth scroll so they do not pause
 * follow. Smooth-scroll duration scales with distance, so this is a settle
 * window that re-extends on every event while the animation is still
 * producing scroll events, rather than a fixed timeout — a long scroll
 * (live item far from the current position) can easily run past a fixed
 * 1s window and have its own tail end mistaken for a manual scroll.
 */
const SERVICE_PUBLIC_THEME_STORAGE_KEY = "worshipsyncServicePublicTheme";
type ServicePublicTheme = "dark" | "light";

const readServicePublicTheme = (): ServicePublicTheme => {
  try {
    return window.localStorage.getItem(SERVICE_PUBLIC_THEME_STORAGE_KEY) === "light"
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
};

const persistServicePublicTheme = (theme: ServicePublicTheme) => {
  try {
    window.localStorage.setItem(SERVICE_PUBLIC_THEME_STORAGE_KEY, theme);
  } catch {
    // Embedded and privacy-restricted browsers can deny storage access.
  }
};

const getServicePublicItem = (container: HTMLElement, itemId: string) => {
  const item = document.getElementById(servicePublicItemDomId(itemId));
  return item instanceof HTMLElement && container.contains(item) ? item : null;
};

const scrollServicePublicItemNearTop = (item: HTMLElement, container: HTMLElement) => {
  const toolbar = container.querySelector<HTMLElement>("[data-current-service-toolbar]");
  if (toolbar) {
    item.style.scrollMarginTop = `${Math.ceil(toolbar.getBoundingClientRect().height + 16)}px`;
  }
  item.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
};

const formatServiceDate = (value: string, timezone: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: timezone,
  }).format(new Date(value));

const formatServiceTime = (value: number, timezone: string) =>
  new Intl.DateTimeFormat(undefined, {
    hour: "numeric", minute: "2-digit", timeZone: timezone,
  }).format(new Date(value));

const PublicItemContent = memo(({
  item,
  theme,
  isGeneralView,
}: {
  item: PublicServiceFlowItem;
  theme: ServicePublicTheme;
  isGeneralView: boolean;
}) => {
  if (isGeneralView) {
    const renderReferences = (labels: string[], IconComponent: typeof Eye, tone: string) => {
      const visible = labels.slice(0, 3);
      const remaining = labels.length - visible.length;
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          {visible.map((label, index) => (
            <span key={`${label}:${index}`} className="inline-flex min-w-0 items-center gap-1">
              <IconComponent className={cn("size-3.5 shrink-0", tone)} aria-hidden />
              <span className="truncate">{label}</span>
            </span>
          ))}
          {remaining > 0 ? <span title={labels.slice(3).join(", ")}>+{remaining} more</span> : null}
        </div>
      );
    };
    return item.songs?.length || item.scriptureRefs?.length ? (
      <div className={cn("mt-1.5 space-y-1 text-xs leading-5", theme === "light" ? "text-slate-700" : "text-neutral-300")} aria-label="Songs and scripture">
        {item.songs?.length ? renderReferences(item.songs, Music, SERVICE_PLAN_SONG_ICON_CLASS) : null}
        {item.scriptureRefs?.length ? renderReferences(item.scriptureRefs, BookOpen, SERVICE_PLAN_SCRIPTURE_ICON_CLASS) : null}
      </div>
    ) : null;
  }
  const resources = item.resources?.length
    ? item.resources
    : [
        ...(item.songs || []).map((title) => ({ type: "song", title })),
        ...(item.scriptureRefs || []).map((title) => ({ type: "scripture", title })),
      ];
  return resources.length ? <PublicResourceReferences resources={resources} theme={theme} /> : null;
});

const MemoizedServiceFlowRichText = memo(ServiceFlowRichText);

const PublicResourceReferences = ({
  resources,
  theme,
}: {
  resources: PublicServiceFlowResource[];
  theme: ServicePublicTheme;
}) => {
  const [previewResource, setPreviewResource] = useState<ContentPreviewResource | null>(null);
  const makePreviewResource = (resource: PublicServiceFlowResource, index: number): ContentPreviewResource => ({
    id: `${resource.type}:${resource.title}:${index}`,
    title: resource.title,
    type: resource.type,
    ...(resource.url ? { url: resource.url } : {}),
    ...((resource.type === "text" || resource.type === "generic") && resource.detail
      ? { textContent: resource.detail }
      : {}),
    ...(resource.richTextContent ? { richTextContent: resource.richTextContent } : {}),
  });

  return (
    <>
      <div
        className={cn(
          "mt-1 flex min-w-0 flex-wrap items-center gap-1.5",
          theme === "light" ? "text-slate-700" : "text-neutral-300",
        )}
        aria-label="Resources"
      >
        {resources.map((resource, index) => {
          const definition = getServicePlanResourceDefinition(resource.type);
          const ResourceIcon = definition.icon;
          const canPreview = Boolean(resource.url || resource.detail);
          const content = (
            <>
              <ResourceIcon className={cn(SERVICE_PLAN_RESOURCE_ICON_CLASS, definition.toneClassName)} aria-hidden />
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">{resource.title}</span>
              {canPreview ? <Eye className={cn(SERVICE_PLAN_RESOURCE_ICON_CLASS, "opacity-70")} aria-hidden /> : null}
            </>
          );
          const className = cn(
            SERVICE_PLAN_RESOURCE_CHIP_CLASS,
            theme === "light"
              ? "border-slate-300 bg-white/80 hover:border-cyan-600 hover:bg-cyan-50"
              : "border-neutral-700 bg-neutral-900/80 hover:border-cyan-500/70 hover:bg-neutral-800",
            canPreview && "cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400",
          );
          return canPreview ? (
            <button
              key={`${resource.type}:${resource.title}:${index}`}
              type="button"
              className={className}
              aria-label={`View ${definition.label}: ${resource.title}`}
              onClick={() => setPreviewResource(makePreviewResource(resource, index))}
            >
              {content}
            </button>
          ) : (
            <span key={`${resource.type}:${resource.title}:${index}`} className={className} title={`${definition.label}: ${resource.title}`}>
              {content}
            </span>
          );
        })}
      </div>
      <ContentPreviewDialog resource={previewResource} onClose={() => setPreviewResource(null)} />
    </>
  );
};

const normalizePublicBrandHex = (raw: string) => {
  const trimmed = String(raw || "").trim();
  const normalized = normalizeHexColor(trimmed);
  if (normalized) return normalized;
  // Branding allows #RRGGBBAA; public chrome uses the RGB portion.
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    return normalizeHexColor(`#${trimmed.slice(1, 7)}`);
  }
  return null;
};

/**
 * The detailed link is used by service teams. Keep their scheduled mic
 * handoff beside the running order, without exposing it on the simple link.
 */
const PublicServingTeamsPanel = memo(({
  teams,
  secondaryColor,
  theme,
  hasStickyPageHeader,
  allowMicrophoneLabelWrapping,
}: {
  teams: PublicServiceFlowServingTeam[];
  secondaryColor?: string | null;
  theme: ServicePublicTheme;
  hasStickyPageHeader: boolean;
  allowMicrophoneLabelWrapping: boolean;
}) => (
  <aside
    className={cn(
      "rounded-xl border p-3 shadow-lg lg:overflow-y-auto lg:overscroll-contain",
      hasStickyPageHeader ? "lg:max-h-[calc(100dvh-6rem)]" : "lg:max-h-[calc(100dvh-2rem)]",
      theme === "light" ? "border-slate-200 bg-white" : "border-neutral-700/80 bg-neutral-900/95",
    )}
    aria-label="Equipment assignments"
  >
    <div className="flex items-center gap-2">
      <Mic2 className={cn("size-4", theme === "light" ? "text-cyan-800" : "text-cyan-300")} aria-hidden />
      <h2 className={cn("text-sm font-semibold", theme === "light" ? "text-slate-900" : "text-neutral-100")}>
        Equipment assignments
      </h2>
    </div>
    <p className={cn("mt-1 text-xs leading-5", theme === "light" ? "text-slate-700" : "text-neutral-400")}>
      Equipment in use for this service.
    </p>
    <div className="mt-3 space-y-4">
      {teams.map((team) => (
        <section key={team.teamId} aria-labelledby={`serving-team-${team.teamId}`}>
          <h3
            id={`serving-team-${team.teamId}`}
            className="text-[11px] font-bold uppercase tracking-[0.14em] text-cyan-200/90"
            style={secondaryColor ? { color: secondaryColor } : undefined}
          >
            {team.teamName}
          </h3>
          <ul className="mt-1.5 space-y-1.5">
            {team.members.map((member) => (
              <li
                key={`${member.positionId}:${member.memberName}`}
                className={cn("rounded-md border px-2 py-1.5", theme === "light" ? "border-slate-200 bg-slate-50" : "border-neutral-700/70 bg-neutral-950/50")}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {member.profileImageUrl ? (
                      <ProfileImagePreview
                        imageUrl={member.profileImageUrl}
                        memberName={member.memberName}
                        className="size-16"
                      />
                    ) : null}
                    <span className={cn("min-w-0 truncate text-xs font-medium", theme === "light" ? "text-slate-900" : "text-neutral-100")}>
                      {member.memberName}
                    </span>
                  </div>
                  <span className={cn("shrink-0 text-xs", theme === "light" ? "text-slate-800" : "text-neutral-300")}>
                    {member.positionName}
                  </span>
                </div>
                <div
                  className="mt-1 flex flex-wrap gap-1"
                  aria-label={`Equipment for ${member.memberName}`}
                >
                  {member.microphones.map((microphone) => (
                    <ServicePlanMicrophoneChip
                      key={microphone.id}
                      microphone={microphone}
                      allowWrapping={allowMicrophoneLabelWrapping}
                      theme={theme}
                    />
                  ))}
                  {(member.equipment || []).map((equipment) => (
                    <ServiceEquipmentChip
                      key={equipment.id}
                      equipment={equipment}
                      theme={theme}
                    />
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  </aside>
));

export type ServicePublicViewProps = {
  snapshot: PublicServiceFlowSnapshot;
  /** Keeps public and embedded layouts standard while widening the standalone viewer. */
  layoutVariant?: "public" | "current-service-viewer";
  scrollbarWidth?: ScrollbarWidth;
  pageHeader?: ReactNode;
  connection?: PublicServiceConnection;
  error?: string;
  /** Controller surfaces can supply their own profile-scoped filter draft. */
  filterPreference?: ServiceFlowFilterPreference & {
    onChange: (preference: ServiceFlowFilterPreference) => void;
  };
  /** The embedded controller's live outline can be ahead of the saved snapshot. */
  activeItemId?: string | null;
  rolePickerTeamFilterStorageKey?: string;
  /**
   * Parent owns the page shell (My Schedule tabs). Skips the full-page scroll
   * main and the fixed "Follow live" dock.
   */
  embedded?: boolean;
  /** The parent already identifies this service in its surrounding page. */
  hideServiceIdentity?: boolean;
  onRefresh?: () => void;
};

/**
 * Public service plan chrome — shared by the anonymous share link and the
 * signed-in My Schedule service-plan tab.
 */
const ServicePublicView = ({
  snapshot,
  layoutVariant = "public",
  scrollbarWidth = "thin",
  pageHeader,
  connection = "connected",
  error = "",
  embedded = false,
  hideServiceIdentity = false,
  onRefresh,
  filterPreference,
  activeItemId = null,
  rolePickerTeamFilterStorageKey = "worshipsyncServicePublicRoleTeamFilter",
}: ServicePublicViewProps) => {
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [localSelectedTeam, setLocalSelectedTeam] = useState(() => readServicePublicNotesTeam());
  const [localSelectedRoles, setLocalSelectedRoles] = useState(() => readServicePublicNotesRole());
  const selectedTeam = filterPreference?.teamName ?? localSelectedTeam;
  const selectedRoles = filterPreference?.positionIds ?? localSelectedRoles;
  const [theme, setTheme] = useState<ServicePublicTheme>(readServicePublicTheme);
  const [hideNotes, setHideNotes] = useState(readServicePlanHideNotes);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const [pageMenuView, setPageMenuView] = useState<"root" | "notes" | "roleNotes">("root");
  const { isFullscreen, canToggleFullscreen, toggleFullscreen } = usePageFullscreen();
  const pageFind = usePageFind(JSON.stringify([
    snapshot.service.shareId,
    snapshot.service.startsAt,
  ]));
  const servicePlanScrollRef = useRef<HTMLElement | null>(null);
  const setServicePlanScrollContainer = useCallback((element: HTMLElement | null) => {
    servicePlanScrollRef.current = element;
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => setClientNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    persistServicePublicTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!pageMenuOpen) setPageMenuView("root");
  }, [pageMenuOpen]);

  const serverOffsetMs = useMemo(() => snapshot.serverNowMs - Date.now(), [snapshot]);
  const serviceWithControllerLiveItem = useMemo(() => {
    if (!activeItemId) return snapshot.service;
    const itemExists = snapshot.service.sections.some((section) =>
      section.items.some((item) => item.id === activeItemId),
    );
    return itemExists
      ? { ...snapshot.service, live: { mode: "manual" as const, currentItemId: activeItemId } }
      : snapshot.service;
  }, [activeItemId, snapshot.service]);
  const progress = useMemo(
    () => getServiceFlowProgress(serviceWithControllerLiveItem, clientNow + serverOffsetMs),
    [clientNow, serverOffsetMs, serviceWithControllerLiveItem],
  );
  const progressItemsById = useMemo(() => {
    const indexed = new Map<string, TimedServiceFlowItem>();
    for (const timed of progress?.items ?? []) {
      // Match the old Array.find behavior if a malformed snapshot repeats an item ID.
      if (!indexed.has(timed.item.id)) indexed.set(timed.item.id, timed);
    }
    return indexed;
  }, [progress?.items]);
  const displayedTimeline = useMemo(
    () => getServiceFlowProgress(serviceWithControllerLiveItem, snapshot.serverNowMs),
    [serviceWithControllerLiveItem, snapshot.serverNowMs],
  );
  const plannedTimeline = useMemo(
    () => getServiceFlowProgress(
      { ...serviceWithControllerLiveItem, live: { mode: "schedule" } },
      snapshot.serverNowMs,
    ),
    [serviceWithControllerLiveItem, snapshot.serverNowMs],
  );
  const displayedTimesByItemId = useMemo(() => {
    const plannedById = new Map(
      plannedTimeline.items.map((timed) => [timed.item.id, timed]),
    );
    return new Map(displayedTimeline.items.map((timed) => {
      const planned = plannedById.get(timed.item.id);
      const displayedTime = formatServiceTime(timed.startsAtMs, serviceWithControllerLiveItem.timezone);
      const plannedTime = planned
        ? formatServiceTime(planned.startsAtMs, serviceWithControllerLiveItem.timezone)
        : "";
      return [timed.item.id, {
        displayedTime,
        plannedTime,
        isAdjusted: Boolean(plannedTime && displayedTime !== plannedTime),
      }];
    }));
  }, [displayedTimeline, plannedTimeline, serviceWithControllerLiveItem.timezone]);
  const currentItemId = progress?.current?.item.id ?? null;
  const {
    isFollowingLive,
    pauseLiveFollow,
    handleScroll,
    notePointerScrollIntent,
    handleKeyDown,
    resumeFollowing,
  } = useFollowLiveScroll({
    itemId: currentItemId,
    resetKey: snapshot.service.shareId,
    containerRef: servicePlanScrollRef,
    getItem: getServicePublicItem,
    scrollToItem: scrollServicePublicItemNearTop,
  });

  const teamLabels = useMemo(() => buildServiceFlowTeamLabels(snapshot), [snapshot]);
  const allRoleOptions = useMemo(() => buildServiceFlowRoleOptions(snapshot), [snapshot]);
  const roleOptions = useMemo(
    () => filterServiceFlowRoleOptions(allRoleOptions, selectedTeam),
    [allRoleOptions, selectedTeam],
  );
  const selectedRoleTeamNames = useMemo(() => {
    return selectedServiceFlowRoleTeamNames(roleOptions, selectedRoles);
  }, [roleOptions, selectedRoles]);

  const updateFilterPreference = useCallback((next: ServiceFlowFilterPreference) => {
    if (filterPreference) {
      filterPreference.onChange(next);
      return;
    }
    setLocalSelectedTeam(next.teamName);
    setLocalSelectedRoles(next.positionIds);
    writeServicePublicNotesTeam(next.teamName);
    writeServicePublicNotesRole(next.positionIds);
  }, [filterPreference]);

  useEffect(() => {
    if (!teamLabels.length) {
      if (selectedTeam) updateFilterPreference({ teamName: "", positionIds: selectedRoles });
      return;
    }
    if (selectedTeam && teamLabels.includes(selectedTeam)) return;
    if (filterPreference) {
      if (selectedTeam) updateFilterPreference({ teamName: "", positionIds: selectedRoles });
      return;
    }
    const stored = readServicePublicNotesTeam();
    if (stored && teamLabels.includes(stored)) {
      updateFilterPreference({ teamName: stored, positionIds: selectedRoles });
      return;
    }
    if (selectedTeam) updateFilterPreference({ teamName: "", positionIds: selectedRoles });
  }, [filterPreference, selectedRoles, selectedTeam, teamLabels, updateFilterPreference]);

  useEffect(() => {
    if (!selectedRoles.length) return;
    const validRoles = selectedRoles.filter((positionId) =>
      roleOptions.some((role) => role.positionId === positionId),
    );
    if (validRoles.length === selectedRoles.length) return;
    updateFilterPreference({ teamName: selectedTeam, positionIds: validRoles });
  }, [roleOptions, selectedRoles, selectedTeam, updateFilterPreference]);

  const handleTeamNotesFilterChange = (value: string) => {
    const next = value === "__everyone__" ? "" : value;
    updateFilterPreference({ teamName: next, positionIds: selectedRoles });
  };

  const handleRoleNotesFilterChange = (positionIds: string[]) => {
    updateFilterPreference({ teamName: selectedTeam, positionIds });
  };

  const handleHideNotesChange = (hide: boolean) => {
    setHideNotes(hide);
    writeServicePlanHideNotes(hide);
  };

  const handleAllNotes = () => {
    updateFilterPreference({ teamName: "", positionIds: [] });
    handleHideNotesChange(false);
  };

  const openNotesFilterMenu = () => {
    setPageMenuView("notes");
    setPageMenuOpen(true);
  };

  const jumpToCurrent = () => {
    resumeFollowing();
  };

  const { service } = snapshot;
  const isGeneralView = service.viewMode === "general";
  let statusKind: "manual" | "complete" | "upcoming" | "live" = "live";
  if (progress?.isManual) statusKind = "manual";
  else if (progress?.state === "complete") statusKind = "complete";
  else if (progress?.state === "upcoming") statusKind = "upcoming";
  const statusLabelByKind = {
    manual: "Live update",
    complete: "Service complete",
    upcoming: "Starts soon",
    live: "Live now",
  } as const;
  const statusBadgeClassNameByKind = {
    upcoming: theme === "light" ? "bg-sky-100 text-sky-700" : "bg-sky-400/10 text-sky-200",
    live: theme === "light" ? "bg-emerald-100 text-emerald-700" : "bg-emerald-400/10 text-emerald-200",
    manual: theme === "light" ? "bg-amber-100 text-amber-700" : "bg-amber-400/10 text-amber-200",
    complete: theme === "light" ? "bg-slate-200 text-slate-600" : "bg-neutral-700/80 text-neutral-300",
  } as const;
  const statusLabel = statusLabelByKind[statusKind];
  const statusBadgeClassName = statusBadgeClassNameByKind[statusKind];
  const showTeamNotesFilter = !isGeneralView && teamLabels.length > 0;
  const showRoleNotesFilter = !isGeneralView && roleOptions.length > 0;
  const effectiveSelectedTeam = showTeamNotesFilter && teamLabels.includes(selectedTeam)
    ? selectedTeam
    : "";
  const selectedRoleLabels = (showRoleNotesFilter ? selectedRoles : [])
    .map((positionId) => roleOptions.find((role) => role.positionId === positionId))
    .filter((role) => role !== undefined)
    .map((role) => servicePlanRoleOptionDisplayLabel(role, roleOptions));
  const notesPreferenceLabel = hideNotes
    ? "Hidden"
    : selectedRoleLabels.length === 1
      ? selectedRoleLabels[0]
      : selectedRoleLabels.length > 1
        ? `${selectedRoleLabels.length} roles`
        : effectiveSelectedTeam || "All";
  const activeNotesFilterLabel = hideNotes
    ? "Notes hidden"
    : selectedRoleLabels.length
      ? `Notes: ${selectedRoleLabels[0]}${selectedRoleLabels.length > 1 ? ` +${selectedRoleLabels.length - 1}` : ""}`
      : effectiveSelectedTeam
        ? `Notes: ${effectiveSelectedTeam}`
        : null;
  const activeNotesFilterDescription = hideNotes
    ? "Notes hidden"
    : selectedRoleLabels.length
      ? `Notes filtered by role: ${selectedRoleLabels.join(", ")}`
      : effectiveSelectedTeam
        ? `Notes filtered by team: ${effectiveSelectedTeam}`
        : "";
  const churchPrimaryColor = normalizePublicBrandHex(
    String(snapshot.churchPrimaryColor || ""),
  );
  const churchSecondaryColor = normalizePublicBrandHex(
    String(snapshot.churchSecondaryColor || ""),
  );
  // Shared neutral surfaces on both views. Brand color #2 tints section titles
  // on both views when set; simple view also uses it for the church name.
  // Brand color #1 accents item borders.
  const chrome = theme === "light"
    ? {
      page: "bg-slate-50 text-slate-900",
      headerCard: "border-slate-200 bg-white",
      headerRule: "border-slate-200",
      churchName: "text-slate-600",
      meta: "text-slate-500",
      sectionTitle: "text-slate-600",
      list: "border-slate-200 bg-white",
      itemBorder: "border-slate-200",
      time: "text-slate-600",
      duration: "text-slate-500",
      title: "text-slate-900",
      credit: "text-slate-500",
      creditName: "text-slate-700",
      past: "bg-slate-50 text-slate-500",
      reconnecting: "text-slate-500",
    }
    : isGeneralView
      ? {
        page: "bg-neutral-950 text-neutral-100",
        headerCard: "border-neutral-700/80 bg-neutral-900/95",
        headerRule: "border-neutral-700/80",
        churchName: "text-neutral-100",
        meta: "text-neutral-400",
        sectionTitle: "text-neutral-100",
        list: "border-neutral-700 bg-neutral-900",
        itemBorder: "border-neutral-700/80",
        time: "text-neutral-300",
        duration: "text-neutral-400",
        title: "text-neutral-100",
        credit: "text-neutral-400",
        creditName: "text-neutral-300",
        past: "bg-neutral-950/40 text-neutral-400",
        reconnecting: "text-neutral-400",
      }
      : {
        page: "bg-neutral-950 text-neutral-100",
        headerCard: "border-neutral-700/80 bg-neutral-900/95",
        headerRule: "border-neutral-700/80",
        churchName: "text-neutral-400",
        meta: "text-neutral-400",
        sectionTitle: "text-neutral-400",
        list: "border-neutral-700 bg-neutral-900",
        itemBorder: "border-neutral-700/80",
        time: "text-neutral-300",
        duration: "text-neutral-400",
        title: "text-neutral-100",
        credit: "text-neutral-400",
        creditName: "text-neutral-300",
        past: "bg-neutral-950/40 text-neutral-400",
        reconnecting: "text-neutral-400",
      };
  const churchNameBrandStyle = isGeneralView && churchSecondaryColor
    ? { color: churchSecondaryColor }
    : undefined;
  const sectionTitleBrandStyle = churchSecondaryColor
    ? { color: churchSecondaryColor }
    : undefined;
  const servingTeams = !isGeneralView ? snapshot.servingTeams || [] : [];
  const hasServingTeams = servingTeams.length > 0;
  const hasStickyPageHeader = !embedded && Boolean(pageHeader);
  const allowMicrophoneLabelWrapping = layoutVariant === "current-service-viewer";
  const readingWidthClassName = hasServingTeams
    ? "max-w-6xl"
    : layoutVariant === "current-service-viewer"
      ? CURRENT_SERVICE_VIEWER_READING_WIDTH_CLASS
      : "max-w-3xl";

  const pageMenuContent = pageMenuView === "notes" ? (
    <ServicePlanNotesFilterMenuContent
      teamValue={effectiveSelectedTeam || "__everyone__"}
      teamOptions={showTeamNotesFilter
        ? [
            { value: "__everyone__", label: "All teams" },
            ...teamLabels.map((team) => ({ value: team, label: team })),
          ]
        : []}
      hideNotes={hideNotes}
      showRoleNotes={showRoleNotesFilter}
      onTeamChange={handleTeamNotesFilterChange}
      onHideNotesChange={handleHideNotesChange}
      onAllNotes={handleAllNotes}
      onBack={() => setPageMenuView("root")}
      onOpenRoleNotes={() => setPageMenuView("roleNotes")}
    />
  ) : pageMenuView === "roleNotes" ? (
    <>
      <DropdownMenuItem onSelect={(event) => {
        event.preventDefault();
        setPageMenuView("notes");
      }}>
        <ChevronLeft aria-hidden className="size-4 text-gray-400" />
        Back
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <ServicePlanRolePickerContent
        multi
        value={selectedRoles}
        onValueChange={handleRoleNotesFilterChange}
        onSelectionComplete={() => setPageMenuOpen(false)}
        options={roleOptions}
        scrollbarWidth={scrollbarWidth}
        teamFilterStorageKey={rolePickerTeamFilterStorageKey}
        lockedTeamName={effectiveSelectedTeam || undefined}
      />
    </>
  ) : (
    <>
      <ServicePlanNotesMenuItem
        summary={notesPreferenceLabel}
        onOpen={() => setPageMenuView("notes")}
      />
      {(pageFind.isSupported || canToggleFullscreen || isFullscreen) ? (
        <DropdownMenuSeparator />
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
  );

  const body = (
    <>
      {pageFind.overlay}
      <div data-testid="service-public-reading-width" className={cn(
        embedded ? "mx-auto w-full px-0 pb-4 pt-0" : "mx-auto w-full px-3 pb-24 pt-4 sm:px-5 sm:pb-28 sm:pt-6",
        readingWidthClassName,
      )}>
        <div className={cn(hasServingTeams && "lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-4")}>
          <div className="min-w-0">
            <header className={cn(
              embedded ? "pb-3" : cn(
                "-mx-3 border-b px-3 pb-3 pt-1 sm:-mx-5 sm:px-5",
                theme === "light" ? "border-slate-200" : "border-neutral-800/90",
              ),
            )}>
              <div className={cn("rounded-xl p-3 shadow-lg sm:p-4", chrome.headerCard)}>
                <div className="flex items-start gap-3">
                  {!hideServiceIdentity ? (
                    <ChurchLogoImg
                      src={snapshot.churchLogoUrl || ""}
                      alt=""
                      variant="board-attendee"
                      className="!mt-0 !size-11 !rounded-md sm:!size-12"
                    />
                  ) : null}
                  {!hideServiceIdentity ? (
                    <div className="min-w-0 flex-1">
                      {snapshot.churchName ? (
                        <p
                          className={cn("text-xs font-medium", chrome.churchName)}
                          style={churchNameBrandStyle}
                        >
                          {snapshot.churchName}
                        </p>
                      ) : null}
                      <h1 className="text-lg font-bold leading-snug tracking-tight sm:text-xl">{service.title}</h1>
                      <p className={cn("mt-0.5 text-xs sm:text-sm", chrome.meta)}>
                        {formatServiceDate(service.startsAt, service.timezone)} · starts {formatServiceTime(Date.parse(service.startsAt), service.timezone)}
                      </p>
                    </div>
                  ) : null}
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="none"
                      svg={theme === "dark" ? Sun : Moon}
                      iconSize="sm"
                      className={cn(
                        "rounded-full border p-2",
                        theme === "light"
                          ? "border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          : "border-neutral-700 text-neutral-300 hover:bg-neutral-800 hover:text-white",
                      )}
                      aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                      onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}
                    />
                    <DropdownMenu
                      open={pageMenuOpen}
                      onOpenChange={setPageMenuOpen}
                    >
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="none"
                          svg={MoreHorizontal}
                          iconSize="sm"
                          className={cn(
                            "rounded-full border p-2",
                            theme === "light"
                              ? "border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                              : "border-neutral-700 text-neutral-300 hover:bg-neutral-800 hover:text-white",
                          )}
                          aria-label="Service options"
                        />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="w-[min(20rem,calc(100vw-1rem))]"
                      >
                        {pageMenuContent}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <div className={cn("mt-3 flex flex-wrap items-center gap-2 border-t pt-3", chrome.headerRule)}>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
                      statusBadgeClassName,
                    )}
                  >
                    <Radio className="size-3.5" aria-hidden="true" /> {statusLabel}
                  </span>
                  {connection === "reconnecting" ? (
                    <span className={cn("text-xs", chrome.reconnecting)} aria-live="polite">
                      Updating…
                    </span>
                  ) : null}
                  {activeNotesFilterLabel ? (
                    <NotesFilterIndicator
                      label={activeNotesFilterLabel}
                      description={activeNotesFilterDescription}
                      hidden={hideNotes}
                      theme={theme}
                      onOpen={openNotesFilterMenu}
                      onClear={handleAllNotes}
                    />
                  ) : null}
                </div>

                {progress?.current ? (
                  <div className={cn("mt-2 rounded-lg border px-3 py-2", theme === "light" ? "border-emerald-200 bg-emerald-50" : "border-emerald-500/25 bg-emerald-500/5")} aria-label="Live service item">
                    <p className={cn("text-[11px] font-bold uppercase tracking-[0.14em]", theme === "light" ? "text-emerald-700" : "text-emerald-300/90")}>Now</p>
                    <p className={cn("text-sm font-semibold", theme === "light" ? "text-emerald-950" : "text-neutral-50")}>{progress.current.item.title}</p>
                    {progress.next ? (
                      <p className={cn("mt-0.5 text-xs", chrome.meta)}>
                        Up next: <span className={cn("font-medium", chrome.title)}>{progress.next.item.title}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </header>

            {error ? (
              <p className="mt-3 text-sm text-amber-200" role="status">
                Showing the latest available service. Updates will reconnect automatically.
                {onRefresh ? (
                  <>
                    {" "}
                    <Button
                      variant="tertiary"
                      svg={RefreshCw}
                      iconSize="xs"
                      className="inline h-auto min-h-0 px-0 py-0 text-amber-100"
                      onClick={() => onRefresh()}
                    >
                      Refresh
                    </Button>
                  </>
                ) : null}
              </p>
            ) : null}

            <div className="mt-4 space-y-4">
              {service.sections.map((section) => (
                <section
                  key={section.id}
                  aria-labelledby={section.title ? `service-section-${section.id}` : undefined}
                >
                  {section.title ? (
                    <h2
                      id={`service-section-${section.id}`}
                      className={cn(
                        "mb-1.5 px-1 text-[11px] font-bold uppercase tracking-[0.14em]",
                        chrome.sectionTitle,
                      )}
                      style={sectionTitleBrandStyle}
                    >
                      {section.title}
                    </h2>
                  ) : null}
                  <ol className={cn("overflow-hidden rounded-xl border shadow-lg", chrome.list)}>
                    {section.items.map((item) => {
                      const timed = progressItemsById.get(item.id);
                      const timing = displayedTimesByItemId.get(item.id);
                      const isCurrent = progress?.current?.item.id === item.id;
                      const isPast = Boolean(timed && clientNow + serverOffsetMs >= timed.endsAtMs && !isCurrent);
                      const visibleAudienceNotes = !isGeneralView
                        ? visibleServiceFlowNotesForItem(item, selectedTeam, selectedRoles, selectedRoleTeamNames)
                        : [];
                      const visibleMicrophoneAssignments = !isGeneralView
                        ? visibleServiceFlowMicrophoneAssignmentsForItem(item, selectedTeam, selectedRoles)
                        : [];
                      const equipmentAssignments: PublicServiceFlowEquipmentAssignment[] =
                        !isGeneralView ? item.equipmentAssignments || [] : [];
                      const hasNotes = !isGeneralView && (
                        (!hideNotes && serviceFlowItemHasVisibleAudienceContent(item, selectedTeam, selectedRoles, selectedRoleTeamNames)) ||
                        visibleMicrophoneAssignments.length > 0 ||
                        equipmentAssignments.length > 0
                      );
                      const durationLabel = item.durationSeconds > 0
                        ? formatServicePlanDuration(item)
                        : "";
                      return (
                        <li
                          key={item.id}
                          id={servicePublicItemDomId(item.id)}
                          className={cn(
                            "scroll-mt-16 border-b border-l-2 px-3 py-2 last:border-b-0 sm:px-3.5 sm:py-2.5",
                            chrome.itemBorder,
                            !isCurrent && !churchPrimaryColor && "border-l-transparent",
                            isCurrent && cn(
                              "relative border-l-transparent before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[5px] before:content-['']",
                              theme === "light"
                                ? "bg-emerald-100/70 ring-1 ring-inset ring-emerald-600/40 before:bg-emerald-700"
                                : "bg-emerald-500/15 ring-1 ring-inset ring-emerald-400/40 before:bg-emerald-400",
                            ),
                            isPast && chrome.past,
                          )}
                          style={
                            !isCurrent && churchPrimaryColor
                              ? { borderLeftColor: churchPrimaryColor }
                              : undefined
                          }
                        >
                          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)] sm:gap-x-3">
                            <div className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
                              <time
                                className={cn(
                                  "text-xs font-medium tabular-nums sm:text-sm",
                                  timing?.isAdjusted
                                    ? (theme === "light" ? "text-blue-700" : "text-blue-300")
                                    : chrome.time,
                                )}
                                title={timing?.isAdjusted ? `Planned time: ${timing.plannedTime}` : undefined}
                                aria-label={timing?.isAdjusted
                                  ? `Live-adjusted time ${timing.displayedTime}; planned ${timing.plannedTime}`
                                  : undefined}
                              >
                                {timing?.displayedTime || (timed ? formatServiceTime(timed.startsAtMs, service.timezone) : "")}
                              </time>
                              {durationLabel ? (
                                <span className={cn("text-[11px] tabular-nums", chrome.duration)}>
                                  {durationLabel}
                                </span>
                              ) : null}
                            </div>
                            <div className="min-w-0">
                              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <h3
                                  className={cn(
                                    "min-w-0 [overflow-wrap:anywhere] text-sm font-semibold leading-snug sm:text-[15px]",
                                    chrome.title,
                                  )}
                                >
                                  {item.title}
                                </h3>
                                {isCurrent ? (
                                  <span className={cn("inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-wide", theme === "light" ? "bg-emerald-100 text-emerald-800" : "bg-emerald-400/20 text-emerald-100")}>
                                    <span
                                      className={cn(
                                        "size-1.5 shrink-0 rounded-full",
                                        theme === "light" ? "bg-emerald-700" : "bg-emerald-300",
                                      )}
                                      aria-hidden="true"
                                    />
                                    LIVE
                                  </span>
                                ) : null}
                                {item.creditName ? (
                                  <p className={cn("ml-auto min-w-0 max-w-full text-right [overflow-wrap:anywhere] text-xs", chrome.credit)}>
                                    Led by{" "}
                                    <span className={cn("text-sm font-medium sm:text-[15px]", chrome.creditName)}>
                                      {item.creditName}
                                    </span>
                                  </p>
                                ) : null}
                              </div>
                            </div>

                            <div className="col-span-2 min-w-0 px-2">
                              <PublicItemContent item={item} theme={theme} isGeneralView={isGeneralView} />

                              {hasNotes ? (
                                <div className={cn("mt-1.5 space-y-2 border-l pl-2.5", theme === "light" ? "border-slate-300 text-slate-900" : "border-neutral-600/70 text-white")}>
                                  {!hideNotes && item.notes.blocks.length ? (
                                    <div>
                                      {visibleAudienceNotes.length || selectedTeam || selectedRoles.length ? (
                                        <p className={cn("mb-0.5 text-[10px] font-semibold uppercase tracking-wide", theme === "light" ? "text-slate-500" : "text-neutral-500")}>
                                          Shared notes
                                        </p>
                                      ) : null}
                                      <MemoizedServiceFlowRichText
                                        document={item.notes}
                                        className={theme === "light" ? "text-slate-900" : undefined}
                                      />
                                    </div>
                                  ) : null}
                                  {!hideNotes ? visibleAudienceNotes.map((teamNote) => (
                                    <div key={`${teamNote.scope || "team"}:${teamNote.positionId || teamNote.label}`}>
                                      <p className={cn("mb-0.5 text-[10px] font-bold uppercase tracking-wide", theme === "light" ? "text-slate-500" : "text-neutral-500")}>
                                        {teamNote.label}{teamNote.scope === "role" ? " role" : ""} notes
                                      </p>
                                      <MemoizedServiceFlowRichText
                                        document={teamNote.notes}
                                        className={theme === "light" ? "text-slate-900" : undefined}
                                      />
                                    </div>
                                  )) : null}
                                  {visibleMicrophoneAssignments.length ? (
                                    <div>
                                      <p className={cn("mb-1 text-[10px] font-bold uppercase tracking-wide", theme === "light" ? "text-slate-500" : "text-neutral-500")}>
                                        Microphones
                                      </p>
                                      <div className="flex flex-wrap gap-1.5">
                                        {visibleMicrophoneAssignments.map((assignment) => (
                                          <ServicePlanMicrophoneChip
                                            key={assignment.microphone.id}
                                            microphone={assignment.microphone}
                                            allowWrapping={allowMicrophoneLabelWrapping}
                                            className="gap-1.5 rounded-full px-2 py-1 text-xs font-medium"
                                            iconClassName="size-4"
                                            details={[
                                              assignment.holderName || "",
                                            ]}
                                            theme={theme}
                                          />
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}
                                  {equipmentAssignments.length ? (
                                    <div>
                                      <p className={cn("mb-1 text-[10px] font-bold uppercase tracking-wide", theme === "light" ? "text-slate-500" : "text-neutral-500")}>
                                        Equipment
                                      </p>
                                      <div className="flex flex-wrap gap-1.5">
                                        {equipmentAssignments.map((assignment) => (
                                          <ServiceEquipmentChip
                                            key={assignment.equipment.id}
                                            equipment={assignment.equipment}
                                            details={assignment.holderName ? [assignment.holderName] : []}
                                            className="gap-1.5 rounded-full px-2 py-1 text-xs font-medium"
                                            theme={theme}
                                          />
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ))}
            </div>
          </div>
          {hasServingTeams ? (
            <div className={cn(
              "mt-4 self-start lg:sticky lg:mt-0",
              hasStickyPageHeader ? "lg:top-20" : "lg:top-4",
            )}>
              <PublicServingTeamsPanel
                teams={servingTeams}
                secondaryColor={churchSecondaryColor}
                theme={theme}
                hasStickyPageHeader={hasStickyPageHeader}
                allowMicrophoneLabelWrapping={allowMicrophoneLabelWrapping}
              />
            </div>
          ) : null}
        </div>
      </div>

      {!embedded && currentItemId && !isFollowingLive ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-3 sm:bottom-6">
          <Button
            variant="cta"
            svg={LocateFixed}
            className="pointer-events-auto shadow-xl"
            onClick={jumpToCurrent}
          >
            Follow live
          </Button>
        </div>
      ) : null}
    </>
  );

  if (embedded) {
    return (
      <div
        ref={setServicePlanScrollContainer}
        className={cn(chrome.page, "rounded-xl")}
        onScroll={handleScroll}
        onWheel={pauseLiveFollow}
        onTouchMove={pauseLiveFollow}
        onPointerDown={notePointerScrollIntent}
        onKeyDown={handleKeyDown}
      >
        {body}
      </div>
    );
  }

  return (
    <main
      ref={setServicePlanScrollContainer}
      className={cn(publicPageScrollClassName, "overflow-x-hidden", chrome.page)}
      onScroll={handleScroll}
      onWheel={pauseLiveFollow}
      onTouchMove={pauseLiveFollow}
      onPointerDown={notePointerScrollIntent}
      onKeyDown={handleKeyDown}
    >
      {pageHeader}
      {body}
    </main>
  );
};

export default ServicePublicView;
