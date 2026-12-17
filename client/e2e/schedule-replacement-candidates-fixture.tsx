import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import type {
  ReplacementCandidateCommunicationEligibility,
  TeamRosterMember,
} from "../src/api/authTypes";
import Button from "../src/components/Button/Button";
import Modal from "../src/components/Modal/Modal";
import { CurrentMemberIdentityProvider } from "../src/pages/Teams/components/CurrentUserMemberIndicator";
import SmsConfirmationModal from "../src/pages/Teams/components/SmsConfirmationModal";
import ScheduleNeedsAttention, { type ScheduleNeedsAttentionItem } from "../src/pages/Teams/schedule/ScheduleNeedsAttention";

const members: TeamRosterMember[] = [
  { memberId: "decliner", churchId: "fixture", firstName: "Jordan", lastName: "Lee", positionIds: ["camera"], blockoutDates: [] },
  { memberId: "alex", churchId: "fixture", firstName: "Alex", lastName: "Rivera", positionIds: ["camera"], blockoutDates: [] },
  { memberId: "riley", churchId: "fixture", firstName: "Riley", lastName: "Chen", positionIds: ["camera"], qualifications: [{ qualificationId: "training", areaId: "camera-training", status: "in_training" }], desiredPositionIds: ["camera"], blockoutDates: [] },
  { memberId: "casey", churchId: "fixture", firstName: "Casey", lastName: "Patel", positionIds: ["camera"], blockoutDates: [] },
  { memberId: "taylor", churchId: "fixture", firstName: "Taylor", lastName: "Morgan", positionIds: ["camera"], blockoutDates: [] },
];

const reviewCandidate = (
  memberId: string,
  availabilityAnswer: "available" | "unavailable" | undefined,
  extras: Partial<ScheduleNeedsAttentionItem["candidates"][number]> = {},
): ScheduleNeedsAttentionItem["candidates"][number] => ({
  member: members.find((member) => member.memberId === memberId)!,
  availabilityAnswer,
  assignmentCount: memberId === "alex" ? 1 : 0,
  lastServedDate: memberId === "alex" ? "2026-12-06" : undefined,
  servingFrequencyTargetReached: memberId === "alex",
  desiresPosition: memberId === "riley",
  recommendationEligible: true,
  manualAssignmentAllowed: true,
  issue: "",
  ...extras,
});

const initialItem: ScheduleNeedsAttentionItem = {
  occurrence: {
    occurrenceId: "sunday@2027-01-03",
    serviceId: "sunday",
    serviceIds: ["sunday"],
    name: "Sunday Gathering",
    startsAt: "2027-01-03T15:00:00.000Z",
  },
  column: {
    columnKey: "camera::0",
    positionId: "camera",
    position: { positionId: "camera", churchId: "fixture", teamId: "media", name: "Camera" },
    slot: 0,
    totalSlots: 1,
    label: "Camera",
  },
  holderId: "decliner",
  replacementInvitation: null,
  candidates: [
    reviewCandidate("alex", "available"),
    reviewCandidate("riley", undefined, { qualificationStatus: "In training" }),
    reviewCandidate("casey", "available"),
  ],
  reviewOnlyCandidates: [
    reviewCandidate("taylor", "unavailable", {
      recommendationEligible: false,
      issue: "Marked unavailable for this service",
    }),
  ],
  candidatesLoading: false,
  candidateError: "",
  communicationEligibilityState: "idle",
  communicationEligibilityScopeKey: "fixture:sunday:camera::0:alex,riley,casey",
  communicationEligibilityByMemberId: {},
  communicationEligibilityError: "",
  preparingReplacementAction: "",
};

const channelStatus: Record<string, ReplacementCandidateCommunicationEligibility> = {
  alex: {
    email: { status: "available", reason: "Email is available now. Delivery is checked again before sending." },
    sms: { status: "available", reason: "Text messaging is available now. Consent and delivery are checked again before sending." },
  },
  riley: {
    email: { status: "available", reason: "Email is available now. Delivery is checked again before sending." },
    sms: { status: "missing_consent", reason: "Consent is not recorded for this number." },
  },
  casey: {
    email: { status: "provider_unavailable", reason: "Delivery is not available right now." },
    sms: { status: "provider_unavailable", reason: "Church messaging setup needs attention right now." },
  },
};

