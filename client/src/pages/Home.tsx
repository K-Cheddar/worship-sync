import { useContext, useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { useLocation } from "react-router-dom";
import {
  Building2,
  CalendarClock,
  ChevronDown,
  Info,
  LayoutDashboard,
  ScreenShare,
} from "lucide-react";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import PrimaryNavigation from "../components/PrimaryNavigation/PrimaryNavigation";
import AnimateCollapse from "../components/AnimateCollapse/AnimateCollapse";
import Toggle from "../components/Toggle/Toggle";
import WorshipSyncWordmark from "../assets/WorshipSyncWordmark.png";
import Modal from "../components/Modal/Modal";
import AppToolbar from "../components/AppToolbar/AppToolbar";
import type { EntityIcon } from "../components/icons/iconTypes";
import { GlobalInfoContext } from "../context/globalInfo";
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
import { hasControllerAccess } from "../utils/accessTiers";
import {
  normalizeControllerIconColor,
  normalizeControllerIcon,
} from "../utils/controllerAppearance";
import type { ControllerProfile } from "../utils/controllerProfiles";
import {
  getControllerProfilesInNavigationOrder,
} from "../utils/controllerProfiles";
import { getEnabledDisplayOutputs } from "../utils/displayOutputs";
import { cn } from "../utils/cnHelper";
import { isNavigationPathEligible } from "../utils/navigationEligibility";
import { getControllerNavigationItem } from "../utils/controllerNavigation";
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
} from "./home/HomeNavigation";
import { DisplayOutputDirectory } from "./home/DisplayOutputDirectory";
import PersonalizedHomeDashboard from "./home/PersonalizedHomeDashboard";
import { getHomeShortcutDefinition, getHomeShortcutTitle } from "./home/homeShortcutCatalog";
import {
  getPlatformCapabilities,
  isPlatformPathAvailable,
} from "../utils/platformCapabilities";
import { PRIMARY_NAVIGATION_CLEARANCE_CLASS } from "../components/PrimaryNavigation/primaryNavigationShell";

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

const EMPTY_CONTROLLER_PROFILES: ControllerProfile[] = [];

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

const getShortcutLink = (id: string): HomeLink => {
  const definition = getHomeShortcutDefinition(id);
  if (!definition) throw new Error(`Unknown Home shortcut: ${id}`);
  return {
    title: getHomeShortcutTitle(definition, "desktop"),
    to: definition.to,
    icon: definition.icon,
    iconColorClass: definition.iconColorClass,
    iconRef: definition.iconRef,
    description: definition.description,
  };
};

const secondaryControllers: HomeLink[] = [getShortcutLink("board-moderation"), getShortcutLink("presentation-credits")];
const songLibraryLink = getShortcutLink("song-library");
const servicePlansLink = getShortcutLink("service-plans");
const myScheduleLink = getShortcutLink("my-schedule");
const myTeamsLink = getShortcutLink("my-teams");
const serviceWorkspaceLink = getShortcutLink("service-workspace");
const serviceViewerLink = getShortcutLink("service-viewer");
const adminLinks: HomeLink[] = [
  getShortcutLink("resources"),
  getShortcutLink("administration"),
  getShortcutLink("teams-and-services"),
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

const Welcome = () => {
  const location = useLocation();
  const isCompactViewport = useCompactHomeLayout();
  const globalInfo = useContext(GlobalInfoContext);
  const {
    loginState,
    access,
    controllerAccess,
    sessionKind,
    churchId,
  } = globalInfo || {};
  const navigationAccess = globalInfo || {};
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
  const isLoggedIn = loginState === "success";
  const isGuest = loginState === "guest";
  const effectiveControllerAccess = controllerAccess ?? access;
  const isMusicAccess = isLoggedIn && effectiveControllerAccess === "music";
  const hasOperatorControllerAccess = hasControllerAccess(effectiveControllerAccess);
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

  const isPathEligible = (path: string) =>
    isNavigationPathEligible(path, navigationAccess, capabilities);
  const visibleAdminLinks = adminLinks.filter((link) => isPathEligible(link.to));
  const primaryControllerLinks = controllerNavigationProfiles
    .filter((profile) => profile.enabled)
    .filter(
      (profile) => !isMusicAccess || profile.id === "presentation",
    )
    .map(getControllerNavigationItem)
    .filter((link) => isPathEligible(link.to));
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
    .filter((profile) => profile.id !== "presentation" || !isMusicAccess)
    .map(getControllerNavigationItem)
    .filter((link) => isPathEligible(link.to));
  const visibleSecondaryControllers = isMusicAccess
    ? []
    : secondaryControllers.filter((link) => isPathEligible(link.to));

  const showServiceWorkspace = isPathEligible(serviceWorkspaceLink.to);
  const showCurrentServiceViewer = isPathEligible(serviceViewerLink.to);
  const showSongLibrary = isPathEligible(songLibraryLink.to);
  const showServicePlans = isPathEligible(servicePlansLink.to);
  const showMySchedule = isPathEligible(myScheduleLink.to);
  const showMyTeams =
    isLoggedIn &&
    sessionKind === "human" &&
    !globalInfo?.canViewTeams &&
    isPathEligible(myTeamsLink.to);

  const displayMetadataPending =
    capabilities.displayOutputs &&
    isLoggedIn &&
    effectiveControllerAccess === "full" &&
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
    <main className={cn(
      "flex h-dvh min-h-0 flex-col bg-homepage-canvas text-white",
      isCompactViewport ? "overflow-hidden" : "overflow-y-auto",
      PRIMARY_NAVIGATION_CLEARANCE_CLASS,
    )}>
      <AppToolbar
        title="Home"
        icon={LayoutDashboard}
        extraMenuItems={installMenuItems}
        centerBrand={(
          <span role="img" aria-label="WorshipSync" className="pointer-events-none hidden select-none items-center gap-2 lg:flex">
            <img src={`${import.meta.env.BASE_URL}logo192.png`} alt="" className="h-6 w-auto object-contain" />
            <img src={WorshipSyncWordmark} alt="" className="h-4 w-auto object-contain" width={1204} height={94} />
          </span>
        )}
        actions={!isLoggedIn ? (
          <Button variant="tertiary" component="link" pendingNavigation pendingLabel="Sign in" to="/login" padding="px-4 py-1">
            Sign in
          </Button>
        ) : null}
      />

      {isCompactViewport ? (
        <div data-testid="home-mobile" className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain">
          <PersonalizedHomeDashboard platformNoticeMessage={platformNoticeMessage} />
        </div>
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
                  {...myScheduleLink}
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showMyTeams ? (
                <HomeNavigationLink
                  {...myTeamsLink}
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showServiceWorkspace ? (
                <HomeNavigationLink
                  {...serviceWorkspaceLink}
                  showDescriptions={showDescriptions}
                />
              ) : null}
              {showCurrentServiceViewer ? (
                <HomeNavigationLink
                  {...serviceViewerLink}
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
                .filter((feature) => isPlatformPathAvailable(feature.to, capabilities))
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

        {capabilities.displayOutputs && isLoggedIn && sessionKind === "human" && effectiveControllerAccess === "full" ? (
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
                <DisplayOutputDirectory
                  outputs={visibleOutputs}
                  pending={displayMetadataPending}
                  showDescriptions={showDescriptions}
                  isPathAvailable={isPathEligible}
                />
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
              pendingNavigation
              pendingLabel="Sign in"
              to="/login"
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
