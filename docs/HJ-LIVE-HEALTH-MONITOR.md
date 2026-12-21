# HJ GROUPS Live Health Monitor — implementation plan

Status: design baseline only. No production runtime, database, alert destination, or deployment has been changed by this document.

## Goal

Detect, retain, correlate, and alert on failures and abnormal usage across the HJ GROUPS website, Pages Functions, Telegram streaming Worker, Supabase, and R2. The operator should be able to see what failed, when it started, which feature/service was affected, impact, frequency, correlation ID, safe diagnostic context, and remediation status.

## Required signals

### Browser and user experience
- Capture uncaught JavaScript errors, unhandled promise rejections, React render failures, failed API requests, playback startup/stream failures, auth failures, upload/import failures, and key user-flow failures.
- Add a user-facing Report a problem action with optional description and consented diagnostic attachment.
- Capture release/build identifier, route, feature, timestamp, browser/device class, request/correlation ID, and sanitized error details.
- Never collect passwords, access/refresh tokens, cookies, payment credentials, full request bodies, private media URLs, or raw personal data.

### Edge and backend
- Pages Functions and the Telegram streaming Worker: request count, 4xx/5xx rates, uncaught exceptions, latency, CPU/duration where available, route-level failures, upstream timeout/rate-limit responses, and deployment/version identifiers.
- Correlate browser reports to edge logs using a generated request ID. Do not rely on browser-only telemetry for server-side failures.
- Preserve Cloudflare Workers Logs/metrics as the authoritative edge signal; use sampled structured application logs for detailed feature context.

### Dependencies and data
- Supabase: database/API errors, auth/storage failures, connection and query latency, project health, resource usage and quota warnings.
- R2: operation failures, object/cache hit/miss signals where available, storage/operation usage and lifecycle anomalies.
- Telegram: Bot API/MTProto maintenance integration failures, getFile size-limit failures, peer/access mapping failures, range/stream errors, and upstream throttling.
- External providers: AroLinks/Earn4Link, Cashfree (only when configured), Web Push, and TTS (only when enabled). Disabled/unconfigured integrations must be shown as disabled, not as incidents.

## Alert policy

- P0 Critical: public site unavailable, widespread login/playback outage, data integrity/security incident. Immediate alert.
- P1 High: core feature broken for multiple users, sustained 5xx/error spike, streaming service unavailable, Supabase project unhealthy. Immediate alert.
- P2 Warning: one feature degraded, repeated upstream failures, rising latency, quota/usage approaching threshold. Notify with aggregation/deduplication.
- P3 Info: deployment completed, recovery, configuration drift, low-volume isolated user report.

Suggested initial thresholds (tune after a 7-day baseline):
- 5xx ratio >= 5% over 5 minutes with >= 20 requests.
- Browser fatal errors >= 5 unique sessions in 10 minutes.
- p95 latency > 2 seconds for 10 minutes on core API routes.
- Playback start failure >= 3% over 10 minutes with >= 30 attempts.
- Provider/DB error streak >= 5 in 5 minutes.
- Usage warnings at 70%, 85%, and 95% of the applicable plan/resource limit, only where an authoritative metric is exposed.
- Alert on quota/limit hard failures immediately; never claim a numeric limit when the provider does not expose it.

## Delivery and operator UI

1. Admin-only Health Monitor: current status, incident timeline, affected feature, severity, first/last seen, count, unique affected sessions, release, correlation IDs, safe diagnostic details, and acknowledge/resolve controls.
2. User reports: structured inbox, duplicate grouping, attachment/diagnostic consent, status, and admin notes.
3. Notifications: email as the primary out-of-band channel, plus optional Web Push/Telegram admin notification if a verified secure destination is configured. Do not hard-code recipients or secrets.
4. Daily digest: incidents, top failing routes/features, latency, traffic, provider failures, and usage/limit trend.
5. Synthetic checks: scheduled probes for homepage, health endpoint, auth-independent public catalog, and a safe streaming metadata/range probe that never mutates media or episode mappings.

## Proposed implementation on the existing stack

