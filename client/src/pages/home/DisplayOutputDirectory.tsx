import {
  Info,
  MessagesSquare,
  Monitor,
  Projector,
  Radio,
  ScrollText,
  ScreenShare,
  type LucideIcon,
} from "lucide-react";
import type { DisplayOutput, DisplayOutputType } from "../../utils/displayOutputs";
import {
  getDisplayOutputBrowserSourceHomePath,
  getDisplayOutputFullscreenHomePath,
} from "../../utils/displayOutputs";
import {
  HOME_NAVIGATION_GRID_CLASS,
  HomeOutputLinkCard,
} from "./HomeNavigation";

export type DisplayOutputLink = {
  title: string;
  to: string;
  icon: LucideIcon;
  iconColorClass: string;
};

const outputIcon = (type: DisplayOutputType): LucideIcon => {
  if (type === "monitor") return Monitor;
  if (type === "projector") return Projector;
  if (type === "stream") return Radio;
  if (type === "stream-info") return Info;
  if (type === "credits") return ScrollText;
  if (type === "board") return MessagesSquare;
  return ScreenShare;
};

const outputIconColor = (type: DisplayOutputType) => {
  if (type === "monitor") return "text-cyan-300";
  if (type === "projector") return "text-blue-300";
  if (type === "stream") return "text-violet-300";
  if (type === "stream-info") return "text-indigo-300";
  if (type === "credits") return "text-pink-300";
  if (type === "board") return "text-teal-300";
  return "text-gray-300";
};

export const getDisplayOutputLinks = (
  outputs: Pick<DisplayOutput, "id" | "type" | "name" | "order">[],
  kind: "fullscreen" | "browser-source",
  isPathAvailable: (path: string) => boolean = () => true,
): DisplayOutputLink[] => outputs.flatMap((entry) => {
  const output: DisplayOutput = { ...entry, enabled: true };
  const path = kind === "fullscreen"
    ? getDisplayOutputFullscreenHomePath(output)
    : getDisplayOutputBrowserSourceHomePath(output);
  if (!path || !isPathAvailable(path)) return [];
  return [{
    title: output.name,
    to: path,
    icon: outputIcon(output.type),
    iconColorClass: outputIconColor(output.type),
  }];
});

const DisplayOutputGroup = ({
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
  links: DisplayOutputLink[];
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
            key={`${heading}:${link.to}`}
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

export const DisplayOutputDirectory = ({
  outputs,
  pending = false,
  showDescriptions = false,
  isPathAvailable,
}: {
  outputs: Pick<DisplayOutput, "id" | "type" | "name" | "order">[];
  pending?: boolean;
  showDescriptions?: boolean;
  isPathAvailable?: (path: string) => boolean;
}) => {
  const fullscreenLinks = getDisplayOutputLinks(outputs, "fullscreen", isPathAvailable);
  const browserSourceLinks = getDisplayOutputLinks(outputs, "browser-source", isPathAvailable);

  return (
    <div className="space-y-4" aria-busy={pending || undefined}>
      {pending && !outputs.length ? (
        <p className="text-xs text-gray-400" role="status">
          Loading this church&apos;s displays...
        </p>
      ) : null}
      <DisplayOutputGroup
        heading="Fullscreen in the browser"
        description="Open these displays full-screen in your browser."
        linkContext="fullscreen"
        links={fullscreenLinks}
        pending={pending}
        showDescriptions={showDescriptions}
      />
      <div className="border-t border-gray-700 pt-3">
        <DisplayOutputGroup
          heading="Browser sources (streaming)"
          description="Copy these links into OBS or other streaming software as browser sources."
          linkContext="browser source"
          links={browserSourceLinks}
          pending={pending}
          showDescriptions={showDescriptions}
        />
      </div>
    </div>
  );
};
