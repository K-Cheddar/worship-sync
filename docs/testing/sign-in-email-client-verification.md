# Sign-in email verification on mobile Gmail

Use a non-production test account and environment. Trigger a sign-in from a new
or untrusted device so WorshipSync sends its verification email. Do not include
real user credentials in screenshots or test notes.

On both Gmail for Android and Gmail for iOS:

1. Check the message in the inbox list, then open it. Look for Gmail's native
   **Copy code** action in either place.
2. If the action appears, tap it and paste the copied value into WorshipSync's
   verification-code field. Confirm it matches the complete six-digit code
   and finishes sign-in.
3. If the action does not appear, manually copy or enter the six-digit code
   from the styled code block. Also try **Open WorshipSync with this code**;
   confirm the sign-in page opens with the code filled in. Finish sign-in to
   verify the email remains usable without Gmail's action.
4. After the resend cooldown, request a new code and confirm the resend email
   can also complete sign-in.

The native Gmail action is controlled by Gmail's detection heuristics, so its
presence can only be confirmed by testing a delivered message in Gmail. The
sender cannot guarantee that Gmail will show it. [Resend's overview of email
verification](https://resend.com/blog/the-future-of-email-verification)
describes the current Copy code behavior and its limits.
