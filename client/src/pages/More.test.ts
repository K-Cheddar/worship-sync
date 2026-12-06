import { resolvePlatformCapabilities } from "../utils/platformCapabilities";
import { getMoreSections } from "./More";

const web = resolvePlatformCapabilities("mobile-browser");
const links = (sections: ReturnType<typeof getMoreSections>) => sections.flatMap((section) => section.links.map((link) => link.to));

describe("More navigation", () => {
  it("keeps the Current Service Workspace distinct from the Current Service Viewer", () => {
    const destinations = links(getMoreSections({
      loginState: "success",
      sessionKind: "human",
      role: "admin",
      access: "full",
      canViewTeams: true,
      canViewServices: true,
    }, web));
    expect(destinations).toContain("/current-service");
    expect(destinations).toContain("/current-service/view");
    expect(destinations).not.toContain("/my-schedule");
  });

  it("does not expose church management to guests or workstations", () => {
    expect(links(getMoreSections({ loginState: "guest", sessionKind: null, access: "full" }, web)))
      .not.toContain("/account");
    expect(links(getMoreSections({ loginState: "success", sessionKind: "workstation", role: "admin", access: "full" }, web)))
      .not.toContain("/account");
  });

  it("omits presentation and resource links when permissions or capabilities are missing", () => {
    const limited = { ...web, presentationController: false, overlayController: false, resourceManagement: false, servicePlans: false };
    const destinations = links(getMoreSections({ loginState: "success", sessionKind: "human", role: "volunteer", access: "none", canViewTeams: false, canViewServices: false }, limited));
    expect(destinations).toEqual(["/support", "/privacy", "/terms"]);
  });
});
