import { resolvePlatformCapabilities } from "../../../utils/platformCapabilities";
import { shouldExposeDisplayLaunchActions } from "./displayMenuCapabilities";

describe("display menu platform capabilities", () => {
  it("keeps local display launch actions hidden on Capacitor", () => {
    expect(
      shouldExposeDisplayLaunchActions(
        resolvePlatformCapabilities("capacitor"),
        "default",
      ),
    ).toBe(false);
  });

  it("keeps web display actions and overlay-menu restrictions", () => {
    expect(
      shouldExposeDisplayLaunchActions(
        resolvePlatformCapabilities("desktop-browser"),
        "default",
      ),
    ).toBe(true);
    expect(
      shouldExposeDisplayLaunchActions(
        resolvePlatformCapabilities("desktop-browser"),
        "overlay",
      ),
    ).toBe(false);
  });
});
