import { useContext, useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowRight,
  Building2,
  CalendarDays,
  CalendarClock,
  ChevronDown,
  Info,
  LayoutDashboard,
  MessagesSquare,
  Music2,
  Monitor,
  Presentation,
  Projector,
  Radio,
  ScrollText,
  ScreenShare,
} from "lucide-react";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import PrimaryNavigation from "../components/PrimaryNavigation/PrimaryNavigation";
import AnimateCollapse from "../components/AnimateCollapse/AnimateCollapse";
import Toggle from "../components/Toggle/Toggle";
import WorshipSyncWordmark from "../assets/WorshipSyncWordmark.png";
import Modal from "../components/Modal/Modal";
import UserSection from "../containers/Toolbar/ToolbarElements/UserSection";
import HomeToolbarMenu from "../components/HomeToolbarMenu/HomeToolbarMenu";
import type { EntityIcon } from "../components/icons/iconTypes";
import { GlobalInfoContext } from "../context/globalInfo";
import { getMyTeamAssignments, listServicePlans, type MyScheduleOccurrence } from "../api/auth";
import type { ServicePlanSummary } from "../types/servicePlan";
import { useAppInstallChrome } from "../hooks/useAppInstallChrome";
import { useSelector } from "../hooks";
import {
  selectControllerProfiles,
  selectControllerProfilesChurchId,
  selectControllerProfilesLoaded,
} from "../store/controllerProfilesSlice";
import {
  selectDisplayOutputs,
  selectDisplayOutputsChurchId,
  selectDisplayOutputsLoaded,
} from "../store/displayOutputsSlice";
import { canEditSongContent, hasControllerAccess, isViewOnlyAccess } from "../utils/accessTiers";
import {
  getControllerIconColorClass,
  getControllerIconComponent,
  getRenderableControllerHomeIcon,
  normalizeControllerIcon,
  normalizeControllerIconColor,
} from "../utils/controllerAppearance";
import type { ControllerProfile } from "../utils/controllerProfiles";
import {
  OVERLAY_CONTROLLER_ID,
  PRESENTATION_CONTROLLER_ID,
  getControllerProfileDescription,
  getControllerProfilesInNavigationOrder,
  getControllerProfileTypeForId,
  getDefaultControllerProfileDescription,
  resolveHomeControllerDisplayName,
} from "../utils/controllerProfiles";
import {
  getDisplayOutputBrowserSourceHomePath,
  getDisplayOutputFullscreenHomePath,
  getEnabledDisplayOutputs,
  type DisplayOutput,
} from "../utils/displayOutputs";
import { cn } from "../utils/cnHelper";
import {
  readHomeNavigationMetadata,
  writeHomeNavigationMetadata,
} from "./home/homeNavigationCache";
import {
  readHomeDescriptionsPreference,
  writeHomeDescriptionsPreference,
} from "./home/homeDescriptionsPreference";
import {
  HOME_NAVIGATION_GRID_CLASS,
  HOME_TILE_CLASS,
  HOME_TILE_CONTENT_CLASS,
  HOME_TILE_DESCRIPTION_SIZE_CLASS,
  HOME_TILE_ICON_CLASS,
  HomeNavigationLink,
  HomeNavigationSection,
  HomeSectionHeading,
  HomeOutputLinkCard,
} from "./home/HomeNavigation";
import { PAGE_APPEARANCES } from "./pageAppearances";
import {
  getPlatformCapabilities,
  getRequiredCapabilityForPath,
} from "../utils/platformCapabilities";
import {
  readCreateItemDraft,
  resolveCreateItemDraftOwner,
} from "../utils/createItemDraftPersistence";

type HomeLink = {
  title: string;
  to: string;
  icon: LucideIcon;
  iconColorClass: string;
  iconRef?: EntityIcon;
  description?: string;
};

type LockedFeaturePrompt = {
  title: string;
};

const primaryControllerPaths: Record<string, string> = {
  [PRESENTATION_CONTROLLER_ID]: "/controller",
  [OVERLAY_CONTROLLER_ID]: "/overlay-controller",
};
const EMPTY_CONTROLLER_PROFILES: ControllerProfile[] = [];

const localDateKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getUpcomingServicePlans = (plans: ServicePlanSummary[]): ServicePlanSummary[] => {
  const now = Date.now();
  const today = localDateKey(new Date());
  return plans
    .filter((plan) => {
      if (plan.startsAt) {
        const startsAt = Date.parse(plan.startsAt);
        return Number.isFinite(startsAt) && startsAt > now;
      }
      return /^\d{4}-\d{2}-\d{2}$/.test(plan.date) && plan.date > today;
    })
    .sort((left, right) => {
      const leftTime = Date.parse(left.startsAt || `${left.date}T12:00:00`);
      const rightTime = Date.parse(right.startsAt || `${right.date}T12:00:00`);
      return leftTime - rightTime;
    });
};

const formatHomeDate = (dateValue: string): string => {
  const value = dateValue.includes("T") ? dateValue : `${dateValue}T12:00:00`;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date to be confirmed"
    : date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

const formatHomeAssignment = (occurrence: MyScheduleOccurrence, timeZone?: string): string => {
  const startsAt = new Date(occurrence.startsAt);
  if (Number.isNaN(startsAt.getTime())) return "Date to be confirmed";
  return startsAt.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  });
};

