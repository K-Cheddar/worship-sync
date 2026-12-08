import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { scheduleChangeReviewFingerprint } from "./scheduleCommunicatedState.js";
import { SCHEDULE_EMAIL_REVIEW_TTL_MS } from "./scheduleEmailReview.js";

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const compareText = (left, right) => String(left || "").localeCompare(String(right || ""));
const sortedUnique = (values) => [...new Set((values || []).map(clean).filter(Boolean))].sort(compareText);
const changePurpose = (kind) => kind === "initial_assignment" ? "schedule_initial_notification"
  : kind === "assignment_removal" ? "schedule_change_assignment_removal" : "schedule_change_assignment_update";
const slotKey = (assignment) => JSON.stringify([
  clean(assignment?.recipientId || assignment?.memberId),
  clean(assignment?.logicalOccurrenceId || assignment?.occurrenceId),
  String(assignment?.cellKey || ""),
]);
const occurrenceIdFor = (assignment) => clean(assignment?.logicalOccurrenceId || assignment?.occurrenceId);

const exactAssignmentContent = (left = {}, right = {}) =>
  left.assignmentStatus !== "removed" && right.assignmentStatus !== "removed" &&
  clean(left.positionId) === clean(right.positionId) && clean(left.positionName) === clean(right.positionName) &&
  clean(left.serviceName) === clean(right.serviceName) && clean(left.serviceDate) === clean(right.serviceDate) &&
  clean(left.startsAt) === clean(right.startsAt) &&
  JSON.stringify(sortedUnique(left.serviceIds?.length ? left.serviceIds : [left.serviceId])) ===
    JSON.stringify(sortedUnique(right.serviceIds?.length ? right.serviceIds : [right.serviceId])) &&
  clean(left.groupId) === clean(right.groupId) &&
  clean(left.cancellationState || "active") === clean(right.cancellationState || "active");

const identityMatchesCurrent = (row, current, aliases) => {
  if (row.recipientId !== current.memberId && row.memberId !== current.memberId) return false;
  if (String(row.assignment?.cellKey || row.cellKey || "") !== String(current.cellKey || "")) return false;
  const rowOccurrence = occurrenceIdFor(row.assignment || row);
  return rowOccurrence && (rowOccurrence === occurrenceIdFor(current) || rowOccurrence === clean(current.occurrenceId) ||
    aliases.has(rowOccurrence));
};

const acceptedResponsibilityMatchesCurrent = (row, current, aliases, changes, acceptedRows, currentAssignments) => {
  if (identityMatchesCurrent(row, current, aliases)) return true;
  const assignment = row.assignment;
  if (!assignment || row.recipientId !== current.memberId && row.memberId !== current.memberId) return false;
  const previousOccurrence = occurrenceIdFor(assignment);
  const sameOccurrenceCurrent = currentAssignments.filter((candidate) => candidate.memberId === current.memberId &&
    (occurrenceIdFor(candidate) === occurrenceIdFor(current) || aliases.has(occurrenceIdFor(candidate))));
  if (sameOccurrenceCurrent.length !== 1) return false;
  const mappedPositionChange = changes.some((change) => change.category === "position_changed" &&
    [change.after, ...(change.afterAssignments || [])].some((after) => after?.memberId === current.memberId &&
      after.cellKey === current.cellKey && (after.logicalOccurrenceId === occurrenceIdFor(current) ||
        after.occurrenceId === current.occurrenceId)) &&
    [change.before, ...(change.beforeAssignments || [])].some((before) => before?.memberId === current.memberId &&
      (before.logicalOccurrenceId === previousOccurrence || before.occurrenceId === assignment.occurrenceId ||
        aliases.has(previousOccurrence))));
  if (!mappedPositionChange) return false;

  // If the published role changed more than once before this review, the final
  // schedule diff does not contain the intermediate role. In the unambiguous
  // one-responsibility case, use the latest accepted role for that occurrence
  // as the previous content and fold earlier accepted roles into that same
  // update. Multiple current responsibilities remain deliberately unmapped.
  const sameOccurrenceAccepted = acceptedRows.filter((candidate) => candidate.assignment &&
    candidate.recipientId === current.memberId && (occurrenceIdFor(candidate.assignment) === previousOccurrence ||
      aliases.has(occurrenceIdFor(candidate.assignment))));
  const latestRow = sameOccurrenceAccepted.reduce((latest, candidate) => {
    const candidateAt = Date.parse(candidate.dispatchedAt || candidate.acceptedAt || "") || 0;
    const latestAt = Date.parse(latest?.dispatchedAt || latest?.acceptedAt || "") || 0;
    return !latest || candidateAt > latestAt || candidateAt === latestAt &&
      compareText(candidate.assignment?.cellKey, latest.assignment?.cellKey) > 0 ? candidate : latest;
  }, null);
  return latestRow?.assignment?.cellKey === assignment.cellKey;
};

