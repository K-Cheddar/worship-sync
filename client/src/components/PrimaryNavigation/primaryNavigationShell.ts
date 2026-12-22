/** One fixed-bar height value shared by the nav and every owning page shell. */
export const PRIMARY_NAVIGATION_CLEARANCE_CLASS =
  "[--app-primary-navigation-height:0px] max-lg:[--app-primary-navigation-height:calc(64px_+_env(safe-area-inset-bottom))] max-lg:pb-[var(--app-primary-navigation-height)]";

export const PRIMARY_NAVIGATION_HEIGHT_STYLE =
  "var(--app-primary-navigation-height, calc(64px + env(safe-area-inset-bottom)))";
