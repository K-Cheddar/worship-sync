import { render } from "@react-email/render";
import React, { type ReactElement } from "react";
import {
  AccountRestoredEmail,
  AdminRecoveryRequestEmail,
  InviteAcceptedAdminEmail,
  InviteEmail,
  IntakeSubmissionsDigestEmail,
  ScheduleAssignmentEmail,
  ScheduleResponsesDigestEmail,
  ServicePlanShareEmail,
  PairingSetupCodeEmail,
  PasswordResetEmail,
  SignInCodeEmail,
} from "./transactional-emails";

async function renderEmailHtmlAndText(element: ReactElement) {
  const html = await render(element);
  const text = await render(element, { plainText: true });
  return { html, text };
}

export async function renderSignInCodeEmail(
  code: string,
  options?: { loginWithCodeUrl?: string; expiresIn?: string }
) {
  const expiresIn = options?.expiresIn ?? "10 minutes";
  const { html } = await renderEmailHtmlAndText(
    <SignInCodeEmail
      code={code}
      loginWithCodeUrl={options?.loginWithCodeUrl}
      expiresIn={expiresIn}
    />
  );
  const text = [
    `${code} is your WorshipSync verification code.`,
    "",
    "Enter this code on the sign-in screen to sign in to WorshipSync.",
    ...(options?.loginWithCodeUrl
      ? ["", `Open WorshipSync with this code: ${options.loginWithCodeUrl}`]
      : []),
    "",
    `This code expires in ${expiresIn}. If you did not try to sign in, you can ignore this message.`,
  ].join("\n");

  return { html, text };
}

export async function renderPasswordResetEmail(resetUrl: string) {
  return renderEmailHtmlAndText(<PasswordResetEmail resetUrl={resetUrl} />);
}

export async function renderInviteEmail(
  inviteUrl: string,
  options: { churchName: string }
) {
  return renderEmailHtmlAndText(
    <InviteEmail inviteUrl={inviteUrl} churchName={options.churchName} />
  );
}

export async function renderInviteAcceptedAdminEmail(props: {
  acceptedDisplayName: string;
  acceptedEmail: string;
  churchName: string;
  role: string;
  accessLines?: string[];
  managePeopleUrl: string;
}) {
  return renderEmailHtmlAndText(<InviteAcceptedAdminEmail {...props} />);
}

export async function renderAdminRecoveryRequestEmail(props: {
  requesterEmail: string;
  churchName: string;
  recoveryUrl: string;
}) {
  return renderEmailHtmlAndText(<AdminRecoveryRequestEmail {...props} />);
}

export async function renderAccountRestoredEmail(props: {
  churchName: string;
  resetUrl: string;
}) {
  return renderEmailHtmlAndText(<AccountRestoredEmail {...props} />);
}

export async function renderIntakeSubmissionsDigestEmail(props: {
  churchName: string;
  formName: string;
  reviewUrl: string;
  submitterNames: string[];
}) {
  return renderEmailHtmlAndText(<IntakeSubmissionsDigestEmail {...props} />);
}

export async function renderScheduleAssignmentEmail(props: {
  churchName: string;
  memberFirstName: string;
  assignments: {
    serviceName: string;
    when: string;
    positionName: string;
    teamName: string;
  }[];
  acceptUrl: string;
  declineUrl: string;
  scheduleUrl: string;
}) {
  return renderEmailHtmlAndText(<ScheduleAssignmentEmail {...props} />);
}

export async function renderScheduleResponsesDigestEmail(props: {
  churchName: string;
  scheduleName: string;
  reviewUrl: string;
  responses: {
    name: string;
    serviceName: string;
    when: string;
    positionName: string;
    kind: "accepted" | "declined" | "blockout";
  }[];
}) {
  return renderEmailHtmlAndText(<ScheduleResponsesDigestEmail {...props} />);
}

export async function renderServicePlanShareEmail(props: {
  churchName: string;
  serviceName: string;
  serviceDate: string;
  message: string;
  shareUrl: string;
}) {
  return renderEmailHtmlAndText(<ServicePlanShareEmail {...props} />);
}

export async function renderPairingSetupCodeEmail(props: {
  kind: "workstation" | "display";
  churchName: string;
  label: string;
  code: string;
  setupUrl: string;
  expiresMinutes: number;
}) {
  return renderEmailHtmlAndText(<PairingSetupCodeEmail {...props} />);
}
