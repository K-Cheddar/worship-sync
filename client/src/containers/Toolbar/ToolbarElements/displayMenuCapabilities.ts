import type { PlatformCapabilities } from "../../../utils/platformCapabilities";

export const shouldExposeDisplayLaunchActions = (
  capabilities: Pick<PlatformCapabilities, "displayOutputs">,
  variant: "default" | "overlay",
): boolean => capabilities.displayOutputs && variant !== "overlay";
