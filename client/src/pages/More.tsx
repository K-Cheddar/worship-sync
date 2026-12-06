import { useContext } from "react";
import { Link } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  BookOpenText,
  Building2,
  CalendarDays,
  CircleHelp,
  ExternalLink,
  MonitorPlay,
  Presentation,
  Radio,
  Settings2,
  UsersRound,
} from "lucide-react";
import AppPageShell from "../components/AppPageShell/AppPageShell";
import Icon from "../components/Icon/Icon";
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
import { getControllerProfilesInNavigationOrder } from "../utils/controllerProfiles";
import { getEnabledDisplayOutputs, type DisplayOutput } from "../utils/displayOutputs";
import { isNavigationPathEligible } from "../utils/navigationEligibility";
import { getPlatformCapabilities, type PlatformCapabilities } from "../utils/platformCapabilities";
import { getControllerNavigationItem } from "../utils/controllerNavigation";
import { hasControllerAccess } from "../utils/accessTiers";
import { cn } from "../utils/cnHelper";
import { HomeNavigationIcon } from "./home/HomeNavigation";
import { DisplayOutputDirectory } from "./home/DisplayOutputDirectory";
import type { ControllerProfile } from "../utils/controllerProfiles";

type MoreLink = {
  label: string;
  description: string;
  to: string;
  icon: LucideIcon;
  iconColorClass?: string;
  iconRef?: EntityIcon;
};

type MoreSection = {
  label: string;
  icon: LucideIcon;
  links: MoreLink[];
  controllerProfilesPending?: boolean;
  displayOutputs?: Pick<DisplayOutput, "id" | "type" | "name" | "order">[];
  displayOutputsPending?: boolean;
};

type MoreNavigationConfiguration = {
  controllerProfiles?: readonly ControllerProfile[];
  controllerProfilesReady?: boolean;
  displayOutputs?: readonly DisplayOutput[];
  displayOutputsReady?: boolean;
};