- Cloudflare Workers/Pages Observability: native request/error/CPU metrics and retained structured logs; check plan availability, retention, sampling, and cost before enabling.
- Supabase private telemetry schema: incident/event/report records with RLS and server-only writes; admin-only read access. Keep telemetry separate from public.episodes, user activity analytics, and Episode Analytics.
- Pages Function ingestion endpoint: strict schema validation, size limits, rate limiting, redaction, origin checks, request ID generation, and server-side persistence. Public submissions must not permit arbitrary writes or readback.
- Frontend capture helper: bounded queue, sampling for noisy events, deduplication, no blocking of user actions, and consent-gated user attachments.
- Scheduled aggregation/health checks: use an existing supported scheduler/cron facility only after verifying plan limits and avoiding a new always-on runtime.
- Notification adapter: send only after a recipient/provider is explicitly configured and a delivery test succeeds.

## Security, cost, and preservation requirements

- Admin authorization must use the existing trusted server-side admin mechanism; never trust a client-supplied role or user metadata.
- Telemetry tables must be private or have RLS that denies public access. Do not expose service-role credentials to the browser.
- Redact secrets and sensitive user data before storage; apply retention and deletion policy to reports and attachments.
- Rate-limit public report submission and cap event payload sizes to prevent telemetry abuse and quota exhaustion.
- Avoid logging full URLs containing tokens, media access tickets, auth headers, or query strings.
- Keep this lightweight and free-tier-aware: sample routine success events, retain all high-severity errors, aggregate metrics, and alert before usage ceilings.
- Do not modify Episode Analytics, Telegram originals, the existing media mapping, Telegram session, or production routing as part of the monitoring rollout.
- No production deploy, merge, schema mutation, or paid-plan activation without the applicable verification and approval.

## Implementation phases and acceptance criteria

1. Inventory: inspect existing error boundaries, health routes, structured logs, admin authorization, provider toggles, Cloudflare project/Worker observability, Supabase usage/logs, and notification capabilities.
2. Safe telemetry foundation: private schema + migration, ingestion endpoint, correlation IDs, redaction/rate limits, unit tests.
3. Client instrumentation: global errors, API failures, playback/auth/import flow errors, and user report form.
4. Admin monitor: incident list/detail, filters, acknowledgement, resolution, and user report inbox.
5. Alerting: verified email destination and optional secondary channel; dedupe, escalation, recovery notices, daily digest.
6. Usage and dependency checks: traffic, error/latency trends, Supabase/R2/Cloudflare usage, Telegram and configured provider health.
7. Verification: automated tests, staging/preview end-to-end tests, synthetic checks, alert delivery test, security/RLS review, and only then production release.

Definition of done: a deliberately triggered test failure is visible in the admin monitor with its correlation ID and sanitized diagnostics; a configured notification is delivered; quota thresholds produce warnings; recovery closes or updates the incident; no secrets or sensitive payloads are retained; all tests pass.


## Verified Cloudflare baseline — 2026-12-20

The following account-level configuration was read back from Cloudflare after applying the low-risk observability settings:

- `hj-groups-web-backend`: Workers Logs enabled, invocation logs enabled, persistence enabled, 10% head sampling, query-string redaction enabled, and real-time Issues enabled. Traces remain disabled to limit telemetry volume.
- `hj-telegram-streaming`: Workers Logs enabled, invocation logs enabled, persistence enabled, 100% head sampling (existing setting preserved), query-string redaction enabled, and real-time Issues enabled. Traces remain disabled.
- Cloudflare Observability usage limit currently reports a Free plan daily limit of 500,000,000 bytes. This is an observability ingestion limit, not a website traffic limit.
- Cloudflare issue summaries returned zero active issues and zero active occurrences for both Workers at the time of the check. This is a point-in-time result, not a guarantee that the services have no application bugs.
- Query-string redaction is enabled to avoid exposing media tickets or other sensitive query values in request URLs. Application logs must still avoid logging secrets explicitly.

These settings do not deploy application code or change production routing. The Worker trace-correlation change was subsequently merged to the Worker repository main branch and deployed to 100% of the production Worker version on 2026-12-20; the website-side support-report correlation change was subsequently merged to HJ-GROUPS-WEB main and its Pages production deployment completed successfully.

## Existing security monitoring reuse

The repository already contains a Security & Health admin area and a security-monitoring migration with scan/finding records. The live telemetry implementation should extend or link from this existing admin experience where appropriate, but must keep runtime incidents and user-submitted problem reports distinct from security findings. Do not duplicate Episode Analytics or repurpose its user activity records as error telemetry.


## Inventory results — 2026-12-21

Read-only inspection of the current default branch confirms the following existing capabilities and gaps:

### Existing capabilities to reuse

