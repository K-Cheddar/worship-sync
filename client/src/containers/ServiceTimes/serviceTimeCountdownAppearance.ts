import type { ServiceTime, ServiceTimePosition } from "../../types";

export type ServiceTimeCountdownAppearance = {
  color: string;
  background: string;
  position: ServiceTimePosition;
  nameFontSize: number;
  timeFontSize: number;
  shouldShowName: boolean;
};

export const DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE: Readonly<ServiceTimeCountdownAppearance> = {
  color: "#ffffff",
  background: "#000000a1",
  position: "top-right",
  nameFontSize: 12,
  timeFontSize: 35,
  shouldShowName: true,
};

type ServiceTimeAppearanceSource = Partial<Pick<
  ServiceTime,
  keyof ServiceTimeCountdownAppearance
>> | null | undefined;

/** Resolve legacy/missing values without losing valid explicitly saved styling. */
export const resolveServiceTimeCountdownAppearance = (
  service?: ServiceTimeAppearanceSource,
): ServiceTimeCountdownAppearance => {
  const color = service?.color;
  const background = service?.background;
  return {
    color: typeof color === "string" && color.trim() ? color : DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.color,
    background: typeof background === "string" && background.trim()
      ? background
      : DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.background,
    position: service?.position ?? DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.position,
    nameFontSize: service?.nameFontSize ?? DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.nameFontSize,
    timeFontSize: service?.timeFontSize ?? DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.timeFontSize,
    shouldShowName: service?.shouldShowName ?? DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE.shouldShowName,
  };
};
