# Session Architecture Recommendation for Phase 2

## Current source model

- Express uses `express-session` without an explicit store in `server.js`; therefore the default process-local MemoryStore is used. The signed session cookie can outlive the process state it references.
- The source config defines rolling idle and absolute session lifetimes (currently seven-day idle and thirty-day absolute defaults). A restart/dyno replacement loses the server-side MemoryStore map. A request reaching a different instance may not find the session either.
- Human identity and active church membership can be resolved from Firebase Auth/Firestore. The application also has persistent human API credentials whose token hashes and device/revocation metadata are stored in Firestore. The client currently persists a human API token in `localStorage` (`client/src/utils/authStorage.ts`). This credential helps requests that explicitly send it; it does not transparently restore every cookie-only flow.
- Workstation and display credentials have persistent Firestore records and separate session kinds. They remain subject to current server checks for each REST request, but an already-open SSE stream is not automatically terminated by credential revocation.
- The Controller's shared Couch session path is cookie-based. A lost Express session can affect session bootstrap even when a separate persistent API credential exists. Board APIs attach a human bearer credential only in the packaged Electron flow in the reviewed source; browser session-cookie behavior remains relevant.

No production Heroku topology, session affinity, dyno configuration, credential TTL values, or logout runbook was inspected. The exact restart effect is therefore source-based: process-local Express session state is lost; Firestore credentials/membership remain; already-open sockets end with the process; other instances cannot load that MemoryStore state. Cookie expiry does not recreate missing server-side state by itself.

## Options

| Option | Benefits | Costs and risks |
|---|---|---|
| Reuse existing Firestore-backed hashed human credential mechanism | Existing durable/revocable record path; no new infrastructure; already supports trusted-device metadata. | Firestore read/write latency and billing; credential recovery and cookie/CSRF semantics need careful design; bearer token in browser `localStorage` is exposed to same-origin script compromise and should not be the long-term web storage model. Does not itself revoke SSE or CouchDB credentials. |
| Firestore-backed express-session store | Minimal session API change; durable across restarts and instances if store supports concurrency/TTL correctly. | Adds per-request database operations and session document lifecycle; need indexes, TTL/cleanup, rolling expiration semantics and outage policy. Could duplicate the existing credential/session authority. |
| Redis-backed session store | Conventional fast shared session state and expiry; supports multiple instances. | New managed dependency, operational alerts/backup/failover and recurring cost; deployment network and secret management. Pricing depends on provider/region/plan, so no cost estimate is supportable without procurement data. Does not solve stale authorization claims or open streams by itself. |
| Stateless signed session | Fewer session-store reads. | Revocation and membership changes are harder; token lifetime/blacklist/version checks still need a durable authority. Poor fit for immediate revocation without extra reads/state. |

## Recommendation

For Phase 2A/2B, first decide whether the intended contract is durable browser login or short-lived process session. Reuse the existing hashed, revocable Firestore credential path where the client already sends it, and complete the missing bootstrap/cookie flows before selecting new infrastructure. For browser clients, prefer an HttpOnly, Secure, SameSite cookie with CSRF protection over a long-lived bearer in `localStorage`; retain secure native credential storage for Electron where supported. Keep credential expiry and revocation server-authoritative and re-check membership/revision on sensitive requests.

Choose Firestore session persistence or managed Redis only after measuring request volume, latency, Firestore cost, multi-instance routing and outage behavior. Do not provision a paid Redis service solely to eliminate MemoryStore without that comparison. The session store decision must be separate from stream revocation: active SSE requires explicit invalidation/revalidation, and offline devices cannot be remotely wiped while disconnected.

## Required prototype and migration checks

Measure authentication/bootstrap reads and p95 latency, session write rate, Firestore operations/cost projection, restart recovery, multi-instance routing, token revocation, account switching, CSRF, OAuth callback, trusted-device revoke, workstation/display separation, Controller sync recovery, and logout/cache cleanup. Migrate in a versioned cohort with rollback that preserves existing user content and never restores shared cross-tenant Couch credentials. Keep user/volunteer PII off presentation devices and do not create a blanket service-day exemption; an offline presentation lease of up to eight hours is only a proposal requiring validation.
