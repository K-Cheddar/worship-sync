import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarPlus, ExternalLink, LoaderCircle, Music2, RotateCw } from "lucide-react";
import Button from "../../components/Button/Button";
import Modal from "../../components/Modal/Modal";
import Select from "../../components/Select/Select";
import { GlobalInfoContext } from "../../context/globalInfo";
import { getServicePlan, listServicePlans, saveServicePlan } from "../../api/auth";
import type { DBItem } from "../../types";
import type { ServicePlan, ServicePlanSummary } from "../../types/servicePlan";
import { formatHomeServiceDate } from "../home/homeDashboard";
import {
  attachSongToServicePlan,
  createServicePlanSongAttachmentIntent,
  type ServicePlanSongAttachmentIntent,
} from "./servicePlanSongQuickAttach";

type PlanAttachmentDestination = {
  churchId: string;
  planKey: string;
  planName: string;
  date: string;
};

type PlanListState = {
  ownerKey: string;
  status: "loading" | "ready" | "error";
  plans: ServicePlanSummary[];
  error: string;
};

type SelectedPlanState = {
  ownerKey: string;
  planKey: string;
  status: "loading" | "ready" | "error";
  plan: ServicePlan | null;
  sectionId: string;
  error: string;
};

type AddSongToServicePlanDialogProps = {
  song: DBItem | null;
  onClose: () => void;
  onAttached: (destination: PlanAttachmentDestination) => void;
};

const EMPTY_SERVICE_PLAN_SUMMARIES: ServicePlanSummary[] = [];

const getPlanTimestamp = (plan: Pick<ServicePlanSummary, "startsAt" | "date">) => {
  if (plan.startsAt) {
    const startsAt = Date.parse(plan.startsAt);
    if (Number.isFinite(startsAt)) return startsAt;
  }
  const date = Date.parse(`${plan.date}T12:00:00.000Z`);
  return Number.isFinite(date) ? date : 0;
};

const formatPlanDate = (plan: Pick<ServicePlanSummary, "startsAt" | "date">) => {
  const date = plan.date || plan.startsAt?.slice(0, 10) || "";
  const year = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `, ${date.slice(0, 4)}` : "";
  return `${formatHomeServiceDate(date)}${year}`;
};

const sortPlansUpcomingFirst = (plans: ServicePlanSummary[]) => {
  const now = Date.now();
  return [...plans].sort((left, right) => {
    const leftTime = getPlanTimestamp(left);
    const rightTime = getPlanTimestamp(right);
    const leftUpcoming = leftTime >= now;
    const rightUpcoming = rightTime >= now;
    if (leftUpcoming !== rightUpcoming) return leftUpcoming ? -1 : 1;
    return leftUpcoming ? leftTime - rightTime : rightTime - leftTime;
  });
};

const createId = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

const getDefaultSectionId = (plan: ServicePlan) => {
  const namedSongsSection = plan.sections.find((section) => /song|music/i.test(section.name));
  return namedSongsSection?.id || plan.sections[0]?.id || "";
};

