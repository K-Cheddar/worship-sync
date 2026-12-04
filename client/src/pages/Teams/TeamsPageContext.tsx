import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTeamsPageState } from "./hooks/useTeamsPageState";
import { useTeamsDomainResources } from "./hooks/useTeamsDomainResources";
import type {
  ServicePlanTemplateRemovedEvent,
  ServicePlanTemplatesInvalidatedEvent,
  ServicePlanTemplateUpdatedEvent,
} from "./hooks/useTeamsLiveSync";
import { useChurchServiceTimeZone } from "../../context/churchServiceTimeZone";
import { CurrentMemberIdentityProvider } from "./components/CurrentUserMemberIndicator";
import { GlobalInfoContext } from "../../context/globalInfo";
import { useServicePlanLiveSync, type ServicePlanStreamEvent } from "../Services/useServicePlanLiveSync";

export type TeamsPageState = ReturnType<typeof useTeamsPageState> &
  ReturnType<typeof useTeamsDomainResources> & {
    serviceTimeZone: string;
    serviceTimeZoneStatus: "loading" | "ready" | "error";
  servicesAuthorizationFresh: boolean;
  servicesAuthorizationLeaseKnown: boolean;
  };

const TeamsPageContext = createContext<TeamsPageState | null>(null);

export const TeamsPageProvider = ({ children }: { children: ReactNode }) => {
  const authContext = useContext(GlobalInfoContext);
  const churchTimeZone = useChurchServiceTimeZone();
  const serviceTimeZone = churchTimeZone.timeZone || "";
  const domainResources = useTeamsDomainResources();
  const templatesLoaded = domainResources.templates.loaded;
  const refreshTemplates = domainResources.templates.refresh;
  const { remove: removeTemplate } = domainResources.templates;
  const onTemplateEvent = useCallback((
    event: ServicePlanTemplateUpdatedEvent | ServicePlanTemplateRemovedEvent | ServicePlanTemplatesInvalidatedEvent,
  ): Promise<boolean> | boolean => {
    if (
      event.type === "service-plan-template-updated" ||
      event.type === "service-plan-templates-invalidated"
    ) {
      if (templatesLoaded || domainResources.templates.loading) {
        return refreshTemplates().then(() => true).catch((error: unknown) => {
          console.error("Could not refresh service plan templates.", error);
          return false;
        });
      }
      return true;
    } else {
      removeTemplate(event.templateId);
      return true;
    }
  }, [domainResources.templates.loading, refreshTemplates, removeTemplate, templatesLoaded]);
  const pageState = useTeamsPageState(onTemplateEvent);
  const refreshServicePlanSummaries = pageState.refreshServicePlanSummaries;
  const clearServicePlanSummariesForAuthorization = pageState.clearServicePlanSummariesForAuthorization;
  const handleServicesStreamEvent = useCallback(async (event: ServicePlanStreamEvent) => {
    if (event.type === "access-revoked" || event.type === "authorization-expired") {
      clearServicePlanSummariesForAuthorization();
      return true;
    }
    if (event.type === "service-plans-invalidated") {
      return await refreshServicePlanSummaries();
    }
    if (event.type === "service-plan-templates-invalidated") {
      if (!templatesLoaded && !domainResources.templates.loading) return true;
      try {
        await refreshTemplates();
        return true;
      } catch (error) {
        console.error("Could not reconcile service plan templates.", error);
        return false;
      }
    }
    return true;
  }, [clearServicePlanSummariesForAuthorization, domainResources.templates.loading, refreshServicePlanSummaries, refreshTemplates, templatesLoaded]);
  const servicesLiveSync = useServicePlanLiveSync(
    authContext?.churchId,
    handleServicesStreamEvent,
    Boolean(authContext?.canViewServices),
  );
  const servicesAuthorizationWasFreshRef = useRef(false);
  useEffect(() => {
    if (
      servicesLiveSync.authorizationFresh &&
      !servicesAuthorizationWasFreshRef.current &&
      !pageState.servicePlanSummariesLoaded
    ) {
      void refreshServicePlanSummaries();
    }
    servicesAuthorizationWasFreshRef.current = servicesLiveSync.authorizationFresh;
  }, [pageState.servicePlanSummariesLoaded, refreshServicePlanSummaries, servicesLiveSync.authorizationFresh]);
  const value = useMemo(() => ({
    ...pageState,
    ...domainResources,
    servicesAuthorizationFresh: servicesLiveSync.authorizationFresh,
    servicesAuthorizationLeaseKnown: servicesLiveSync.authorizationLeaseKnown,
    serviceTimeZone,
    serviceTimeZoneStatus: churchTimeZone.status,
  }), [churchTimeZone.status, domainResources, pageState, serviceTimeZone, servicesLiveSync.authorizationFresh, servicesLiveSync.authorizationLeaseKnown]);

  return (
    <CurrentMemberIdentityProvider memberId={pageState.selfMemberId}>
      <TeamsPageContext.Provider value={value}>
        {children}
      </TeamsPageContext.Provider>
    </CurrentMemberIdentityProvider>
  );
};

export const useTeamsPage = () => {
  const context = useContext(TeamsPageContext);
  if (!context) {
    throw new Error("useTeamsPage must be used within TeamsPageProvider.");
  }
  return context;
};
