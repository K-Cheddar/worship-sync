import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { planSchedulingCycle, resolveEffectiveSchedulingSettings, schedulingSettingsIdFor } from "./schedulingCycles.js";

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

const deleteChurchRows = async (db, collection, churchId) => {
  const rows = await db.collection(collection).where("churchId", "==", churchId).limit(1000).get();
  await Promise.all(rows.docs.map((row) => row.ref.delete()));
};

test("live scheduling creates the availability request, emails once, and recovers from a repeated run", { skip: !enabled }, async () => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "scheduling-email-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  // Keep dotenv from supplying a live Realtime Database to this Firestore-only fixture.
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";

  const { authHandlers, authRuntimeInfo, COLLECTIONS, runSchedulingAutomationProcessor,
    seedChurchServiceTimesForServerTests, setSendEmailForServerTests } = await import("../authService.js");
  const { getFirestore } = await import("firebase-admin/firestore");
  assert.equal(authRuntimeInfo.hasFirestore, true);
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `scheduling-email-church-${suffix}`;
  const teamId = `scheduling-email-team-${suffix}`;
  const positionId = `scheduling-email-position-${suffix}`;
  const positionedMemberId = `scheduling-email-positioned-${suffix}`;
  const noEmailMemberId = `scheduling-email-no-contact-${suffix}`;
  const directEmailMemberIds = Array.from({ length: 51 }, (_, index) => `scheduling-email-direct-${suffix}-${index}`);
  const settingsId = schedulingSettingsIdFor({ churchId });
  const namespace = `scheduling-email-${suffix}`;
  let currentTime = new Date("2026-11-27T15:00:00.000Z");
  let activeFormId = "";
  let activeCycleId = "";
  let reminderMutationAttempted = false;
  let responseInjectedDuringReminder = false;
  let responseInjectedMemberId = "";
  const recordAppliedResponse = async (memberId) => {
    const recipientId = `teamIntakeRecipient_${createHash("sha256").update(`${activeFormId}:${memberId}`).digest("hex").slice(0, 32)}`;
    const recipientRef = db.collection(COLLECTIONS.teamIntakeRecipients).doc(recipientId);
    const recipientSnapshot = await recipientRef.get();
    assert.equal(recipientSnapshot.exists, true);
    const submissionId = `teamIntakeSubmission_${createHash("sha256").update(recipientId).digest("hex").slice(0, 32)}`;
    const submittedAt = currentTime.toISOString();
    await Promise.all([
      recipientRef.set({ submissionId, respondedAt: submittedAt, updatedAt: submittedAt }, { merge: true }),
      db.collection(COLLECTIONS.teamIntakeSubmissions).doc(submissionId).set({
        submissionId, churchId, formId: activeFormId, memberId, appliedMemberId: memberId,
        status: "applied", submittedAt, availability: "unavailable",
      }),
    ]);
  };
  const collectionNames = [
    COLLECTIONS.notificationIntents,
    COLLECTIONS.memberships,
    COLLECTIONS.teamIntakeSubmissions,
    COLLECTIONS.teamIntakeRecipients,
    COLLECTIONS.teamIntakeForms,
    COLLECTIONS.teamAvailabilityFormCreationGuards,
    COLLECTIONS.teamSchedulingActions,
    COLLECTIONS.teamSchedulingCycles,
    COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions,
    COLLECTIONS.teamRosterMembers,
    COLLECTIONS.teams,
    COLLECTIONS.teamSchedulingAutomationSettings,
    COLLECTIONS.churches,
  ];
  const providerCalls = [];
  const acceptedByIdempotencyKey = new Map();
  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    if (payload.tags?.category === "availability_follow_up" && !reminderMutationAttempted) {
      reminderMutationAttempted = true;
      const readyIntents = await db.collection(COLLECTIONS.notificationIntents)
        .where("churchId", "==", churchId).where("cycleId", "==", activeCycleId)
        .where("formId", "==", activeFormId).where("intentType", "==", "availability_follow_up")
        .where("channel", "==", "email").where("status", "==", "ready").limit(5).get();
      const pending = readyIntents.docs.find((doc) => doc.data().memberId);
      if (pending) {
        responseInjectedMemberId = pending.data().memberId;
        await recordAppliedResponse(responseInjectedMemberId);
        responseInjectedDuringReminder = true;
      }
    }
    if (acceptedByIdempotencyKey.has(payload.idempotencyKey)) {
      return { id: acceptedByIdempotencyKey.get(payload.idempotencyKey) };
    }
    const id = `resend-test-${acceptedByIdempotencyKey.size + 1}`;
    acceptedByIdempotencyKey.set(payload.idempotencyKey, id);
    return { id };
  });

  try {
    await db.collection(COLLECTIONS.churches).doc(churchId).set({
      churchId,
      name: "Demo Church",
      status: "active",
      serviceTimeZone: "UTC",
      intakeFormDefaults: { team_availability: {} },
    });
    await db.collection(COLLECTIONS.teams).doc(teamId).set({
      teamId,
      churchId,
      name: "Media Team",
      memberIds: [noEmailMemberId, ...directEmailMemberIds],
      archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
      positionId,
      churchId,
      teamId,
      name: "Camera",
      archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(positionedMemberId).set({
      memberId: positionedMemberId,
      churchId,
      firstName: "Alex",
      lastName: "Position",
      email: "alex.position@example.com",
      positionIds: [positionId],
      archivedAt: null,
      teamMemberships: {},
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(noEmailMemberId).set({
      memberId: noEmailMemberId,
      churchId,
      firstName: "Taylor",
      lastName: "NoContact",
      email: "",
      positionIds: [],
      archivedAt: null,
      teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
    });
    await Promise.all(directEmailMemberIds.map((memberId, index) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
      memberId,
      churchId,
      firstName: `Direct${index}`,
      lastName: "Member",
      email: `scheduling-direct-${suffix}-${index}@example.com`,
      positionIds: [],
      archivedAt: null,
      teamMemberships: {},
    })));
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
      settingsId,
      churchId,
      teamId: null,
      scopeType: "church_defaults",
      settings: {
        frequency: "monthly",
        preparationDay: 24,
        availabilityRequestLeadDays: 60,
        followUpAfterDays: 3,
        leaderSummaryAfterDays: 3,
        availabilityResponseLeadDays: 14,
        localExecutionTime: "09:00",
        publicationPolicy: "manual",
      },
      availabilityAutomationEnabled: true,
      availabilityFormCreationEnabled: true,
      availabilityAutomationActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryEnabled: true,
      availabilityEmailDeliveryActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryDisabledAt: null,
      availabilitySmsDeliveryEnabled: false,
      revision: 1,
    });
    seedChurchServiceTimesForServerTests({
      churchId,
      services: [{
        id: "sabbath-service",
        serviceId: "sabbath-service",
        churchId,
        name: "Sabbath Service",
        reccurence: "weekly",
        dayOfWeek: 6,
        time: "10:00",
        positionRequirements: [{ positionId, count: 1 }],
      }],
    });

    const run = (mode = "live", targetPeriodId = "2027-02") => runSchedulingAutomationProcessor({
      mode,
      churchId,
      teamId,
      periodId: targetPeriodId,
      limit: 10,
      processorStateNamespace: namespace,
      now: () => new Date(currentTime),
    });
    const dryRun = await run("dry-run");
    const requestPreview = dryRun.actions.find((action) => action.actionType === "availability_request")
      ?.availabilityPreview;
    assert.deepEqual({
      formAction: requestPreview?.formAction,
      recipientCount: requestPreview?.recipientCount,
      emailEligibleCount: requestPreview?.emailEligibleCount,
      noEmailContactCount: requestPreview?.noEmailContactCount,
    }, {
      formAction: "create",
      recipientCount: 53,
      emailEligibleCount: 52,
      noEmailContactCount: 1,
    });
    for (const collection of [COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamIntakeForms,
      COLLECTIONS.teamIntakeRecipients, COLLECTIONS.notificationIntents, COLLECTIONS.teamSchedulingActions]) {
      assert.equal((await db.collection(collection).where("churchId", "==", churchId).get()).size, 0,
        `dry-run must not write to ${collection}`);
    }
    assert.equal(providerCalls.length, 0, "dry-run must not call the email provider");

    const first = await run();
    const firstActionRows = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => ({ actionType: doc.data().actionType, state: doc.data().state,
        lastError: doc.data().lastError, result: doc.data().result }));
    assert.equal(first.summary.completed, 1, JSON.stringify({ summary: first.summary, actions: firstActionRows }));
    assert.equal(first.summary.claimed, 2, JSON.stringify({ summary: first.summary, actions: firstActionRows }));

    const cycles = await db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", churchId).get();
    const forms = await db.collection(COLLECTIONS.teamIntakeForms).where("churchId", "==", churchId).get();
    assert.equal(cycles.size, 1);
    assert.equal(forms.size, 1);
    const cycle = cycles.docs[0].data();
    activeCycleId = cycle.cycleId;
    const form = forms.docs[0].data();
    activeFormId = form.formId;
    assert.equal(form.teamIds[0], teamId);
    assert.equal(form.startDate, "2027-02-01");
    assert.equal(form.endDate, "2027-02-28");
    assert.equal(form.responseDeadline, cycle.deadlines.availabilityResponse.localDate);
    assert.ok(form.availabilityOccurrences.some((occurrence) => occurrence.serviceId === "sabbath-service"));

    const recipients = await db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(recipients.size, 53);
    assert.ok(recipients.docs.every((doc) => doc.data().recipientTokenCiphertext && doc.data().recipientTokenHash));
    const byMember = new Map(recipients.docs.map((doc) => [doc.data().memberId, { recipientId: doc.id, ...doc.data() }]));
    assert.ok(byMember.has(positionedMemberId), "position-based team eligibility must create a recipient");
    assert.ok(byMember.has(noEmailMemberId), "lack of email must not exclude the availability request");
    assert.equal(await authHandlers.isAvailabilityRecipientInFormScope({
      churchId, formId: form.formId, recipientId: byMember.get(noEmailMemberId).recipientId, memberId: noEmailMemberId,
    }), true);
    const credentialsByRecipientId = new Map(recipients.docs.map((doc) => [doc.id, {
      recipientTokenHash: doc.data().recipientTokenHash,
      recipientTokenCiphertext: doc.data().recipientTokenCiphertext,
    }]));

    const intents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(intents.size, 52);
    const allIntentRows = intents.docs.map((doc) => doc.data());
    const sentIntents = allIntentRows.filter((row) => row.status === "sent");
    assert.equal(sentIntents.length, 50);
    assert.ok(sentIntents.every((intent) => intent.channel === "email" && intent.providerMessageId));
    assert.ok(sentIntents.every((intent) => !Object.hasOwn(intent, "publicUrl")));
    assert.ok(allIntentRows.some((intent) => intent.memberId === positionedMemberId));
    assert.equal(providerCalls.length, 50);
    assert.ok(providerCalls.every((call) => /February 2027 availability/.test(call.subject)));
    assert.ok(providerCalls.every((call) => /\/a\//.test(call.textBody) && call.idempotencyKey));

    const actions = await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get();
    const requestAction = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_request");
    const deliveryAction = actions.docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_email_delivery");
    assert.equal(requestAction.state, "completed");
    assert.equal(deliveryAction.state, "retryable_failure");
    assert.equal(deliveryAction.result.acceptedCount, 50);
    assert.equal(deliveryAction.result.pendingCount, 2);
    assert.equal(deliveryAction.result.noEmailContactCount, 1);
    assert.equal(deliveryAction.result.uncertainCount, 0);

    // Simulate a previously queued intent whose member no longer has email.
    // It must not disappear from reconciliation merely because current audience
    // discovery excludes that member.
    const queued = intents.docs.find((doc) => doc.data().status === "ready").data();
    const obsoleteRef = db.collection(COLLECTIONS.notificationIntents).doc(`obsolete-${suffix}`);
    await obsoleteRef.set({ ...queued, intentId: obsoleteRef.id, memberId: noEmailMemberId,
      recipientId: byMember.get(noEmailMemberId).recipientId, idempotencyKey: `obsolete-${suffix}` });
    currentTime = new Date("2026-11-27T15:01:00.000Z");
    const continued = await run();
    assert.equal(continued.summary.claimed, 1);
    assert.equal(continued.summary.completed, 1);
    assert.equal(providerCalls.length, 52);
    assert.ok(providerCalls.some((call) => /alex\.position@example\.com/.test(call.to)));
    const completedDelivery = (await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("churchId", "==", churchId).get()).docs.map((doc) => doc.data())
      .find((action) => action.actionType === "availability_email_delivery");
    assert.equal(completedDelivery.state, "completed");
    assert.equal(completedDelivery.result.acceptedCount, 52);
    assert.equal((await obsoleteRef.get()).data().status, "suppressed");
    assert.equal(completedDelivery.result.suppressedCount, 1);
    await obsoleteRef.delete();

    const repeated = await run();
    assert.equal(repeated.summary.claimed, 0);
    assert.equal(providerCalls.length, 52);
    assert.equal((await db.collection(COLLECTIONS.teamIntakeForms).where("churchId", "==", churchId).get()).size, 1);
    assert.equal((await db.collection(COLLECTIONS.notificationIntents).where("churchId", "==", churchId).get()).size, 52);
    const finalRecipients = await db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId).where("formId", "==", form.formId).get();
    assert.equal(finalRecipients.size, credentialsByRecipientId.size);
    for (const row of finalRecipients.docs) {
      assert.deepEqual({
        recipientTokenHash: row.data().recipientTokenHash,
        recipientTokenCiphertext: row.data().recipientTokenCiphertext,
      }, credentialsByRecipientId.get(row.id));
    }

    // The response contract counts applied submissions, including an all-unavailable response.
    await recordAppliedResponse(directEmailMemberIds[0]);
    await recordAppliedResponse(directEmailMemberIds[1]);

    // More than 500 unrelated, historical SMS rows must not exhaust a targeted email-purpose query.
    const manualSmsRows = Array.from({ length: 501 }, (_, index) => ({
      intentId: `manual-sms-${suffix}-${index}`,
      churchId,
      formId: activeFormId,
      cycleId: cycle.cycleId,
      intentType: "availability_request",
      sourceType: "manual",
      status: "sent",
      recipientId: `manual-recipient-${index}`,
      createdAt: currentTime.toISOString(),
    }));
    await Promise.all(manualSmsRows.map((row) => db.collection(COLLECTIONS.notificationIntents).doc(row.intentId).set(row)));

    currentTime = new Date("2026-11-29T15:01:00.000Z");
    const earlyReminderRun = await run();
    assert.equal(earlyReminderRun.summary.claimed, 1);
    assert.equal(earlyReminderRun.summary.waitingForDelivery, 1);
    assert.equal(providerCalls.length, 52, "the configured interval must elapse after actual initial acceptance");
    const waitingReminder = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_follow_up");
    assert.equal(waitingReminder.state, "retryable_failure");
    assert.equal(waitingReminder.nextAttemptAt, "2026-11-30T15:00:00.000Z");

    currentTime = new Date("2026-11-30T15:01:00.000Z");
    const reminderRun = await run();
    assert.equal(reminderRun.summary.completed, 1);
    assert.equal(responseInjectedDuringReminder, true, "a response arriving after intent creation must suppress an unsent reminder");
    const reminderIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "availability_follow_up")
      .where("channel", "==", "email").get();
    const reminderRows = reminderIntents.docs.map((doc) => doc.data());
    assert.equal(reminderRows.filter((row) => row.status === "sent").length, 49);
    assert.equal(reminderRows.filter((row) => row.status === "suppressed").length, 1);
    assert.equal(reminderRows.find((row) => row.memberId === responseInjectedMemberId)?.status, "suppressed");
    const reminderAction = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "availability_follow_up");
    assert.equal(reminderAction.state, "completed");
    assert.equal(reminderAction.result.acceptedCount, 49);
    const acceptedBeforeRepeat = providerCalls.length;
    await Promise.all([run(), run()]);
    assert.equal(providerCalls.length, acceptedBeforeRepeat, "repeated concurrent reminder runs must not duplicate accepted sends");

    const eligibleLeaders = [
      { uid: `admin-${suffix}`, email: `admin-${suffix}@example.com`, role: "admin",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "on" } },
      { uid: `lead-${suffix}`, email: `lead-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "default" } },
      { uid: `muted-lead-${suffix}`, email: `muted-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [teamId]: "edit" } }, notifications: { scheduleResponses: "off" } },
      { uid: `other-team-lead-${suffix}`, email: `other-${suffix}@example.com`, role: "member",
        permissions: { teamScopes: { [`other-team-${suffix}`]: "edit" } }, notifications: { scheduleResponses: "on" } },
      { uid: `global-editor-${suffix}`, email: `global-${suffix}@example.com`, role: "member",
        permissions: { teams: "edit", teamScopes: {} }, notifications: { scheduleResponses: "on" } },
    ];
    await Promise.all(eligibleLeaders.flatMap((leader) => [
      db.collection(COLLECTIONS.users).doc(leader.uid).set({ uid: leader.uid, primaryEmail: leader.email, email: leader.email, disabled: false }),
      db.collection(COLLECTIONS.memberships).doc(`${churchId}_${leader.uid}`).set({
        churchId, userId: leader.uid, role: leader.role, status: "active",
        permissions: leader.permissions, notifications: leader.notifications,
      }),
    ]));
    currentTime = new Date("2026-12-01T15:00:00.000Z");
    const summaryRun = await Promise.all([run(), run()]);
    assert.equal(summaryRun.reduce((sum, result) => sum + result.summary.completed, 0), 1);
    const summaryIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "leader_summary")
      .where("channel", "==", "email").get();
    const summaryRows = summaryIntents.docs.map((doc) => doc.data());
    assert.equal(summaryRows.filter((row) => row.status === "sent").length, 2);
    assert.deepEqual(new Set(summaryRows.map((row) => row.recipientId)),
      new Set([`admin-${suffix}`, `lead-${suffix}`]));
    const summaryAction = (await db.collection(COLLECTIONS.teamSchedulingActions).where("churchId", "==", churchId).get())
      .docs.map((doc) => doc.data()).find((action) => action.actionType === "leader_summary");
    assert.equal(summaryAction.state, "completed");
    assert.equal(summaryAction.result.volunteersRequested, 53);
    assert.equal(summaryAction.result.responsesReceived, 3);
    assert.equal(summaryAction.result.responsesOutstanding, 50);
    const summaryEmails = providerCalls.filter((call) => call.tags?.category === "leader_summary");
    assert.equal(summaryEmails.length, 2);
    assert.ok(summaryEmails.every((call) => /Volunteers requested:\s*53/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => /Responses received:\s*3/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => /Responses outstanding:\s*50/.test(call.textBody)));
    assert.ok(summaryEmails.every((call) => call.textBody.includes("/#/teams")));
    assert.ok(summaryEmails.every((call) => !call.textBody.includes("/a/")));

    const preservedManualSms = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).get();
    const smsRows = preservedManualSms.docs.filter((doc) => doc.data().sourceType === "manual");
    assert.equal(smsRows.length, 501);
    assert.ok(smsRows.every((doc) => !Object.hasOwn(doc.data(), "channel")));

    const beforeDeadlineChecks = providerCalls.length;
    const currentDefaults = (await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).get()).data();
    const effective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: { mode: "inherit" } });
    const seedCycle = async (periodId, seededFormId, { reminderState = "pending", responseDeadlineLocalDate,
      followUpDueAt = currentTime.toISOString() } = {}) => {
      const planned = planSchedulingCycle({ churchId, teamId, periodId, serviceTimeZone: "UTC", effective,
        createdAt: currentTime.toISOString(), createdBy: null });
      if (responseDeadlineLocalDate) {
        planned.cycle.deadlines.availabilityResponse = {
          ...planned.cycle.deadlines.availabilityResponse,
          localDate: responseDeadlineLocalDate,
          dueAt: "2026-12-22T00:00:00.000Z",
        };
      }
      planned.cycle.automationEnabled = true;
      planned.cycle.availabilityFormCreationEnabled = true;
      planned.cycle.activationBoundaryAt = currentDefaults.availabilityAutomationActivatedAt;
      planned.cycle.availabilityFormIds = [seededFormId];
      const actionsForCycle = planned.actions.map((action) => {
        if (["availability_request", "availability_email_delivery"].includes(action.actionType)) {
          return { ...action, state: "completed", enabled: false, relatedFormId: seededFormId };
        }
        if (action.actionType === "availability_follow_up") {
          return { ...action, state: reminderState, enabled: reminderState === "pending",
            dueAt: followUpDueAt,
            relatedFormId: seededFormId,
            deliveryAuthorization: { kind: "catch_up", authorizedAt: currentTime.toISOString(),
              activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt, authorizedBy: `admin-${suffix}` } };
        }
        if (action.actionType === "leader_summary") return { ...action, state: "completed", enabled: false };
        return action;
      });
      const responseDeadline = planned.cycle.deadlines.availabilityResponse.localDate;
      const form = {
        formId: seededFormId, churchId, purpose: "team_availability", active: true, archivedAt: null,
        schedulingCycleId: planned.cycle.cycleId, teamIds: [teamId], startDate: planned.cycle.periodStart,
        endDate: planned.cycle.periodEnd, responseDeadline,
        enabledFields: ["availability"], availabilityOccurrences: [{ occurrenceId: `occ-${seededFormId}`, startsAt: "2027-01-01T10:00:00.000Z" }],
      };
      await Promise.all([
        db.collection(COLLECTIONS.teamSchedulingCycles).doc(planned.cycle.cycleId).set(planned.cycle),
        db.collection(COLLECTIONS.teamIntakeForms).doc(seededFormId).set(form),
        ...actionsForCycle.map((action) => db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId).set(action)),
      ]);
      return { cycle: planned.cycle, actions: actionsForCycle, form };
    };

    // A late but accepted initial request cannot trigger an immediate reminder when the full interval will not fit.
    currentTime = new Date("2026-12-20T15:00:00.000Z");
    const lateFormId = `late-form-${suffix}`;
    const late = await seedCycle("2027-03", lateFormId, { responseDeadlineLocalDate: "2026-12-21" });
    const lateMemberId = `late-member-${suffix}`;
    const lateRecipientId = `teamIntakeRecipient_${createHash("sha256").update(`${lateFormId}:${lateMemberId}`).digest("hex").slice(0, 32)}`;
    const teamSnapshot = await db.collection(COLLECTIONS.teams).doc(teamId).get();
    await Promise.all([
      db.collection(COLLECTIONS.teams).doc(teamId).set({ memberIds: [...(teamSnapshot.data().memberIds || []), lateMemberId] }, { merge: true }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(lateMemberId).set({
        memberId: lateMemberId, churchId, firstName: "Late", lastName: "Acceptance", email: `late-${suffix}@example.com`,
        archivedAt: null, positionIds: [], teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
      }),
      db.collection(COLLECTIONS.teamIntakeRecipients).doc(lateRecipientId).set({
        recipientId: lateRecipientId, churchId, formId: lateFormId, memberId: lateMemberId, revokedAt: null,
      }),
    ]);
    // A reminder can be claimed while the initial worker is still preparing this recipient.
    const initialActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_email_delivery").actionId);
    await initialActionRef.update({ state: "claimed", claimExpiresAt: "2026-12-20T15:05:00.000Z" });
    await run("live", "2027-03");
    const reminderRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_follow_up").actionId);
    assert.equal((await reminderRef.get()).data().state, "retryable_failure");
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    await initialActionRef.update({ state: "completed" });
    currentTime = new Date("2026-12-20T15:01:00.000Z");
    const initialLogicalIdentity = [churchId, late.cycle.cycleId, lateFormId, lateRecipientId, "availability_request", "email"].join("|");
    const initialIdempotencyKey = createHash("sha256").update(initialLogicalIdentity).digest("hex");
    const initialIntentId = createHash("sha256").update(`${churchId}|notification-intent|${initialIdempotencyKey}`).digest("hex");
    await db.collection(COLLECTIONS.notificationIntents).doc(initialIntentId).set({
      intentId: initialIntentId, churchId, cycleId: late.cycle.cycleId, formId: lateFormId,
      recipientId: lateRecipientId, memberId: lateMemberId, intentType: "availability_request",
      channel: "email", idempotencyKey: initialIdempotencyKey, status: "sent",
      providerMessageId: `late-initial-${suffix}`, providerAcceptedAt: "2026-12-20T15:00:00.000Z",
      sentAt: "2026-12-20T15:00:00.000Z",
    });
    const lateResult = await run("live", "2027-03");
    assert.equal(lateResult.summary.skipped, 1);
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    const lateAction = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(
      late.actions.find((action) => action.actionType === "availability_follow_up").actionId).get()).data();
    assert.equal(lateAction.state, "skipped");
    assert.equal(lateAction.result.lateInitialNotificationSkippedCount, 1);

    // A cycle past its response deadline is held before the sender runs.
    const expired = await seedCycle("2026-12", `expired-form-${suffix}`);
    const expiredResult = await run("live", "2026-12");
    assert.ok(expiredResult.summary.skipped >= 1);
    assert.equal(providerCalls.length, beforeDeadlineChecks);
    const expiredAction = (await db.collection(COLLECTIONS.teamSchedulingActions).doc(
      expired.actions.find((action) => action.actionType === "availability_follow_up").actionId).get()).data();
    assert.equal(expiredAction.state, "skipped");

    // A malformed or mismatched submission must hold a leader summary so it
    // cannot report an authoritative response total from incomplete metadata.
    const reviewMemberId = noEmailMemberId;
    const reviewRecipientId = byMember.get(reviewMemberId).recipientId;
    const invalidSubmissionId = `invalid-submission-${suffix}`;
    const recipientRef = db.collection(COLLECTIONS.teamIntakeRecipients).doc(reviewRecipientId);
    await Promise.all([
      recipientRef.set({ submissionId: invalidSubmissionId }, { merge: true }),
      db.collection(COLLECTIONS.teamIntakeSubmissions).doc(invalidSubmissionId).set({
        submissionId: invalidSubmissionId, churchId, formId: `different-form-${suffix}`,
        memberId: reviewMemberId, appliedMemberId: reviewMemberId, status: "applied",
        submittedAt: currentTime.toISOString(), availability: "unavailable",
      }),
    ]);
    const beforeMetadataReview = providerCalls.length;
    const summaryActionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(summaryAction.actionId);
    await summaryActionRef.set({ state: "pending", enabled: true, dueAt: currentTime.toISOString(),
      relatedFormId: activeFormId }, { merge: true });
    const metadataReviewPreview = await run("dry-run", "2027-02");
    const previewAction = metadataReviewPreview.actions.find((action) => action.actionType === "leader_summary");
    assert.equal(previewAction?.availabilityPreview?.eligible, false);
    assert.equal(previewAction?.availabilityPreview?.responseMetadataReviewCount, 1);
    assert.equal(providerCalls.length, beforeMetadataReview, "dry-run must not dispatch an email");
    const metadataReviewResult = await run("live", "2027-02");
    assert.equal(metadataReviewResult.summary.reviewRequired, 1);
    assert.equal(providerCalls.length, beforeMetadataReview, "ambiguous response metadata must block the summary before dispatch");
    const heldSummary = (await summaryActionRef.get()).data();
    assert.equal(heldSummary.state, "review_required");
    assert.equal(heldSummary.result.lifecycle, "response_metadata_review_required");
    const heldIntents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("cycleId", "==", cycle.cycleId)
      .where("formId", "==", activeFormId).where("intentType", "==", "leader_summary")
      .where("channel", "==", "email").get();
    assert.equal(heldIntents.size, summaryRows.length, "the held run must not create more logical summary intents");

    const raceFormId = `preference-form-${suffix}`;
    const race = await seedCycle("2027-04", raceFormId);
    const linkedMembers = directEmailMemberIds.slice(0, 12);
    const membershipRef = (memberId) => db.collection(COLLECTIONS.memberships).doc(`${churchId}_${memberId}`);
    for (const memberId of linkedMembers) {
      await Promise.all([
        db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).update({ userId: memberId }),
        db.collection(COLLECTIONS.users).doc(memberId).set({ uid: memberId, email: `${memberId}@example.com` }),
        membershipRef(memberId).set({ churchId, userId: memberId, status: "active", role: "member" }),
      ]);
    }
    const prepared = await authHandlers.prepareAvailabilityNotificationRecipients({ churchId, formId: raceFormId,
      memberIds: linkedMembers, purpose: "availability_request", channel: "email", actorUid: "test" });
    const ordered = prepared.results.sort((a, b) => a.recipientId < b.recipientId ? -1 : 1);
    const [muted, removed] = ordered.slice(-2);
    let changed;
    setSendEmailForServerTests(async (payload) => {
      changed ||= Promise.all([
        membershipRef(muted.memberId).update({ "notifications.availabilityRequests": "off" }),
        membershipRef(removed.memberId).update({ status: "inactive" }),
      ]);
      await changed;
      return { id: payload.idempotencyKey };
    });
    const delivery = race.actions.find((action) => action.actionType === "availability_email_delivery");
    const deliveryRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(delivery.actionId);
    await deliveryRef.update({ state: "pending", enabled: true, dueAt: currentTime.toISOString(),
      deliveryAuthorization: { kind: "automatic", authorizedAt: currentTime.toISOString(),
        activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt } });
    await run("live", "2027-04");
    const delivered = (await deliveryRef.get()).data();
    assert.equal(delivered.result.acceptedCount, 10);
    const evidence = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("formId", "==", raceFormId).get();
    const reasons = new Map(evidence.docs.map((doc) => [doc.data().memberId, doc.data().suppressionReason]));
    assert.equal(reasons.get(muted.memberId), "email_preference_disabled");
    assert.equal(reasons.get(removed.memberId), "account_not_active");
  } finally {
    setSendEmailForServerTests(null);
    await Promise.all(directEmailMemberIds.slice(0, 12).map((id) => db.collection(COLLECTIONS.users).doc(id).delete()));
    await Promise.all(collectionNames.map((collection) => deleteChurchRows(db, collection, churchId)));
  }
});

