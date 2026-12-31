import { useState } from "react";
import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import type { MyScheduleServing } from "../api/auth";
import Button from "./Button/Button";
import Icon from "./Icon/Icon";
import { cn } from "../utils/cnHelper";
import type { AssignmentResponseAttempt } from "../hooks/useMyAssignmentResponses";

type AssignmentResponse = "pending" | "accepted" | "declined";

const RESPONSE_CHIP: Record<Exclude<AssignmentResponse, "pending">, { label: string; className: string; icon: typeof Check }> = {
  accepted: { label: "Accepted", className: "bg-emerald-500/10 text-emerald-200", icon: Check },
  declined: { label: "Declined", className: "bg-red-700 text-white", icon: X },
};

/** Shared assignment status and response controls for My Schedule and Home. */
const AssignmentResponseRow = ({
  slot,
  disabled,
  isPast = false,
  stacked = false,
  compact = false,
  contextLabel,
  responseAttempt,
  onRespond,
  onRetryResponse,
}: {
  slot: MyScheduleServing;
  disabled: boolean;
  isPast?: boolean;
  stacked?: boolean;
  compact?: boolean;
  contextLabel?: string;
  responseAttempt?: AssignmentResponseAttempt;
  onRespond?: (slot: MyScheduleServing, response: "accepted" | "declined") => Promise<boolean>;
  onRetryResponse?: () => Promise<boolean>;
}) => {
  const response: AssignmentResponse = slot.response || "pending";
  const answered = response !== "pending";
  const chip = answered ? RESPONSE_CHIP[response] : null;
  const role = [slot.positionName, slot.teamName].filter(Boolean).join(" · ");
  const accessibleRole = [role || "this assignment", contextLabel ? `for ${contextLabel}` : ""].filter(Boolean).join(" ");
  const [changing, setChanging] = useState(false);
  const showChoices = Boolean(onRespond) && !responseAttempt && slot.isPrimary && ((!answered && !isPast) || changing);
  const attemptedVerb = responseAttempt?.response === "accepted" ? "accept" : "decline";
  const currentResponseLabel = responseAttempt?.currentResponse === "accepted" ? "Accepted"
    : responseAttempt?.currentResponse === "declined" ? "Declined" : "Awaiting response";

  let answerStatus: ReactNode = null;
  if (slot.isPrimary && chip) {
    answerStatus = (
      <span className={cn("inline-flex w-fit shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", chip.className)}>
        <Icon svg={chip.icon} size="xs" />
        {chip.label}
      </span>
    );
  } else if (slot.isPrimary && isPast) {
    answerStatus = <span className="shrink-0 text-[11px] text-gray-400">No response recorded</span>;
  } else if (slot.isPrimary) {
    answerStatus = <span className="shrink-0 text-[11px] font-medium text-amber-200">Awaiting response</span>;
  } else {
    answerStatus = <span className="shrink-0 text-[11px] text-gray-400">Shadow assignment</span>;
  }

  const choose = async (next: "accepted" | "declined") => {
    if (!onRespond) return;
    setChanging(true);
    if (await onRespond(slot, next)) setChanging(false);
  };

  return (
    <div className={cn(
      "grid min-w-0 gap-1.5 rounded-lg border border-gray-700/60 bg-gray-950/25",
      compact ? "p-1.5" : "p-2.5 md:px-3",
      stacked ? "grid-cols-1" : "md:grid-cols-[minmax(0,1fr)_auto] md:items-center",
    )}>
      <div className="min-w-0">
        {slot.teamName ? <span className="block truncate text-[10px] font-medium leading-tight text-gray-400" title={slot.teamName}>{slot.teamName}</span> : null}
        <span className="block min-w-0 whitespace-normal break-words text-[13px] font-medium leading-snug text-gray-100 sm:text-sm" title={slot.positionName || role}>
          {slot.positionName || "Your assignment"}
        </span>
      </div>

      <div className={cn("flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5", !stacked && "md:justify-start")}>
        {answerStatus}
        {responseAttempt?.status === "saving" ? (
          <span role="status" className="ml-auto shrink-0 text-xs text-gray-300">Saving…</span>
        ) : responseAttempt?.status === "checking" ? (
          <span role="status" className="ml-auto shrink-0 text-xs text-gray-300">Checking saved response…</span>
        ) : showChoices ? (
          <div className={cn("ml-auto grid w-full grid-cols-2 gap-2", !stacked && "max-md:ml-0 md:ml-0 md:flex md:w-auto md:shrink-0", stacked && "ml-0")}>
            <Button
              type="button"
              variant="none"
              svg={Check}
              iconSize="sm"
              className="min-h-[32px] min-w-0 w-full justify-center rounded-md bg-emerald-700 px-2.5 text-xs font-semibold text-white hover:bg-emerald-600 max-[1023px]:!min-h-[44px] min-[1024px]:w-auto"
              disabled={disabled}
              aria-label={`Accept ${accessibleRole}`}
              onClick={() => void choose("accepted")}
            >
              Accept
            </Button>
            <Button
              type="button"
              variant="none"
              svg={X}
              iconSize="sm"
              className="min-h-[32px] min-w-0 w-full justify-center rounded-md bg-red-700 px-2.5 text-xs font-semibold text-white hover:bg-red-600 max-[1023px]:!min-h-[44px] min-[1024px]:w-auto"
              disabled={disabled}
              aria-label={`Decline ${accessibleRole}`}
              onClick={() => void choose("declined")}
            >
              Decline
            </Button>
          </div>
        ) : responseAttempt?.status !== "unverified" && answered && !isPast && onRespond ? (
          <Button
            type="button"
            variant="textLink"
            className="ml-auto inline-flex min-h-[32px] max-[1023px]:min-h-[44px] shrink-0 items-center px-1 py-1 text-xs text-gray-300 underline underline-offset-2 hover:text-white sm:px-0 sm:py-0"
            disabled={disabled}
            aria-label={`Change your response for ${accessibleRole}`}
            onClick={() => setChanging(true)}
          >
            Change response
          </Button>
        ) : null}
      </div>

      {responseAttempt?.status === "unverified" ? (
        <div className="mt-1 flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-gray-700/70 pt-1.5">
          <p className="min-w-0 flex-1 text-xs text-amber-200" role="status" aria-live="polite">
            {responseAttempt.outcome === "different" && responseAttempt.currentResponse
              ? `Your response is currently ${currentResponseLabel}. We did not change it to ${attemptedVerb}.`
              : responseAttempt.outcome === "removed"
                ? "This assignment was removed. Your response was not confirmed."
                : responseAttempt.outcome === "reassigned"
                  ? "This assignment moved to another schedule. Your response was not confirmed."
                  : "Couldn't confirm your response. It will not be submitted again automatically."}
          </p>
          <Button
            type="button"
            variant="textLink"
            className="ml-auto inline-flex min-h-[32px] max-[1023px]:min-h-[44px] shrink-0 items-center px-1 py-1 text-xs text-amber-200 underline underline-offset-2 hover:text-white sm:py-0"
            disabled={disabled}
            aria-label={`Retry refresh for your response to ${accessibleRole}`}
            onClick={() => { void onRetryResponse?.().then((confirmed) => { if (confirmed) setChanging(false); }); }}
          >
            Retry refresh
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export default AssignmentResponseRow;
