import { useContext } from "react";
import { Link } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  BookOpenText,
  Building2,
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
import { GlobalInfoContext } from "../context/globalInfo";
import { hasControllerAccess, isViewOnlyAccess, type ControllerAccess } from "../utils/accessTiers";
import { getPlatformCapabilities } from "../utils/platformCapabilities";
import { cn } from "../utils/cnHelper";

type MoreLink = {
  label: string;
  description: string;
  to: string;
  icon: LucideIcon;
};

type MoreSection = {
  label: string;
  icon: LucideIcon;
  links: MoreLink[];
};

export const getMoreSections = (context: {
  loginState?: string | null;
  sessionKind?: string | null;
  role?: string | null;
  access?: string | null;
  controllerAccess?: string | null;
  canViewTeams?: boolean;
  canViewServices?: boolean;
} | null, capabilities = getPlatformCapabilities()): MoreSection[] => {
  if (!context) return [];
  const isGuest = context.loginState === "guest";
  const isSignedIn = context.loginState === "success";
  const isHuman = context.sessionKind === "human";
  const isWorkstation = context.sessionKind === "workstation";
  const isAdmin = isHuman && isSignedIn && context.role === "admin";
  const controllerAccess = context.controllerAccess ?? context.access;
  const canRunController = hasControllerAccess(controllerAccess as ControllerAccess | "member" | null | undefined);
  const isReadOnlyController = isViewOnlyAccess(controllerAccess as ControllerAccess | "member" | null | undefined);
  const presentationLinks: MoreLink[] = [];

  if (canRunController && capabilities.presentationController) {
    presentationLinks.push({
      label: "Presentation controller",
      description: "Run songs, slides, and service media.",
      to: "/controller",
      icon: Presentation,
    });
  }
  if (canRunController && capabilities.overlayController) {
    presentationLinks.push({
      label: "Overlay controller",
      description: "Manage overlays and service timers.",
      to: "/overlay-controller",
      icon: Radio,
    });
  }
  if ((isHuman || isWorkstation) && capabilities.servicePlans && context.canViewServices) {
    presentationLinks.push({
      label: "Current Service Viewer",
      description: "Follow the live order of service.",
      to: "/current-service/view",
      icon: BookOpenText,
    });
  }
  if (isHuman && isSignedIn && controllerAccess === "full" && !isReadOnlyController && capabilities.creditsEditor) {
    presentationLinks.push({
      label: "Credits editor",
      description: "Prepare and run service credits.",
      to: "/credits-editor",
      icon: MonitorPlay,
    });
  }
  if (isHuman && isSignedIn && controllerAccess === "full" && !isReadOnlyController && capabilities.boardModeration) {
    presentationLinks.push({
      label: "Discussion board moderation",
      description: "Review and present audience posts.",
      to: "/boards/controller",
      icon: UsersRound,
    });
  }

  const teamLinks: MoreLink[] = [];
  if (isHuman && isSignedIn && (context.canViewTeams || context.canViewServices)) {
    teamLinks.push({
      label: "Teams and Services",
      description: "Open the sections available to your account.",
      to: "/teams-and-services",
      icon: UsersRound,
    });
  }
  if (isHuman && isSignedIn && isAdmin && capabilities.resourceManagement) {
    teamLinks.push({
      label: "Resources",
      description: "Browse shared church files.",
      to: "/resources",
      icon: BookOpenText,
    });
  }
  if (isHuman && isSignedIn && isAdmin) {
    teamLinks.push({
      label: "Church administration",
      description: "Manage people, devices, and church settings.",
      to: "/account",
      icon: Settings2,
    });
  }
  if (isHuman && isSignedIn && capabilities.currentServiceWorkspace && context.canViewTeams) {
    teamLinks.unshift({
      label: "Current Service Workspace",
      description: "Prepare and manage the active service plan.",
      to: "/current-service",
      icon: MonitorPlay,
    });
  }

  const sections: MoreSection[] = [];
  if (presentationLinks.length) {
    sections.push({ label: "Presentation and live tools", icon: Presentation, links: presentationLinks });
  }
  if (teamLinks.length) {
    sections.push({ label: "Teams and church", icon: Building2, links: teamLinks });
  }
  if (isGuest || isHuman || isWorkstation) {
    sections.push({
      label: "Help and information",
      icon: CircleHelp,
      links: [
        { label: "Support", description: "Get help using WorshipSync.", to: "/support", icon: CircleHelp },
        { label: "Privacy policy", description: "Read how WorshipSync handles information.", to: "/privacy", icon: ExternalLink },
        { label: "Terms of service", description: "Review the WorshipSync service terms.", to: "/terms", icon: ExternalLink },
      ],
    });
  }
  return sections;
};

const More = () => {
  const context = useContext(GlobalInfoContext);
  const sections = getMoreSections(context);

  return (
    <AppPageShell title="More" showAccountNavigation showPrimaryNavigation contentClassName="max-w-4xl">
      <div className="space-y-7 px-2 pb-6 sm:px-0">
        {sections.map((section) => (
          <section key={section.label} aria-labelledby={`more-${section.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}>
            <h2 id={`more-${section.label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`} className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-200">
              <Icon svg={section.icon} size="sm" className="text-cyan-300" />
              {section.label}
            </h2>
            <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-900/50">
              {section.links.map((link) => (
                <Link
                  key={link.to}
                  to={link.to}
                  className={cn("flex min-h-16 items-center gap-3 px-3 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-gray-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300 sm:px-4")}
                >
                  <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gray-800 text-cyan-200">
                    <Icon svg={link.icon} size="sm" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-white">{link.label}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-gray-400">{link.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </AppPageShell>
  );
};

export default More;
