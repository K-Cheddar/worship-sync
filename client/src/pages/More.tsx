import { useContext, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  Building2,
  CalendarClock,
  CircleHelp,
  ChevronDown,
  Grid2X2,
  Presentation,
  Radio,
} from "lucide-react";
import AppPageShell from "../components/AppPageShell/AppPageShell";
import Button from "../components/Button/Button";
import Icon from "../components/Icon/Icon";
import Toggle from "../components/Toggle/Toggle";
import type { EntityIcon } from "../components/icons/iconTypes";
import { GlobalInfoContext } from "../context/globalInfo";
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
import { getEnabledDisplayOutputs, type DisplayOutput } from "../utils/displayOutputs";
import { normalizeControllerIcon, normalizeControllerIconColor } from "../utils/controllerAppearance";
import { isNavigationPathEligible } from "../utils/navigationEligibility";
import { getPlatformCapabilities, type PlatformCapabilities } from "../utils/platformCapabilities";
import { hasControllerAccess } from "../utils/accessTiers";
import { HomeNavigationLink, HomeNavigationSection } from "./home/HomeNavigation";
import { DisplayOutputDirectory } from "./home/DisplayOutputDirectory";
import { getControllerProfilesInNavigationOrder, getControllerProfileTypeForId, type ControllerProfile } from "../utils/controllerProfiles";
import { getControllerNavigationItem } from "../utils/controllerNavigation";
import { getHomeShortcutCatalog, getHomeShortcutTitle } from "./home/homeShortcutCatalog";
import { readHomeDescriptionsPreference, writeHomeDescriptionsPreference } from "./home/homeDescriptionsPreference";
import { readHomeNavigationMetadata, writeHomeNavigationMetadata, type CachedControllerNavigation } from "./home/homeNavigationCache";

type MoreLink = {
  label: string;
  description: string;
  to: string;
  icon: LucideIcon;
  iconColorClass?: string;
  iconRef?: EntityIcon;
};

export type MoreSection = {
  label: string;
  icon: LucideIcon;
  description?: string;
  links: MoreLink[];
  controllerProfilesPending?: boolean;
  cachedControllerLinks?: MoreLink[];
  displayOutputs?: Pick<DisplayOutput, "id" | "type" | "name" | "order">[];
  displayOutputsPending?: boolean;
};

type MoreNavigationConfiguration = {
  controllerProfiles?: readonly ControllerProfile[];
  controllerProfilesReady?: boolean;
  cachedControllerProfiles?: readonly CachedControllerNavigation[];
  displayOutputs?: readonly DisplayOutput[];
  displayOutputsReady?: boolean;
  cachedDisplayOutputs?: readonly Pick<DisplayOutput, "id" | "type" | "name" | "order">[];
};

export const getMoreSections = (
  context: Parameters<typeof isNavigationPathEligible>[1] & { churchId?: string | null } | null,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
  configuration: MoreNavigationConfiguration = {},
): MoreSection[] => {
  if (!context) return [];
  const signedInHuman = context.loginState === "success" && context.sessionKind === "human";
  const controllerAccess = context.controllerAccess ?? context.access;
  const catalog = getHomeShortcutCatalog(context, capabilities, {
    controllerProfiles: configuration.controllerProfiles,
    controllerProfilesReady: configuration.controllerProfilesReady,
  });
  const moreEntries = catalog.filter((entry) => entry.includeInMore && entry.moreSection);
  const linksBySection = new Map<string, MoreLink[]>();
  moreEntries.forEach((entry) => {
    const section = entry.moreSection!;
    const links = linksBySection.get(section) ?? [];
    links.push({
      label: getHomeShortcutTitle(entry, "more"),
      description: entry.description,
      to: entry.to,
      icon: entry.icon,
      iconColorClass: entry.iconColorClass,
      iconRef: entry.iconRef,
    });
    linksBySection.set(section, links);
  });
  const sections: MoreSection[] = [];
  const managementLinks = linksBySection.get("Management") ?? [];
  if (managementLinks.length) sections.push({ label: "Management", icon: Building2, description: "Manage resources, access, teams, and schedules.", links: managementLinks });
  const personalLinks = linksBySection.get("Personal and service tools") ?? [];
  if (personalLinks.length) sections.push({ label: "Personal and service tools", icon: CalendarClock, description: "View assignments, prepare services, and follow the current plan.", links: personalLinks });
  const presentationLinks = linksBySection.get("Controllers") ?? [];
  if (presentationLinks.length || (
    !configuration.controllerProfilesReady &&
    hasControllerAccess(controllerAccess) &&
    capabilities.presentationController
  )) {
    const cachedControllerLinks = (configuration.cachedControllerProfiles ?? [])
      .filter((profile) => isNavigationPathEligible(
        profile.id === "presentation" ? "/controller" : profile.id === "overlay" ? "/overlay-controller" : `/aux-controller/${encodeURIComponent(profile.id)}`,
        context,
        capabilities,
      ))
      .map((profile) => {
        const item = getControllerNavigationItem({
          ...profile,
          type: getControllerProfileTypeForId(profile.id),
          enabled: true,
        });
        return { label: item.title, to: item.to, description: item.description, icon: item.icon, iconColorClass: item.iconColorClass, iconRef: item.iconRef };
      });
    sections.push({
      label: "Controllers",
      icon: Presentation,
      description: "Run presentations, overlays, and configured controllers.",
      links: presentationLinks,
      controllerProfilesPending: !configuration.controllerProfilesReady,
      cachedControllerLinks,
    });
  }
  if (
    signedInHuman &&
    controllerAccess === "full" &&
    capabilities.displayOutputs
  ) {
    const outputs = configuration.displayOutputsReady
      ? getEnabledDisplayOutputs([...(configuration.displayOutputs ?? [])]).map(({ id, type, name, order }) => ({ id, type, name, order }))
      : [...(configuration.cachedDisplayOutputs ?? [])];
    if (outputs.length || !configuration.displayOutputsReady) {
      sections.push({
        label: "Display outputs",
        icon: Radio,
        description: "Open configured room displays or copy browser-source links.",
        links: [],
        displayOutputs: outputs,
        displayOutputsPending: !configuration.displayOutputsReady,
      });
    }
  }

  const helpLinks = linksBySection.get("Help and information") ?? [];
  if (helpLinks.length) sections.push({ label: "Help and support", icon: CircleHelp, links: helpLinks });

  return sections;
};

