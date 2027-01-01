import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { scheduleChangeReviewFingerprint } from "./scheduleCommunicatedState.js";
import { SCHEDULE_EMAIL_REVIEW_TTL_MS } from "./scheduleEmailReview.js";

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const compareText = (left, right) => String(left || "").localeCompare(String(right || ""));
const sortedUnique = (values) => [...new Set((values || []).map(clean).filter(Boolean))].sort(compareText);
const changePurpose = (kind) => kind === "initial_assignment" ? "schedule_initial_notification"
  : kind === "assignment_removal" ? "schedule_change_assignment_removal"
    : kind === "service_update" ? "schedule_change_service_update" : "schedule_change_assignment_update";
const slotKey = (assignment) => JSON.stringify([
  clean(assignment?.recipientId || assignment?.memberId),
  clean(assignment?.logicalOccurrenceId || assignment?.occurrenceId),
  String(assignment?.cellKey || ""),
  clean(assignment?.assignmentGeneration),
]);
const occurrenceIdFor = (assignment) => clean(assignment?.logicalOccurrenceId || assignment?.occurrenceId);
const sameOccurrence = (left, right) => Boolean(left && right && (
  occurrenceIdFor(left) && occurrenceIdFor(left) === occurrenceIdFor(right) ||
  clean(left.occurrenceId) && clean(left.occurrenceId) === clean(right.occurrenceId)
));
const sameGeneration = (left, right) => clean(left?.assignmentGeneration) === clean(right?.assignmentGeneration);
const sameSlot = (left, right) => sameOccurrence(left, right) &&
  String(left?.cellKey || "") === String(right?.cellKey || "");

const exactAssignmentContent = (left = {}, right = {}) =>
  left.assignmentStatus !== "removed" && right.assignmentStatus !== "removed" &&
  clean(left.positionId) === clean(right.positionId) && clean(left.positionName) === clean(right.positionName) &&
  clean(left.serviceName) === clean(right.serviceName) && clean(left.serviceDate) === clean(right.serviceDate) &&
  clean(left.startsAt) === clean(right.startsAt) &&
  JSON.stringify(sortedUnique(left.serviceIds?.length ? left.serviceIds : [left.serviceId])) ===
    JSON.stringify(sortedUnique(right.serviceIds?.length ? right.serviceIds : [right.serviceId])) &&
  clean(left.groupId) === clean(right.groupId) &&
  clean(left.cancellationState || "active") === clean(right.cancellationState || "active");

const identityMatchesCurrent = (row, current) => {
  if (row.recipientId !== current.memberId && row.memberId !== current.memberId) return false;
  const assignment = row.assignment || row;
  return sameSlot(assignment, current) && sameGeneration(assignment, current);
};

const assignmentRows = (change, side) => [change?.[side], ...(change?.[`${side}Assignments`] || [])].filter(Boolean);

const factMapsAcceptedToCurrent = (change, previous, current) => {
  if (change.category !== "position_changed" || !sameSlot(previous, current)) return false;
  const beforeRows = assignmentRows(change, "before");
  const afterRows = assignmentRows(change, "after");
  const afterMatches = afterRows.some((row) => row.memberId === current.memberId && sameSlot(row, current) &&
    sameGeneration(row, current));
  return afterMatches && beforeRows.some((row) => row.memberId === previous.recipientId && sameSlot(row, previous) &&
    sameGeneration(row, previous));
};

