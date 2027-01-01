# Sign-in email verification on mobile Gmail

Use a non-production test account and environment. Trigger a sign-in from a new
or untrusted device so WorshipSync sends its verification email. Do not include
real user credentials in screenshots or test notes.

On both Gmail for Android and Gmail for iOS:

1. Check that the inbox preview starts with the uninterrupted six-digit code,
   followed by “is your WorshipSync verification code.” Then open the message
   and look for Gmail's native **Copy code** action in either place.
2. If the action appears, tap it and paste the copied value into WorshipSync's
   verification-code field. Confirm it matches the complete six-digit code
   and finishes sign-in.
3. If the action does not appear, manually copy or enter the six-digit code
   from the styled code block. Also try **Open WorshipSync with this code**;
   confirm the sign-in page opens with the code filled in. Finish sign-in to
   verify the email remains usable without Gmail's action.
4. After the resend cooldown, request a new code and confirm the resend email
   can also complete sign-in.

## Controlled recognition comparisons

Compare delivered messages in this order, using the same sender, authorized
test account, Gmail app, and device. Keep each message limited to one changed
factor from the previous version:

1. Existing email as the baseline.
2. Code-first inbox preview only.
3. Code-first plain-text MIME body, keeping the preview change.
4. A further HTML semantic change only if the first three variants show it is
   needed.

For each message, record only the template variant, Gmail app and device, and
whether **Copy code** appeared and completed sign-in. Do not save screenshots,
raw message source, OTPs, or authentication URLs. Avoid diagnostic output that
includes message bodies or links.

## Delivery and authentication checks

Use Gmail's **Show original** for a delivered test message and inspect the
results without saving or sharing the raw source. Confirm SPF, DKIM, and DMARC
pass, and check that the authenticated domains align with the visible From
domain. Confirm the prefilled sign-in link still points directly to WorshipSync
and is not wrapped in a tracking redirect.

Resend open and click tracking are sender-domain settings, not per-message
options. Check that both are disabled for the domain used by sign-in emails.
Changing these settings can affect other mail sent from that domain. No DNS or
Resend dashboard setting is changed by this procedure.

The native Gmail action is controlled by Gmail's detection heuristics, so its
presence can only be confirmed by testing a delivered message in Gmail. The
sender cannot guarantee that Gmail will show it. [Resend's overview of email
verification](https://resend.com/blog/the-future-of-email-verification)
describes the current Copy code behavior and its limits.
