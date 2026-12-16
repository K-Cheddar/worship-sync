import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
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
  findServicePlanSongAttachment,
  ServicePlanSongAttachmentError,
  type ServicePlanSongAttachmentDestination,
  type ServicePlanSongAttachmentIntent,
} from "./servicePlanSongQuickAttach";
import {
  clearServicePlanSongAttachmentRecovery,
  findLatestServicePlanSongAttachmentRecovery,
  readServicePlanSongAttachmentRecovery,
  saveServicePlanSongAttachmentRecovery,
  type ServicePlanSongAttachmentRecovery,
  type PersistedServicePlanSongAttachmentRecovery,
  type ServicePlanSongAttachmentRecoveryStatus,
} from "./servicePlanSongAttachmentRecovery";

type PlanAttachmentDestination = {
  churchId: string;
  planKey: string;
  planName: string;
  date: string;
  sectionName: string;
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
  destinationKind: ServicePlanSongAttachmentDestination["kind"] | null;
  destinationInvalidated: boolean;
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

const destinationsMatch = (
  left: ServicePlanSongAttachmentDestination | null | undefined,
  right: ServicePlanSongAttachmentDestination,
) => Boolean(left && left.kind === right.kind && left.sectionId === right.sectionId);

const AddSongToServicePlanDialog = ({
  song,
  onClose,
  onAttached,
}: AddSongToServicePlanDialogProps) => {
  const globalInfo = useContext(GlobalInfoContext);
  const navigate = useNavigate();
  const location = useLocation();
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
    canEditServices,
  ]);
  const isOpen = Boolean(song) && location.pathname === "/song-library";
  const dialogSessionKey = JSON.stringify([
    ownerKey,
    song?._id || "",
    isOpen,
    location.key,
    location.pathname,
  ]);
  const sessionGenerationRef = useRef(0);
  const dialogSessionKeyRef = useRef(dialogSessionKey);
  if (dialogSessionKeyRef.current !== dialogSessionKey) {
    dialogSessionKeyRef.current = dialogSessionKey;
    sessionGenerationRef.current += 1;
  }
  const sessionId = sessionGenerationRef.current;
  const dialogStateKey = JSON.stringify([dialogSessionKey, sessionId]);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const churchIdRef = useRef(churchId);
  churchIdRef.current = churchId;
  const canEditServicesRef = useRef(canEditServices);
  canEditServicesRef.current = canEditServices;
  const dialogStateKeyRef = useRef(dialogStateKey);
  dialogStateKeyRef.current = dialogStateKey;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const mountedRef = useRef(false);
  const listRequestIdRef = useRef(0);
  const planRequestIdRef = useRef(0);
  const listInFlightRef = useRef<{ sessionId: number; requestId: number } | null>(null);
  const activeSaveRef = useRef<{ sessionId: number; operationId: string } | null>(null);
  const attachmentIntentRef = useRef<ServicePlanSongAttachmentIntent | null>(null);
  const recoveryRecordRef = useRef<ServicePlanSongAttachmentRecovery | null>(null);

  const [planList, setPlanList] = useState<PlanListState>({
    ownerKey: "",
    status: "loading",
    plans: [],
    error: "",
  });
  const [selectedPlan, setSelectedPlan] = useState<SelectedPlanState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [attachmentErrorOutcome, setAttachmentErrorOutcome] = useState<ServicePlanSongAttachmentRecoveryStatus | null>(null);
  const [attachmentRecoveryError, setAttachmentRecoveryError] = useState("");
  const [attachmentIntent, setAttachmentIntent] = useState<ServicePlanSongAttachmentIntent | null>(null);
  const [attachedDestination, setAttachedDestination] = useState<{
    ownerKey: string;
    destination: PlanAttachmentDestination;
  } | null>(null);

  const currentPlanList = planList.ownerKey === dialogStateKey ? planList : null;
  const visiblePlans = currentPlanList?.status === "ready"
    ? currentPlanList.plans
    : EMPTY_SERVICE_PLAN_SUMMARIES;
  const currentSelectedPlan = selectedPlan?.ownerKey === dialogStateKey ? selectedPlan : null;
  const currentAttachedDestination = attachedDestination?.ownerKey === dialogStateKey
    ? attachedDestination.destination
    : null;
  const selectedPlanSummary = visiblePlans.find((plan) => plan.planKey === currentSelectedPlan?.planKey);

  const isSessionCurrent = useCallback((requestedSessionId: number, requestedStateKey: string) =>
    mountedRef.current && sessionIdRef.current === requestedSessionId &&
    dialogStateKeyRef.current === requestedStateKey,
  []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listRequestIdRef.current += 1;
      planRequestIdRef.current += 1;
    };
  }, []);

  const loadPlanList = useCallback(async () => {
    if (!isOpen || !churchId || !canEditServices) return;
    if (listInFlightRef.current?.sessionId === sessionId) return;

    const requestId = ++listRequestIdRef.current;
    const requestSessionId = sessionId;
    const requestStateKey = dialogStateKey;
    const isCurrent = () => isSessionCurrent(requestSessionId, requestStateKey) &&
      ownerKeyRef.current === ownerKey && churchIdRef.current === churchId &&
      canEditServicesRef.current;
    listInFlightRef.current = { sessionId: requestSessionId, requestId };
    setPlanList({ ownerKey: requestStateKey, status: "loading", plans: [], error: "" });

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (isCurrent()) {
        setPlanList({
          ownerKey: requestStateKey,
          status: "error",
          plans: [],
          error: "You're offline. Reconnect to choose a service plan.",
        });
      }
      if (listInFlightRef.current?.requestId === requestId) listInFlightRef.current = null;
      return;
    }

    try {
      const response = await listServicePlans(churchId);
      if (!isCurrent() || requestId !== listRequestIdRef.current) return;
      setPlanList({
        ownerKey: requestStateKey,
        status: "ready",
        plans: sortPlansUpcomingFirst(response.servicePlans),
        error: "",
      });
    } catch (error) {
      if (!isCurrent() || requestId !== listRequestIdRef.current) return;
      setPlanList({
        ownerKey: requestStateKey,
        status: "error",
        plans: [],
        error: typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline. Reconnect to choose a service plan."
          : error instanceof Error
            ? error.message
            : "Service plans are unavailable right now.",
      });
    } finally {
      if (listInFlightRef.current?.requestId === requestId) listInFlightRef.current = null;
    }
  }, [canEditServices, churchId, dialogStateKey, isOpen, isSessionCurrent, ownerKey, sessionId]);

  useEffect(() => {
    if (!isOpen) {
      listRequestIdRef.current += 1;
      planRequestIdRef.current += 1;
      attachmentIntentRef.current = null;
      recoveryRecordRef.current = null;
      setPlanList({ ownerKey: dialogStateKey, status: "loading", plans: [], error: "" });
      setSelectedPlan(null);
      setIsSaving(false);
      setAttachmentError("");
      setAttachmentErrorOutcome(null);
      setAttachmentRecoveryError("");
      setAttachmentIntent(null);
      setAttachedDestination(null);
      return undefined;
    }

    setSelectedPlan(null);
    setIsSaving(false);
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
    setAttachmentRecoveryError("");
    setAttachmentIntent(null);
    setAttachedDestination(null);
    attachmentIntentRef.current = null;
    recoveryRecordRef.current = null;
    void loadPlanList();

    return () => {
      listRequestIdRef.current += 1;
      planRequestIdRef.current += 1;
    };
  }, [dialogStateKey, isOpen, loadPlanList]);

  const completeConfirmedAttachment = useCallback(async (
    plan: ServicePlan,
    record: ServicePlanSongAttachmentRecovery,
    requestedSessionId: number,
    requestedStateKey: string,
  ) => {
    if (!song || !isSessionCurrent(requestedSessionId, requestedStateKey)) return;
    const locationInPlan = findServicePlanSongAttachment(
      plan,
      song._id,
      [record.intent.referenceId, ...record.priorReferenceIds],
    );
    if (!locationInPlan) return;
    const destination = {
      churchId: plan.churchId,
      planKey: plan.planKey,
      planName: plan.name,
      date: plan.date,
      sectionName: locationInPlan.sectionName,
    };
    setAttachedDestination({ ownerKey: requestedStateKey, destination });
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
    onAttached(destination);
    const confirmedRecord = { ...record, status: "confirmed" as const, updatedAt: Date.now() };
    recoveryRecordRef.current = confirmedRecord;
    attachmentIntentRef.current = record.intent;
    setAttachmentIntent(record.intent);
    try {
      const savedRecord = await saveServicePlanSongAttachmentRecovery(confirmedRecord);
      recoveryRecordRef.current = savedRecord;
      await clearServicePlanSongAttachmentRecovery(savedRecord);
      recoveryRecordRef.current = null;
    } catch {
      // The saved reference is authoritative; a later open will reconcile this record again.
    }
  }, [isSessionCurrent, onAttached, song]);

  const loadSelectedPlan = useCallback(async (
    planKey: string,
    requestId: number,
    requestedSessionId = sessionId,
    requestedStateKey = dialogStateKey,
    preferredDestination: ServicePlanSongAttachmentDestination | null = null,
  ) => {
    if (!churchId || !canEditServices) return;
    const isCurrent = () => isSessionCurrent(requestedSessionId, requestedStateKey) &&
      ownerKeyRef.current === ownerKey && churchIdRef.current === churchId &&
      canEditServicesRef.current && requestId === planRequestIdRef.current;
    try {
      const result = await getServicePlan(churchId, planKey);
      if (!isCurrent()) return;
      const plan = result.servicePlan;
      if (!plan || plan.planKey !== planKey || plan.churchId !== churchId) {
        const recovery = recoveryRecordRef.current?.planKey === planKey
          ? recoveryRecordRef.current
          : null;
        if (recovery) {
          setAttachmentRecoveryError(recovery.everAttempted
            ? "A previous attachment may have reached this plan, but the plan is no longer available to verify it. It was not retried."
            : "The previous attachment was not submitted. Its original plan is no longer available.");
        }
        setSelectedPlan({
          ownerKey: requestedStateKey,
          planKey,
          status: "error",
          plan: null,
          sectionId: "",
          destinationKind: null,
          destinationInvalidated: false,
          error: "This plan is no longer available. Choose another plan.",
        });
        return;
      }

      let recovery: ServicePlanSongAttachmentRecovery | null = null;
      try {
        if (song) {
          recovery = await readServicePlanSongAttachmentRecovery({
            ownerKey,
            churchId,
            planKey,
            songId: song._id,
          });
        }
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        recoveryRecordRef.current = null;
        setSelectedPlan({
          ownerKey: requestedStateKey,
          planKey,
          status: "error",
          plan: null,
          sectionId: "",
          destinationKind: null,
          destinationInvalidated: false,
          error: error instanceof Error
            ? error.message
            : "Saved attachment recovery details could not be read. Review the service plan before trying again.",
        });
        return;
      }

      if (recovery && song) {
        recoveryRecordRef.current = recovery;
        attachmentIntentRef.current = recovery.intent;
        setAttachmentIntent(recovery.intent);
        const recoveryPlanMatches =
          Object.prototype.hasOwnProperty.call(recovery.intent, "expectedPlanInstanceId") &&
          Object.prototype.hasOwnProperty.call(recovery.intent, "expectedPlanCreatedAt") &&
          (recovery.intent.expectedPlanInstanceId ?? null) === (plan.planInstanceId ?? null) &&
          (recovery.intent.expectedPlanCreatedAt ?? null) === (plan.createdAt ?? null);
        const found = recoveryPlanMatches
          ? findServicePlanSongAttachment(
              plan,
              song._id,
              [recovery.intent.referenceId, ...recovery.priorReferenceIds],
            )
          : null;
        if (found) {
          await completeConfirmedAttachment(plan, recovery, requestedSessionId, requestedStateKey);
        }
      } else {
        recoveryRecordRef.current = null;
        attachmentIntentRef.current = null;
        setAttachmentIntent(null);
      }

      const savedDestination = recovery?.intent.destination ?? preferredDestination;
      let destinationKind: ServicePlanSongAttachmentDestination["kind"] | null = null;
      let sectionId = "";
      let destinationInvalidated = Boolean(
        recovery && (recovery.status === "destination-invalidated" || recovery.status === "confirmed"),
      );
      const recoveryPlanReplaced = Boolean(recovery && (
        !Object.prototype.hasOwnProperty.call(recovery.intent, "expectedPlanInstanceId") ||
        !Object.prototype.hasOwnProperty.call(recovery.intent, "expectedPlanCreatedAt") ||
        (recovery.intent.expectedPlanInstanceId ?? null) !== (plan.planInstanceId ?? null) ||
        (recovery.intent.expectedPlanCreatedAt ?? null) !== (plan.createdAt ?? null)
      ));
      if (recoveryPlanReplaced) destinationInvalidated = true;
      let error = destinationInvalidated
        ? recoveryPlanReplaced
          ? "This service plan was replaced. Choose a current destination before attaching the song."
          : "The previous destination changed. Choose a current section before attaching the song."
        : "";

      if (savedDestination?.kind === "initially-empty-plan") {
        if (plan.sections.length === 0 && !destinationInvalidated) {
          destinationKind = "initially-empty-plan";
          sectionId = savedDestination.sectionId;
        } else {
          destinationInvalidated = true;
          destinationKind = "existing-section";
          sectionId = "";
          error = plan.sections.length
            ? "This plan now has sections. Choose one before attaching the song."
            : "The previous destination changed. Choose a new section before attaching the song.";
        }
      } else if (savedDestination?.kind === "existing-section") {
        if (!destinationInvalidated && plan.sections.some((section) => section.id === savedDestination.sectionId)) {
          destinationKind = "existing-section";
          sectionId = savedDestination.sectionId;
        } else {
          destinationInvalidated = true;
          destinationKind = "existing-section";
          sectionId = "";
          error = recoveryPlanReplaced
            ? "This service plan was replaced. Choose a current destination before attaching the song."
            : "The selected section was removed. Choose a current section before attaching the song.";
        }
      } else if (plan.sections.length === 0) {
        destinationKind = "initially-empty-plan";
      } else {
        destinationKind = "existing-section";
        sectionId = getDefaultSectionId(plan);
      }

      if (!isCurrent()) return;
      setAttachmentRecoveryError("");
      setSelectedPlan({
        ownerKey: requestedStateKey,
        planKey,
        status: "ready",
        plan,
        sectionId,
        destinationKind,
        destinationInvalidated,
        error,
      });
    } catch (error) {
      if (!isCurrent()) return;
      const recovery = recoveryRecordRef.current?.planKey === planKey
        ? recoveryRecordRef.current
        : null;
      if (recovery) {
        const status = error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : undefined;
        setAttachmentRecoveryError(status === 404
          ? recovery.everAttempted
            ? "A previous attachment may have reached this plan, but the plan is no longer available to verify it. It was not retried."
            : "The previous attachment was not submitted. Its original plan is no longer available."
          : typeof navigator !== "undefined" && navigator.onLine === false
            ? "You're offline, so the saved plan could not be checked. The recovery record is still on this device, and no new attachment was started."
            : recovery.everAttempted
              ? "A previous attachment may have reached the plan, but the plan could not be checked. It was not retried."
              : "The previous attachment was not submitted because the original plan could not be loaded.");
      }
      setSelectedPlan({
        ownerKey: requestedStateKey,
        planKey,
        status: "error",
        plan: null,
        sectionId: "",
        destinationKind: null,
        destinationInvalidated: false,
        error: typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline. Reconnect to load the current plan."
          : error instanceof Error
            ? error.message
            : "This plan could not be loaded.",
      });
    }
  }, [canEditServices, churchId, completeConfirmedAttachment, dialogStateKey, isSessionCurrent, ownerKey, sessionId, song]);

  useEffect(() => {
    if (!isOpen || currentPlanList?.status !== "ready" || currentSelectedPlan) return;
    if (!song) return;
    let cancelled = false;
    void findLatestServicePlanSongAttachmentRecovery(
      { ownerKey, churchId, songId: song._id },
      visiblePlans.map((plan) => plan.planKey),
    ).then((recovery) => {
      if (cancelled || !isSessionCurrent(sessionId, dialogStateKey)) return;
      setAttachmentRecoveryError("");
      if (visiblePlans.length === 0 && !recovery) return;
      const planKey = recovery?.planKey ?? visiblePlans[0]?.planKey;
      if (!planKey) return;
      recoveryRecordRef.current = recovery;
      if (recovery && visiblePlans.length === 0) {
        setAttachmentRecoveryError("Checking the saved plan for a previous attachment…");
      }
      const requestId = ++planRequestIdRef.current;
      setSelectedPlan({
        ownerKey: dialogStateKey,
        planKey,
        status: "loading",
        plan: null,
        sectionId: "",
        destinationKind: null,
        destinationInvalidated: false,
        error: "",
      });
      void loadSelectedPlan(planKey, requestId, sessionId, dialogStateKey);
    }).catch((error: unknown) => {
      if (cancelled || !isSessionCurrent(sessionId, dialogStateKey)) return;
      setAttachmentRecoveryError(error instanceof Error
        ? error.message
        : "Saved attachment recovery details could not be read. Review the service plan before trying again.");
    });
    return () => {
      cancelled = true;
    };
  }, [churchId, currentPlanList?.status, currentSelectedPlan, dialogStateKey, isOpen, isSessionCurrent, loadSelectedPlan, ownerKey, sessionId, song, visiblePlans]);

  const isOwnerCurrent = useCallback((intent: ServicePlanSongAttachmentIntent, requestedSessionId: number, requestedStateKey: string) =>
    isSessionCurrent(requestedSessionId, requestedStateKey) &&
    ownerKeyRef.current === intent.ownerKey && ownerKeyRef.current === ownerKey &&
    churchIdRef.current === intent.churchId && canEditServicesRef.current,
  [isSessionCurrent, ownerKey]);

  const choosePlan = (planKey: string) => {
    if (!planKey || !churchId || !canEditServices) return;
    attachmentIntentRef.current = null;
    recoveryRecordRef.current = null;
    setAttachmentIntent(null);
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
    setAttachmentRecoveryError("");
    const requestId = ++planRequestIdRef.current;
    setSelectedPlan({
      ownerKey: dialogStateKey,
      planKey,
      status: "loading",
      plan: null,
      sectionId: "",
      destinationKind: null,
      destinationInvalidated: false,
      error: "",
    });
    void loadSelectedPlan(planKey, requestId);
  };

  const chooseSection = (sectionId: string) => {
    if (!currentSelectedPlan?.plan || !currentSelectedPlan.plan.sections.some((section) => section.id === sectionId)) return;
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
    setSelectedPlan({
      ...currentSelectedPlan,
      sectionId,
      destinationKind: "existing-section",
      destinationInvalidated: false,
      error: "",
    });
  };

  const retryPlanLoad = () => {
    if (!currentSelectedPlan) return;
    const previous = currentSelectedPlan;
    const requestId = ++planRequestIdRef.current;
    setSelectedPlan({ ...previous, status: "loading", error: "" });
    const preferredDestination = previous.destinationKind
      ? { kind: previous.destinationKind, sectionId: previous.sectionId }
      : null;
    void loadSelectedPlan(previous.planKey, requestId, sessionId, dialogStateKey, preferredDestination);
  };

  const useNewEmptyPlanSection = () => {
    if (!currentSelectedPlan?.plan || currentSelectedPlan.plan.sections.length !== 0) return;
    setSelectedPlan({
      ...currentSelectedPlan,
      sectionId: "",
      destinationKind: "initially-empty-plan",
      destinationInvalidated: false,
      error: "",
    });
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
  };

  const saveAttachment = async () => {
    const plan = currentSelectedPlan?.plan;
    if (!song || !currentSelectedPlan || !plan || !selectedPlanSummary || !canEditServices || attachmentRecoveryError) return;
    if (activeSaveRef.current?.sessionId === sessionId) return;

    const destinationKind = currentSelectedPlan.destinationKind ??
      (plan.sections.length === 0 ? "initially-empty-plan" : "existing-section");
    const destination: ServicePlanSongAttachmentDestination = destinationKind === "initially-empty-plan"
      ? { kind: "initially-empty-plan", sectionId: currentSelectedPlan.sectionId }
      : { kind: "existing-section", sectionId: currentSelectedPlan.sectionId };
    const hasValidDestination = !currentSelectedPlan.destinationInvalidated && (
      destination.kind === "initially-empty-plan"
        ? plan.sections.length === 0
        : Boolean(destination.sectionId && plan.sections.some((section) => section.id === destination.sectionId))
    );
    if (!hasValidDestination) {
      setAttachmentError("Choose a current section before attaching the song.");
      setAttachmentErrorOutcome("destination-invalidated");
      return;
    }
    const requestSessionId = sessionId;
    const requestStateKey = dialogStateKey;
    if (!isOwnerCurrent({
      ownerKey,
      churchId,
      planKey: plan.planKey,
      songId: song._id,
      destination,
      sectionId: destination.sectionId,
      elementId: "",
      referenceId: "",
      operationId: "",
    }, requestSessionId, requestStateKey)) {
      setAttachmentError("Your account or church changed. Reopen the song to attach it.");
      return;
    }

    const existingRecord = recoveryRecordRef.current;
    const existingIntent = attachmentIntentRef.current ?? existingRecord?.intent;
    const samePlanInstance = Boolean(existingIntent &&
      (existingIntent.expectedPlanInstanceId ?? null) === (plan.planInstanceId ?? null) &&
      (existingIntent.expectedPlanCreatedAt ?? null) === (plan.createdAt ?? null));
    const reuseExistingIntent = Boolean(existingIntent && samePlanInstance && destinationsMatch(existingIntent.destination, destination) &&
      existingIntent.ownerKey === ownerKey && existingIntent.churchId === churchId &&
      existingIntent.planKey === plan.planKey && existingIntent.songId === song._id);
    const intent = reuseExistingIntent && existingIntent
      ? existingIntent
      : createServicePlanSongAttachmentIntent(ownerKey, churchId, plan.planKey, song._id, destination, createId, {
          planInstanceId: plan.planInstanceId,
          createdAt: plan.createdAt,
        });
    const priorReferenceIds = reuseExistingIntent
      ? Array.from(new Set(existingRecord?.priorReferenceIds ?? []))
      : [];
    let recovery: ServicePlanSongAttachmentRecovery = {
      version: 1,
      ownerKey,
      churchId,
      planKey: plan.planKey,
      songId: song._id,
      intent,
      priorReferenceIds,
      status: reuseExistingIntent ? existingRecord?.status ?? "prepared" : "prepared",
      everAttempted: existingRecord?.everAttempted ?? false,
      updatedAt: Date.now(),
      storageRevision: reuseExistingIntent ? existingRecord?.storageRevision : undefined,
    };

    try {
      recovery = await saveServicePlanSongAttachmentRecovery(recovery);
      recoveryRecordRef.current = recovery;
    } catch {
      setAttachmentError("This device could not save attachment recovery details. The service plan was not changed. Try again when device storage is available.");
      setAttachmentErrorOutcome("pre-commit-failure");
      return;
    }

    attachmentIntentRef.current = intent;
    setAttachmentIntent(intent);
    setSelectedPlan({
      ...currentSelectedPlan,
      sectionId: intent.sectionId,
      destinationKind: intent.destination.kind,
    });
    setIsSaving(true);
    setAttachmentError("");
    setAttachmentErrorOutcome(null);
    const operationToken = intent.operationId;
    activeSaveRef.current = { sessionId: requestSessionId, operationId: operationToken };
    const saveAndAttach = async () => {
      try {
        const savedPlan = await attachSongToServicePlan(song, intent, {
          isOwnerCurrent: (activeIntent) => isOwnerCurrent(activeIntent, requestSessionId, requestStateKey),
          loadPlan: getServicePlan,
          savePlan: saveServicePlan,
          beforeSave: async () => {
            recovery = {
              ...recovery,
              status: "attempted",
              everAttempted: true,
              updatedAt: Date.now(),
            };
            try {
              recovery = await saveServicePlanSongAttachmentRecovery(recovery);
              recoveryRecordRef.current = recovery;
            } catch {
              throw new Error("This device could not confirm the attachment recovery checkpoint. The service plan was not changed. Try again when device storage is available.");
            }
          },
        }, { priorReferenceIds });
        if (!isOwnerCurrent(intent, requestSessionId, requestStateKey)) return;
        const matched = findServicePlanSongAttachment(savedPlan, song._id, [
          intent.referenceId,
          ...priorReferenceIds,
        ]);
        if (!matched) {
          throw new ServicePlanSongAttachmentError(
            "The plan save completed without confirming the song. Reload the plan before trying again.",
            "uncertain",
          );
        }
        const confirmedDestination = {
          churchId: savedPlan.churchId,
          planKey: savedPlan.planKey,
          planName: savedPlan.name,
          date: savedPlan.date,
          sectionName: matched.sectionName,
        };
        setAttachedDestination({ ownerKey: requestStateKey, destination: confirmedDestination });
        onAttached(confirmedDestination);
        try {
          if (typeof recovery.storageRevision !== "number") {
            throw new Error("Saved attachment recovery revision is unavailable.");
          }
          await clearServicePlanSongAttachmentRecovery({
            ...recovery,
            storageRevision: recovery.storageRevision,
          } as PersistedServicePlanSongAttachmentRecovery);
          recoveryRecordRef.current = null;
        } catch {
          recovery = { ...recovery, status: "confirmed", updatedAt: Date.now() };
          recoveryRecordRef.current = recovery;
          try {
            recovery = await saveServicePlanSongAttachmentRecovery(recovery);
            recoveryRecordRef.current = recovery;
          } catch { /* The plan remains authoritative. */ }
        }
      } catch (error) {
        if (!isOwnerCurrent(intent, requestSessionId, requestStateKey)) return;
        const outcome = error instanceof ServicePlanSongAttachmentError
          ? error.outcome
          : "uncertain";
        const recoveryStatus: ServicePlanSongAttachmentRecoveryStatus = outcome === "not-attempted"
          ? recovery.status
          : outcome === "pre-commit-failure"
            ? "pre-commit-failure"
            : outcome === "destination-invalidated"
              ? "destination-invalidated"
              : outcome === "uncertain"
                ? "uncertain"
                : recovery.status;
        recovery = { ...recovery, status: recoveryStatus, updatedAt: Date.now() };
        recoveryRecordRef.current = recovery;
        try {
          recovery = await saveServicePlanSongAttachmentRecovery(recovery);
          recoveryRecordRef.current = recovery;
        } catch { /* Keep the prior recovery checkpoint. */ }
        setAttachmentError(error instanceof Error ? error.message : "The song could not be attached. Try again.");
        setAttachmentErrorOutcome(recoveryStatus);
        if (outcome === "destination-invalidated") {
          const latestRequestId = ++planRequestIdRef.current;
          void loadSelectedPlan(plan.planKey, latestRequestId, requestSessionId, requestStateKey, destination);
        }
      } finally {
        if (activeSaveRef.current?.operationId === operationToken) {
          activeSaveRef.current = null;
          if (isSessionCurrent(requestSessionId, requestStateKey)) setIsSaving(false);
        }
      }
    };
    void saveAndAttach();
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
    canEditServices && !attachmentRecoveryError && song?.type === "song" && selectedPlanReady &&
    !currentSelectedPlan?.destinationInvalidated &&
    (currentSelectedPlan?.plan?.sections.length === 0
      ? currentSelectedPlan.destinationKind === "initially-empty-plan"
      : currentSelectedPlan?.destinationKind === "existing-section" && currentSelectedPlan.sectionId &&
        currentSelectedPlan.plan?.sections.some((section) => section.id === currentSelectedPlan.sectionId)),
  );
  const retryingSameIntent = Boolean(attachmentIntent && currentSelectedPlan &&
    destinationsMatch(attachmentIntent.destination, currentSelectedPlan.destinationKind
      ? { kind: currentSelectedPlan.destinationKind, sectionId: currentSelectedPlan.sectionId }
      : { kind: "existing-section", sectionId: "" }));

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={song ? `Add ${song.name} to a service plan` : "Add song to a service plan"}
      size="lg"
      busy={isSaving}
      description="Choose an existing service plan and section. This updates the plan only; it doesn't send anything live."
      contentClassName="scrollbar-variable"
    >
      {currentAttachedDestination ? (
        <div className="flex flex-col gap-5">
          <div className="rounded-lg border border-emerald-300/30 bg-emerald-500/10 px-4 py-5" role="status" aria-live="polite">
            <p className="font-semibold text-emerald-100">Song added to the service plan</p>
            <p className="mt-1 text-sm text-gray-200">
              {song?.name} was added to {currentAttachedDestination.sectionName} in {currentAttachedDestination.planName} on {formatPlanDate({ date: currentAttachedDestination.date })}.
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="tertiary" onClick={onClose}>
              Done
            </Button>
            <Button
              type="button"
              variant="primary"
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
              <Button type="button" variant="tertiary" svg={RotateCw} onClick={() => void loadPlanList()} disabled={listInFlightRef.current?.sessionId === sessionId}>
                {listInFlightRef.current?.sessionId === sessionId ? "Loading service plans…" : "Retry loading plans"}
              </Button>
            </div>
          ) : currentPlanList.plans.length === 0 ? (
            <div className="space-y-3 rounded-md border border-gray-700 bg-gray-900/60 px-3 py-4 text-sm text-gray-300" role="status">
              <p>No saved service plans are available. Create a plan first, then return to add this song.</p>
              {recoveryRecordRef.current ? (
                <>
                  {currentSelectedPlan?.status === "loading" ? (
                    <p>Checking the original plan for a previous attachment…</p>
                  ) : null}
                  {attachmentRecoveryError ? (
                    <p className="text-amber-100" role="alert">{attachmentRecoveryError}</p>
                  ) : null}
                  {currentSelectedPlan?.status === "error" ? (
                    <Button type="button" variant="tertiary" svg={RotateCw} onClick={retryPlanLoad}>
                      Retry checking the original plan
                    </Button>
                  ) : null}
                  <p className="text-xs text-gray-400">WorshipSync did not start another attachment. The recovery record remains on this device until the original plan can be checked.</p>
                </>
              ) : null}
            </div>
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
                  placeholder="Choose a section"
                  disabled={isSaving}
                  contentBackgroundColor="bg-gray-800"
                  contentTextColor="text-white"
                />
              ) : null}
              {selectedPlanReady && currentSelectedPlan?.plan?.sections.length === 0 && !currentSelectedPlan.destinationInvalidated ? (
                <p className="rounded-md border border-gray-700 bg-gray-900/60 px-3 py-3 text-sm text-gray-300" role="status">
                  This plan has no sections yet. A <span className="font-medium text-white">Service</span> section will be created for this song.
                </p>
              ) : null}
              {selectedPlanReady && currentSelectedPlan?.destinationInvalidated && currentSelectedPlan.plan?.sections.length === 0 ? (
                <div className="space-y-3 rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-3">
                  <p className="text-sm text-amber-100" role="alert">
                    {currentSelectedPlan.error || "The selected destination changed. Choose a new section before attaching the song."}
                  </p>
                  <Button type="button" variant="secondary" onClick={useNewEmptyPlanSection}>
                    Use a new Service section
                  </Button>
                </div>
              ) : null}
              {selectedPlanReady && currentSelectedPlan?.destinationInvalidated && currentSelectedPlan.plan?.sections.length ? (
                <p className="text-sm text-amber-100" role="alert">
                  {currentSelectedPlan.error || "The selected destination changed. Choose a current section before attaching the song."}
                </p>
              ) : null}
              {currentSelectedPlan?.status === "error" ? (
                <div className="space-y-3">
                  <p className="text-sm text-amber-100" role="alert">{currentSelectedPlan.error}</p>
                  <Button type="button" variant="tertiary" svg={RotateCw} onClick={retryPlanLoad}>
                    Reload plan
                  </Button>
                </div>
              ) : null}
            </>
          )}

          {attachmentRecoveryError && currentPlanList?.plans.length !== 0 && currentSelectedPlan?.status !== "error" ? (
            <p className="rounded-md border border-amber-300/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
              {attachmentRecoveryError}
            </p>
          ) : null}
          {attachmentError ? (
            <div className="space-y-3">
              <p className="rounded-md border border-red-300/30 bg-red-500/10 px-3 py-2 text-sm text-red-100" role="alert">
                {attachmentError}
                {attachmentErrorOutcome === "uncertain" ? " Reloading checks the saved plan for this same song item." : ""}
              </p>
              {currentSelectedPlan?.plan && !currentSelectedPlan.destinationInvalidated ? (
                <Button type="button" variant="tertiary" svg={RotateCw} disabled={isSaving} onClick={retryPlanLoad}>
                  Reload current plan
                </Button>
              ) : null}
            </div>
          ) : null}

          <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-700 bg-gray-800 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <p className="flex min-w-0 flex-1 items-start gap-2 text-xs text-gray-400">
              <Music2 className="mt-0.5 size-4 shrink-0 text-cyan-300" aria-hidden="true" />
              {currentSelectedPlan?.plan?.date ? (
                <span>{formatPlanDate({ date: currentSelectedPlan.plan.date, startsAt: currentSelectedPlan.plan.startsAt })}</span>
              ) : (
                <span>Existing song reference</span>
              )}
            </p>
            <div className="flex shrink-0 gap-2">
              <Button type="button" variant="tertiary" disabled={isSaving} onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                svg={isSaving ? LoaderCircle : CalendarPlus}
                disabled={!canSave || isSaving}
                onClick={() => void saveAttachment()}
                aria-busy={isSaving || undefined}
              >
                {isSaving ? "Adding song…" : attachmentError && retryingSameIntent ? "Retry attach" : "Add to plan"}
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