const acceptedResponsibilityMatchesCurrent = (row, current, changes, acceptedRows, currentAssignments) => {
  if (identityMatchesCurrent(row, current)) return true;
  const assignment = row.assignment;
  if (!assignment || row.recipientId !== current.memberId && row.memberId !== current.memberId) return false;
  // A generation is delivery identity, not responsibility identity. An
  // accepted identical responsibility in this same occurrence remains known
  // after remove-and-restore creates a new generation. No coverage is copied.
  if (sameSlot(assignment, current) && exactAssignmentContent(assignment, current)) return true;
  if (changes.some((change) => factMapsAcceptedToCurrent(change, assignment, current))) return true;

  // If the role changed more than once, the final diff may omit an intermediate
  // role. Only fold that history when this volunteer has one current cell in
  // this exact occurrence and an authoritative final position change exists.
  const sameOccurrenceCurrent = currentAssignments.filter((candidate) => candidate.memberId === current.memberId &&
    sameOccurrence(candidate, current));
  if (sameOccurrenceCurrent.length !== 1 || !sameOccurrence(assignment, current)) return false;
  if (!changes.some((change) => change.category === "position_changed" &&
      assignmentRows(change, "after").some((after) => after.memberId === current.memberId && sameSlot(after, current)))) return false;
  const sameOccurrenceAccepted = acceptedRows.filter((candidate) => candidate.assignment &&
    candidate.recipientId === current.memberId && sameOccurrence(candidate.assignment, current));
  const timed = sameOccurrenceAccepted.filter((candidate) => {
    const value = candidate.dispatchedAt || candidate.dispatchAuthorizedAt || "";
    return Number.isFinite(Date.parse(value));
  });
  const latestRow = timed.length ? timed.reduce((latest, candidate) =>
    Date.parse(candidate.dispatchedAt || candidate.dispatchAuthorizedAt) >
      Date.parse(latest.dispatchedAt || latest.dispatchAuthorizedAt) ? candidate : latest) :
    sameOccurrenceAccepted.length === 1 ? sameOccurrenceAccepted[0] : null;
  return latestRow === row;
};

const changeTouchesCurrent = (change, current) => {
  if (!(change.affectedMemberIds || []).includes(current.memberId)) return false;
  const factOccurrenceIds = [change.occurrenceIdentity, change.beforeOccurrence?.logicalOccurrenceId,
    change.beforeOccurrence?.occurrenceId, change.afterOccurrence?.logicalOccurrenceId,
    change.afterOccurrence?.occurrenceId].map(clean).filter(Boolean);
  if (change.category === "service_details_changed") return change.currentAffected !== false &&
    factOccurrenceIds.some((identity) => identity === occurrenceIdFor(current) || identity === clean(current.occurrenceId));
  return [...assignmentRows(change, "before"), ...assignmentRows(change, "after")]
    .some((assignment) => assignment.memberId === current.memberId && sameSlot(assignment, current));
};

const pendingTouches = (pending, memberId, assignments) => (pending || []).filter((row) => {
  const rowMemberId = clean(row.memberId || row.recipientId);
  if (rowMemberId !== memberId) return false;
  const coverage = Array.isArray(row.assignmentCoverage) ? row.assignmentCoverage
    : Array.isArray(row.slots) ? row.slots : [];
  if (!coverage.length) return true;
  return coverage.some((slot) => {
    const occurrence = clean(slot.logicalOccurrenceId || slot.occurrenceId || slot.coverageOccurrenceId);
    const currentOrHistoricalMatch = assignments.some((assignment) => {
      if (String(assignment.cellKey || "") !== String(slot.cellKey || "") ||
          !(occurrenceIdFor(assignment) === occurrence || clean(assignment.occurrenceId) === occurrence)) return false;
      const pendingGeneration = clean(slot.assignmentGeneration || row.assignmentGeneration);
      const currentGeneration = clean(assignment.assignmentGeneration);
      return pendingGeneration === currentGeneration;
    });
    return currentOrHistoricalMatch;
  });
});

