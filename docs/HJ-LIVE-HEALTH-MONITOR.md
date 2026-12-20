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