const More = () => {
  const context = useContext(GlobalInfoContext);
  const profiles = useSelector(selectControllerProfiles);
  const profilesLoaded = useSelector(selectControllerProfilesLoaded);
  const profilesChurchId = useSelector(selectControllerProfilesChurchId);
  const outputs = useSelector(selectDisplayOutputs);
  const outputsLoaded = useSelector(selectDisplayOutputsLoaded);
  const outputsChurchId = useSelector(selectDisplayOutputsChurchId);
  const cachedNavigation = readHomeNavigationMetadata(context?.churchId);
  const capabilities = getPlatformCapabilities();
  const profilesReady = !context?.churchId || (profilesLoaded && profilesChurchId === context.churchId);
  const outputsReady = !context?.churchId || (outputsLoaded && outputsChurchId === context.churchId);
  const controllerRegistryMatchesChurch = Boolean(context?.churchId) && profilesChurchId === context?.churchId;
  const displayRegistryMatchesChurch = Boolean(context?.churchId) && outputsChurchId === context?.churchId;
  const controllerProfiles = useMemo(() => getControllerProfilesInNavigationOrder(profiles), [profiles]);
  useEffect(() => {
    const controllersAreCurrent = capabilities.presentationController && profilesLoaded && controllerRegistryMatchesChurch;
    const displaysAreCurrent = capabilities.displayOutputMetadata && outputsLoaded && displayRegistryMatchesChurch;
    if (!context?.churchId || context.loginState === "guest" || (!controllersAreCurrent && !displaysAreCurrent)) return;
    const previous = readHomeNavigationMetadata(context.churchId);
    writeHomeNavigationMetadata({
      churchId: context.churchId,
      controllers: controllersAreCurrent
        ? controllerProfiles.filter((profile) => profile.enabled).map((profile) => ({
            id: profile.id,
            name: profile.name,
            icon: normalizeControllerIcon(profile.icon, profile.type),
            iconColor: normalizeControllerIconColor(profile.iconColor, profile.type, profile.order),
            ...(profile.description.trim() ? { description: profile.description } : {}),
            homeIcon: profile.homeIcon,
            order: profile.order,
          }))
        : (previous?.controllers ?? []),
      displays: displaysAreCurrent
        ? getEnabledDisplayOutputs(outputs).map(({ id, name, type, order }) => ({ id, name, type, order }))
        : (previous?.displays ?? []),
    });
  }, [
    capabilities.displayOutputMetadata,
    capabilities.presentationController,
    context?.churchId,
    context?.loginState,
    controllerProfiles,
    controllerRegistryMatchesChurch,
    displayRegistryMatchesChurch,
    outputs,
    outputsLoaded,
    profilesLoaded,
  ]);
  const sections = getMoreSections(context, capabilities, {
    controllerProfiles: profilesReady ? profiles : [],
    controllerProfilesReady: profilesReady,
    cachedControllerProfiles: cachedNavigation?.controllers,
    displayOutputs: outputsReady ? outputs : [],
    displayOutputsReady: outputsReady,
    cachedDisplayOutputs: cachedNavigation?.displays,
  });

  const [showDescriptions, setShowDescriptions] = useState(readHomeDescriptionsPreference);
  const [displayOutputsExpanded, setDisplayOutputsExpanded] = useState(false);
  const updateShowDescriptions = (value: boolean) => {
    setShowDescriptions(value);
    writeHomeDescriptionsPreference(value);
  };

  return (
    <AppPageShell title="All tools" showAccountNavigation showPrimaryNavigation contentClassName="max-w-6xl">
      <div className="space-y-5 px-2 pb-6 sm:px-0">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/home" className="hidden items-center gap-1 rounded px-2 py-1 text-sm text-cyan-200 hover:bg-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 md:inline-flex">
              <Icon svg={Grid2X2} size="xs" />Home
            </Link>
          </div>
          <Toggle
            label={<span>Show what each page does</span>}
            labelClassName="text-xs font-medium text-gray-300"
            value={showDescriptions}
            onChange={updateShowDescriptions}
            className="w-fit gap-2"
          />
        </header>
        <div className="space-y-4">
        {sections.map((section) => (
          <div key={section.label}>
            {section.displayOutputs ? (
              <section data-testid="display-outputs-details" className="rounded-2xl border border-gray-700 bg-gray-900/40 p-3 sm:p-4" aria-label={section.label}>
                <Button
                  type="button"
                  variant="tertiary"
                  aria-expanded={displayOutputsExpanded}
                  aria-controls={displayOutputsExpanded ? "more-display-outputs-panel" : undefined}
                  onClick={() => setDisplayOutputsExpanded((expanded) => !expanded)}
                  padding="py-0 px-0"
                  gap="gap-3"
                  className="w-full justify-between rounded-md text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                >
                  <span className="flex min-w-0 items-center gap-2 text-base font-semibold leading-6 text-white">
                    <Icon svg={section.icon} size="sm" className="shrink-0 text-violet-300" />
                    {section.label}
                  </span>
                  <ChevronDown aria-hidden className={`size-4 shrink-0 text-gray-400 transition-transform ${displayOutputsExpanded ? "rotate-180" : ""}`} />
                </Button>
                {showDescriptions && section.description ? <p className="mt-1 text-sm text-gray-400">{section.description}</p> : null}
                {displayOutputsExpanded ? <div id="more-display-outputs-panel" className="mt-3 border-t border-gray-700 pt-3">
                  <DisplayOutputDirectory outputs={section.displayOutputs} pending={section.displayOutputsPending} showDescriptions={showDescriptions} isPathAvailable={(path) => isNavigationPathEligible(path, context || {}, capabilities)} />
                </div> : null}
              </section>
            ) : null}
            {section.links.length || section.cachedControllerLinks?.length || section.controllerProfilesPending ? (
              <HomeNavigationSection
                title={section.label}
                description={section.description}
                showDescriptions={showDescriptions}
                icon={section.icon}
                iconColorClass={section.label === "Management" ? "text-amber-300" : section.label === "Controllers" ? "text-orange-300" : "text-teal-300"}
                busy={section.controllerProfilesPending}
                className="space-y-3 p-3 sm:p-4"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" role="group" aria-label={`${section.label} navigation`}>
                  {section.links.map((link) => (
                    <HomeNavigationLink key={link.to} title={link.label} to={link.to} icon={link.icon} iconColorClass={link.iconColorClass ?? "text-cyan-200"} iconRef={link.iconRef} description={link.description} showDescriptions={showDescriptions} />
                  ))}
                  {section.controllerProfilesPending ? section.cachedControllerLinks?.map((link) => (
                    <HomeNavigationLink key={`cached-${link.to}`} title={link.label} to={link.to} icon={link.icon} iconColorClass={link.iconColorClass ?? "text-cyan-200"} iconRef={link.iconRef} description={link.description} showDescriptions={showDescriptions} pending />
                  )) : null}
                  {section.controllerProfilesPending && !section.cachedControllerLinks?.length ? Array.from({ length: 2 }, (_, index) => (
                    <div key={`pending-${index}`} role={index === 0 ? "status" : undefined} aria-label={index === 0 ? "Loading controller settings" : undefined} className="flex min-h-[48px] animate-pulse items-center rounded-xl border border-gray-700 bg-gray-900 px-3 text-xs text-gray-400">{index === 0 ? "Loading controllers…" : null}</div>
                  )) : null}
                </div>
              </HomeNavigationSection>
            ) : null}
          </div>
        ))}
        </div>
      </div>
    </AppPageShell>
  );
};

export default More;