const latestByResponsibility = (rows) => {
  const groups = new Map();
  for (const row of rows) {
    if (row.state !== "provider_accepted" || !row.assignment) continue;
    const assignment = row.assignment;
    // Communicated state belongs to the responsibility, not the channel or
    // assignment generation. Otherwise an older accepted email can resurrect
    // an assignment after a later accepted removal by text (or vice versa).
    const key = `${row.recipientId}|${occurrenceIdFor(assignment)}|${assignment.cellKey || ""}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  const accepted = [];
  const conflicts = [];
  for (const rowsForCoverage of groups.values()) {
    const distinct = new Map();
    for (const row of rowsForCoverage) {
      // Channel and template fingerprints differ while the communicated facts
      // can be identical. Collapse equivalent facts before resolving order.
      const facts = { ...row.assignment };
      delete facts.purpose;
      const identity = JSON.stringify(facts);
      const existing = distinct.get(identity);
      if (!existing || (!existing.dispatchedAt && row.dispatchedAt) ||
          Date.parse(row.dispatchedAt || row.dispatchAuthorizedAt || "") >
            Date.parse(existing.dispatchedAt || existing.dispatchAuthorizedAt || "")) distinct.set(identity, row);
    }
    const variants = [...distinct.values()];
    if (variants.length === 1) {
      accepted.push(variants[0]);
      continue;
    }
    const timed = variants.map((row) => ({ row, at: Date.parse(row.dispatchedAt || row.dispatchAuthorizedAt || "") }));
    const max = Math.max(...timed.map((entry) => entry.at));
    const winners = timed.filter((entry) => entry.at === max);
    if (timed.every((entry) => Number.isFinite(entry.at)) && winners.length === 1) accepted.push(winners[0].row);
    else {
      const first = variants[0];
      conflicts.push({ memberId: first.recipientId, channel: first.channel, state: "uncertain",
        assignmentCoverage: [{ occurrenceId: first.assignment.occurrenceId,
          logicalOccurrenceId: first.assignment.logicalOccurrenceId || first.assignment.occurrenceId,
          cellKey: first.assignment.cellKey, assignmentGeneration: first.assignment.assignmentGeneration || "" }],
        source: "conflicting_accepted_communication_timestamps" });
    }
  }
  return { accepted, conflicts };
};

const makeDifference = ({ memberId, kind, previousAssignments = [], currentAssignments = [], changeIds = [],
  changeFingerprints = [], evidenceState = "no_matching_evidence", historyComplete = true }) => {
  const previous = [...previousAssignments].sort((left, right) => compareText(slotKey(left), slotKey(right)));
  const current = [...currentAssignments].sort((left, right) => compareText(slotKey(left), slotKey(right)));
  const factualChangeIds = sortedUnique(changeIds);
  const content = {
    recipientId: memberId,
    purpose: changePurpose(kind),
    previous,
    historicalAssignmentScope: kind === "assignment_removal" ? previous.map((assignment) => ({
      recipientId: memberId,
      logicalOccurrenceId: assignment.logicalOccurrenceId || assignment.occurrenceId || "",
      occurrenceId: assignment.occurrenceId || "",
      cellKey: assignment.cellKey || "",
      assignmentGeneration: assignment.assignmentGeneration || "",
    })) : [],
    current,
    changeIds: factualChangeIds,
    changeFingerprints: sortedUnique(changeFingerprints),
  };
  return {
    differenceId: createHash("sha256").update(JSON.stringify([
      memberId, kind, previous.map(slotKey), current.map(slotKey), factualChangeIds,
    ])).digest("hex"),
    contentFingerprint: scheduleChangeReviewFingerprint(content),
    memberId,
    kind,
    purpose: changePurpose(kind),
    previousAssignments: previous,
    currentAssignments: current,
    changeIds: factualChangeIds,
    changeFingerprints: sortedUnique(changeFingerprints),
    evidenceState,
    previousContentKnown: previous.length > 0 && evidenceState === "exact_content_known",
    historicalAssignmentScope: content.historicalAssignmentScope,
    requiresInvestigation: kind === "assignment_removal" && previous.some((assignment) =>
      !clean(assignment.memberId || memberId) || !occurrenceIdFor(assignment) || !String(assignment.cellKey || "")),
    historyComplete,
  };
};

/**
 * Reconcile publication facts with the latest accepted assignment content.
 * Assignment generation remains part of delivery identity; matching a prior
 * generation here can establish that a responsibility is already known, but
 * never transfers or writes initial-delivery coverage to the new generation.
 */
export const reconcileScheduleCommunicationProposals = ({ changes = [], currentAssignments = [], historicalAssignments = [],
  acceptedCommunications = [], legacyCoverage = [], pendingCommunications = [], historyComplete = true } = {}) => {
  if (!historyComplete) return { historyComplete: false, proposals: [], blocked: [], addressed: [] };

  const acceptedResult = latestByResponsibility(acceptedCommunications);
  const accepted = acceptedResult.accepted;
  const allPending = [...pendingCommunications, ...acceptedResult.conflicts];
  const memberIds = new Set([
    ...currentAssignments.map((row) => clean(row.memberId)).filter(Boolean),
    ...accepted.map((row) => clean(row.recipientId)).filter(Boolean),
    ...legacyCoverage.map((row) => clean(row.recipientId || row.memberId)).filter(Boolean),
    ...allPending.map((row) => clean(row.memberId || row.recipientId)).filter(Boolean),
  ]);
  const proposals = [];
  const blocked = [];
  const addressed = [];

  for (const memberId of [...memberIds].sort(compareText)) {
    const current = currentAssignments.filter((row) => clean(row.memberId) === memberId);
    const facts = changes.filter((change) => (change.affectedMemberIds || []).includes(memberId));
    const memberAccepted = accepted.filter((row) => row.recipientId === memberId);
    const memberLegacy = legacyCoverage.filter((row) => clean(row.recipientId || row.memberId) === memberId);
    const memberPending = allPending.filter((row) => clean(row.memberId || row.recipientId) === memberId);
    const memberItems = [];
    const memberAddressed = [];

    const legacyMatches = (row, assignment) => {
      const rowOccurrence = clean(row.logicalOccurrenceId || row.occurrenceId || row.coverageOccurrenceId);
      return rowOccurrence && (rowOccurrence === occurrenceIdFor(assignment) || rowOccurrence === clean(assignment.occurrenceId)) &&
        String(row.cellKey || "") === String(assignment.cellKey || "") &&
        clean(row.assignmentGeneration) === clean(assignment.assignmentGeneration);
    };
    const removalAcceptedFor = (assignment) => memberAccepted.filter((row) => row.assignment?.assignmentStatus === "removed" &&
      row.recipientId === memberId && sameSlot(row.assignment, assignment) && sameGeneration(row.assignment, assignment));
    const acceptedRemovalApplies = (assignment) => removalAcceptedFor(assignment).length > 0;

    for (const assignment of current) {
      const relatedFacts = facts.filter((change) => changeTouchesCurrent(change, assignment));
      const matchingStates = memberAccepted.filter((row) => acceptedResponsibilityMatchesCurrent(row, assignment,
        relatedFacts, memberAccepted, current));
      const acceptedRemovals = memberAccepted.filter((row) => row.assignment?.assignmentStatus === "removed" &&
        sameSlot(row.assignment, assignment));
      const exactStates = matchingStates.filter((row) => row.assignment?.assignmentStatus !== "removed" &&
        (sameGeneration(row.assignment, assignment) || row.purpose === "replacement_request" && row.invitationAccepted === true ||
          sameSlot(row.assignment, assignment)) &&
        exactAssignmentContent(row.assignment, assignment));
      if (exactStates.length) {
        memberAddressed.push({ assignment, channels: sortedUnique(exactStates.map((row) => row.channel)),
          evidenceState: "exact_content_known",
          invitationAccepted: exactStates.some((row) => row.purpose === "replacement_request" && row.invitationAccepted === true) });
        continue;
      }
      const relevantPending = pendingTouches(memberPending, memberId, [assignment]);
      const previousStates = matchingStates.filter((row) => row.assignment?.assignmentStatus !== "removed");
      const previousAssignments = [...new Map(previousStates.map((row) => [slotKey(row.assignment), row.assignment])).values()];
      const legacyRows = memberLegacy.filter((row) => legacyMatches(row, assignment));
      const legacy = legacyRows.length > 0;
      if (!relatedFacts.length && !previousStates.length && !acceptedRemovals.length && !legacy) continue;
      if (!relatedFacts.length && !previousStates.length && !acceptedRemovals.length && legacy && !relevantPending.length) {
        memberAddressed.push({ assignment, channels: sortedUnique(legacyRows.map((row) => row.channel)),
          evidenceState: "assignment_coverage_content_unknown" });
        continue;
      }
      const newlyAssigned = relatedFacts.some((change) =>
        ["assignment_added", "assignment_reassigned"].includes(change.category) &&
        assignmentRows(change, "after").some((after) => after.memberId === memberId && sameSlot(after, assignment)));
      const restoredAfterRemoval = acceptedRemovals.some((row) =>
        sameSlot(row.assignment, assignment));
      const responsibilityChanged = relatedFacts.some((change) =>
        ["assignment_added", "assignment_removed", "assignment_reassigned", "position_changed"].includes(change.category));
      const serviceDetailsChanged = relatedFacts.some((change) => change.category === "service_details_changed");
      const kind = serviceDetailsChanged && !responsibilityChanged ? "service_update"
        : previousStates.length || legacy ? "assignment_update"
          : newlyAssigned || restoredAfterRemoval ? "initial_assignment" : "assignment_update";
      const evidenceState = previousStates.length ? "exact_content_known"
        : legacy ? "assignment_coverage_content_unknown" : "no_matching_evidence";
      const relevantChanges = relatedFacts;
      const item = makeDifference({ memberId, kind, previousAssignments,
        currentAssignments: [assignment], changeIds: relevantChanges.map((row) => row.changeId),
        changeFingerprints: relevantChanges.map((row) => row.changeFingerprint), evidenceState });
      if (relevantPending.length) {
        blocked.push({ memberId, state: relevantPending.some((row) => ["uncertain", "review_required"].includes(row.state))
          ? "uncertain" : "queued", items: [item], pendingCommunications: relevantPending.map((row) => ({
          channel: row.channel || "", state: row.state,
        })) });
      } else memberItems.push(item);
    }

    const removalCandidates = new Map();
    const historicalRows = historicalAssignments.filter((row) => clean(row.memberId) === memberId);
    const resolveHistoricalAssignment = (assignment) => {
      const occurrence = occurrenceIdFor(assignment);
      const matches = historicalRows.filter((row) => occurrence && occurrenceIdFor(row) === occurrence &&
        String(row.cellKey || "") === String(assignment.cellKey || "") &&
        (!clean(assignment.assignmentGeneration) || sameGeneration(row, assignment)));
      return matches.length === 1 ? { ...matches[0], ...assignment, memberId } : { ...assignment, memberId };
    };
    const addRemovalCandidate = ({ assignment, evidenceState, channels = [], source }) => {
      if (!assignment || assignment.memberId && assignment.memberId !== memberId) return;
      const candidate = { ...assignment, memberId };
      const key = slotKey(candidate);
      const previous = removalCandidates.get(key);
      if (!previous || evidenceState === "exact_content_known") {
        removalCandidates.set(key, { assignment: candidate, evidenceState, channels, sources: [source] });
      } else {
        removalCandidates.set(key, { ...previous, channels: [...previous.channels, ...channels],
          sources: [...previous.sources, source] });
      }
    };
    memberAccepted.forEach((row) => {
      if (row.assignment?.assignmentStatus === "removed") {
        if (!current.some((assignment) => sameSlot(assignment, row.assignment) && sameGeneration(assignment, row.assignment))) {
          memberAddressed.push({ assignment: row.assignment, channels: [row.channel], evidenceState: "exact_content_known",
            purpose: row.purpose });
        }
      } else if (row.assignment) addRemovalCandidate({ assignment: row.assignment,
        evidenceState: "exact_content_known", channels: [row.channel], source: "accepted_content" });
    });
    memberLegacy.forEach((row) => {
      const occurrence = clean(row.logicalOccurrenceId || row.occurrenceId || row.coverageOccurrenceId);
      if (!occurrence || !row.cellKey) return;
      addRemovalCandidate({ assignment: { recipientId: memberId, memberId, occurrenceId: row.occurrenceId || occurrence,
        logicalOccurrenceId: row.logicalOccurrenceId || occurrence, cellKey: row.cellKey,
        assignmentGeneration: row.assignmentGeneration || "" }, evidenceState: "assignment_coverage_content_unknown",
      channels: [row.channel], source: "legacy_coverage" });
    });
    memberPending.forEach((row) => {
      const coverage = Array.isArray(row.assignmentCoverage) ? row.assignmentCoverage
        : Array.isArray(row.slots) ? row.slots : [];
      for (const slot of coverage) {
        const occurrence = clean(slot.logicalOccurrenceId || slot.occurrenceId || slot.coverageOccurrenceId);
        const identity = resolveHistoricalAssignment({ recipientId: memberId, memberId,
          occurrenceId: slot.occurrenceId || occurrence, logicalOccurrenceId: slot.logicalOccurrenceId || occurrence,
          cellKey: slot.cellKey || "", assignmentGeneration: slot.assignmentGeneration || row.assignmentGeneration || "" });
        if (!current.some((assignment) => sameSlot(assignment, identity))) {
          addRemovalCandidate({ assignment: identity, evidenceState: "assignment_coverage_content_unknown",
            channels: [row.channel], source: row.source || "pending_communication" });
        }
      }
    });
    const removedFacts = facts.filter((change) => ["assignment_removed", "assignment_reassigned"].includes(change.category));
    for (const change of removedFacts) {
      for (const previous of assignmentRows(change, "before")) {
        if (previous.memberId === memberId && !current.some((assignment) => sameSlot(assignment, previous))) {
          addRemovalCandidate({ assignment: previous, evidenceState: "no_matching_evidence", channels: [], source: change.changeId });
        }
      }
    }

    for (const candidate of removalCandidates.values()) {
      const previous = candidate.assignment;
      const sameResponsibilityNow = current.some((assignment) => sameSlot(assignment, previous));
      if (sameResponsibilityNow) continue;
      const alreadyFoldedIntoPositionUpdate = memberItems.some((item) => item.kind === "assignment_update" &&
        item.previousAssignments.some((row) => sameSlot(row, previous) && sameGeneration(row, previous)) &&
        item.currentAssignments.some((row) => sameOccurrence(row, previous)));
      if (alreadyFoldedIntoPositionUpdate) continue;
      if (acceptedRemovalApplies(previous)) continue;
      const relatedRemovalFacts = removedFacts.filter((change) => assignmentRows(change, "before")
        .some((row) => row.memberId === memberId && sameSlot(row, previous) && sameGeneration(row, previous)));
      const hasAcceptedOrLegacyEvidence = candidate.evidenceState !== "no_matching_evidence";
      const previousPending = pendingTouches(memberPending, memberId, [previous]);
      if (!hasAcceptedOrLegacyEvidence && !previousPending.length) continue;
      // Preserve the historical scope and verified facts in authorization
      // even when old message content is unavailable. The flag stays false.
      const previousScope = [resolveHistoricalAssignment(previous)];
      const contentKnown = candidate.evidenceState === "exact_content_known";
      const evidenceState = contentKnown ? "exact_content_known" : "assignment_coverage_content_unknown";
      const item = makeDifference({ memberId, kind: "assignment_removal", previousAssignments: previousScope,
        changeIds: relatedRemovalFacts.map((change) => change.changeId),
        changeFingerprints: relatedRemovalFacts.map((change) => change.changeFingerprint), evidenceState });
      if (item.requiresInvestigation) {
        blocked.push({ memberId, state: "investigation_required", items: [item], pendingCommunications: previousPending.map((pending) => ({
          channel: pending.channel || "", state: pending.state,
        })) });
      } else if (previousPending.length) {
        blocked.push({ memberId, state: previousPending.some((pending) => ["uncertain", "review_required"].includes(pending.state))
          ? "uncertain" : "queued", items: [item], pendingCommunications: previousPending.map((pending) => ({
          channel: pending.channel || "", state: pending.state,
        })) });
      } else memberItems.push(item);
    }

    if (memberItems.length) proposals.push({ memberId, items: memberItems,
      changeIds: sortedUnique(memberItems.flatMap((row) => row.changeIds)),
      changeFingerprints: sortedUnique(memberItems.flatMap((row) => row.changeFingerprints)),
      addressedChannels: sortedUnique(memberAddressed.flatMap((row) => row.channels)),
      evidenceState: memberItems.some((row) => row.evidenceState === "assignment_coverage_content_unknown")
        ? "assignment_coverage_content_unknown" : memberItems.some((row) => row.evidenceState === "no_matching_evidence")
          ? "no_matching_evidence" : "exact_content_known" });
    else if (memberAddressed.length) addressed.push({ memberId, assignments: memberAddressed });
  }
  return { historyComplete: true, proposals, blocked, addressed };
};

export const buildScheduleChangeMessageModel = ({ churchName, teamName, recipientName, items = [] } = {}) => ({
  templateVersion: "schedule-change-review-v1",
  churchName: clean(churchName) || "Your church",
  teamName: clean(teamName) || "",
  recipientName: clean(recipientName) || "Volunteer",
  subject: "Your schedule has been updated",
  items: items.map((item) => ({
    purpose: item.purpose || changePurpose(item.kind),
    kind: item.kind,
    previousAssignments: item.previousAssignments || [],
    currentAssignments: item.currentAssignments || [],
    previousContentKnown: item.previousContentKnown === true,
    historicalAssignmentScope: item.historicalAssignmentScope || [],
    requiresInvestigation: item.requiresInvestigation === true,
    evidenceState: item.evidenceState || "no_matching_evidence",
  })),
});

const renderLegacyScheduleChangePreview = ({ channel, model, responseUrl = "[schedule link]" } = {}) => {
  const lines = [];
  for (const item of model?.items || []) {
    for (const assignment of item.currentAssignments || []) {
      const date = clean(assignment.serviceDate || assignment.startsAt).slice(0, 10) || "Date unavailable";
      const when = assignment.startsAt ? new Date(assignment.startsAt).toLocaleString("en-US", {
        weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC",
      }) : date;
      lines.push(`${assignment.serviceName || "Service"} · ${when}: ${assignment.positionName || assignment.positionId || "Position"}`);
    }
    for (const assignment of item.previousAssignments || []) {
      if (item.kind !== "assignment_removal" && item.kind !== "assignment_update") continue;
      const previous = item.previousContentKnown
        ? `${assignment.positionName || assignment.positionId || "Position"} for ${assignment.serviceName || "Service"}`
        : "Previously communicated details are unavailable";
      if (item.kind === "assignment_removal") lines.push(`${previous} has been removed from your schedule.`);
    }
  }
  const body = channel === "sms"
    ? `${model?.churchName || "Your church"}: Your ${model?.teamName ? `${model.teamName} ` : ""}schedule has been updated. ${lines.join("; ")} View details: ${responseUrl}. Reply STOP to opt out.`
    : `Hello ${model?.recipientName || "Volunteer"},\n\nYour ${model?.teamName ? `${model.teamName} ` : ""}schedule has been updated.\n${lines.map((line) => `• ${line}`).join("\n")}\n\nView your schedule: ${responseUrl}`;
  return { subject: model?.subject || "Your schedule has been updated", body };
};

const formatWhen = (assignment, timeZone) => {
  const value = assignment?.startsAt || assignment?.serviceDate || "";
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric",
      ...(assignment?.startsAt ? { hour: "numeric", minute: "2-digit" } : {}),
      ...(timeZone ? { timeZone } : {}) }).format(date);
  } catch {
    return clean(assignment?.serviceDate) || "Date unavailable";
  }
};

const assignmentDescription = (assignment, timeZone) => {
  const service = clean(assignment?.serviceName) || "Service";
  const position = clean(assignment?.positionName || assignment?.positionId) || "Position";
  return `${service} (${formatWhen(assignment, timeZone)}): ${position}`;
};

export const renderScheduleChangePreview = ({ channel, model, responseUrl = "[schedule link]",
  responseLinks = "[personal response links]", timeZone = "" } = {}) => {
  const lines = [];
  let needsResponseLinks = false;
  for (const item of model?.items || []) {
    const current = item.currentAssignments || [];
    const previous = item.previousAssignments || [];
    if (item.kind === "initial_assignment") {
      current.forEach((assignment) => lines.push(`Added to your schedule: ${assignmentDescription(assignment, timeZone)}`));
      needsResponseLinks = needsResponseLinks || current.length > 0;
    } else if (item.kind === "assignment_removal") {
      previous.forEach((assignment) => {
        const hasVerifiedFacts = Boolean(assignment.serviceName || assignment.positionName || assignment.positionId ||
          assignment.startsAt || assignment.serviceDate);
        const description = hasVerifiedFacts ? assignmentDescription(assignment, timeZone)
          : "one of your scheduled responsibilities";
        lines.push(item.previousContentKnown
          ? `Your ${description} assignment was removed.`
          : `Your ${description} assignment was removed. Earlier message details are unavailable.`);
      });
    } else if (item.kind === "assignment_update" || item.kind === "service_update") {
      if (item.previousContentKnown && previous.length && current.length) {
        const pairedCount = Math.max(previous.length, current.length);
        for (let index = 0; index < pairedCount; index += 1) {
          const before = previous[index];
          const after = current[index];
          if (before && after) lines.push(`${item.kind === "service_update" ? "Service details updated" : "Updated"}: ${assignmentDescription(before, timeZone)} -> ${assignmentDescription(after, timeZone)}`);
          else if (after) lines.push(`Now scheduled: ${assignmentDescription(after, timeZone)}`);
          else if (before) lines.push(`Your ${assignmentDescription(before, timeZone)} assignment was removed.`);
        }
      } else if (current.length) {
        current.forEach((assignment) => lines.push(`Current schedule: ${assignmentDescription(assignment, timeZone)}`));
      } else if (previous.length) {
        previous.forEach((assignment) => lines.push(item.previousContentKnown
          ? `Your ${assignmentDescription(assignment, timeZone)} assignment was removed.`
          : "An assignment was removed from your schedule."));
      }
    }
  }
  const label = model?.teamName ? `${model.teamName} ` : "";
  const body = channel === "sms"
    ? `${model?.churchName || "Your church"}: Your ${label}schedule has been updated. ${lines.join("; ")} View your schedule: ${responseUrl}.${needsResponseLinks ? ` Confirm or decline: ${responseLinks}.` : ""} Text STOP to opt out.`
    : `Hello ${model?.recipientName || "Volunteer"},\n\nYour ${label}schedule has been updated.\n${lines.map((line) => `- ${line}`).join("\n")}\n\nView your schedule: ${responseUrl}${needsResponseLinks ? `\nConfirm or decline: ${responseLinks}` : ""}`;
  return { subject: model?.subject || "Your schedule has been updated", body };
};

export const SCHEDULE_CHANGE_REVIEW_TTL_MS = SCHEDULE_EMAIL_REVIEW_TTL_MS;
// Keep duplicated signed scopes, recipient outcomes, and SMS preparation data
// comfortably below Firestore's 1 MiB document ceiling.
export const SCHEDULE_CHANGE_DURABLE_DOCUMENT_MAX_BYTES = 700 * 1024;
export const scheduleChangeDurableDocumentSizeBytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
export const scheduleChangeDurableDocumentFitsLimit = (value) =>
  scheduleChangeDurableDocumentSizeBytes(value) <= SCHEDULE_CHANGE_DURABLE_DOCUMENT_MAX_BYTES;

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort()
    .map((key) => [key, stableValue(value[key])]));
  return value;
};

const signatureFor = (encoded, secret) => createHmac("sha256", secret).update(encoded).digest("base64url");

export const createScheduleChangeReviewToken = ({ secret, payload, now = Date.now() } = {}) => {
  if (!secret || !payload?.churchId || !payload?.teamId || !payload?.scheduleId || !payload?.actorUid ||
      !payload?.reviewId || !payload?.reviewFingerprint || !["email", "sms"].includes(payload?.channel) ||
      !Array.isArray(payload?.recipients) || payload.recipients.length < 1 || payload.recipients.length > 200) {
    throw new TypeError("A schedule change review token requires an exact selected review scope.");
  }
  const normalized = stableValue({ v: 1, churchId: String(payload.churchId), teamId: String(payload.teamId),
    scheduleId: String(payload.scheduleId), actorUid: String(payload.actorUid), channel: payload.channel,
    reviewId: String(payload.reviewId), reviewFingerprint: String(payload.reviewFingerprint),
    recipients: payload.recipients, createdAt: now, expiresAt: now + SCHEDULE_CHANGE_REVIEW_TTL_MS });
  const encoded = Buffer.from(JSON.stringify(normalized)).toString("base64url");
  return `${encoded}.${signatureFor(encoded, secret)}`;
};

export const verifyScheduleChangeReviewToken = ({ token, secret, now = Date.now(), allowExpired = false } = {}) => {
  if (typeof token !== "string" || !secret) return null;
  const [encoded, suppliedSignature, extra] = token.split(".");
  if (!encoded || !suppliedSignature || extra !== undefined) return null;
  const expected = Buffer.from(signatureFor(encoded, secret));
  const supplied = Buffer.from(suppliedSignature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (payload?.v !== 1 || !payload.churchId || !payload.teamId || !payload.scheduleId || !payload.actorUid ||
        !payload.reviewId || !payload.reviewFingerprint || !["email", "sms"].includes(payload.channel) ||
        !Array.isArray(payload.recipients) || !payload.recipients.length || payload.recipients.length > 200 ||
        !Number.isFinite(payload.createdAt) || !Number.isFinite(payload.expiresAt) ||
        (!allowExpired && payload.expiresAt <= now)) return null;
    return payload;
  } catch {
    return null;
  }
};