export const getMoreSections = (
  context: Parameters<typeof isNavigationPathEligible>[1] & { churchId?: string | null } | null,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
  configuration: MoreNavigationConfiguration = {},
): MoreSection[] => {
  if (!context) return [];
  const canNavigate = (path: string) =>
    isNavigationPathEligible(path, context, capabilities);
  const signedInHuman = context.loginState === "success" && context.sessionKind === "human";
  const controllerAccess = context.controllerAccess ?? context.access;
  const controllerLinks = getControllerProfilesInNavigationOrder(
    configuration.controllerProfiles ?? [],
  )
    .filter((profile) => profile.enabled)
    .filter((profile) => controllerAccess !== "music" || profile.id === "presentation")
    .map((profile) => {
      const item = getControllerNavigationItem(profile);
      return {
        label: item.title,
        description: item.description,
        to: item.to,
        icon: item.icon,
        iconColorClass: item.iconColorClass,
        iconRef: item.iconRef,
      } satisfies MoreLink;
    })
    .filter((link) => canNavigate(link.to));

  const presentationLinks: MoreLink[] = [...controllerLinks];
  if (canNavigate("/credits-editor")) {
    presentationLinks.push({
      label: "Credits Editor",
      description: "Prepare and run service credits.",
      to: "/credits-editor",
      icon: MonitorPlay,
    });
  }
  if (canNavigate("/boards/controller")) {
    presentationLinks.push({
      label: "Board moderation",
      description: "Review and present audience posts.",
      to: "/boards/controller",
      icon: UsersRound,
    });
  }

  const serviceLinks: MoreLink[] = [];
  if (canNavigate("/current-service/view")) {
    serviceLinks.push({
      label: "Current Service Viewer",
      description: "Follow the live order of service.",
      to: "/current-service/view",
      icon: BookOpenText,
    });
  }
  if (canNavigate("/current-service")) {
    serviceLinks.push({
      label: "Current Service Workspace",
      description: "Prepare and manage the active service plan.",
      to: "/current-service",
      icon: MonitorPlay,
    });
  }

  const teamLinks: MoreLink[] = [];
  if (canNavigate("/teams-and-services/groups")) {
    teamLinks.push({
      label: "My Teams",
      description: "See your teams and responsibilities.",
      to: "/teams-and-services/groups",
      icon: UsersRound,
    });
  }
  if (canNavigate("/teams-and-services")) {
    teamLinks.push({
      label: "Teams and Services",
      description: "Open the sections available to your account.",
      to: "/teams-and-services",
      icon: UsersRound,
    });
  }
  if (canNavigate("/resources")) {
    teamLinks.push({
      label: "Resources",
      description: "Browse shared church files.",
      to: "/resources",
      icon: BookOpenText,
    });
  }
  if (canNavigate("/account")) {
    teamLinks.push({
      label: "Church administration",
      description: "Manage people, devices, and church settings.",
      to: "/account",
      icon: Settings2,
    });
  }

  const sections: MoreSection[] = [];
  if (presentationLinks.length || (
    !configuration.controllerProfilesReady &&
    hasControllerAccess(controllerAccess) &&
    capabilities.presentationController
  )) {
    sections.push({
      label: "Presentation and live tools",
      icon: Presentation,
      links: presentationLinks,
      controllerProfilesPending: !configuration.controllerProfilesReady,
    });
  }
  if (serviceLinks.length) sections.push({ label: "Current service", icon: CalendarDays, links: serviceLinks });
  if (teamLinks.length) sections.push({ label: "Teams and church", icon: Building2, links: teamLinks });
  if (
    signedInHuman &&
    controllerAccess === "full" &&
    capabilities.displayOutputs
  ) {
    const outputs = configuration.displayOutputsReady
      ? getEnabledDisplayOutputs([...(configuration.displayOutputs ?? [])]).map(({ id, type, name, order }) => ({ id, type, name, order }))
      : [];
    sections.push({
      label: "Display outputs",
      icon: Radio,
      links: [],
      displayOutputs: outputs,
      displayOutputsPending: !configuration.displayOutputsReady,
    });
  }

  const helpLinks: MoreLink[] = [
    { label: "Support", description: "Get help using WorshipSync.", to: "/support", icon: CircleHelp },
    { label: "Privacy policy", description: "Read how WorshipSync handles information.", to: "/privacy", icon: ExternalLink },
    { label: "Terms of service", description: "Review the WorshipSync service terms.", to: "/terms", icon: ExternalLink },
  ].filter((link) => canNavigate(link.to));
  if (helpLinks.length) sections.push({ label: "Help and information", icon: CircleHelp, links: helpLinks });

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
  const capabilities = getPlatformCapabilities();
  const profilesReady = !context?.churchId || (profilesLoaded && profilesChurchId === context.churchId);
  const outputsReady = !context?.churchId || (outputsLoaded && outputsChurchId === context.churchId);
  const sections = getMoreSections(context, capabilities, {
    controllerProfiles: profilesReady ? profiles : [],
    controllerProfilesReady: profilesReady,
    displayOutputs: outputsReady ? outputs : [],
    displayOutputsReady: outputsReady,
  });

  return (
    <AppPageShell title="More" showAccountNavigation showPrimaryNavigation contentClassName="max-w-4xl">
      <div className="space-y-7 px-2 pb-6 sm:px-0">
        {sections.map((section) => (
          <section key={section.label} aria-labelledby={`more-${section.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}>
            <h2 id={`more-${section.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`} className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-200">
              <Icon svg={section.icon} size="sm" className="text-cyan-300" />
              {section.label}
            </h2>
            {section.displayOutputs ? (
              <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-3 sm:p-4">
                <DisplayOutputDirectory outputs={section.displayOutputs} pending={section.displayOutputsPending} isPathAvailable={(path) => isNavigationPathEligible(path, context || {}, capabilities)} />
              </div>
            ) : null}
            {section.links.length ? (
              <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-900/50">
                {section.links.map((link) => (
                  <Link
                    key={link.to}
                    to={link.to}
                    className={cn("flex min-h-16 items-center gap-3 px-3 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-gray-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300 sm:px-4")}
                  >
                    <HomeNavigationIcon icon={link.icon} iconColorClass={link.iconColorClass ?? "text-cyan-200"} iconRef={link.iconRef} className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gray-800" size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-semibold text-white">{link.label}</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-gray-400">{link.description}</span>
                    </span>
                  </Link>
                ))}
              </div>
            ) : null}
            {section.controllerProfilesPending ? (
              <p className="rounded-xl border border-gray-800 bg-gray-900/50 p-4 text-sm text-gray-400" role="status">Loading this church&apos;s controller profiles...</p>
            ) : null}
          </section>
        ))}
      </div>
    </AppPageShell>
  );
};

export default More;