test("automatic draft preparation uses the saved schedule model and notifies leaders independently", { skip: !enabled }, async () => {
  process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED = "true";
  process.env.FIREBASE_PROJECT_ID = "demo-worshipsync";
  process.env.FIREBASE_CLIENT_EMAIL = "scheduling-email-test@demo-worshipsync.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  process.env.FIREBASE_DATABASE_URL = "";
  process.env.VITE_FIREBASE_DATABASE_URL = "";

  const { COLLECTIONS, runSchedulingAutomationProcessor, seedChurchServiceTimesForServerTests,
    setSendEmailForServerTests } = await import("../authService.js");
  const { buildTeamSchedulePeriod } = await import("../client/src/pages/Teams/schedule/teamSchedulePeriod.ts");
  const { makeSlotKey } = await import("../client/src/pages/Teams/schedule/scheduleRequirements.ts");
  const { getFirestore } = await import("firebase-admin/firestore");
  const db = getFirestore();
  const suffix = randomUUID();
  const churchId = `draft-prep-church-${suffix}`;
  const teamId = `draft-prep-team-${suffix}`;
  const positionId = `draft-prep-position-${suffix}`;
  const leaderId = `draft-prep-leader-${suffix}`;
  const volunteerId = `draft-prep-volunteer-${suffix}`;
  const leaderUid = `draft-prep-user-${suffix}`;
  const settingsId = schedulingSettingsIdFor({ churchId });
  const namespace = `draft-prep-${suffix}`;
  let currentTime = new Date("2026-11-27T15:00:00.000Z");
  let failFirstDraftNotification = true;
  const providerCalls = [];
  const collectionNames = [COLLECTIONS.notificationIntents, COLLECTIONS.memberships,
    COLLECTIONS.teamSchedulingActions, COLLECTIONS.teamSchedulingCycles, COLLECTIONS.teamSchedules,
    COLLECTIONS.teamPositions, COLLECTIONS.teamRosterMembers, COLLECTIONS.teams,
    COLLECTIONS.teamSchedulingAutomationSettings, COLLECTIONS.churches];
  setSendEmailForServerTests(async (payload) => {
    providerCalls.push(payload);
    if (payload.tags?.category === "draft_ready_notification" && failFirstDraftNotification) {
      failFirstDraftNotification = false;
      throw Object.assign(new Error("controlled temporary provider backoff"), { statusCode: 429 });
    }
    return { id: payload.idempotencyKey };
  });
  try {
    await db.collection(COLLECTIONS.churches).doc(churchId).set({
      churchId, name: "Draft Demo Church", status: "active", serviceTimeZone: "UTC",
    });
    await db.collection(COLLECTIONS.teams).doc(teamId).set({
      teamId, churchId, name: "Media Team", memberIds: [leaderId, volunteerId], archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamPositions).doc(positionId).set({
      positionId, churchId, teamId, name: "Camera", archivedAt: null,
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(leaderId).set({
      memberId: leaderId, churchId, userId: leaderUid, firstName: "Morgan", lastName: "Leader",
      email: "morgan@example.com", positionIds: [], archivedAt: null,
      teamMemberships: { [teamId]: { teamId, status: "active", active: true, isTeamLead: true } },
    });
    await db.collection(COLLECTIONS.teamRosterMembers).doc(volunteerId).set({
      memberId: volunteerId, churchId, firstName: "Casey", lastName: "Volunteer",
      email: "casey@example.com", positionIds: [positionId], servingFrequency: "as_needed",
      recurringAvailability: { weeksOfMonth: [], includeLastWeekOfMonth: false },
      archivedAt: null, teamMemberships: { [teamId]: { teamId, status: "active", active: true } },
    });
    await db.collection(COLLECTIONS.users).doc(leaderUid).set({
      uid: leaderUid, email: "morgan@example.com", primaryEmail: "morgan@example.com",
    });
    await db.collection(COLLECTIONS.memberships).doc(`${churchId}_${leaderUid}`).set({
      churchId, userId: leaderUid, status: "active", role: "member",
      notifications: { scheduleResponses: "default" },
    });
    await db.collection(COLLECTIONS.teamSchedulingAutomationSettings).doc(settingsId).set({
      settingsId, churchId, teamId: null, scopeType: "church_defaults",
      settings: {
        frequency: "monthly", preparationDay: 24, availabilityRequestLeadDays: 60,
        followUpAfterDays: 3, leaderSummaryAfterDays: 3, availabilityResponseLeadDays: 14,
        localExecutionTime: "09:00", publicationPolicy: "manual",
      },
      availabilityAutomationEnabled: true,
      availabilityFormCreationEnabled: false,
      availabilityAutomationActivatedAt: "2026-11-01T00:00:00.000Z",
      availabilityEmailDeliveryEnabled: true,
      availabilityEmailDeliveryActivatedAt: "2026-11-01T00:00:00.000Z",
      automaticDraftPreparationEnabled: true,
      automaticDraftPreparationActivatedAt: "2026-11-01T00:00:00.000Z",
      revision: 1,
    });
    const service = {
      id: "sabbath-service", serviceId: "sabbath-service", churchId, name: "Sabbath Service",
      reccurence: "weekly", dayOfWeek: 6, time: "10:00",
      positionRequirements: [{ positionId, count: 1 }],
    };
    seedChurchServiceTimesForServerTests({ churchId, services: [service] });

    const run = (mode, periodId = "2026-12") => runSchedulingAutomationProcessor({ mode, churchId, teamId, periodId,
      limit: 10, processorStateNamespace: namespace, now: () => new Date(currentTime) });
    const preview = await run("dry-run");
    const prepPreview = preview.actions.find((action) => action.actionType === "prepare_schedule_draft");
    assert.equal(prepPreview?.preparationPreview?.dryRun, true);
    assert.equal(prepPreview?.preparationPreview?.scheduleAction, "create");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 0);
    assert.equal(providerCalls.length, 0);

    const preparedRuns = await Promise.all([run("execute"), run("execute")]);
    const cycles = await db.collection(COLLECTIONS.teamSchedulingCycles).where("churchId", "==", churchId).get();
    assert.equal(cycles.size, 1);
    const cycle = cycles.docs[0].data();
    const cycleActionRows = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("cycleId", "==", cycle.cycleId).get();
    const actionIdFor = (actionType) => cycleActionRows.docs.find((doc) => doc.data().actionType === actionType)?.id;
    const prepActionId = actionIdFor("prepare_schedule_draft");
    const prepRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(prepActionId);
    const preparedAction = (await prepRef.get()).data();
    assert.equal(preparedAction.state, "completed", JSON.stringify({ summaries: preparedRuns.map((result) => result.summary), action: preparedAction }));
    assert.equal(preparedAction.result.lifecycle, "draft_prepared");
    assert.equal(preparedAction.result.publication, "manual");
    assert.equal(preparedAction.result.scheduleAction, "created");
    assert.ok(preparedAction.result.generatedAssignments > 0);
    assert.equal(preparedAction.result.unfilledPositions, 0);
    const scheduleRows = await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get();
    assert.equal(scheduleRows.size, 1);
    const schedule = scheduleRows.docs[0].data();
    assert.equal(schedule.published, false);
    assert.equal(schedule.occurrences.length, 4);
    assert.equal(Object.values(schedule.assignments).flatMap((row) => Object.values(row)).length, 4);
    assert.equal(providerCalls.length, 0, "execute mode must not dispatch the leader email");
    assert.equal(preparedRuns.reduce((sum, result) => sum + result.summary.claimed, 0), 1,
      "concurrent processors must claim the preparation action only once");

    currentTime = new Date("2026-11-27T15:01:00.000Z");
    await run("live");
    const notificationActionId = actionIdFor("draft_ready_notification");
    const notificationRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(notificationActionId);
    const failedNotification = (await notificationRef.get()).data();
    assert.equal(failedNotification.state, "retryable_failure");
    assert.equal(failedNotification.result.acceptedCount, 0);
    assert.equal(providerCalls.length, 1);
    assert.equal((await prepRef.get()).data().attemptCount, preparedAction.attemptCount,
      "a notification failure must not rerun Auto-fill");

    currentTime = new Date(Date.parse(failedNotification.nextAttemptAt) + 1000);
    await run("live");
    const notification = (await notificationRef.get()).data();
    assert.equal(notification.state, "completed");
    assert.equal(notification.result.acceptedCount, 1);
    assert.equal(providerCalls.length, 2);
    assert.match(providerCalls[0].subject, /December 2026 Media Team schedule is ready for review/);
    assert.match(providerCalls[1].textBody, /Assignments filled: 4 of 4/);
    assert.match(providerCalls[1].textBody, /publish when it is ready/i);
    assert.match(providerCalls[1].textBody, /scheduleId=/);
    const intents = await db.collection(COLLECTIONS.notificationIntents)
      .where("churchId", "==", churchId).where("intentType", "==", "draft_ready_notification").get();
    assert.equal(intents.size, 1);
    assert.equal(intents.docs[0].data().status, "sent");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).doc(schedule.scheduleId).get()).data().published, false);

    const attemptsBeforeRepeat = (await prepRef.get()).data().attemptCount;
    await run("live");
    assert.equal(providerCalls.length, 2, "accepted notification must not be sent again");
    assert.equal((await prepRef.get()).data().attemptCount, attemptsBeforeRepeat, "notification retry must not rerun Auto-fill");
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 1);

    currentTime = new Date("2026-12-25T15:00:00.000Z");
    const januaryPeriod = buildTeamSchedulePeriod({
      services: [service], positions: [{ positionId, churchId, teamId, name: "Camera", archivedAt: null }],
      teamId, schedules: [], startDate: "2027-01-01", endDate: "2027-01-31", timeZone: "UTC",
    });
    const existingScheduleId = `manually-started-january-draft-${suffix}`;
    const existingScheduleAssignments = {
      [januaryPeriod.occurrences[0].occurrenceId]: {
        [makeSlotKey(positionId, 0)]: { primaryMemberId: volunteerId, shadows: [] },
      },
    };
    await db.collection(COLLECTIONS.teamSchedules).doc(existingScheduleId).set({
      scheduleId: existingScheduleId, churchId, teamId, name: "January Draft", source: "manual",
      startDate: "2027-01-01", endDate: "2027-01-31", serviceIds: januaryPeriod.serviceIds,
      occurrences: januaryPeriod.occurrences.map((occurrence) => ({
        ...occurrence,
        positionRequirements: januaryPeriod.requirementsByOccurrence.get(occurrence.occurrenceId) || [],
      })),
      assignments: existingScheduleAssignments, guests: [], microphoneAssignments: {}, iemAssignments: {},
      additionalPositionSlots: {}, published: false, archivedAt: null,
    });
    await Promise.all([run("execute", "2027-01"), run("execute", "2027-01")]);
    const januaryCycle = (await db.collection(COLLECTIONS.teamSchedulingCycles)
      .where("churchId", "==", churchId).where("periodId", "==", "2027-01").get()).docs[0]?.data();
    assert.ok(januaryCycle, "the next cycle must be discoverable after the preparation date");
    const januaryActions = await db.collection(COLLECTIONS.teamSchedulingActions)
      .where("cycleId", "==", januaryCycle.cycleId).get();
    const januaryPreparation = januaryActions.docs.map((doc) => doc.data())
      .find((action) => action.actionType === "prepare_schedule_draft");
    assert.equal(januaryPreparation?.state, "completed");
    assert.equal(januaryPreparation.result.scheduleAction, "reused");
    assert.equal(januaryPreparation.result.preservedAssignments, 1);
    assert.equal(januaryPreparation.result.generatedAssignments, januaryPeriod.occurrences.length - 1);
    const savedJanuary = (await db.collection(COLLECTIONS.teamSchedules).doc(existingScheduleId).get()).data();
    assert.deepEqual(savedJanuary.assignments[januaryPeriod.occurrences[0].occurrenceId][makeSlotKey(positionId, 0)],
      { primaryMemberId: volunteerId, shadows: [] }, "pre-existing manual assignments must be preserved");
    assert.equal(savedJanuary.published, false);
    assert.equal(Object.values(savedJanuary.assignments).flatMap((row) => Object.values(row)).length,
      januaryPeriod.occurrences.length);
    assert.equal((await db.collection(COLLECTIONS.teamSchedules).where("churchId", "==", churchId).get()).size, 2,
      "preparation must reuse the partial draft instead of creating a sibling schedule");
    assert.equal(providerCalls.length, 2, "execute-only preparation must remain independent of email delivery");
  } finally {
    setSendEmailForServerTests(null);
    await db.collection(COLLECTIONS.users).doc(leaderUid).delete();
    await Promise.all(collectionNames.map((collection) => deleteChurchRows(db, collection, churchId)));
  }
});