const changeAliasesFor = (changes, memberId) => {
  const aliases = new Set();
  for (const change of changes) {
    if (!(change.affectedMemberIds || []).includes(memberId)) continue;
    aliases.add(clean(change.occurrenceIdentity));
    for (const occurrence of [change.beforeOccurrence, change.afterOccurrence]) {
      if (occurrence?.logicalOccurrenceId) aliases.add(clean(occurrence.logicalOccurrenceId));
      if (occurrence?.occurrenceId) aliases.add(clean(occurrence.occurrenceId));
    }
    for (const assignment of [change.before, change.after, ...(change.beforeAssignments || []), ...(change.afterAssignments || [])]) {
      if (assignment?.logicalOccurrenceId) aliases.add(clean(assignment.logicalOccurrenceId));
      if (assignment?.occurrenceId) aliases.add(clean(assignment.occurrenceId));
    }
  }
  return aliases;
};

const changeTouchesCurrent = (change, current) => {
  if (!(change.affectedMemberIds || []).includes(current.memberId)) return false;
  if (change.category === "service_details_changed") return change.currentAffected !== false &&
    (clean(change.occurrenceIdentity) === occurrenceIdFor(current) ||
      clean(change.afterOccurrence?.logicalOccurrenceId) === occurrenceIdFor(current) ||
      clean(change.afterOccurrence?.occurrenceId) === current.occurrenceId);
  return [change.before, change.after, ...(change.beforeAssignments || []), ...(change.afterAssignments || [])]
    .some((assignment) => assignment && (assignment.memberId === current.memberId) &&
      ((assignment.occurrenceId === current.occurrenceId && assignment.cellKey === current.cellKey) ||
        (assignment.logicalOccurrenceId && assignment.logicalOccurrenceId === occurrenceIdFor(current))));
};

const pendingTouches = (pending, memberId, assignments, aliases) => (pending || []).filter((row) => {
  const rowMemberId = clean(row.memberId || row.recipientId);
  if (rowMemberId !== memberId) return false;
  const coverage = Array.isArray(row.assignmentCoverage) ? row.assignmentCoverage
    : Array.isArray(row.slots) ? row.slots : [];
  if (!coverage.length) return true;
  return coverage.some((slot) => {
    const occurrence = clean(slot.logicalOccurrenceId || slot.occurrenceId || slot.coverageOccurrenceId);
    const currentOrHistoricalMatch = assignments.some((assignment) => {
      if (assignment.cellKey !== slot.cellKey ||
          !(assignment.occurrenceId === occurrence || occurrenceIdFor(assignment) === occurrence || aliases.has(occurrence))) return false;
      const pendingGeneration = clean(slot.assignmentGeneration || row.assignmentGeneration);
      const currentGeneration = clean(assignment.assignmentGeneration);
      // Pending work belongs to the exact assignment generation. An uncertain
      // result for an obsolete holder generation cannot block a new assignment.
      return !pendingGeneration || !currentGeneration || pendingGeneration === currentGeneration;
    });
    return currentOrHistoricalMatch;
  });
});

const latestByChannelAndCell = (rows) => {
  const latest = new Map();
  for (const row of rows) {
    if (row.state !== "provider_accepted" || !row.assignment) continue;
    const assignment = row.assignment;
    const key = `${row.recipientId}|${row.channel}|${slotKey(assignment)}`;
    const previous = latest.get(key);
    const rowAt = Date.parse(row.dispatchedAt || row.acceptedAt || "") || 0;
    const previousAt = Date.parse(previous?.dispatchedAt || previous?.acceptedAt || "") || 0;
    if (!previous || rowAt >= previousAt) latest.set(key, row);
  }
  return [...latest.values()];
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
    historyComplete,
  };
};

/**
 * Reconcile publication facts with the latest accepted assignment content.
 * Assignment generation remains part of delivery identity; matching a prior
 * generation here can establish that a responsibility is already known, but
 * never transfers or writes initial-delivery coverage to the new generation.
 */
