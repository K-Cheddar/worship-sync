import { getDefaultControllerProfiles } from "../utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../utils/displayOutputs";
import { resolvePlatformCapabilities } from "../utils/platformCapabilities";
import { getMoreSections } from "./More";

const web = resolvePlatformCapabilities("mobile-browser");
const links = (sections: ReturnType<typeof getMoreSections>) =>
  sections.flatMap((section) => section.links.map((link) => link.to));
const signedInAdmin = {
  loginState: "success",
  sessionKind: "human",
  role: "admin",
  access: "full",
  controllerAccess: "full",
  canViewTeams: true,
  canViewServices: true,
} as const;

describe("More navigation", () => {
  it("keeps the current service tools distinct and keeps former primary destinations discoverable", () => {
    const destinations = links(getMoreSections(signedInAdmin, web));
    expect(destinations).toContain("/current-service");
    expect(destinations).toContain("/current-service/view");
    expect(destinations).toContain("/my-schedule");
    expect(destinations).toContain("/song-library");
    expect(destinations).toContain("/teams-and-services/services");
  });

  it("shows shared Teams, Services, and Scheduling labels at their direct sections", () => {
    const sections = getMoreSections(signedInAdmin, web);
    const entries = sections.flatMap((section) => section.links);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Teams", to: "/teams-and-services/members" }),
      expect.objectContaining({ label: "Services", to: "/teams-and-services/services" }),
      expect.objectContaining({ label: "Scheduling", to: "/teams-and-services/schedules" }),
    ]));
    expect(entries.filter(({ label }) => ["Teams", "Services", "Scheduling"].includes(label))).toHaveLength(3);
    expect(entries).toContainEqual(expect.objectContaining({ label: "My Teams", to: "/teams-and-services/groups" }));
    expect(entries).toContainEqual(expect.objectContaining({ label: "My Schedule", to: "/my-schedule" }));
    expect(new Set(entries
      .filter(({ label }) => ["Teams", "Services", "Scheduling", "My Teams", "My Schedule"].includes(label))
      .map(({ to }) => to)).size).toBe(5);
  });

  it("shows enabled customized controller profiles in registry order and hides disabled profiles", () => {
    const [presentation, overlay] = getDefaultControllerProfiles();
    const profiles = [
      { ...presentation, name: "Worship Central", description: "Main sanctuary presentation", order: 0 },
      { ...overlay, enabled: false, order: 1 },
      {
        ...presentation,
        id: "aux-stage",
        type: "aux-presentation" as const,
        name: "Stage Screens",
        description: "Independent stage display",
        homeIcon: { source: "lucide" as const, name: "MonitorPlay" },
        order: 2,
      },
      {
        ...presentation,
        id: "aux-disabled",
        type: "aux-presentation" as const,
        name: "Disabled Controller",
        order: 3,
        enabled: false,
      },
    ];
    const section = getMoreSections(signedInAdmin, web, {
      controllerProfiles: profiles,
      controllerProfilesReady: true,
    }).find((candidate) => candidate.label === "Controllers");

    expect(section?.links.map((link) => link.to)).toEqual([
      "/controller",
      "/aux-controller/aux-stage",
      "/credits-editor",
      "/boards/controller",
    ]);
    expect(section?.links[0]).toMatchObject({ label: "Worship Central", description: "Main sanctuary presentation" });
    expect(section?.links[1]).toMatchObject({ label: "Stage Screens", description: "Independent stage display", iconRef: { name: "MonitorPlay" } });
    expect(section?.links.map((link) => link.label)).not.toContain("Disabled Controller");
    expect(section?.links.map((link) => link.to)).not.toContain("/overlay-controller");
  });

  it("keeps music-only accounts on presentation while exposing other routes their own access permits", () => {
    const profiles = getDefaultControllerProfiles();
    const sections = getMoreSections({
      loginState: "success",
      sessionKind: "human",
      role: "member",
      access: "music",
      controllerAccess: "music",
      permissions: { teams: "none", services: "none" },
      canViewTeams: false,
      canViewServices: false,
    }, web, { controllerProfiles: profiles, controllerProfilesReady: true });
    const controllerSection = sections.find((section) => section.label === "Controllers");
    expect(controllerSection?.links.map((link) => link.to)).toEqual(["/controller"]);
    expect(links(sections)).toContain("/resources");
    expect(links(sections)).not.toContain("/overlay-controller");
    expect(links(sections)).not.toContain("/credits-editor");
  });

  it("keeps configured display links and copy actions on web, with native display restrictions", () => {
    const displayOutputs = getDefaultDisplayOutputs().map((output, index) => ({
      ...output,
      enabled: index !== 1,
    }));
    const webSections = getMoreSections(signedInAdmin, web, {
      controllerProfilesReady: true,
      displayOutputs,
      displayOutputsReady: true,
    });
    const outputs = webSections.find((section) => section.label === "Display outputs");
    expect(outputs?.displayOutputs?.map((output) => output.id)).toEqual(
      displayOutputs.filter((output) => output.enabled).map((output) => output.id),
    );

    const native = resolvePlatformCapabilities("capacitor");
    expect(getMoreSections(signedInAdmin, native, {
      controllerProfilesReady: true,
      displayOutputs,
      displayOutputsReady: true,
    }).some((section) => section.label === "Display outputs")).toBe(false);
  });

  it("keeps My Teams and service-only viewer access discoverable without broadening access", () => {
    const myTeams = getMoreSections({
      loginState: "success",
      sessionKind: "human",
      access: "none",
      permissions: { teams: "none", services: "none" },
      canViewTeams: false,
      canViewServices: false,
    }, web);
    expect(links(myTeams)).toContain("/teams-and-services/groups");
    expect(links(myTeams)).not.toContain("/resources");
    expect(links(myTeams)).not.toContain("/account");
    expect(links(myTeams)).not.toContain("/credits-editor");

    const serviceOnly = getMoreSections({
      loginState: "success",
      sessionKind: "human",
      access: "none",
      permissions: { teams: "none", services: "view" },
      canViewTeams: false,
      canViewServices: true,
    }, web);
    expect(links(serviceOnly)).toContain("/current-service/view");
    expect(links(serviceOnly)).not.toContain("/current-service");
    const serviceOnlyLinks = serviceOnly.flatMap((section) => section.links);
    expect(serviceOnlyLinks.some(({ label }) => label === "Services")).toBe(true);
    expect(serviceOnlyLinks.some(({ label }) => label === "Teams")).toBe(false);
    expect(serviceOnlyLinks.some(({ label }) => label === "Scheduling")).toBe(false);
    expect(serviceOnlyLinks.some(({ label }) => label === "My Teams")).toBe(true);
  });

  it("does not expose church management to guests or workstations", () => {
    expect(links(getMoreSections({ loginState: "guest", sessionKind: null, access: "full" }, web)))
      .not.toContain("/account");
    expect(links(getMoreSections({ loginState: "success", sessionKind: "workstation", role: "admin", access: "full" }, web)))
      .not.toContain("/account");
  });

  it("omits unsupported controllers and resources while preserving My Teams", () => {
    const limited = { ...web, presentationController: false, overlayController: false, auxiliaryControllers: false, resourceManagement: false, servicePlans: false };
    const destinations = links(getMoreSections({
      loginState: "success",
      sessionKind: "human",
      role: "volunteer",
      access: "none",
      canViewTeams: false,
      canViewServices: false,
    }, limited));
    expect(destinations).toEqual(["/teams-and-services/groups", "/my-schedule", "/support", "/privacy", "/terms"]);
  });
});