const useCompactHomeLayout = () => {
  const [isCompact, setIsCompact] = useState(() =>
    typeof window !== "undefined" && (window.matchMedia?.("(max-width: 1023px)").matches ?? window.innerWidth <= 1023),
  );
  useEffect(() => {
    const mediaQuery = window.matchMedia?.("(max-width: 1023px)");
    const update = () => setIsCompact(mediaQuery?.matches ?? window.innerWidth <= 1023);
    update();
    if (mediaQuery?.addEventListener) {
      mediaQuery.addEventListener("change", update);
      return () => mediaQuery.removeEventListener("change", update);
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return isCompact;
};

const MobileHomeAction = ({ link }: { link: HomeLink }) => (
  <Link
    to={link.to}
    className="flex min-h-[92px] min-w-0 flex-col items-start justify-between gap-3 rounded-xl border border-gray-700 bg-gray-900/60 p-3 text-left transition-colors hover:bg-gray-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
  >
    <Icon svg={link.icon} size="md" className={link.iconColorClass} />
    <span className="flex w-full min-w-0 items-center justify-between gap-2 text-sm font-semibold leading-snug text-white">
      <span className="break-words">{link.title}</span>
      <ArrowRight aria-hidden className="size-4 shrink-0 text-gray-500" />
    </span>
  </Link>
);

const secondaryControllers: HomeLink[] = [
  {
    title: "Board moderation",
    to: "/boards/controller",
    ...PAGE_APPEARANCES.boardModeration,
    description: "Review and present audience posts.",
  },
  {
    title: "Credits Editor",
    to: "/credits-editor",
    ...PAGE_APPEARANCES.creditsEditor,
    description: "Prepare and run service credits.",
  },
];

const songLibraryLink: HomeLink = {
  title: "Song Library",
  to: "/song-library",
  icon: Music2,
  iconColorClass: "text-cyan-300",
  description: "Browse songs. Editing depends on your access.",
};

const servicePlansLink: HomeLink = {
  title: "Service Plans",
  to: "/teams-and-services/plans",
  icon: CalendarClock,
  iconColorClass: "text-blue-300",
  description: "Browse plans and prepare upcoming services.",
};

const adminLinks: HomeLink[] = [
  {
    title: "Resources",
    to: "/resources",
    ...PAGE_APPEARANCES.resources,
    description: "Access shared files and church resources.",
  },
  {
    title: "Administration",
    to: "/account",
    ...PAGE_APPEARANCES.churchAdministration,
    description: "Manage settings, devices, and access.",
  },
  {
    title: "Teams and Services",
    to: "/teams-and-services",
    ...PAGE_APPEARANCES.teamsAndServices,
    description: "Organize volunteers, schedules, and services.",
  },
];

const guestLockedFeatures: HomeLink[] = [
  adminLinks[2],
  secondaryControllers[0],
  adminLinks[1],
  adminLinks[0],
  {
    title: "Display outputs",
    to: "/projector",
    icon: ScreenShare,
    iconColorClass: "text-indigo-300",
    description: "Links for room screens and streaming software.",
  },
];

const outputIcon = (type: DisplayOutput["type"]) => {
  if (type === "monitor") return Monitor;
  if (type === "projector") return Projector;
  if (type === "stream") return Radio;
  if (type === "stream-info") return Info;
  if (type === "credits") return ScrollText;
  if (type === "board") return MessagesSquare;
  return ScreenShare;
};

const outputIconColor = (type: DisplayOutput["type"]) => {
  if (type === "monitor") return "text-cyan-300";
  if (type === "projector") return "text-blue-300";
  if (type === "stream") return "text-violet-300";
  if (type === "stream-info") return "text-indigo-300";
  if (type === "credits") return "text-pink-300";
  if (type === "board") return "text-teal-300";
  return "text-gray-300";
};

const getPrimaryControllerLink = (profile: ControllerProfile): HomeLink => ({
  title: resolveHomeControllerDisplayName(profile.id, profile.name),
  description: getControllerProfileDescription(profile),
  to:
    primaryControllerPaths[profile.id] ??
    `/aux-controller/${encodeURIComponent(profile.id)}`,
  icon: getControllerIconComponent(
    normalizeControllerIcon(profile.icon, profile.type),
  ),
  iconColorClass: getControllerIconColorClass(
    normalizeControllerIconColor(
      profile.iconColor,
      profile.type,
      profile.order,
    ),
  ),
  iconRef: getRenderableControllerHomeIcon(profile.homeIcon),
});

const isHomeLinkAvailable = (
  link: Pick<HomeLink, "to">,
  capabilities: ReturnType<typeof getPlatformCapabilities>,
) => {
  const required = getRequiredCapabilityForPath(link.to);
  return !required || capabilities[required];
};

const asDisplayOutput = (output: {
  id: string;
  type: DisplayOutput["type"];
  name: string;
  order: number;
}): DisplayOutput => ({ ...output, enabled: true });

type DisplayLink = {
  title: string;
  to: string | null;
  icon: typeof Presentation;
  iconColorClass: string;
};

const getDisplayLinks = (
  outputs: Array<{
    id: string;
    type: DisplayOutput["type"];
    name: string;
    order: number;
  }>,
  kind: "fullscreen" | "browser-source",
): DisplayLink[] =>
  outputs.flatMap((entry) => {
    const output = asDisplayOutput(entry);
    const to =
      kind === "fullscreen"
        ? getDisplayOutputFullscreenHomePath(output)
        : getDisplayOutputBrowserSourceHomePath(output);
    if (!to) return [];
    return [
      {
        title: output.name,
        to,
        icon: outputIcon(output.type),
        iconColorClass: outputIconColor(output.type),
      },
    ];
  });

const HomeLockedFeatureCard = ({
  title,
  description,
  icon,
  iconColorClass,
  showDescriptions = false,
  onSelect,
}: HomeLink & { showDescriptions?: boolean; onSelect: () => void }) => (
  <Button
    variant="none"
    component="button"
    type="button"
    onClick={onSelect}
    className={cn(
      HOME_TILE_CLASS,
      showDescriptions && HOME_TILE_DESCRIPTION_SIZE_CLASS,
      "cursor-pointer",
    )}
    wrap
    aria-label={
      showDescriptions && description
        ? `${title}. ${description} Sign in required.`
        : `${title}. Sign in required.`
    }
  >
    <span
      className={`${HOME_TILE_CONTENT_CLASS} gap-3 py-[8px] sm:py-3 whitespace-normal`}
    >
      <span aria-hidden className={`${HOME_TILE_ICON_CLASS} ${iconColorClass}`}>
        <Icon
          svg={icon}
          size="xl"
          className={iconColorClass}
          svgClassName={iconColorClass}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start">
        <span className="block break-words text-[15px] font-semibold leading-snug tracking-[-0.01em] sm:text-[17px]">
          {title}
        </span>
        {showDescriptions && description ? (
          <span className="mt-[5px] block break-words text-xs font-normal leading-snug text-gray-400 sm:mt-0.5">
            {description}
          </span>
        ) : null}
        <span className="mt-2 inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-gray-700/70 px-2 py-0.5 text-[10px] font-medium leading-4 text-gray-300">
          Sign in
        </span>
      </span>
    </span>
  </Button>
);

const HomeOutputGroup = ({
  heading,
  description,
  linkContext,
  links,
  pending,
  showDescriptions,
}: {
  heading: string;
  description: string;
  linkContext: "fullscreen" | "browser source";
  links: DisplayLink[];
  pending: boolean;
  showDescriptions: boolean;
}) => (
  <div className="space-y-2">
    <h3 className="text-xs font-semibold text-gray-300">{heading}</h3>
    {showDescriptions ? (
      <p className="text-xs leading-relaxed text-gray-400">{description}</p>
    ) : null}
    {links.length ? (
      <div
        className={HOME_NAVIGATION_GRID_CLASS}
        role="group"
        aria-label={`${heading} navigation`}
      >
        {links.map((link) => (
          <HomeOutputLinkCard
            key={`${heading}:${link.to ?? link.title}`}
            title={link.title}
            linkContext={linkContext}
            to={link.to}
            icon={link.icon}
            iconColorClass={link.iconColorClass}
            pending={pending}
            showDescriptions={showDescriptions}
          />
        ))}
      </div>
    ) : !pending ? (
      <p className="text-xs text-gray-400">No links in this group.</p>
    ) : null}
  </div>
);

const Welcome = () => {
  const location = useLocation();
  const isCompactViewport = useCompactHomeLayout();
  const {
    loginState,
    role,
    access,
    canViewTeams,
    canViewServices,
    sessionKind,
    churchId,
    churchName,
    userId,
    hostId,
    database,
  } = useContext(GlobalInfoContext) || {};
  const { installMenuItems, installHelpDialogs } = useAppInstallChrome();
  const capabilities = getPlatformCapabilities();
  const controllerProfiles = useSelector(selectControllerProfiles);
  const controllerProfilesLoaded = useSelector(selectControllerProfilesLoaded);
  const controllerProfilesChurchId = useSelector(
    selectControllerProfilesChurchId,
  );
  const displayOutputs = useSelector(selectDisplayOutputs);
  const displayOutputsLoaded = useSelector(selectDisplayOutputsLoaded);
  const displayOutputsChurchId = useSelector(selectDisplayOutputsChurchId);
  const [lockedFeaturePrompt, setLockedFeaturePrompt] =
    useState<LockedFeaturePrompt | null>(null);
  const [showDescriptions, setShowDescriptions] = useState(
    readHomeDescriptionsPreference,
  );
  const [displayOutputsExpanded, setDisplayOutputsExpanded] = useState(false);
  const [displayOutputsDetailsOpen, setDisplayOutputsDetailsOpen] =
    useState(false);
  const [nextServiceState, setNextServiceState] = useState<{
    churchId: string;
    plan: ServicePlanSummary | null;
  } | null>(null);
  const [nextAssignmentState, setNextAssignmentState] = useState<{
    churchId: string;
    userId?: string;
    occurrence: MyScheduleOccurrence | null;
    timeZone?: string;
  } | null>(null);
  const isLoggedIn = loginState === "success";
  const isGuest = loginState === "guest";
  const isHumanSession = sessionKind === "human";
  const isAdmin = role === "admin";
  const isMusicAccess = isLoggedIn && access === "music";
  const hasOperatorControllerAccess = hasControllerAccess(access);
  const controllerRegistryMatchesChurch =
    Boolean(churchId) && controllerProfilesChurchId === churchId;
  const displayRegistryMatchesChurch =
    Boolean(churchId) && displayOutputsChurchId === churchId;
  const controllerRegistryReady =
    !capabilities.presentationController ||
    (controllerProfilesLoaded && controllerRegistryMatchesChurch) ||
    isGuest;
  const controllerNavigationProfiles = useMemo(
    () =>
      capabilities.presentationController && controllerRegistryReady
        ? getControllerProfilesInNavigationOrder(controllerProfiles)
        : EMPTY_CONTROLLER_PROFILES,
    [capabilities.presentationController, controllerProfiles, controllerRegistryReady],
  );
  const cachedNavigation = useMemo(
    () =>
      capabilities.presentationController || capabilities.displayOutputMetadata
        ? readHomeNavigationMetadata(churchId)
        : null,
    [
      capabilities.displayOutputMetadata,
      capabilities.presentationController,
      churchId,
    ],
  );

  useEffect(() => {
    const profilesAreCurrent = capabilities.presentationController &&
      controllerProfilesLoaded && controllerRegistryMatchesChurch;
    const displaysAreCurrent = capabilities.displayOutputMetadata &&
      displayOutputsLoaded && displayRegistryMatchesChurch;
    if (!churchId || isGuest || (!profilesAreCurrent && !displaysAreCurrent))
      return;
    const previouslyCached = readHomeNavigationMetadata(churchId);
    writeHomeNavigationMetadata({
      churchId,
      controllers: profilesAreCurrent
        ? controllerNavigationProfiles
            .filter((profile) => profile.enabled)
            .map((profile) => ({
              id: profile.id,
              name: profile.name,
              icon: normalizeControllerIcon(profile.icon, profile.type),
              iconColor: normalizeControllerIconColor(
                profile.iconColor,
                profile.type,
                profile.order,
              ),
              ...(profile.description.trim()
                ? { description: profile.description }
                : {}),
              homeIcon: profile.homeIcon,
              order: profile.order,
            }))
        : (previouslyCached?.controllers ?? []),
      displays: displaysAreCurrent
        ? getEnabledDisplayOutputs(displayOutputs).map((output) => ({
            id: output.id,
            name: output.name,
            type: output.type,
            order: output.order,
          }))
        : (previouslyCached?.displays ?? []),
    });
  }, [
    churchId,
    controllerProfiles,
    controllerProfilesChurchId,
    controllerProfilesLoaded,
    controllerRegistryMatchesChurch,
    controllerNavigationProfiles,
    displayOutputs,
    displayOutputsChurchId,
    displayOutputsLoaded,
    displayRegistryMatchesChurch,
    isGuest,
    capabilities.displayOutputMetadata,
    capabilities.presentationController,
  ]);

  const visibleAdminLinks = adminLinks.filter(
    (link) => isAdmin || (link.to === "/teams-and-services" && canViewTeams),
  );
  const primaryControllerLinks = controllerNavigationProfiles
    .filter((profile) => profile.enabled)
    .filter(
      (profile) => !isMusicAccess || profile.id === PRESENTATION_CONTROLLER_ID,
    )
    .map(getPrimaryControllerLink)
    .filter((link) => isHomeLinkAvailable(link, capabilities));
  const visiblePrimaryControllers = hasOperatorControllerAccess
    ? primaryControllerLinks
    : [];
  const showPendingControllers =
    capabilities.presentationController &&
    hasOperatorControllerAccess &&
    !controllerRegistryReady;
  const cachedControllerLinks = getControllerProfilesInNavigationOrder(
    cachedNavigation?.controllers ?? [],
  )
    .filter(
      (profile) => !isMusicAccess || profile.id === PRESENTATION_CONTROLLER_ID,
    )
    .map((profile) => ({
      title: resolveHomeControllerDisplayName(profile.id, profile.name),
      to:
        profile.id === PRESENTATION_CONTROLLER_ID
          ? "/controller"
          : profile.id === OVERLAY_CONTROLLER_ID
            ? "/overlay-controller"
            : `/aux-controller/${encodeURIComponent(profile.id)}`,
      icon: getControllerIconComponent(profile.icon),
      iconColorClass: getControllerIconColorClass(profile.iconColor),
      iconRef: getRenderableControllerHomeIcon(profile.homeIcon),
      description:
        profile.description ??
        getDefaultControllerProfileDescription(
          getControllerProfileTypeForId(profile.id),
        ),
    }))
    .filter((link) => isHomeLinkAvailable(link, capabilities));
  const visibleSecondaryControllers = !hasOperatorControllerAccess
    ? []
    : isMusicAccess
      ? []
      : isLoggedIn
        ? secondaryControllers.filter((link) =>
            (!isViewOnlyAccess(access) || link.to !== "/boards/controller") &&
            isHomeLinkAvailable(link, capabilities),
          )
        : secondaryControllers.filter(
            (link) =>
              link.to !== "/boards/controller" &&
              isHomeLinkAvailable(link, capabilities),
          );

  const showServiceWorkspace =
    capabilities.currentServiceWorkspace && Boolean(canViewTeams);
  const showCurrentServiceViewer =
    capabilities.servicePlans && Boolean(canViewServices) &&
    (isHumanSession || sessionKind === "workstation");
  const showSongLibrary =
    capabilities.songLibrary &&
    (isLoggedIn || isGuest);
  const showServicePlans =
    capabilities.servicePlans && isLoggedIn && isHumanSession && Boolean(canViewServices);
  const showMySchedule = isLoggedIn && isHumanSession;
  const showMyTeams = isLoggedIn && isHumanSession && !canViewTeams;

  const mobileQuickActions: HomeLink[] = [];
  if (showServiceWorkspace) mobileQuickActions.push({ title: "Current Service Workspace", to: "/current-service", ...PAGE_APPEARANCES.serviceWorkspace });
  else if (showServicePlans) mobileQuickActions.push(servicePlansLink);
  if (showMySchedule) mobileQuickActions.push({ title: "My Schedule", to: "/my-schedule", ...PAGE_APPEARANCES.mySchedule });
  if (showSongLibrary) mobileQuickActions.push(songLibraryLink);
  if (showCurrentServiceViewer && !showServiceWorkspace) mobileQuickActions.push({ title: "Current Service Viewer", to: "/current-service/view", ...PAGE_APPEARANCES.currentServiceViewer });
  if (visiblePrimaryControllers[0]) mobileQuickActions.push(visiblePrimaryControllers[0]);
  const mobileActions = mobileQuickActions
    .filter((link, index, links) => links.findIndex((candidate) => candidate.to === link.to) === index)
    .slice(0, 4);

  useEffect(() => {
    if (!showServicePlans || !churchId) {
      setNextServiceState(null);
      return undefined;
    }
    let cancelled = false;
    setNextServiceState((current) => current?.churchId === churchId ? current : null);
    void listServicePlans(churchId)
      .then((result) => {
        if (cancelled) return;
        setNextServiceState({ churchId, plan: getUpcomingServicePlans(result.servicePlans)[0] ?? null });
      })
      .catch(() => {
        if (!cancelled) setNextServiceState({ churchId, plan: null });
      });
    return () => { cancelled = true; };
  }, [churchId, showServicePlans]);

  useEffect(() => {
    if (!showMySchedule || !churchId || !capabilities.scheduling) {
      setNextAssignmentState(null);
      return undefined;
    }
    let cancelled = false;
    setNextAssignmentState((current) => current?.churchId === churchId && current.userId === userId ? current : null);
    void getMyTeamAssignments(churchId)
      .then((result) => {
        if (cancelled) return;
        const next = result.occurrences
          .filter((occurrence) => Number.isFinite(Date.parse(occurrence.startsAt)) && Date.parse(occurrence.startsAt) > Date.now())
          .sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt))[0] ?? null;
        setNextAssignmentState({ churchId, userId, occurrence: next, timeZone: result.serviceTimeZone });
      })
      .catch(() => {
        if (!cancelled) setNextAssignmentState({ churchId, occurrence: null });
      });
    return () => { cancelled = true; };
  }, [capabilities.scheduling, churchId, showMySchedule, userId]);

  const songDraftOwner = useMemo(() => resolveCreateItemDraftOwner({
    churchId,
    userId,
    hostId,
    sessionKind,
    loginState,
    databaseKey: database,
    context: "song-library",
  }), [churchId, database, hostId, loginState, sessionKind, userId]);
  const hasResumableSongDraft = Boolean(showSongLibrary && readCreateItemDraft(songDraftOwner));
  const nextService = nextServiceState && nextServiceState.churchId === churchId ? nextServiceState.plan : null;
  const nextAssignment = nextAssignmentState && nextAssignmentState.churchId === churchId && nextAssignmentState.userId === userId ? nextAssignmentState.occurrence : null;
  const assignmentTimeZone = nextAssignmentState && nextAssignmentState.churchId === churchId && nextAssignmentState.userId === userId ? nextAssignmentState.timeZone : undefined;

  const displayMetadataPending =
    capabilities.displayOutputs &&
    isLoggedIn &&
    access === "full" &&
    !(displayOutputsLoaded && displayRegistryMatchesChurch);
  const visibleOutputs =
    capabilities.displayOutputs && displayOutputsLoaded && displayRegistryMatchesChurch
      ? getEnabledDisplayOutputs(displayOutputs).map((output) => ({
          id: output.id,
          type: output.type,
          name: output.name,
          order: output.order,
        }))
      : (capabilities.displayOutputs ? (cachedNavigation?.displays ?? []) : []);
  const fullscreenDisplayLinks = getDisplayLinks(visibleOutputs, "fullscreen");
  const browserSourceLinks = getDisplayLinks(visibleOutputs, "browser-source");
  const platformNotice = (
    location.state as
      | { platformFeatureUnavailable?: { message?: unknown } }
      | null
  )?.platformFeatureUnavailable?.message;
  const platformNoticeMessage =
    typeof platformNotice === "string" ? platformNotice : null;

  const closeLockedFeaturePrompt = () => setLockedFeaturePrompt(null);
  const updateShowDescriptions = (nextValue: boolean) => {
    setShowDescriptions(nextValue);
    writeHomeDescriptionsPreference(nextValue);
  };
  const toggleDisplayOutputs = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();

    if (displayOutputsExpanded) {
      setDisplayOutputsExpanded(false);
      if (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        setDisplayOutputsDetailsOpen(false);
      }
      return;
    }

    setDisplayOutputsDetailsOpen(true);
    setDisplayOutputsExpanded(true);
  };

  return (
    <main className="flex h-dvh flex-col overflow-y-auto bg-homepage-canvas pb-[calc(64px_+_env(safe-area-inset-bottom))] text-white lg:pb-0">
      <header
        data-testid="home-toolbar"
        className="relative w-full shrink-0 border-b border-gray-700"
      >
        <div className="relative mx-auto flex h-[48px] min-h-[48px] w-full items-center justify-between gap-2 px-2 py-0 text-base sm:px-4 sm:text-lg lg:px-8">
          <div className="flex shrink-0 items-center gap-2">
            <HomeToolbarMenu extraMenuItems={installMenuItems} />
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:gap-4">
            {!isLoggedIn ? (
              <Button
                variant="tertiary"
                component="link"
                to="/login"
                padding="px-4 py-1"
              >
                Sign in
              </Button>
            ) : null}
            <UserSection variant="compact" />
          </div>
          <span
            role="img"
            aria-label="WorshipSync"
            className="pointer-events-none absolute left-1/2 hidden -translate-x-1/2 select-none items-center gap-2 lg:flex"
          >
            <img
              src={`${import.meta.env.BASE_URL}logo192.png`}
              alt=""
              className="h-6 w-auto object-contain"
            />
            <img
              src={WorshipSyncWordmark}
              alt=""
              className="h-4 w-auto object-contain"
              width={1204}
              height={94}
            />
          </span>
        </div>
      </header>

      {isCompactViewport ? (
      <section data-testid="home-mobile" className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-5 px-4 pb-8 pt-5">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold leading-tight text-white">
            {isGuest ? "Explore WorshipSync" : churchName?.trim() ? `Welcome to ${churchName.trim()}` : "Welcome back"}
          </h1>
          <p className="text-sm text-gray-400">{isGuest ? "Try the sample workspace and see how worship teams stay in sync." : "Your next service and everyday tools are ready here."}</p>
        </div>

        {platformNoticeMessage ? (
          <p role="status" className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 px-3 py-2.5 text-sm text-gray-200">{platformNoticeMessage}</p>
        ) : null}
        {isGuest ? (
          <section className="rounded-xl border border-orange-400/25 bg-orange-500/5 p-3" aria-label="Offline demo">
            <p className="text-sm font-semibold text-orange-100">Sample content</p>
            <p className="mt-1 text-xs leading-relaxed text-gray-300">This demo uses sample songs and plans. Sign in to open your church content.</p>
          </section>
        ) : null}

        {showServicePlans && nextService ? (
          <section className="rounded-xl border border-cyan-400/25 bg-gradient-to-br from-cyan-500/10 to-gray-900/70 p-4" aria-labelledby="home-next-service-heading">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-cyan-200">
              <Icon svg={CalendarDays} size="sm" />
              <h2 id="home-next-service-heading">Upcoming service</h2>
            </div>
            <p className="mt-3 text-lg font-semibold leading-snug text-white">{nextService.name || "Service"}</p>
            <p className="mt-1 text-sm text-gray-300">
              {formatHomeDate(nextService.startsAt || nextService.date)}
              {nextService.startsAt && Number.isFinite(Date.parse(nextService.startsAt))
                ? ` · ${new Date(nextService.startsAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
                : ""}
            </p>
            <Link to="/teams-and-services/plans" className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-lg bg-cyan-500/15 px-3 text-sm font-semibold text-cyan-100 hover:bg-cyan-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
              Open service plans <ArrowRight aria-hidden className="size-4" />
            </Link>
          </section>
        ) : null}

        {nextAssignment ? (
          <section className="rounded-xl border border-gray-700 bg-gray-900/55 p-4" aria-labelledby="home-next-assignment-heading">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-teal-200">
              <Icon svg={CalendarClock} size="sm" />
              <h2 id="home-next-assignment-heading">My next assignment</h2>
            </div>
            <p className="mt-3 text-base font-semibold text-white">{nextAssignment.name || "Service"}</p>
            <p className="mt-1 text-sm text-gray-300">{formatHomeAssignment(nextAssignment, assignmentTimeZone)}</p>
            {nextAssignment.serving.filter((slot) => slot.isMe).length ? (
              <p className="mt-1 text-xs text-gray-400">{nextAssignment.serving.filter((slot) => slot.isMe).map((slot) => slot.positionName).join(" · ")}</p>
            ) : null}
            <Link to="/my-schedule" className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-cyan-200 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
              View my schedule <ArrowRight aria-hidden className="size-4" />
            </Link>
          </section>
        ) : null}

        {mobileActions.length ? (
          <section aria-labelledby="home-quick-actions-heading">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="home-quick-actions-heading" className="text-base font-semibold text-white">Quick actions</h2>
              <Link to="/more" className="min-h-11 inline-flex items-center gap-1 text-sm font-medium text-cyan-200 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">More <ArrowRight aria-hidden className="size-4" /></Link>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {mobileActions.map((link) => <MobileHomeAction key={link.to} link={link} />)}
            </div>
          </section>
        ) : null}

        {hasResumableSongDraft && canEditSongContent(access) ? (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/30 bg-amber-500/10 p-3" aria-labelledby="home-continue-heading">
            <div className="min-w-0 flex-1">
              <h2 id="home-continue-heading" className="text-sm font-semibold text-amber-100">Continue working</h2>
              <p className="mt-0.5 text-xs text-amber-100/80">An unfinished song draft is saved on this device.</p>
            </div>
            <Link to="/song-library/create" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-amber-200/40 px-3 text-sm font-semibold text-amber-50 hover:bg-amber-400/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200">Resume draft <ArrowRight aria-hidden className="size-4" /></Link>
          </section>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-gray-800 pt-4 text-xs text-gray-400">
          <Link to="/support" className="min-h-11 inline-flex items-center underline underline-offset-2">Support</Link>
          <Link to="/privacy" className="min-h-11 inline-flex items-center underline underline-offset-2">Privacy</Link>
          <Link to="/terms" className="min-h-11 inline-flex items-center underline underline-offset-2">Terms</Link>
        </div>
      </section>
      ) : null}

      {!isCompactViewport ? <div
        data-testid="home-content"
        className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 pb-8 pt-5 sm:px-5 lg:pt-6"
      >
        {platformNoticeMessage ? (
          <p
            role="status"
            className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 px-3 py-2.5 text-sm text-gray-200"
          >
            {platformNoticeMessage}
          </p>
        ) : null}

        {isGuest ? (
          <section
            className="w-full rounded-lg border border-orange-400/25 bg-orange-500/5 px-3 py-2.5"
            aria-labelledby="guest-demo-heading"
          >
            <h2
              id="guest-demo-heading"
              className="text-sm font-semibold text-white"
            >
              Offline demo
            </h2>
            <p className="mt-1 text-xs text-gray-300">
              This offline demo uses sample content, not your church library. Sign in to access your church content, service plans, schedules, and team tools.
            </p>
          </section>
        ) : null}

        <div className="flex w-full justify-end">
          <Toggle
            label={<span>Show what each page does</span>}
            labelClassName="text-xs font-medium text-gray-300"
            value={showDescriptions}
            onChange={updateShowDescriptions}
            className="w-fit gap-2"
          />
        </div>

        {visibleAdminLinks.length > 0 ? (
          <HomeNavigationSection
            title="Management"
            description="Manage resources, access, teams, and services."
            showDescriptions={showDescriptions}
            icon={Building2}
            iconColorClass="text-amber-300"
          >
            <div
              className={HOME_NAVIGATION_GRID_CLASS}
              role="group"
              aria-label="Management navigation"
            >
              {visibleAdminLinks.map((link) => (
                <HomeNavigationLink
                  key={link.to}
                  {...link}
                  showDescriptions={showDescriptions}
                />
              ))}
            </div>
          </HomeNavigationSection>
        ) : null}

        {showMySchedule ||
        showMyTeams ||
        showServiceWorkspace ||
        showCurrentServiceViewer ||
        showSongLibrary ||
        showServicePlans ? (
          <HomeNavigationSection
            title="Personal and service tools"
            description="View your assignments and prepare for services."
            showDescriptions={showDescriptions}
            icon={CalendarClock}
            iconColorClass="text-teal-300"
          >
            <div
              className={HOME_NAVIGATION_GRID_CLASS}
              role="group"
              aria-label="Personal and service tools navigation"
            >
              {showMySchedule ? (
                <HomeNavigationLink
                  title="My schedule"
                  to="/my-schedule"
                  {...PAGE_APPEARANCES.mySchedule}
                  description="View assignments and availability."
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showMyTeams ? (
                <HomeNavigationLink
                  title="My teams"
                  to="/teams-and-services/groups"
                  {...PAGE_APPEARANCES.myTeams}
                  description="See your teams and responsibilities."
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showServiceWorkspace ? (
                <HomeNavigationLink
                  title="Service Workspace"
                  to="/current-service"
                  {...PAGE_APPEARANCES.serviceWorkspace}
                  description="Prepare and manage the service plan."
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showCurrentServiceViewer ? (
                <HomeNavigationLink
                  title="Current Service"
                  to="/current-service/view"
                  {...PAGE_APPEARANCES.currentServiceViewer}
                  description="Follow the current order of service."
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showSongLibrary ? (
                <HomeNavigationLink
                  {...songLibraryLink}
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showServicePlans ? (
                <HomeNavigationLink
                  {...servicePlansLink}
                  showDescriptions={showDescriptions}
                />
              ) : null}
            </div>
          </HomeNavigationSection>
        ) : null}

        {visiblePrimaryControllers.length > 0 ||
        visibleSecondaryControllers.length > 0 ||
        showPendingControllers ? (
          <HomeNavigationSection
            title="Controllers"
            description="Run presentations, overlays, and remote display outputs."
            showDescriptions={showDescriptions}
            icon={LayoutDashboard}
            iconColorClass="text-orange-300"
            busy={showPendingControllers}
          >
            <div
              className={HOME_NAVIGATION_GRID_CLASS}
              role="group"
              aria-label={
                "Controllers navigation"
              }
            >
              {controllerRegistryReady
                ? visiblePrimaryControllers.map((link) => (
                    <HomeNavigationLink
                      key={link.to}
                      {...link}
                      showDescriptions={showDescriptions}
                    />
                  ))
                : cachedControllerLinks.length
                  ? cachedControllerLinks.map((link) => (
                      <HomeNavigationLink
                        key={link.to}
                        {...link}
                        pending
                        showDescriptions={showDescriptions}
                      />
                    ))
                  : Array.from(
                      { length: isMusicAccess ? 1 : 2 },
                      (_, index) => (
                        <div
                          key={`controller-loading-${index}`}
                          role={index === 0 ? "status" : undefined}
                          aria-label={
                            index === 0
                              ? "Loading controller settings"
                              : undefined
                          }
                          className={`${HOME_TILE_CLASS} animate-pulse gap-3`}
                        >
                          <span className={`${HOME_TILE_CONTENT_CLASS} gap-3`}>
                            {index === 0 ? (
                              <span className="sr-only">
                                Loading controller settings
                              </span>
                            ) : null}
                            <span
                              aria-hidden
                              className="h-8 w-8 shrink-0 rounded bg-gray-700"
                            />
                            <span
                              aria-hidden
                              className="h-4 w-2/3 rounded bg-gray-700"
                            />
                          </span>
                        </div>
                      ),
                    )}
              {visibleSecondaryControllers.map((link) => (
                <HomeNavigationLink
                  key={link.to}
                  {...link}
                  showDescriptions={showDescriptions}
                />
              ))}
            </div>
          </HomeNavigationSection>
        ) : null}

        {isGuest ? (
          <HomeNavigationSection
            title="Available after sign in"
            description="Sign in to access these church tools."
            showDescriptions={showDescriptions}
            icon={Info}
            iconColorClass="text-gray-400"
          >
            <div
              className={HOME_NAVIGATION_GRID_CLASS}
              role="group"
              aria-label="Guest navigation"
            >
              {guestLockedFeatures
                .filter((feature) => isHomeLinkAvailable(feature, capabilities))
                .map((feature) => (
                  <HomeLockedFeatureCard
                    key={feature.title}
                    {...feature}
                    showDescriptions={showDescriptions}
                    onSelect={() =>
                      setLockedFeaturePrompt({ title: feature.title })
                    }
                  />
                ))}
            </div>
          </HomeNavigationSection>
        ) : null}

        {capabilities.displayOutputs && isLoggedIn && access === "full" ? (
          <details
            data-testid="display-outputs-details"
            open={displayOutputsDetailsOpen}
            className="group w-full rounded-2xl border border-gray-700 bg-gray-900/40 p-4 sm:p-5 lg:p-6"
          >
            <summary
              aria-controls="home-display-outputs-panel"
              aria-expanded={displayOutputsExpanded}
              onClick={toggleDisplayOutputs}
              className="flex cursor-pointer list-none items-start justify-between gap-3 rounded-xl px-2 py-2 text-lg font-semibold tracking-[-0.015em] text-white hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 sm:text-xl md:items-center"
            >
              <HomeSectionHeading
                as="span"
                className="flex-1"
                title="Display outputs"
                description="Links for room screens and streaming software."
                showDescriptions={showDescriptions}
                icon={ScreenShare}
                iconColorClass="text-violet-300"
              />
              <span className="flex items-center gap-1 text-xs font-normal text-gray-400">
                View links
                <ChevronDown
                  aria-hidden
                  className={`h-4 w-4 transition-transform duration-200 ease-out motion-reduce:transition-none ${displayOutputsExpanded ? "rotate-180" : ""}`}
                />
              </span>
            </summary>
            <AnimateCollapse
              open={displayOutputsExpanded}
              onCloseComplete={() => setDisplayOutputsDetailsOpen(false)}
            >
              <div
                id="home-display-outputs-panel"
                className={`mt-3 space-y-4 border-t border-gray-700 pt-4 transition-opacity duration-200 ease-out motion-reduce:transition-none ${displayOutputsExpanded ? "opacity-100" : "opacity-0"}`}
                aria-busy={displayMetadataPending}
              >
                {displayMetadataPending && !visibleOutputs.length ? (
                  <p className="text-xs text-gray-400" role="status">
                    Loading this church&apos;s displays...
                  </p>
                ) : null}
                <HomeOutputGroup
                  heading="Fullscreen in the browser"
                  description="Open these displays full-screen in your browser."
                  linkContext="fullscreen"
                  links={fullscreenDisplayLinks}
                  pending={displayMetadataPending}
                  showDescriptions={showDescriptions}
                />
                <div className="border-t border-gray-700 pt-3">
                  <HomeOutputGroup
                    heading="Browser sources (streaming)"
                    description="Copy these links into OBS or other streaming software as browser sources."
                    linkContext="browser source"
                    links={browserSourceLinks}
                    pending={displayMetadataPending}
                    showDescriptions={showDescriptions}
                  />
                </div>
              </div>
            </AnimateCollapse>
          </details>
        ) : capabilities.displayOutputs && !isLoggedIn && !isGuest ? (
          <HomeNavigationSection
            title="Display outputs"
            description="Sign in to open or copy links for room screens and streaming software."
            showDescriptions={showDescriptions}
            icon={ScreenShare}
            iconColorClass="text-violet-300"
          >
            <p className="text-sm text-gray-400">
              Sign in to show display links.
            </p>
          </HomeNavigationSection>
        ) : null}

        <footer className="mt-1 flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-gray-700 pt-4 text-sm text-gray-300">
          <Button
            component="link"
            to="/support"
            variant="none"
            className="h-auto cursor-pointer p-0 font-normal text-gray-300 underline underline-offset-2 hover:text-white"
          >
            Support
          </Button>
          <span aria-hidden className="text-gray-700">
            {"\u00b7"}
          </span>
          <Button
            component="link"
            to="/privacy"
            variant="none"
            className="h-auto cursor-pointer p-0 font-normal text-gray-300 underline underline-offset-2 hover:text-white"
          >
            Privacy Policy
          </Button>
          <span aria-hidden className="text-gray-700">
            {"\u00b7"}
          </span>
          <Button
            component="link"
            to="/terms"
            variant="none"
            className="h-auto cursor-pointer p-0 font-normal text-gray-300 underline underline-offset-2 hover:text-white"
          >
            Terms of Service
          </Button>
        </footer>
      </div> : null}

      <PrimaryNavigation />

      <Modal
        isOpen={lockedFeaturePrompt !== null}
        onClose={closeLockedFeaturePrompt}
        title="Sign in required"
        size="sm"
        description={
          lockedFeaturePrompt
            ? `${lockedFeaturePrompt.title} needs a church account.`
            : undefined
        }
      >
        <div className="space-y-4 text-sm text-gray-200">
          <p>
            {lockedFeaturePrompt
              ? `${lockedFeaturePrompt.title} needs a church account. Sign in to continue.`
              : null}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="tertiary"
              type="button"
              onClick={closeLockedFeaturePrompt}
            >
              Not now
            </Button>
            <Button
              variant="cta"
              component="link"
              to="/login"
              onClick={closeLockedFeaturePrompt}
            >
              Sign in
            </Button>
          </div>
        </div>
      </Modal>

      {installHelpDialogs}
    </main>
  );
};

export default Welcome;