- `src/main.jsx` already mounts `AppErrorBoundary`, listens for browser `error` and `unhandledrejection`, and logs a React render failure to the browser console.
- `src/components/SupportReportOverlay.jsx` already captures bounded playback diagnostics, sanitizes sensitive URL query values, omits Telegram access-hash values, and lets the user share a report to the configured Telegram support bot.
- Playback diagnostics already include Worker request/correlation IDs and the player emits a bounded event trail. The support overlay currently retains this data only in component state; it does not persist an incident to an operator inbox.
- AdminPanel already has a Security & Health area backed by `security_scans` and `security_findings`, with manual scan progress and admin-only read policies.
- `supabase/functions/hj-security-monitor/index.ts` authenticates using server-verified Supabase user claims with `app_metadata.role === 'admin'`, or a server-held internal monitor key. It performs security/configuration checks and writes security scan findings.

### Confirmed gaps — do not mark complete

- Browser global errors currently go to console and the support overlay; no dedicated persistent runtime-incident ingestion endpoint was found in the inspected entry point.
- User reports are currently shared/copied to Telegram by the user. The inspected overlay does not submit them to a persistent admin report inbox.
- Existing `security_scans` / `security_findings` are security-audit records. They must not be repurposed for runtime exceptions, playback incidents, or user support reports.
- No evidence from this source audit establishes configured email alert delivery, an incident acknowledgement/resolution workflow, a verified notification destination, or a scheduled synthetic playback check.
- Cloudflare Workers Logs/Issues are already enabled per the 2026-12-20 account readback above, but those provider-side signals are not yet correlated into an admin incident timeline by application code.

### Implementation decision

Keep the existing Security & Health dashboard and add a distinct Runtime Incidents / User Reports view within that area. Reuse the existing admin authorization boundary and playback correlation IDs. Introduce a separate private telemetry data model and server-side ingestion path only after reviewing the current migration history and Data API exposure settings. Public clients must never receive service-role credentials or direct write access to incident tables. Keep Episode Analytics and security audit findings unchanged.

### Next acceptance gates

1. Verify the live migration history and schema grants before authoring any new migration; do not apply schema changes as part of this inventory update.
2. Add a server-only ingestion route with strict event allowlisting, payload limits, origin checks, redaction, rate limits, and correlation IDs.
3. Add browser capture for fatal errors and failed core API/playback actions with sampling and deduplication; never block the user's action.
4. Add an admin-only incident inbox that reads only the new runtime-incident records and keeps user-submitted reports distinct.
5. Configure notifications only after a real destination and provider are explicitly verified. Until then, show alert delivery as unconfigured rather than successful.


## Live Supabase schema and privilege readback — 2026-12-21

Read-only inspection of the connected production project `yajkfglagnyvenddyvok` confirms:

- Project status is `ACTIVE_HEALTHY` (Postgres 17.6.1.166, region `ap-southeast-1`).
- The live migration history includes `20261217093720_phase3_telegram_source_mapping` and `20261218124022_phase4_mtproto_r2_metadata`. The Phase 4 migration is already recorded as applied in the live project; do not reapply it.
- The live `public.telegram_source_mappings` table exists with 1,150 rows and RLS enabled. The existing `public.episodes` catalog contains 950 rows. No row contents or Telegram credentials were read by this inventory check.
- `public.security_scans` and `public.security_findings` both have RLS enabled. Their only application policy is admin-only SELECT for the `authenticated` role using `is_hj_admin()`; no `anon` table grant was found. `service_role` retains server-side privileges.
- No `runtime_incidents` or `user_support_reports` table exists in the inspected `public` / `private` schemas. Existing security tables therefore cannot serve as a persistent runtime/user-report inbox without violating the separation requirement.

This readback is an inventory only. No SQL writes, grants, schema changes, migration applications, or production settings changes were made. Before designing the new private telemetry model, separately verify Data API exposure configuration and the exact server-side ingestion route's authentication, redaction, rate limiting, and retention behavior.


## Follow-up read-only verification — 2026-12-21 (latest main)

### Runtime and protected playback changes already present on main

A fresh source comparison confirms that the principal runtime changes previously carried by Draft PR #40 are already present in current main (94509b1e9fc840a9619e217688d85f9d68fcd34e):

