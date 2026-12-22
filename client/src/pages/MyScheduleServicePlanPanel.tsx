import { useMemo } from "react";
import { useChat } from "../chat/ChatContext";
import Button from "../components/Button/Button";
import Spinner from "../components/Spinner/Spinner";
import { useSelector } from "../hooks";
import type { MyScheduleOccurrence, MySchedulePlan } from "../api/auth";
import { usePublicServiceFlow } from "../services/usePublicServiceFlow";
import { buildMyScheduleServiceFlowSnapshot } from "./buildMyScheduleServiceFlowSnapshot";
import { shareIdFromPublicServiceUrl } from "./shareIdFromPublicServiceUrl";
import ServicePublicView from "./ServicePublicView";

type MyScheduleServicePlanPanelProps = {
  occurrence: MyScheduleOccurrence;
  scheduleLoadStatus: "pending" | "ready" | "failed";
  plan: MySchedulePlan | null;
  churchName?: string;
  churchLogoUrl?: string;
  timeZone?: string;
  onRetry?: () => void;
};

/**
 * Service plan tab on My Schedule. Always uses the detailed (team) public view:
 * live share snapshot when links are enabled, otherwise the same detailed chrome
 * from the stripped plan already on the assignment payload.
 */
const MyScheduleServicePlanPanel = ({
  occurrence,
  scheduleLoadStatus,
  plan,
  churchName = "",
  churchLogoUrl = "",
  timeZone,
  onRetry,
}: MyScheduleServicePlanPanelProps) => {
  const chat = useChat();
  const churchTimeZone = timeZone || chat?.context?.timeZone || "UTC";
  // Prefer the detailed/team public token — never the simple/general link.
  const scrollbarWidth = useSelector(
    (state) => state.undoable.present.preferences.scrollbarWidth,
  );
  const shareId = useMemo(() => {
    const teamUrl = plan?.publicUrls?.team || "";
    return plan?.published ? shareIdFromPublicServiceUrl(teamUrl) : "";
  }, [plan?.published, plan?.publicUrls?.team]);

  const { snapshot, error, loading, connection, refresh } =
    usePublicServiceFlow(shareId);

  const staticSnapshot = useMemo(() => {
    if (!plan) return null;
    return buildMyScheduleServiceFlowSnapshot({
      occurrence,
      plan,
      churchName,
      churchLogoUrl,
      timeZone: churchTimeZone,
    });
  }, [churchLogoUrl, churchName, churchTimeZone, occurrence, plan]);

  if ((!plan && scheduleLoadStatus === "pending") || (shareId && loading && !snapshot)) {
    return (
      <div className="flex items-center gap-3 py-8 text-sm text-neutral-300" role="status">
        <Spinner width="20px" borderWidth="3px" /> Loading service plan…
      </div>
    );
  }

  if (!staticSnapshot) {
    return (
      <p className="text-sm text-gray-400">
        {scheduleLoadStatus === "failed"
          ? "Could not check for a service plan. Retry My Schedule."
          : "No order of service is set for this date yet."}
      {scheduleLoadStatus === "failed" && onRetry ? (
        <Button type="button" variant="textLink" className="ml-2 underline" onClick={onRetry}>Retry</Button>
      ) : null}
      </p>
    );
  }

  const current = (shareId && snapshot) || staticSnapshot;
  const hasItems = current.service.sections.some((section) => section.items.length);
  if (!hasItems && !(shareId && error)) {
    return <p className="text-sm text-gray-400">This service plan has no items yet.</p>;
  }

  return (
    <>
      {shareId && error && (!snapshot || !hasItems) ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-amber-200">
          Could not load the latest service plan.
          <Button variant="secondary" onClick={() => void refresh(true)}>Retry</Button>
        </div>
      ) : null}
      {hasItems ? (
        <ServicePublicView
          scrollbarWidth={scrollbarWidth}
          snapshot={current}
          connection={snapshot ? connection : undefined}
          error={snapshot ? error : undefined}
          embedded
          hideServiceIdentity
          onRefresh={snapshot ? () => void refresh() : undefined}
        />
      ) : null}
    </>
  );
};

export default MyScheduleServicePlanPanel;