const AddSongToServicePlanDialog = ({
  song,
  onClose,
  onAttached,
}: AddSongToServicePlanDialogProps) => {
  const globalInfo = useContext(GlobalInfoContext);
  const navigate = useNavigate();
  const churchId = globalInfo?.churchId || "";
  const userId = globalInfo?.userId || "";
  const hostId = globalInfo?.hostId || "";
  const sessionKind = globalInfo?.sessionKind || "";
  const loginState = globalInfo?.loginState || "";
  const database = globalInfo?.database || "";
  const canEditServices = Boolean(globalInfo?.canEditServices);
  const ownerKey = JSON.stringify([
    churchId,
    userId,
    hostId,
    sessionKind,
    loginState,
    database,
    globalInfo?.role || "",
    globalInfo?.permissions?.services || "",
  ]);
  const dialogStateKey = JSON.stringify([ownerKey, song?._id || ""]);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const churchIdRef = useRef(churchId);
  churchIdRef.current = churchId;
  const canEditServicesRef = useRef(canEditServices);
  canEditServicesRef.current = canEditServices;
  const mountedRef = useRef(false);
  const listRequestIdRef = useRef(0);
  const planRequestIdRef = useRef(0);
  const attachmentIntentRef = useRef<ServicePlanSongAttachmentIntent | null>(null);

  const [planList, setPlanList] = useState<PlanListState>({
    ownerKey: "",
    status: "loading",
    plans: [],
    error: "",
  });
  const [selectedPlan, setSelectedPlan] = useState<SelectedPlanState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [attachmentIntent, setAttachmentIntent] = useState<ServicePlanSongAttachmentIntent | null>(null);
  const [attachedDestination, setAttachedDestination] = useState<{
    ownerKey: string;
    destination: PlanAttachmentDestination;
  } | null>(null);
  const isOpen = Boolean(song);
  const currentPlanList = planList.ownerKey === dialogStateKey ? planList : null;
  const visiblePlans = currentPlanList?.status === "ready"
    ? currentPlanList.plans
    : EMPTY_SERVICE_PLAN_SUMMARIES;
  const currentSelectedPlan = selectedPlan?.ownerKey === dialogStateKey ? selectedPlan : null;
  const currentAttachedDestination = attachedDestination?.ownerKey === dialogStateKey
    ? attachedDestination.destination
    : null;
  const selectedPlanSummary = visiblePlans.find((plan) => plan.planKey === currentSelectedPlan?.planKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listRequestIdRef.current += 1;
      planRequestIdRef.current += 1;
    };
  }, []);

  const loadSelectedPlan = useCallback(async (planKey: string, requestId: number, requestedOwnerKey = ownerKey) => {
    if (!churchId || !canEditServices) return;
    setAttachmentError("");
    try {
      const result = await getServicePlan(churchId, planKey);
      if (!mountedRef.current || requestId !== planRequestIdRef.current ||
        ownerKeyRef.current !== requestedOwnerKey || churchIdRef.current !== churchId) return;
      const plan = result.servicePlan;
      if (!plan || plan.planKey !== planKey || plan.churchId !== churchId) {
        setSelectedPlan({
          ownerKey: dialogStateKey,
          planKey,
          status: "error",
          plan: null,
          sectionId: "",
          error: "This plan is no longer available. Choose another plan.",
        });
        return;
      }
      setSelectedPlan({
        ownerKey: dialogStateKey,
        planKey,
        status: "ready",
        plan,
        sectionId: getDefaultSectionId(plan),
        error: "",
      });
    } catch (error) {
      if (!mountedRef.current || requestId !== planRequestIdRef.current || ownerKeyRef.current !== requestedOwnerKey) return;
      setSelectedPlan({
        ownerKey: dialogStateKey,
        planKey,
        status: "error",
        plan: null,
        sectionId: "",
        error: typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline. Reconnect to load the current plan."
          : error instanceof Error
            ? error.message
            : "This plan could not be loaded.",
      });
    }
  }, [canEditServices, churchId, dialogStateKey, ownerKey]);

  useEffect(() => {
    if (!isOpen) {
      listRequestIdRef.current += 1;
      planRequestIdRef.current += 1;
      setPlanList({ ownerKey: dialogStateKey, status: "loading", plans: [], error: "" });
      setSelectedPlan(null);
      setIsSaving(false);
      setAttachmentError("");
      setAttachmentIntent(null);
      setAttachedDestination(null);
      attachmentIntentRef.current = null;
      return undefined;
    }

    const requestId = ++listRequestIdRef.current;
    setPlanList({ ownerKey: dialogStateKey, status: "loading", plans: [], error: "" });
    setSelectedPlan(null);
    setIsSaving(false);
    setAttachmentError("");
    setAttachmentIntent(null);
    setAttachedDestination(null);
    attachmentIntentRef.current = null;

    if (!canEditServices || !churchId) {
      setPlanList({
        ownerKey: dialogStateKey,
        status: "error",
        plans: [],
        error: "You no longer have permission to edit service plans.",
      });
      return undefined;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setPlanList({
        ownerKey: dialogStateKey,
        status: "error",
        plans: [],
        error: "You're offline. Reconnect to choose a service plan.",
      });
      return undefined;
    }

    void listServicePlans(churchId).then((response) => {
      if (!mountedRef.current || requestId !== listRequestIdRef.current || ownerKeyRef.current !== ownerKey) return;
      setPlanList({
        ownerKey: dialogStateKey,
        status: "ready",
        plans: sortPlansUpcomingFirst(response.servicePlans),
        error: "",
      });
    }).catch((error: unknown) => {
      if (!mountedRef.current || requestId !== listRequestIdRef.current || ownerKeyRef.current !== ownerKey) return;
      setPlanList({
        ownerKey: dialogStateKey,
        status: "error",
        plans: [],
        error: typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline. Reconnect to choose a service plan."
          : error instanceof Error
            ? error.message
            : "Service plans are unavailable right now.",
      });
    });

    return () => {
      if (listRequestIdRef.current === requestId) listRequestIdRef.current += 1;
    };
  }, [canEditServices, churchId, dialogStateKey, isOpen, ownerKey]);

  useEffect(() => {
    if (!isOpen || currentPlanList?.status !== "ready" || visiblePlans.length === 0 || currentSelectedPlan) return;
    const firstPlan = visiblePlans[0];
    const requestId = ++planRequestIdRef.current;
    const selected = {
      ownerKey: dialogStateKey,
      planKey: firstPlan.planKey,
      status: "loading" as const,
      plan: null,
      sectionId: "",
      error: "",
    };
    setSelectedPlan(selected);
    void loadSelectedPlan(firstPlan.planKey, requestId, ownerKey);
  }, [currentPlanList?.status, currentSelectedPlan, dialogStateKey, isOpen, loadSelectedPlan, ownerKey, visiblePlans]);

  const isOwnerCurrent = () => ownerKeyRef.current === ownerKey &&
    churchIdRef.current === churchId &&
    canEditServicesRef.current;

  const choosePlan = (planKey: string) => {
    if (!planKey || !churchId || !canEditServices) return;
    attachmentIntentRef.current = null;
    setAttachmentIntent(null);
    setAttachmentError("");
    const requestId = ++planRequestIdRef.current;
    setSelectedPlan({
      ownerKey: dialogStateKey,
      planKey,
      status: "loading",
      plan: null,
      sectionId: "",
      error: "",
    });
    void loadSelectedPlan(planKey, requestId);
  };

  const chooseSection = (sectionId: string) => {
    if (!currentSelectedPlan) return;
    attachmentIntentRef.current = null;
    setAttachmentIntent(null);
    setAttachmentError("");
    setSelectedPlan({ ...currentSelectedPlan, sectionId });
  };

  const retryPlanLoad = () => {
    if (!currentSelectedPlan) return;
    const requestId = ++planRequestIdRef.current;
    setSelectedPlan({ ...currentSelectedPlan, status: "loading", error: "" });
    void loadSelectedPlan(currentSelectedPlan.planKey, requestId);
  };

  const saveAttachment = async () => {
    const plan = currentSelectedPlan?.plan;
    if (!song || !plan || !selectedPlanSummary || !canEditServices || isSaving) return;
    if (plan.sections.length && !plan.sections.some((section) => section.id === currentSelectedPlan.sectionId)) {
      setAttachmentError("This section changed while you were choosing a destination. Reload the plan and try again.");
      return;
    }
    if (!isOwnerCurrent()) {
      setAttachmentError("Your account or church changed. Reopen the song to attach it.");
      return;
    }

    const currentIntent = attachmentIntentRef.current &&
      attachmentIntentRef.current.churchId === churchId &&
      attachmentIntentRef.current.planKey === plan.planKey &&
      attachmentIntentRef.current.sectionId === currentSelectedPlan.sectionId
      ? attachmentIntentRef.current
      : createServicePlanSongAttachmentIntent(churchId, plan.planKey, currentSelectedPlan.sectionId, createId);
    attachmentIntentRef.current = currentIntent;
    setAttachmentIntent(currentIntent);
    setIsSaving(true);
    setAttachmentError("");
    try {
      const savedPlan = await attachSongToServicePlan(song, currentIntent, {
        isOwnerCurrent,
        loadPlan: getServicePlan,
        savePlan: saveServicePlan,
      });
      if (!mountedRef.current || !isOwnerCurrent()) return;
      const destination = {
        churchId,
        planKey: savedPlan.planKey,
        planName: savedPlan.name,
        date: savedPlan.date,
      };
      setAttachedDestination({ ownerKey: dialogStateKey, destination });
      onAttached(destination);
    } catch (error) {
      if (!mountedRef.current || !isOwnerCurrent()) return;
      setAttachmentError(error instanceof Error
        ? error.message
        : "The song could not be attached. Try again.");
    } finally {
      if (mountedRef.current && ownerKeyRef.current === ownerKey) setIsSaving(false);
    }
  };

  const planOptions = visiblePlans.map((plan) => ({
    value: plan.planKey,
    label: `${plan.name || "Service"} · ${formatPlanDate(plan)}`,
  }));
  const sectionOptions = currentSelectedPlan?.plan?.sections.map((section) => ({
    value: section.id,
    label: section.name,
  })) ?? [];
  const selectedPlanLoading = currentSelectedPlan?.status === "loading";
  const selectedPlanReady = currentSelectedPlan?.status === "ready" && currentSelectedPlan.plan;
  const canSave = Boolean(
    canEditServices && song?.type === "song" && selectedPlanReady &&
    (currentSelectedPlan?.plan?.sections.length === 0 || currentSelectedPlan?.sectionId),
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={song ? `Add ${song.name} to a service plan` : "Add song to a service plan"}
      size="lg"
      busy={isSaving}
      description="Choose an existing service plan and section. The song is added to the plan only; it is not sent live or added to a presentation outline."
      contentClassName="scrollbar-variable"
    >
      {currentAttachedDestination ? (
        <div className="flex flex-col gap-5">
          <div className="rounded-lg border border-emerald-300/30 bg-emerald-500/10 px-4 py-5" role="status" aria-live="polite">
            <p className="font-semibold text-emerald-100">Song added to the service plan</p>
            <p className="mt-1 text-sm text-gray-200">
              {song?.name} was added to {currentAttachedDestination.planName} on {formatPlanDate({ date: currentAttachedDestination.date })}.
            </p>
            <p className="mt-2 text-xs text-gray-400">This changed the plan only. Nothing was sent live or added to a presentation outline.</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="tertiary" className="min-h-11" onClick={onClose}>
              Done
            </Button>
            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              svg={ExternalLink}
              onClick={() => {
                onClose();
                navigate("/teams-and-services/services", {
                  state: {
                    openServicePlan: {
                      churchId: currentAttachedDestination.churchId,
                      planKey: currentAttachedDestination.planKey,
                    },
                  },
                });
              }}
            >
              Open service plan
            </Button>
          </div>
        </div>
      ) : (
      <div className="flex flex-col gap-5">
        <p className="text-sm text-gray-300">
          Choose where <span className="font-medium text-white">{song?.name}</span> should appear. This adds a new item to the selected section.
        </p>

        {!canEditServices ? (
          <p className="rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
            You no longer have permission to edit service plans.
          </p>
        ) : currentPlanList?.status === "loading" || !currentPlanList ? (
          <p className="flex items-center gap-2 py-4 text-sm text-gray-300" role="status">
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Loading service plans…
          </p>
        ) : currentPlanList.status === "error" ? (
          <div className="space-y-3">
            <p className="text-sm text-amber-100" role="alert">{currentPlanList.error}</p>
            <Button type="button" variant="tertiary" className="min-h-11" svg={RotateCw} onClick={() => {
              setPlanList({ ownerKey: dialogStateKey, status: "loading", plans: [], error: "" });
              setSelectedPlan(null);
            }}>
              Retry loading plans
            </Button>
          </div>
        ) : currentPlanList.plans.length === 0 ? (
          <p className="rounded-md border border-gray-700 bg-gray-900/60 px-3 py-4 text-sm text-gray-300" role="status">
            No saved service plans are available. Create a plan first, then return to add this song.
          </p>
        ) : (
          <>
            <Select
              id="add-song-service-plan"
              label="Service plan"
              value={currentSelectedPlan?.planKey || ""}
              onChange={choosePlan}
              options={planOptions}
              placeholder="Choose a service plan"
              disabled={isSaving || currentPlanList.status !== "ready"}
              contentBackgroundColor="bg-gray-800"
              contentTextColor="text-white"
              aria-describedby="add-song-plan-help"
            />
            <p id="add-song-plan-help" className="-mt-4 text-xs text-gray-400">
              Plans are listed by upcoming date first. Each option includes the service name and date.
            </p>

            {selectedPlanLoading ? (
              <p className="flex items-center gap-2 py-2 text-sm text-gray-300" role="status">
                <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                Loading the current plan…
              </p>
            ) : null}
            {selectedPlanReady && currentSelectedPlan?.plan?.sections.length ? (
              <Select
                id="add-song-service-plan-section"
                label="Add to section"
                value={currentSelectedPlan.sectionId}
                onChange={chooseSection}
                options={sectionOptions}
                disabled={isSaving}
                contentBackgroundColor="bg-gray-800"
                contentTextColor="text-white"
              />
            ) : null}
            {selectedPlanReady && currentSelectedPlan?.plan?.sections.length === 0 ? (
              <p className="rounded-md border border-gray-700 bg-gray-900/60 px-3 py-3 text-sm text-gray-300" role="status">
                This plan has no sections yet. A <span className="font-medium text-white">Service</span> section will be created for this song.
              </p>
            ) : null}
            {currentSelectedPlan?.status === "error" ? (
              <div className="space-y-3">
                <p className="text-sm text-amber-100" role="alert">{currentSelectedPlan.error}</p>
                <Button type="button" variant="tertiary" className="min-h-11" svg={RotateCw} onClick={retryPlanLoad}>
                  Reload plan
                </Button>
              </div>
            ) : null}
          </>
        )}

        {attachmentError ? (
          <div className="space-y-3">
            <p className="rounded-md border border-red-300/30 bg-red-500/10 px-3 py-2 text-sm text-red-100" role="alert">
              {attachmentError} If you retry, WorshipSync checks whether this same song item was already saved.
            </p>
            <Button type="button" variant="tertiary" className="min-h-11" svg={RotateCw} disabled={isSaving || !currentSelectedPlan?.plan} onClick={retryPlanLoad}>
              Reload current plan
            </Button>
          </div>
        ) : null}

        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-700 bg-gray-800 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <p className="flex min-w-0 flex-1 items-start gap-2 text-xs text-gray-400">
            <Music2 className="mt-0.5 size-4 shrink-0 text-cyan-300" aria-hidden="true" />
            {currentSelectedPlan?.plan?.date ? (
              <span>{formatPlanDate({ date: currentSelectedPlan.plan.date, startsAt: currentSelectedPlan.plan.startsAt })}</span>
            ) : (
              <span>Existing song reference. Nothing is sent live.</span>
            )}
          </p>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="tertiary" className="min-h-11" disabled={isSaving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              svg={isSaving ? LoaderCircle : CalendarPlus}
              disabled={!canSave || isSaving}
              onClick={() => void saveAttachment()}
              aria-busy={isSaving || undefined}
            >
              {isSaving ? "Adding song…" : attachmentError && attachmentIntent ? "Retry attach" : "Add to plan"}
            </Button>
          </div>
        </div>
      </div>
      )}
    </Modal>
  );
};

export type { PlanAttachmentDestination };
export default AddSongToServicePlanDialog;