export const reconcileScheduleCommunicationProposals = ({ changes = [], currentAssignments = [],
  acceptedCommunications = [], legacyCoverage = [], pendingCommunications = [], historyComplete = true } = {}) => {
  if (!historyComplete) return { historyComplete: false, proposals: [], blocked: [], addressed: [] };

  const accepted = latestByChannelAndCell(acceptedCommunications);
  const memberIds = new Set([
    ...currentAssignments.map((row) => clean(row.memberId)).filter(Boolean),
    ...accepted.map((row) => clean(row.recipientId)).filter(Boolean),
    ...legacyCoverage.map((row) => clean(row.recipientId || row.memberId)).filter(Boolean),
  ]);
  const proposals = [];
  const blocked = [];
  const addressed = [];

  for (const memberId of [...memberIds].sort(compareText)) {
    const current = currentAssignments.filter((row) => clean(row.memberId) === memberId);
    const facts = changes.filter((change) => (change.affectedMemberIds || []).includes(memberId));
    const aliases = changeAliasesFor(facts, memberId);
    current.forEach((row) => {
      aliases.add(occurrenceIdFor(row));
      aliases.add(clean(row.occurrenceId));
    });
    const memberAccepted = accepted.filter((row) => row.recipientId === memberId && identityMatchesCurrent(row, {
      memberId,
      occurrenceId: row.assignment?.occurrenceId,
      logicalOccurrenceId: row.assignment?.logicalOccurrenceId,
      cellKey: row.assignment?.cellKey,
    }, aliases));
    const memberLegacy = legacyCoverage.filter((row) => clean(row.recipientId || row.memberId) === memberId &&
      aliases.has(clean(row.logicalOccurrenceId || row.occurrenceId || row.coverageOccurrenceId)));
    const memberPending = pendingTouches(pendingCommunications, memberId, current, aliases);
    const memberItems = [];
    const memberAddressed = [];

    for (const assignment of current) {
      const relatedFacts = facts.filter((change) => changeTouchesCurrent(change, assignment));
      const currentAliases = new Set([occurrenceIdFor(assignment), clean(assignment.occurrenceId),
        ...changeAliasesFor(relatedFacts, memberId)]);
      const matchingStates = memberAccepted.filter((row) => acceptedResponsibilityMatchesCurrent(row, assignment,
        currentAliases, relatedFacts, memberAccepted, current));
      const acceptedRemovals = matchingStates.filter((row) => row.assignment?.assignmentStatus === "removed");
      const exactStates = matchingStates.filter((row) => row.assignment?.assignmentStatus !== "removed" &&
        exactAssignmentContent(row.assignment, assignment));
      if (exactStates.length) {
        memberAddressed.push({ assignment, channels: sortedUnique(exactStates.map((row) => row.channel)),
          evidenceState: "exact_content_known",
          invitationAccepted: exactStates.some((row) => row.purpose === "replacement_request" && row.invitationAccepted === true) });
        continue;
      }
      const relevantPending = memberPending.filter((row) => pendingTouches([row], memberId, [assignment], currentAliases));
      const previousStates = matchingStates.filter((row) => row.assignment?.assignmentStatus !== "removed");
      const previousAssignments = previousStates.map((row) => row.assignment);
      const legacy = memberLegacy.some((row) => {
        const rowCell = String(row.cellKey || "");
        const rowOccurrence = clean(row.logicalOccurrenceId || row.occurrenceId || row.coverageOccurrenceId);
        const rowGeneration = clean(row.assignmentGeneration || "");
        return currentAliases.has(rowOccurrence) && (!rowCell || rowCell === assignment.cellKey) &&
          (!rowGeneration || rowGeneration === clean(assignment.assignmentGeneration || ""));
      });
      if (!relatedFacts.length && !previousStates.length && !acceptedRemovals.length) continue;
      const newlyAssigned = relatedFacts.some((change) =>
        (change.category === "assignment_added" && change.after?.memberId === memberId) ||
        (change.category === "assignment_reassigned" && change.after?.memberId === memberId));
      const restoredAfterRemoval = acceptedRemovals.some((row) =>
        row.assignment?.cellKey === assignment.cellKey &&
        occurrenceIdFor(row.assignment) === occurrenceIdFor(assignment));
      const kind = previousStates.length || legacy ? "assignment_update"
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

    // A communicated assignment can be removed after publication and return to
    // the same baseline. The accepted responsibility remains the source of the
    // removal proposal until an accepted removal state supersedes it.
    for (const row of memberAccepted) {
      const previous = row.assignment;
      if (!previous) continue;
      if (previous.assignmentStatus === "removed") {
        const removalStillApplies = !current.some((assignment) => assignment.cellKey === previous.cellKey &&
          (occurrenceIdFor(assignment) === occurrenceIdFor(previous) ||
            changeAliasesFor(facts, memberId).has(occurrenceIdFor(assignment))));
        if (removalStillApplies) memberAddressed.push({ assignment: previous, channels: [row.channel],
          evidenceState: "exact_content_known", purpose: row.purpose });
        continue;
      }
      const allAliases = changeAliasesFor(facts, memberId);
      const sameOccurrenceNow = current.filter((assignment) => occurrenceIdFor(assignment) === occurrenceIdFor(previous) ||
        allAliases.has(occurrenceIdFor(assignment)));
      const relatedChanges = facts.filter((change) => [change.before, change.after,
        ...(change.beforeAssignments || []), ...(change.afterAssignments || [])].some((assignment) =>
        assignment?.memberId === memberId && assignment?.cellKey === previous.cellKey &&
        (assignment?.occurrenceId === previous.occurrenceId || assignment?.logicalOccurrenceId === occurrenceIdFor(previous))) ||
        change.category === "position_changed" && [change.after, ...(change.afterAssignments || [])].some((after) =>
          after?.memberId === memberId && sameOccurrenceNow.some((assignment) => assignment.cellKey === after.cellKey)));
      const previousAliases = new Set([occurrenceIdFor(previous), ...changeAliasesFor(relatedChanges, memberId)]);
      const sameSlotNow = sameOccurrenceNow.some((assignment) => assignment.cellKey === previous.cellKey);
      const positionMoveStillApplies = sameOccurrenceNow.length === 1 && relatedChanges.some((change) =>
        change.category === "position_changed" &&
        [change.after, ...(change.afterAssignments || [])].some((after) => after?.memberId === memberId &&
          sameOccurrenceNow.some((assignment) => assignment.cellKey === after.cellKey)));
      if (sameSlotNow || positionMoveStillApplies) continue;
      const removalFact = facts.filter((change) =>
        (change.category === "assignment_removed" && change.before?.cellKey === previous.cellKey) ||
        (change.category === "assignment_reassigned" && change.before?.cellKey === previous.cellKey));
      const previousPending = memberPending.filter((pending) => pendingTouches([pending], memberId,
        [{ ...previous, memberId }], previousAliases));
      const alreadyProposed = memberItems.some((item) => item.previousAssignments.some((slot) =>
        slot.cellKey === previous.cellKey && occurrenceIdFor(slot) === occurrenceIdFor(previous)));
      if (alreadyProposed) continue;
      const kind = sameOccurrenceNow.length ? "assignment_update" : "assignment_removal";
      const item = makeDifference({ memberId, kind, previousAssignments: [previous],
        currentAssignments: sameOccurrenceNow, changeIds: removalFact.map((change) => change.changeId),
        changeFingerprints: removalFact.map((change) => change.changeFingerprint), evidenceState: "exact_content_known" });
      if (previousPending.length) {
        blocked.push({ memberId, state: previousPending.some((pending) => ["uncertain", "review_required"].includes(pending.state))
          ? "uncertain" : "queued", items: [item], pendingCommunications: previousPending.map((pending) => ({
          channel: pending.channel || "", state: pending.state,
        })) });
      } else memberItems.push(item);
    }

    // A historical accepted coverage receipt without structured content proves
    // that the assignment was covered, but cannot create a rollout backlog on
    // its own. It only affects an already meaningful factual change.
    if (!memberItems.length && memberLegacy.length && facts.length) {
      const relevant = current.filter((assignment) => facts.some((change) => changeTouchesCurrent(change, assignment)));
      if (relevant.length) memberItems.push(makeDifference({ memberId,
        kind: "assignment_update", currentAssignments: relevant,
        changeIds: facts.map((row) => row.changeId), changeFingerprints: facts.map((row) => row.changeFingerprint),
        evidenceState: "assignment_coverage_content_unknown" }));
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
      previous.forEach((assignment) => lines.push(item.previousContentKnown
        ? `Your ${assignmentDescription(assignment, timeZone)} assignment was removed.`
        : "An assignment was removed from your schedule."));
    } else if (item.kind === "assignment_update") {
      if (item.previousContentKnown && previous.length && current.length) {
        const pairedCount = Math.max(previous.length, current.length);
        for (let index = 0; index < pairedCount; index += 1) {
          const before = previous[index];
          const after = current[index];
          if (before && after) lines.push(`Updated: ${assignmentDescription(before, timeZone)} -> ${assignmentDescription(after, timeZone)}`);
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

export const verifyScheduleChangeReviewToken = ({ token, secret, now = Date.now() } = {}) => {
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
        !Number.isFinite(payload.createdAt) || !Number.isFinite(payload.expiresAt) || payload.expiresAt <= now) return null;
    return payload;
  } catch {
    return null;
  }
};
