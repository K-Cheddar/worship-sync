import type { LucideIcon } from "lucide-react";
import type { EntityIcon } from "../components/icons/iconTypes";
import {
  getControllerIconColorClass,
  getControllerIconComponent,
  getRenderableControllerHomeIcon,
  normalizeControllerIcon,
  normalizeControllerIconColor,
} from "./controllerAppearance";
import {
  getControllerProfileTypeForId,
  getDefaultControllerProfileDescription,
  resolveHomeControllerDisplayName,
  type ControllerProfile,
  type ControllerProfileType,
} from "./controllerProfiles";

export type ControllerNavigationSource = Pick<
  ControllerProfile,
  "id" | "name" | "order"
> & {
  description?: string;
  icon?: unknown;
  iconColor?: unknown;
  homeIcon?: EntityIcon;
  type?: ControllerProfileType;
  enabled?: boolean;
};

export type ControllerNavigationItem = {
  title: string;
  to: string;
  description: string;
  icon: LucideIcon;
  iconColorClass: string;
  iconRef?: EntityIcon;
};

/** Shared Home and More presentation for enabled registry entries. */
export const getControllerNavigationItem = (
  profile: ControllerNavigationSource,
): ControllerNavigationItem => {
  const type = profile.type ?? getControllerProfileTypeForId(profile.id);
  const normalizedIcon = normalizeControllerIcon(profile.icon, type);
  const normalizedColor = normalizeControllerIconColor(
    profile.iconColor,
    type,
    profile.order,
  );
  const description = profile.description?.trim() ||
    getDefaultControllerProfileDescription(type);

  return {
    title: resolveHomeControllerDisplayName(profile.id, profile.name),
    description,
    to: profile.id === "presentation"
      ? "/controller"
      : profile.id === "overlay"
        ? "/overlay-controller"
        : `/aux-controller/${encodeURIComponent(profile.id)}`,
    icon: getControllerIconComponent(normalizedIcon),
    iconColorClass: getControllerIconColorClass(normalizedColor),
    iconRef: getRenderableControllerHomeIcon(profile.homeIcon),
  };
};