const ScheduleReplacementCandidatesFixture = () => {
  const [item, setItem] = useState(initialItem);
  const [preparedCandidate, setPreparedCandidate] = useState<TeamRosterMember | null>(null);
  const [preparedChannel, setPreparedChannel] = useState<"sms" | "email" | "">("");
  const [smsPreviewOpen, setSmsPreviewOpen] = useState(false);
  const [emailPreviewOpen, setEmailPreviewOpen] = useState(false);
  const [assignmentPickerCandidate, setAssignmentPickerCandidate] = useState<TeamRosterMember | null>(null);
  const assignmentsMade = 0;
  const [notificationsSent, setNotificationsSent] = useState(0);

  const checkCommunicationEligibility = (_current: ScheduleNeedsAttentionItem, memberIds: string[]) => {
    setItem((current) => ({
      ...current,
      communicationEligibilityState: "loading",
      communicationEligibilityByMemberId: {},
      communicationEligibilityError: "",
    }));
    window.setTimeout(() => {
      setItem((current) => ({
        ...current,
        communicationEligibilityState: "loaded",
        communicationEligibilityByMemberId: Object.fromEntries(memberIds.map((memberId) => [memberId, channelStatus[memberId]])),
      }));
    }, 180);
  };

  const assignCandidate = (_current: ScheduleNeedsAttentionItem, memberId: string) => {
    const selected = members.find((member) => member.memberId === memberId) || null;
    setAssignmentPickerCandidate(selected);
  };

  const prepareInvitation = (_current: ScheduleNeedsAttentionItem, memberId: string, channel: "sms" | "email") => {
    const selected = members.find((member) => member.memberId === memberId) || null;
    if (!selected) return;
    setPreparedCandidate(selected);
    setPreparedChannel(channel);
    setItem((current) => ({
      ...current,
      replacementInvitation: {
        intentId: "prepared-invitation",
        churchId: "fixture",
        intentType: "replacement_request",
        sourceType: "team_schedule",
        sourceId: "schedule-fixture",
        sourceVersion: "fixture",
        memberId,
        occurrenceId: current.occurrence.occurrenceId,
        cellKey: current.column.columnKey,
        channel,
        status: channel === "sms" ? "preview" : "ready",
        replacementState: "preparation",
        createdAt: "2026-12-17T15:00:00.000Z",
        updatedAt: "2026-12-17T15:00:00.000Z",
      } as NonNullable<ScheduleNeedsAttentionItem["replacementInvitation"]>,
    }));
    if (channel === "sms") setSmsPreviewOpen(true);
    else setEmailPreviewOpen(true);
  };

  const closePreviews = () => {
    setSmsPreviewOpen(false);
    setEmailPreviewOpen(false);
  };

  return (
    <CurrentMemberIdentityProvider memberId={null}>
      <main className="min-h-screen bg-gray-950 p-3 text-white sm:p-5">
        <header className="mx-auto mb-4 max-w-6xl">
          <p className="text-xs text-gray-400">Media team · January 2027 schedule</p>
          <h1 className="text-lg font-semibold">Schedule workspace</h1>
          <p className="text-sm text-gray-400">The original assignment remains in place while its replacement is reviewed.</p>
        </header>
        <div className="mx-auto max-w-6xl">
          <ScheduleNeedsAttention
            items={[item]}
            teamName="Media"
            members={members}
            duplicateFirstNames={new Set(["jordan", "alex", "riley", "casey", "taylor"])}
            serviceTimeZone="America/New_York"
            invitationStatusLoaded
            onReviewCandidates={() => {}}
            onAssignCandidate={assignCandidate}
            onPrepareInvitation={prepareInvitation}
            onCheckCommunicationEligibility={checkCommunicationEligibility}
          />
          <div className="mt-3 flex flex-wrap gap-3 rounded border border-gray-800 bg-gray-900 px-3 py-2 text-xs text-gray-300">
            <span>Assignments made: <strong data-testid="assignment-count">{assignmentsMade}</strong></span>
            <span>Notifications sent: <strong data-testid="notification-count">{notificationsSent}</strong></span>
          </div>
          {assignmentPickerCandidate ? (
            <div role="dialog" aria-label="Assignment picker fixture" className="mt-3 flex flex-wrap items-center gap-3 rounded border border-gray-700 bg-gray-900 p-3">
              <p className="mr-auto text-sm">Assignment picker opened for {assignmentPickerCandidate.firstName}. No assignment has been made.</p>
              <Button variant="secondary" onClick={() => setAssignmentPickerCandidate(null)}>Return to schedule</Button>
            </div>
          ) : null}
        </div>
      </main>
      <SmsConfirmationModal
        isOpen={smsPreviewOpen}
        recipientName={preparedCandidate ? preparedCandidate.firstName + " " + preparedCandidate.lastName : ""}
        recipientMemberId={preparedCandidate?.memberId}
        phoneNumberSnapshot="••• ••• 0101"
        message={"Media · Sunday Gathering · Camera\nJordan Lee declined this assignment. Would you be available to fill it?"}
        segmentCount={1}
        onCancel={closePreviews}
        onSend={() => {
          setNotificationsSent((count) => count + 1);
          closePreviews();
        }}
      />
      <Modal
        isOpen={emailPreviewOpen}
        onClose={closePreviews}
        title="Review replacement invitation email"
        description="Review the personalized invitation before sending it."
        size="lg"
      >
        <div className="space-y-3">
          <div className="space-y-1 text-sm text-gray-200">
            <p><span className="font-medium">To:</span> {preparedCandidate?.email}</p>
            <p><span className="font-medium">Subject:</span> Invitation to serve: Sunday Gathering · Camera</p>
            <p className="text-xs text-gray-400">The invitation expires 48 hours after sending or when the service starts, whichever comes first.</p>
          </div>
          <pre aria-label="Invitation email preview" className="max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded border border-gray-700 bg-gray-950 p-3 text-xs text-gray-200">
            {"Hi " + (preparedCandidate?.firstName || "") + ",\n\nJordan Lee declined the Camera assignment for Sunday Gathering on January 3 at 10:00 AM EST. Would you be available to take this position?\n\nYou will not be assigned unless you accept."}
          </pre>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={closePreviews}>Cancel</Button>
            <Button variant="cta" onClick={() => {
              setNotificationsSent((count) => count + 1);
              closePreviews();
            }}>Send invitation email</Button>
          </div>
        </div>
      </Modal>
      <output data-testid="fixture-prepared-channel" className="sr-only">{preparedChannel}</output>
      <output data-testid="fixture-assignment-count" className="sr-only">{assignmentsMade}</output>
    </CurrentMemberIdentityProvider>
  );
};

createRoot(document.getElementById("root")!).render(<ScheduleReplacementCandidatesFixture />);