- Admin Ads entitlements bypass user unlock-ledger reads after server verification of app_metadata.role === 'admin'.
- Admin Shortener entitlements and access use the same verified admin bypass.
- Playback diagnostic identity falls back to the selected/current story and episode objects when an event payload omits those fields.
- The corresponding unit test that asserts admin entitlement probes do not make unlock-ledger REST calls is present.
- The current main Playwright suite contains the protected cold-cache playback scenario and the episode 801 → 820 playhead-reset regression. The 2026-12-21 production/main run log records the protected 801 playback diagnostic with story 3, episode row 908, episode number 801, Telegram message 965, and the expected source peer; the test completed successfully. The run's separate failure was the Admin Analytics numeric-ID regex assertion, not protected playback.

Therefore PR #40 is stale as a review branch and its core application/test changes are already represented on main. Do not port or duplicate those changes again. Keep PR #40 unmerged; it can be closed as superseded only after the owner approves PR housekeeping.

### Current Supabase exposure and access findings

Additional read-only production inspection found:

- The only application schema with anon / authenticated schema USAGE in the inspected schema list is public; no private schema was returned. The database's effective PostgREST schema setting could not be read from the SQL session (pgrst.db_schemas returned NULL), so this does not independently prove the Dashboard's Data API exposed-schema configuration.
- security_scans and security_findings retain RLS with admin-only SELECT policies for authenticated users. No anon table grant was found for either table.
- telegram_source_mappings has RLS enabled and an authenticated ALL policy gated by is_hj_admin(); its rows contain MTProto access-hash metadata and must remain admin/server protected. No policy or grant was changed.
- No private schema or runtime incident/user support tables were returned by the schema inventory. Existing security records remain unsuitable for runtime incident storage.
- Last inspected 24-hour Supabase log source counts: edge 11,957; auth 2,386; Postgres 277; auth audit 207; PgBouncer 94; workflow runs 30; Realtime 24; Storage 9; Function logs 2; Function edge logs 1. These are ingestion counts, not error counts. They reinforce the need for sampling, deduplication, and bounded retention before adding application telemetry.
- The latest Supabase issue check reports Leaked Password Protection Disabled as a warning. No Auth setting was changed.

### Monitoring implementation gate update

A private telemetry schema plus narrowly granted server-only RPCs remains the preferred design candidate, but implementation must first prove the actual Data API exposed-schema configuration and review the current Pages Functions route dispatch, service-role secret availability, and edge rate-limiting capability. Do not create a public table for runtime telemetry, broaden existing grants, or write to security/analytics tables. No production SQL, migration, grant, configuration, or deployment change was made during this follow-up.



## Cloudflare Pages / Worker configuration readback — 2026-12-21 (read-only)

A read-only Cloudflare API inventory confirms:

- The `hj-groups-web` Pages project is connected to `HJ-GROUPS-WEB` with `main` as its production branch. The latest production deployment at the time of inspection is `566c6483-6475-4627-9d99-001a8ae22a28`, built and deployed successfully from commit `94509b1e9fc840a9619e217688d85f9d68fcd34e`.
- The `afd98cb` production commit that restores deterministic Back to Stories navigation, isolates player speed controls, and adds stalled-playback recovery was also deployed successfully to Pages. This is a deployment-stage verification, not a live browser/playback certification.
- Production Pages configuration declares `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` as `secret_text` bindings. Cloudflare's read API redacts secret values, so their actual configured values cannot be confirmed from this response.
- Preview Pages configuration has only a plain-text publishable key and does not declare the server-side `SUPABASE_SECRET_KEY` binding. The PR #46 isolated Preview E2E log also sets `E2E_PREVIEW_NO_SERVICE_KEY=true` and records 400/500/503 responses from session-link, push status, admin Playwright, VIP access, and shortener status endpoints. This is consistent with a Preview environment lacking privileged server credentials; it does not establish that the production endpoints fail.
- The `hj-telegram-streaming` Worker latest deployment is 100% on version `69134130-1032-4dd7-85b3-2018a7632a1c` (deployed 2026-12-21 14:38 UTC). Worker Logs and invocation logs are enabled with persistent logging, 100% head sampling, and query-string redaction; traces remain disabled.
- The `hj-groups-web-backend` Worker has persistent invocation logging enabled at 10% head sampling with query-string redaction; traces remain disabled.

This is configuration/deployment metadata readback only. It does not reveal secret values or prove live endpoint availability. No Pages environment variables, secrets, Worker code, routing, Supabase schema, Telegram media/session, or production deployment were changed.
