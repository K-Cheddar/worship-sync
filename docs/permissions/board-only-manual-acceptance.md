# Board-Only Account Acceptance

Use an isolated non-production church, a synthetic board, and a disposable board-only human account configured as **Member**, **Controller: None**, **Teams: None**, **Services: None**, **Board Moderation: enabled**. Record app/client build, server commit, browser/Electron version, test account role snapshot, and pass/fail evidence. Do not use real attendee or volunteer content.

## Browser

- [ ] Sign in, open Home, navigate to Discussion Boards, refresh, use Back/Forward, and restore the board route in a new tab/session. Confirm board-only navigation stays available and other application areas do not appear.
- [ ] Confirm the moderator can see synthetic hidden posts, hide/unhide a synthetic post, highlight/unhighlight a synthetic post, and see changes from a second authorized moderator session without a manual reload.
- [ ] Open account settings and confirm the displayed independent grants. Do not change roles or grants as part of acceptance. Log out and confirm the restricted route returns to sign-in/denied state.
- [ ] Attempt direct navigation and API requests for presentation editing, Controller, Bible/media administration, Teams, Services, church administration, board create/reset/delete/configuration, and destructive board administration. Expect denial and no protected data response.
- [ ] Inspect network/performance evidence during sign-in and board navigation. Confirm unrelated Controller bootstrap, Bible database open, and media initialization do not occur for this account.
- [ ] Repeat representative board flows with a legitimate Full Controller human account and an eligible paired Full workstation. Confirm inherited board moderation works and only the human/admin authority can perform destructive board administration.

## Electron

- [ ] Build this checkout with `npm run build:electron --prefix client` (Node 24). Launch the generated Electron app from this checkout; do not reuse an Electron window from another checkout or an older installed build.
- [ ] Repeat sign-in, board navigation/route restoration, hidden-post visibility, hide/highlight, live updates, account settings, logout, and all direct-route/API denial checks above.
- [ ] Repeat Controller/Bible/media initialization checks and compatibility checks for a Full Controller human and eligible paired Full workstation.
- [ ] If the release candidate is a packaged installer rather than the local development build, repeat on that exact packaged build and record its version/commit.

Application-layer tests and this acceptance do not prove direct CouchDB confidentiality. A direct PouchDB replication path using the shared CouchDB identity remains the separate Critical SEC-001 boundary until CouchDB itself enforces tenant- and board-scoped grants.
