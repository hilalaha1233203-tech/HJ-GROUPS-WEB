# HJ GROUPS — Migration Status / Review Patch

## 2026-12-04 production continuation update

### Code and deployment state — verified
- Phase 2 PR #9 merged to `main`; Phase 5U PR #10, Phase 5V PR #11, and Catalog/TTS PR #13 are all merged.
- Final main commit at this checkpoint: `e21e06d15ab1bf4d1855bc296811c8e9ea73d59e`.
- Cloudflare Pages Production deployment: `fbab8ff5`, status SUCCESS. Production environment now has `VITE_HJ_CLIENT_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `CORS_ALLOWED_ORIGINS`, `EDGE_TTS_ENABLED=false`, plus `COVERS_BUCKET=hj-groups-covers` and `MEDIA_CACHE=hj-groups-media` R2 bindings.
- HJ Telegram Streaming PR #9 merged into Worker main. Worker script `hj-telegram-streaming` deployed to 100% traffic. Existing secret bindings were preserved. Added/verified public vars `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `MEDIA_INDEX_SUPABASE_URL`, `HJ_WEB_BASE_URL`, `CORS_ALLOWED_ORIGINS`, and `STORAGE_CHAT_ID=-1004394820141`; `MEDIA_CACHE` remains bound to `hj-groups-media`.
- R2 lifecycle rule corrected: TTS cache prefix is now exactly `tts/` (the previous prefix had a leading tab). Existing media, streaming-cache and tts-usage expiration policies were retained.

### Supabase production changes — verified
- HJ Web project: `yajkfglagnyvenddyvok`.
- HJ Files project `tvnxwzrergujgvzvvlim` restored to `ACTIVE_HEALTHY` for independent maintenance/index reads; the website and Worker do not call HJ Files at runtime.
- Applied migration `20261204031024_streaming_media_upload_idempotency`: nullable SHA-256 column, 64-hex validation constraint, and partial unique index for non-NULL upload group parts.
- Applied migration `20261204031511_phase5v_dispatch_state_lockdown`: revoked `anon`, `authenticated`, and `public` grants on `web_push_dispatch_state`; RLS remains enabled.
- Both migration versions appear in the live Supabase migration history. The SHA-256 column/index and server-only dispatch grants were queried after application.
- HJ Files `public.telegram_media_index` contains 24 audio index rows. Telegram message ID 21 (the HJ Web Episode 1 source) has a matching audio index record, size approximately 10.8 MB, below the Bot API 20 MB download ceiling. The Worker legacy-index fallback is configured to query HJ Files Supabase with the existing Worker secret binding and exact storage chat ID.
- HJ Web `public.streaming_media_sources` currently has 0 rows. No bulk migration of the approximately 950 episodes was performed. Of the 24 existing HJ Files audio index records, 3 exceed the Bot API 20 MB download ceiling and require individually reviewed derivative/chunk handling if they are to be streamed.

### Remaining NOT VERIFIED / blockers
- Episode 1 playback is NOT VERIFIED end-to-end. The Worker is deployed and the source index row/configuration exist, but a live Worker GET/HEAD/Range response and actual browser audio playback could not be executed from the connected control-plane tools in this session.
- All 950 episodes are NOT VERIFIED. Only 24 existing HJ Files audio index rows are available; no bulk mapping is allowed. Unindexed episodes cannot be assumed playable.
- Pages Production still does NOT have the server-only `SUPABASE_SERVICE_ROLE_KEY` secret. Its value is not readable through the connected tools, so it was not copied or fabricated. Any Pages Function requiring service-role access may remain unavailable until the secret is configured in Pages.
- No official TTS provider key is configured. `EDGE_TTS_ENABLED=false` is intentional; production TTS remains unavailable until an official provider is configured.
- The Supabase GitHub Preview check reports: `Remote migration versions not found in local migrations directory.` The live migration history contains older versions/names not represented one-to-one by the current repo migration filenames. This history drift is documented and was not papered over with empty migrations or by changing Episode Analytics migrations.
- The first Playwright run after merge executed before the new Production environment variables were picked up. Its trace confirmed `VITE_HJ_CLIENT_KEY` was missing at that time, causing the blank app shell; the key and R2 bindings were then configured and a successful Production deployment was created. A fresh Playwright run against that updated deployment is required before the site health check can be marked PASS.
- Leaked Password Protection remains a Supabase Auth warning; it was not enabled because it changes password acceptance behavior and needs a separate rollout decision.

### Preservation checks
- Voroa was not modified and remains the rollback website.
- No Telegram session regeneration, original Telegram media deletion, original Supabase Storage object deletion, Episode Analytics changes, or approximately-950-row bulk mapping/migration was performed.

Date: 2026-12-03
Code verification checkpoint: `a291d482dea21d4b890019f15422fccd2faf4f9e`
Status-document commit: this file's current commit

## Scope of this review

Phase 1 audit was re-checked only. The Phase 2 reality check found that the expected containerless implementation was **not actually present on main**, so Phase 2 was implemented now on a dedicated branch and PR. Main was not modified.

This review/implementation:
- re-checked the current repository/control-plane state;
- migrated the required HJ Web server routes to Pages Functions using Web APIs;
- removed the container/Docker production-path artifacts from the migration branch;
- preserved Episode Analytics with no code/migration changes;
- retained the requested public-catalog 5-minute cache;
- added Pages Functions route and production-path guards;
- did not modify the streaming repository;
- did not migrate, compress, upload, delete, or remap the 950-episode catalog.

Production content changes in this review: NO.

Telegram originals deleted: NO.

Telegram session regenerated: NO.

950-row bulk migration: NO.

## 1. Telegram Bot API size limits and large-media policy

### VERIFIED — official documentation checked 2026-10-08

Official references:
- https://core.telegram.org/bots/faq
- https://core.telegram.org/bots/api
- https://core.telegram.org/bots/features

Verified limits:
- Cloud Bot API `getFile` download limit: 20 MB.
- Bot API `sendDocument` upload/send limit: currently 50 MB.
- The 50 MB bot upload limit does NOT increase the 20 MB `getFile` download limit.

Therefore a Telegram source above 20 MB cannot be downloaded through the official cloud Bot API `getFile` path.

Officially documented options for large files:
1. Compress/create a smaller derivative below the Bot API download limit.
2. Run Telegram's local Bot API server; official documentation currently lists local download up to 2000 MB and upload up to 2000 MB.
3. Use MTProto APIs; official `upload.getFile` returns a whole file or file parts and is usable by users and bots.

Architecture decision:
- A self-hosted/local Bot API server is NOT part of the requested production architecture because it introduces a separately hosted server/runtime. It is therefore NOT an approved always-on production path.
- MTProto is also NOT approved as the hidden production website streaming runtime because the selected target is Cloudflare Worker + official Bot API. MTProto may be considered only as explicitly controlled maintenance tooling.
- Chosen production-compatible handling: if acceptable, create a compressed derivative under the Bot API download limit; otherwise pre-split the source into independently verified chunks of <=19 MB and stream/reassemble those chunks.
- Original Telegram media remains untouched.

### VERIFIED — exact chosen constraint

The <=19 MB chunk target is an HJ design decision, not a Telegram official limit. It deliberately leaves headroom below the official 20 MB download ceiling.

## 2. Obtaining file_id for existing old Telegram media

### VERIFIED — official method and constraints

The Bot API does not provide a general arbitrary `getMessage` method that simply retrieves an old channel message by `message_id`.

The documented `forwardMessage` method accepts `from_chat_id` + `message_id` and returns the sent `Message` on success. That returned Message contains the media object and therefore its bot-visible `file_id`.

Safe verification method for an existing source message:
- The production bot must have access to the source channel. Telegram's Bot FAQ states that bots receive all messages from channels where they are a member.
- For a message that is forwardable, the same production bot token can `forwardMessage` the exact source message into a private dump chat/channel that the bot can write to.
- Read the returned/sent Message media and record the `file_id`, `file_unique_id`, size, MIME and message identity.
- Use the SAME bot token for subsequent `getFile`/streaming.

Important:
- Telegram documents that `file_id` is unique for each individual bot and cannot be transferred from one bot to another.
- Therefore the file_ids used by the streaming Worker MUST belong to the production `TELEGRAM_BOT_TOKEN`, not a different maintenance bot token.
- `forwardMessage` cannot forward protected-content messages. Such sources require a different explicitly-approved maintenance path.

Official references:
- https://core.telegram.org/bots/api
- https://core.telegram.org/bots/faq

Status: VERIFIED as the authoritative Bot API approach. Real message-level execution for a production episode: NOT VERIFIED and intentionally not run in this review.

## 3. Database facts

### VERIFIED — live Supabase queries

HJ Web Supabase:
- `public.episodes` row count: 950
- `public.episodes` has NO `file_id` column
- `public.episodes` has `telegram_message_id`

HJ GROUPS OF FILES Supabase:
- `public.telegram_media_index` exists
- current row count: 24

Therefore:
- `telegram_media_index` is only a small subset relative to the 950-episode HJ Web catalog.
- `telegram_message_id` must NOT be treated as a `file_id`.
- Do NOT point `MEDIA_INDEX_SUPABASE_URL` at the HJ Web database blindly.
- Any future streaming mapping must come from an authoritative Telegram result and be recorded explicitly.

No rows were bulk migrated in this review.

## 4. Listener/Durable Object request-cost analysis

### VERIFIED — calculation based on current Cloudflare Free limits

Legacy listener model:
- `listener/start`: 1 Worker request
- heartbeat every ~20 seconds: about 3 requests/minute
- `listener/end`: 1 Worker request

Approximate request formula:
`2 + session_seconds / 20`

Examples:
- 30-minute listening session: ~90 heartbeats + 2 = ~92 Worker requests
- 60-minute session: ~180 heartbeats + 2 = ~182 Worker requests
- 45-minute session: ~135 heartbeats + 2 = ~137 Worker requests

Cloudflare currently documents:
- Workers Free: 100,000 requests/day, reset at midnight UTC.
- Pages Function requests count toward the Workers Free request quota.
- Static asset requests that do not invoke Functions are free on Pages.

Using ONLY the listener requests and assuming one listening session/user/day:
- ~100,000 / 92 = ~1,086 theoretical 30-minute sessions/day
- ~100,000 / 182 = ~549 theoretical 60-minute sessions/day
- A practical one-session/day envelope is therefore roughly 500–1,000 active listeners/day BEFORE other dynamic Worker/Pages Function requests, auth calls, APIs, admin calls, retries, etc.

This is a budget estimate, not a capacity guarantee.

### VERIFIED — architecture decision

The legacy Durable Object listener lease/heartbeat approach is NOT the target architecture.

Decision:
- REPLACE listener leases/heartbeat coordination with temporary R2 hot-cache objects and an R2 lifecycle expiration policy.
- No listener/heartbeat Durable Object system is part of the final target.

This replacement itself belongs to the later streaming phases and is NOT being implemented in this review.

Official Cloudflare references:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/pages/functions/pricing/

## 5. Voroa deployment constraint

### NOT VERIFIED — operational state supplied by user

User-reported current situation:
- website `hj-groups-website` runs on Voroa;
- HJ Files bot `hj-groups-of-files` runs on Voroa;
- this month's Voroa build-minutes and bandwidth allowances are exhausted.

No Voroa dashboard/connector evidence is available in this review, so these operational quota facts are NOT independently verified.

Deployment constraint recorded for this migration:
- Do NOT perform Voroa deploys until the monthly reset.
- Cloudflare is the intended replacement runtime.

## 6. HJ Web Phase-2 result re-verification

### NOT VERIFIED — current main contradicts the expected containerless state

This is NOT a re-execution of Phase 2; it is a current-state drift check.

Live Cloudflare control-plane:
- Pages project: `hj-groups-web`
- production branch: `main`
- build command: `npm run build`
- destination: `dist`
- Functions enabled: yes
- current latest production deployment commit: `95e0d181e2c34ef3a17b6e31d168af101a52d275`
- current Pages production env still contains `HJ_WEB_BACKEND_URL`
- latest production deployment status observed: success

Current repository main still contains:
- `cloudflare-backend/src/index.js` importing `@cloudflare/containers`
- `cloudflare-backend/package.json` depending on `@cloudflare/containers`
- `cloudflare-backend/wrangler.jsonc` declaring a container image and HJWebBackend binding
- root `Dockerfile`
- `functions/[[path]].js` proxying API traffic to `HJ_WEB_BACKEND_URL`
- `server.mjs` using Node HTTP/fs/path APIs

Therefore the previously claimed Phase-2 container-removal state cannot be marked VERIFIED from the current main/control-plane state.

No container-removal work was redone here.

## 7. Actual HJ Web build / lint / test verification

### VERIFIED — GitHub Actions run

The completed `verify` run on commit `1cfa691d0c7206c36bb0179aa240607c9452577e` completed successfully for these checks:
- dependency audit: no high/critical production dependency vulnerabilities
- `npm run lint`: 0 errors, 2 warnings
- `npm run build`: PASS; Vite build completed successfully
- existing Node unit tests: 132 tests, 132 passed, 0 failed
- production server startup smoke check: PASS
- shortener/server syntax checks: PASS
- migration filename checks: PASS
- Auth/settings/source sanity: PASS
- appearance/security-monitoring sanity: PASS
- final source sanity: PASS
- frontend build secret-access scan: PASS

The 2 lint warnings are existing React Hook exhaustive-deps warnings in `src/App.jsx`.

Typecheck:
- NOT VERIFIED / NOT APPLICABLE — `package.json` has no `typecheck` script and the project does not declare a TypeScript typecheck command.

The `c14bca0d1f3a8517a3132cfec7975235c6e93715` verify run also completed the explicit Pages Function syntax/routes-manifest check successfully.

## 8. Endpoint verification matrix

The following is a current-code/CI verification matrix, not a claim of successful production E2E.

| Surface | Status | Evidence / limitation |
|---|---|---|
| Auth / login / signup / recovery | VERIFIED | Auth source sanity + `authRecovery.test.mjs` + successful verify job; production E2E remains NOT VERIFIED |
| Admin authentication | VERIFIED | Admin security/source sanity + successful verify job; production E2E NOT VERIFIED |
| Public settings | VERIFIED | `/api/public-settings` source sanity + successful verify job; live production endpoint NOT VERIFIED |
| Access rules | VERIFIED | access-control source + ad/VIP/shortener unit coverage; production E2E NOT VERIFIED |
| Premium access | VERIFIED | secure-media/access-control source checks; production E2E NOT VERIFIED |
| VIP | VERIFIED | `vipAccess.test.mjs` + source sanity; production E2E NOT VERIFIED |
| Ads | VERIFIED | `adUnlockRules.test.mjs`, `dualProviderUnlock.test.mjs`, source sanity; production E2E NOT VERIFIED |
| Shortener | VERIFIED | `shortenerUnlock.test.mjs` + server syntax + source sanity; production E2E NOT VERIFIED |
| Secure media tickets | NOT VERIFIED | streaming ticket runtime belongs to later streaming phases; not changed in this review |
| Edge TTS / Sarvam TTS | NOT VERIFIED | routes/source are present; live external TTS execution was not successfully verified in the production E2E run |
| Cashfree payments | VERIFIED | `payment.test.mjs` + source sanity; live payment flow NOT VERIFIED |
| Analytics session/admin analytics | VERIFIED | `analytics.test.mjs` + successful source sanity; live E2E NOT VERIFIED |
| Episode Analytics | VERIFIED — unchanged | no Episode Analytics code/migrations changed in this review; post-cutover regression still required |
| Public catalog | NOT VERIFIED in production | new `/api/public-catalog` implementation added; latest CI route-manifest check still pending |
| Security headers | VERIFIED at source/CI level | `server.mjs` source + successful CI sanity; live response headers NOT VERIFIED |
| CORS | VERIFIED at source/CI level | trusted-origin/source checks pass; live browser CORS NOT VERIFIED |

A previous completed production E2E run on the current deployment produced 2 passing tests and 13 failing tests. Representative failures included:
- `Audio Stories` element not found during multiple flows.
- `/api/admin/user-export.xlsx` returned 404 where the test expected 401.

The latest E2E run for the newest commit was still in progress at this checkpoint, so no final pass/fail result is claimed for it.

## 9. Current grep / architecture findings

### NOT VERIFIED CLEAN — legacy/container runtime remains

Current repository still contains:
- `@cloudflare/containers`
- `cloudflare-backend/wrangler.jsonc` container configuration
- root `Dockerfile`
- `server.mjs` Node runtime
- `server/edgeTts.mjs` using `ws` + Node crypto
- `server/payment.mjs`, `server/rewardedAdUnlock.mjs`, `server/shortenerUnlock.mjs` using Node crypto
- `server/adminUserExport.mjs` using Node zlib/Buffer
- `server.mjs` using fs/path/http

These Node-only usages are legacy server/runtime code, NOT evidence that the new Pages Function itself uses Node APIs.

### VERIFIED CLEAN — target Pages Function files changed in this review

- `functions/api/public-catalog.js` uses standard Fetch/Cache APIs and `context.env`; no `process.env`, fs, child_process or node:crypto usage.
- `public/_routes.json` limits Function invocation routing to `/api/*`, `/unlock/*`, and `/health`.

### Legacy hosting references

NOT VERIFIED CLEAN:
- Render/Vercel/Voroa/legacy hosting strings still exist in compatibility/documentation code.
- `src/lib/streamingUrl.js` intentionally contains legacy Render/Vercel detection to reject stale streaming URLs; this is not itself an active production runtime dependency.
- `.env.example` still contains legacy Voroa/Render wording and should be cleaned only when the final runtime cutover is actually verified.
- Current Pages production still has `HJ_WEB_BACKEND_URL`, which is the more important runtime blocker.

No Koyeb production reference was found in the current repository search.

### Process environment usage

- Pages Function target code changed here: no `process.env`.
- Legacy Node server/tests/workflows do use `process.env`; those are not Pages Function runtime code.

## 10. Public endpoint caching patch

### IMPLEMENTED — production verification pending

Changed:
- `functions/api/public-catalog.js`
- `src/lib/telegramContent.js`
- `public/_routes.json`

Behavior:
- Public catalogue reads for stories/episodes/books/videos are served through `/api/public-catalog`.
- `caches.default` is used with a 5-minute cache.
- Response uses `Cache-Control: public, max-age=300, s-maxage=300`.
- Requests with `Authorization` or `Cookie` are rejected from the public cache path and use the existing direct-Supabase fallback.
- No user-specific data or authorization-dependent endpoint is cached.
- Episode Analytics was not touched.
- Existing direct Supabase reads remain as a fallback if the Pages cache endpoint is unavailable.

Important Cloudflare behavior:
- Cache API reduces repeated Supabase reads/egress after a cache HIT, but Cache API runs inside the Worker. It should NOT be described as eliminating the Function invocation itself.
- `public/_routes.json` keeps static assets out of the Functions path; Cloudflare documents non-Function Pages static asset requests as free.

Production verification:
- NOT VERIFIED yet because the latest Pages deployment observed is still the older `95e0...` deployment and the newest CI run is still pending.

Official Cloudflare cache references:
- https://developers.cloudflare.com/workers/runtime-apis/cache/
- https://developers.cloudflare.com/pages/functions/pricing/

## 11. Frontend/build secret exposure

### VERIFIED — CI source/build identifier scan

Changed:
- `.github/workflows/quality-check.yml`

The CI now rejects forbidden server-secret access patterns in `src/`, `functions/`, and `dist/`, including `import.meta.env.VITE_*` access to server-only secrets and server-only `process.env/context.env` secret access in frontend/Pages code.

The first run of this corrected scan initially failed because a harmless client-side UI string displayed the literal identifier `HJ_GITHUB_ACTIONS_TOKEN`. The scan was corrected to detect actual secret access expressions rather than harmless secret names.

Final completed `verify` run:
- frontend build secret-access scan: PASS
- no server-only secret environment access emitted into the frontend build.

This verifies the repository/build does not emit those server-only environment access patterns. It cannot mathematically prove that an unknown secret value was never hard-coded; no secret value was available to compare.

## 11A. PHASE 2 REAL-STATE RECONCILE + IMPLEMENTATION — 2026-10-08

### VERIFIED — Phase 2 missing-state evidence

GitHub repository:
- main base SHA at start of this work: `c51248efbf86b10f65bdaf98ecf83e22b731ba20`
- no existing Phase 2 implementation branch/PR was found before this work.
- open PR created: **#9**
- PR URL: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/9
- PR base: `main`
- verified code commit: `a291d482dea21d4b890019f15422fccd2faf4f9e`
- previous status-document commit: `e9fc1d94498fa5fa76d84153bcad5695571d0b58`
- PR state: OPEN, not merged, mergeable: true.

Live Cloudflare Pages evidence before cutover:
- project: `hj-groups-web`
- production branch: `main`
- latest production deployment before this PR: **7624f08c-1894-4792-b5f0-6b51590ba8e9**
- production commit: `95e0d181e2c34ef3a17b6e31d168af101a52d275`
- production still had `HJ_WEB_BACKEND_URL`
- therefore production was still on the old container-proxy path.

### VERIFIED — Phase 2 production-path implementation on branch

Changed production-path files include:
- `functions/[[path]].js` — container proxy replaced by the Pages Functions router.
- `functions/_lib/runtime.js` — Web API runtime helpers, Supabase REST/Auth, HMAC/Web Crypto, CORS/security response helpers.
- `functions/_lib/publicSettings.js`
- `functions/_lib/analytics.js`
- `functions/_lib/vip.js`
- `functions/_lib/ads.js`
- `functions/_lib/shortener.js`
- `functions/_lib/payment.js`
- `functions/_lib/tts.js`
- `functions/_lib/webPush.js`
- `functions/_lib/playwright.js`
- `functions/_lib/adminExport.js`
- `scripts/test-pages-routes.mjs`
- `.github/workflows/quality-check.yml`

Removed from the migration branch production path:
- `Dockerfile`
- `cloudflare-backend/.dockerignore`
- `cloudflare-backend/package.json`
- `cloudflare-backend/src/index.js`
- `cloudflare-backend/wrangler.jsonc`
- `.github/workflows/deploy-cloudflare-web-backend.yml`

### VERIFIED — route classification / migration outcome

A — migrated to Pages Functions:
- public settings;
- analytics session link;
- admin analytics;
- admin user export XLSX;
- admin Playwright workflow trigger;
- VIP self/admin;
- rewarded Ads;
- shortener/unlock;
- Cashfree create-order/status/webhook/health;
- Web Push config/status/subscribe/preferences/unsubscribe;
- security/CORS headers and health.

E — external API calls, preserved as Fetch/Web APIs:
- Supabase REST/Auth;
- Cashfree API;
- AroLinks/Earn4Link APIs;
- Sarvam TTS;
- GitHub Actions workflow-dispatch API.

B — not migrated as a fake implementation:
- **Edge TTS** remains an explicit `503 EDGE_TTS_NOT_MIGRATED` because the old implementation depends on Node WebSocket/runtime behavior. No false-success fallback was introduced.
- **Web Push admin delivery** remains explicit `503 WEB_PUSH_SEND_NOT_MIGRATED`; subscription/config management is migrated, but delivery sender was not claimed VERIFIED without a Worker-safe implementation.

D — legacy Node server compatibility code is not part of the new production Pages runtime and is not used by `functions/[[path]].js`. It remains in the repository only where needed for rollback/tests until final cutover.

F — no architecture redesign was introduced; the existing API responsibilities were moved behind the Pages Functions boundary.

### VERIFIED — local Pages runtime verification

GitHub Actions Quality Check run:
- run number **1043**
- run id **37790428213**
- commit tested: `e6a8a83449fb84a9c74598110b3e64cb4c3dbaf1`
- conclusion: **SUCCESS**

Verified in that run:
- dependency audit: PASS, 0 high/critical production vulnerabilities;
- lint: PASS after migration cleanup, with the existing two React Hook warnings in `src/App.jsx`;
- production build: PASS;
- existing tests: **132 passed / 0 failed**;
- Pages Function syntax/routes manifest: PASS;
- production-path container guard: PASS;
- local `wrangler pages dev` smoke: PASS;
- frontend server-secret identifier scan: PASS;
- Auth/settings/metadata sanity: PASS;
- appearance/security-monitoring sanity: PASS;
- final source sanity: PASS.

Final PR-head GitHub Actions Quality Check: **run 1048 / run id 37795624866 — SUCCESS**. Lint, build, existing tests, Pages route checks, container guard, local Pages smoke, secret scan, and source sanity all passed on `a291d482...`.

### VERIFIED — Cloudflare Pages Preview deployment history

A preview for the same migration code path was successfully deployed:
- deployment id: **8d69fba2-b0cb-4d29-9983-1ac16fca1c78**
- preview URL: https://8d69fba2.hj-groups-web.pages.dev

### VERIFIED — latest final-head Preview deployment

Latest final PR head `a291d482dea21d4b890019f15422fccd2faf4f9e` deployment:
- deployment id: **f580bb08-cbc1-43e7-a358-6fcce015ea88**
- preview URL: https://f580bb08.hj-groups-web.pages.dev
- preview alias: https://phase2-containerless-pages-m.hj-groups-web.pages.dev
- build stage: SUCCESS
- deploy stage: SUCCESS
- Functions enabled.
- no production promotion was performed.
- build stage: SUCCESS
- deploy stage: SUCCESS
- Functions: enabled
- production branch remains `main`.

Cloudflare deployment logs confirmed:
- `npm clean-install` succeeded;
- `npm run build` succeeded;
- Vite built successfully;
- Functions directory uploaded;
- `_routes.json` uploaded/validated.

### NOT VERIFIED — browser/live HTTP smoke from this environment

Attempted live HTTP fetches to the preview returned a connector-level:
`403 Forbidden: requests to <preview-host> are not allowed`
This response came from the tool security layer, not from the HJ application.

Therefore these real user-facing checks remain **NOT VERIFIED — needs user action**:
- browser health endpoint;
- public settings;
- public catalog/cache behavior;
- login/signup/recovery;
- admin login;
- settings;
- Ads unlock;
- shortener unlock;
- VIP/Premium;
- ticket issue/playback;
- TTS;
- Cashfree sandbox create-order;
- CORS/headers from a real browser;
- Episode Analytics regression.

### IMPORTANT CUTOVER STATE

The live Pages project still contains the legacy `HJ_WEB_BACKEND_URL` environment variable in its **production and preview deployment configuration**.

The new branch runtime does **not** use that variable, and the branch source/container guard is clean. However, the variable has intentionally NOT been removed from live production configuration yet, so the old backend remains available for rollback exactly as requested.

Do NOT merge/promote PR #9 until the preview has been manually accepted.

## 12. HJ-Telegram-Streaming Phase 3 — Cloudflare containerless streaming runtime

### VERIFIED — repository implementation and CI

Phase 1/2 were not redone. This phase implements only the requested HJ-Telegram-Streaming runtime work.

Current HJ-Telegram-Streaming main implementation commit:
- `1d13576d981d136a1d96703fa36cbc148bd96ba4`

Changed:
- `cloudflare-worker/src/index.js`
- `cloudflare-worker/src/pure.js`
- `cloudflare-worker/wrangler.jsonc`
- `cloudflare-worker/package.json`
- `cloudflare-worker/vitest.config.js`
- `cloudflare-worker/tests/streaming.test.js`
- `cloudflare-worker/README.md`
- `cloudflare-worker/.env.example`
- `.github/workflows/verify.yml`
- `.github/workflows/deploy-cloudflare-worker.yml`
- `.github/workflows/quality-check.yml`
- `tests/cors.test.js`
- `server.js` only for preserving the Cloudflare Pages origin in rollback/legacy CORS tests.

No HJ GROUPS Web frontend code was changed for listener compatibility; the existing `/listener/start`, `/listener/heartbeat`, and `/listener/end` calls remain compatible.

### VERIFIED — final runtime architecture

Final Worker routes:
- `/audio/message/:messageId`
- `/video/message/:messageId`
- `/document/message/:messageId`
- `/media-ticket/:type/message/:messageId`

Flow:
`Browser -> Worker -> access/ticket check -> R2 lookup -> HIT: R2 stream | MISS: Telegram Bot API -> temporary R2 object -> validated final R2 object -> R2 stream`

The Worker implementation:
- uses Web Crypto API only for HMAC/SHA-256;
- has no `node:` imports, `Buffer`, `fs`, `child_process`, or `@cloudflare/containers` in the target Worker source;
- uses the existing `MEDIA_CACHE` binding only;
- creates no new R2 bucket;
- does not implement Durable Objects, heartbeats, leases, or alarms;
- keeps listener endpoints as stateless `200 {"ok":true}` compatibility endpoints.

### VERIFIED — deterministic cache identity and safe writes

Whole-media keys include:
- media kind;
- `file_unique_id` when available, otherwise verified chat/message/kind identity;
- source size;
- version hash derived from content identity, Telegram `file_id`, MIME type, and DB update version.

Chunk keys include:
- content/episode id;
- chunk index;
- `file_unique_id`;
- chunk size;
- version hash.

Every R2 HIT checks:
- completion marker;
- object size;
- MIME type;
- media/chunk identity;
- version;
- R2 ETag;
- expected SHA-256 for chunk rows.

A mismatch is treated as a cache MISS, stale object is deleted, and a safe rewrite occurs.

Cache writes use a temporary `.tmp-<uuid>` key. The Worker validates the temporary object, promotes it to the deterministic final key, validates the final object, and only then serves it.

Concurrent identical MISS requests are intentionally idempotent. They may duplicate Telegram/R2 work, but a partial/unvalidated object is never served.

### VERIFIED — Range / HEAD / OPTIONS / seek behavior in integration tests

Worker test suite:
- **10 tests passed, 0 failed**
- real Cloudflare Workers test runtime with R2 binding
- latest successful integration execution was part of GitHub Actions deploy run **31** / run id **37781514620**
- the latest full verification run **179** / run id **37781514567** also completed successfully.

Covered and passed:
- first-request MISS;
- second-request HIT;
- Range / seek;
- `206`;
- exact `Content-Length`;
- `Content-Range`;
- `416` with `bytes */SIZE`;
- `HEAD`;
- `OPTIONS` / CORS;
- all three final media routes;
- missing media;
- oversized source without chunks;
- protected ticket creation and playback;
- expired ticket;
- wrong user;
- wrong user-agent;
- unauthorized protected media;
- corrupted cache object -> safe rewrite;
- deleted cache -> recreation;
- chunked full playback;
- chunk range inside one chunk;
- chunk range across boundary;
- seek into last chunk;
- only required chunk fetch for a ranged request;
- corrupted chunk cache repair;
- missing Telegram chunk source;
- malformed chunk metadata.

The same latest verify run also passed:
- Worker dry-run;
- Worker containerless source guard;
- root legacy streaming tests.

### VERIFIED — chunked playback design, with live production dependency explicitly NOT VERIFIED

The Worker implements the Phase 4 schema contract:
`episode_chunks(episode_id, idx, telegram_file_id, file_unique_id, size, sha256)`

Rules enforced by Worker code:
- contiguous `idx = 0..n-1`;
- each chunk `<=19 MB`;
- authoritative `telegram_file_id`;
- authoritative `file_unique_id`;
- positive verified size;
- 64-character SHA-256;
- logical Content-Length is the sum of chunk sizes;
- requested byte range maps only to intersecting chunks;
- each chunk is cached independently in R2;
- chunk SHA-256 is attached to R2 upload metadata/checksum verification where supported.

Oversized source without chunk metadata:
- explicit HTTP `413`;
- JSON `{"error":"TELEGRAM_FILE_TOO_LARGE","hint":"needs_split"}`;
- Worker does not pretend it cached the source.

**Production chunk data status: NOT VERIFIED.**
The live HJ Web Supabase database currently has no `episode_chunks` table/schema available to the Worker. Therefore real >20 MB chunked playback is intentionally blocked until Phase 4 creates/populates the authoritative chunk mapping.

### VERIFIED — R2 lifecycle cleanup

Existing bucket:
- `hj-groups-media`

No additional bucket was created.

Live Cloudflare lifecycle configuration was updated with exactly:
- rule id: `streaming-cache-2d`
- prefix: `streaming-cache/`
- delete after: **172800 seconds = 2 days**

Live GET verification confirmed the rule.

Existing unrelated lifecycle rules were preserved and not modified.

Deleted cache object = normal MISS; the next play recreates the object from Telegram.

### VERIFIED — production Worker control-plane cutover

The production Worker `hj-telegram-streaming` was uploaded directly through the Cloudflare Worker Script Upload API after preserving existing secrets and the existing `MEDIA_CACHE -> hj-groups-media` binding.

Deployment evidence:
- deployment id: `bc5e771d1024474aa298605194cdc401`
- entry point: `index.js`
- modules enabled;
- `compatibility_flags: []` after cutover;
- `MEDIA_CACHE` binding remains `hj-groups-media`;
- old `MEDIA_LISTENER` Durable Object binding is absent after cutover;
- Cloudflare exports reconciliation reports `MediaListener` as deleted.

Important distinction:
- the `MediaListener` deleted export is only the Cloudflare control-plane tombstone required to retire the previously provisioned namespace;
- there is no Durable Object implementation/binding in the new runtime.

### NOT VERIFIED — live HTTP/media end-to-end

A live authenticated media play against the new Worker has **not** been marked VERIFIED.

Reason:
- no production media/file_id was fabricated or forced for testing;
- live `episode_chunks` mapping is not yet available;
- a real browser-level authenticated stream/seek test against production was not completed in this phase.

Therefore production control-plane deployment is VERIFIED, but live user-facing media E2E remains NOT VERIFIED.

## 13. Remaining issues / blockers

P0:
1. HJ Web Phase-2 implementation is now present in open PR #9, but `main` and live Pages production still use the legacy container path until preview acceptance and merge.
2. Live user-facing streaming E2E against `hj-telegram-streaming.hilalaha1233203.workers.dev` is NOT VERIFIED.
3. The live HJ Web Supabase database still lacks the authoritative `episode_chunks` table, so >20 MB real chunked playback remains Phase 4 work.
4. GitHub Actions does not currently have `CLOUDFLARE_API_TOKEN` configured, so repository auto-deploy remains unavailable. Cloudflare Pages Preview was deployed directly through the Cloudflare control plane for PR #9; production was not promoted.

P1:
5. HJ Web production endpoint E2E and remaining live authenticated flows still need verification.
6. Supabase Preview migration-history reconciliation remains pending.
7. HJ GROUPS OF FILES `telegram_media_index` still covers only a small subset (24 rows) compared with 950 HJ Web episodes; no bulk mapping was fabricated.
8. Legacy Node/hosting compatibility code remains in the repositories and should be removed only after verified final cutover, not during this Phase 3 surgical migration.
9. No Episode Analytics code/migration was changed in Phase 3.

## 14. Files changed for Phase 3

HJ-Telegram-Streaming:
- `cloudflare-worker/src/index.js`
- `cloudflare-worker/src/pure.js`
- `cloudflare-worker/wrangler.jsonc`
- `cloudflare-worker/package.json`
- `cloudflare-worker/vitest.config.js`
- `cloudflare-worker/tests/streaming.test.js`
- `cloudflare-worker/README.md`
- `cloudflare-worker/.env.example`
- `.github/workflows/verify.yml`
- `.github/workflows/deploy-cloudflare-worker.yml`
- `.github/workflows/quality-check.yml`
- `tests/cors.test.js`
- `server.js` (Cloudflare production-origin compatibility only)

Canonical migration status:
- HJ Web `HJ-MIGRATION-STATUS.md` updated with this Phase 3 evidence.
- No HJ GROUPS Web Episode Analytics files/migrations were changed.

## 15. Qualification

Overall status: **PARTIALLY VERIFIED — PHASE 2 IMPLEMENTED IN PR #9 + PHASE 3 WORK COMPLETED; USER PREVIEW ACCEPTANCE / PRODUCTION CUTOVER / LIVE MEDIA E2E / PHASE 4 DATA STILL BLOCKED**

VERIFIED:
- Phase 3 Worker source implementation;
- deterministic R2 keys;
- R2 HIT validation;
- safe temporary-write/promotion flow;
- Range/206/416/HEAD/OPTIONS/seek behavior in real Worker integration tests;
- ticket expiry/user/user-agent checks in real Worker integration tests;
- oversized-without-chunks safe error;
- chunked playback logic against test fixtures;
- listener compatibility without state/DOs;
- structured observability logs;
- containerless source guard;
- Worker dry-run;
- 10/10 Worker integration tests;
- production Cloudflare Worker control-plane deployment;
- R2 `streaming-cache/` 2-day lifecycle rule;
- removal of the old production `MEDIA_LISTENER` binding.

NOT VERIFIED:
- browser/live HTTP smoke tests against final PR-head HJ Web Preview;


- final HJ Web production containerless cutover / removal of live `HJ_WEB_BACKEND_URL`;
- live authenticated media stream/seek against the production Worker;
- real >20 MB chunked playback until Phase 4 creates/populates `episode_chunks`;
- full cross-repo production E2E after the HJ Web cutover.

Do not mark the overall HJ migration complete until the Phase 4 authoritative chunk mapping and the remaining live production E2E gates are cleared.


## 16. Phase 2 corrective audit — TTS / Web Push (2026-10-12)

### VERIFIED — source-level findings and surgical patch

PR:
- https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/9
- Branch: `phase2/containerless-pages-migration-20261008`
- Patch commit containing health/TTS changes: `39b1e076f33e7a84329957abddedaabd7586593e`
- Test commit: `d34859ce084f26a9c5608bb44f33423dea262d04`
- GitHub Actions Quality Check run #1055 / id `38234586990` was IN PROGRESS at this checkpoint. Test result is NOT VERIFIED until the run completes successfully.

Changes limited to PR branch:
- `functions/[[path]].js`: `ttsConfigured` now follows `healthTts().sarvam.configured`, instead of a hard-coded `true`.
- `functions/_lib/tts.js`: Edge TTS response keeps structured code `EDGE_TTS_NOT_MIGRATED` and now explains the two honest options: use Sarvam with `SARVAM_API_KEY`, or explicitly retain/test the Edge route on the legacy backend. Sarvam provider failures now include `SARVAM_TTS_REQUEST_FAILED`.
- Added `tests/unit/pagesTtsWebPush.test.mjs`: tests health configuration flags, structured Edge/Sarvam missing-config responses, mocked Sarvam provider contract, mocked authenticated subscription/preferences writes, and the explicit Web Push delivery pending code.
- Tests mock external provider/PostgREST requests. They do NOT write to the real Supabase database or call the real Sarvam API.

### TTS capability matrix

| Capability | Evidence | Status |
|---|---|---|
| `/health` accurately reports Sarvam configuration | Hard-coded true removed; new unit test added | CI result pending at this checkpoint |
| `/api/tts` with Sarvam | Requires secret `SARVAM_API_KEY`; route sends documented request shape and returns audio on successful provider response; unit test uses a mocked provider | Source-level implementation present; real Sarvam audio NOT VERIFIED |
| `/api/edge-tts` on Pages | Handler intentionally returns HTTP 503 + `EDGE_TTS_NOT_MIGRATED`; no Microsoft WebSocket client is implemented in the Pages route | VERIFIED as intentionally unavailable in this branch; actual Microsoft WebSocket compatibility in Workers NOT VERIFIED |
| Legacy Edge TTS | Legacy Node source has a separate Edge TTS implementation | Live Voroa audio playback NOT VERIFIED in this phase |
| Fallback behavior | Frontend falls back to the browser's native speech implementation when online TTS fails | Source-level behavior only; live browser voice availability depends on user's device and NOT VERIFIED |

User decision (2026-10-12): keep Edge TTS through the HJ_WEB_BACKEND_URL-backed legacy bridge temporarily; Sarvam can be used when configured and successful, with Edge fallback. This is transitional only; Edge is NOT migrated to Pages itself, and the legacy dependency must be removed before final runtime sign-off.

### Web Push capability matrix

| Capability | Evidence | Status |
|---|---|---|
| Public VAPID config endpoint | `GET /api/push/config` returns `configured` based on `WEB_PUSH_VAPID_PUBLIC_KEY` | Source-level verified; live configuration currently reported false by user-provided Preview response |
| Subscription and preference storage handlers | Pages routes authenticate user and issue PostgREST writes to `web_push_subscriptions` and `web_push_preferences`; new tests mock both writes | Mock test pending CI; live Supabase persistence NOT VERIFIED because project is quota-restricted |
| Admin notification delivery | Route explicitly returns HTTP 503, code `WEB_PUSH_SEND_NOT_MIGRATED` | VERIFIED from source; feature is NOT migrated |
| VAPID / Workers-compatible delivery implementation | No Pages delivery implementation. A Workers-compatible Web Push sender using Web Crypto (or another proven Workers-compatible implementation) plus public/private VAPID key configuration is still required | NOT IMPLEMENTED; requires separate scoped change and tests |

No VAPID keys were added. No real subscription was written. No real notification was sent.

### Regression table — legacy production vs PR #9

The source repository shows legacy implementations, but live production behavior was not exercised in this phase. Therefore "works now" is NOT VERIFIED unless a live result is supplied; source presence is not proof of live behavior.

| Feature | Works on live Voroa now? | After PR #9 merge? | Evidence / decision |
|---|---|---|---|
| Edge Neural TTS | NOT VERIFIED — legacy handler exists, but no live audio test in this phase | CONDITIONAL — routes through legacy backend only when HTTPS `HJ_WEB_BACKEND_URL` is configured; with no URL, Pages returns `503 EDGE_TTS_NOT_MIGRATED` | Temporary compatibility bridge; actual audio remains NOT VERIFIED |
| Sarvam TTS | NOT VERIFIED — no live provider request in this phase | CONDITIONAL — requires `SARVAM_API_KEY` on the selected backend and a successful provider request; the legacy `/api/tts` auto route falls back to Edge when appropriate | No key was supplied and no real Tamil/English audio test was performed |
| Web Push subscription/preferences storage | NOT VERIFIED live; legacy source and SQL schema exist | CONDITIONAL — route code is present, but requires working Supabase API/schema and VAPID public key; live storage blocked by current Supabase quota restriction | Retest authenticated subscribe/status/preferences after quota is restored |
| Admin Web Push delivery | NOT VERIFIED live; legacy `server/webPush.mjs` contains sender logic | NO — explicit `503 WEB_PUSH_SEND_NOT_MIGRATED` | Must approve a separate Workers-compatible delivery implementation or accept the loss |
| Other Phase 2 features | NOT classified as regressions by this TTS/Web Push audit | NOT VERIFIED here | Existing PR promotion gates remain; do not infer complete feature parity from this focused audit |

### Safety / phase gate

- PR #9 remains OPEN and UNMERGED at this checkpoint.
- `main`, production Pages settings, production Supabase, Voroa, Telegram session and media were not modified by this patch.
- Episode Analytics was not modified.
- No production database writes, real TTS provider calls, VAPID setup or notification sends were performed.
- Phase 4 remains BLOCKED until PR #9 is merged and user-approved production cutover gates are satisfied.
- Overall status for this corrective patch: IMPLEMENTED IN PR BRANCH; CI AND LIVE RUNTIME VERIFICATION PENDING.


## 17. Edge TTS compatibility qualification (2026-10-12)

Official Cloudflare documentation was checked:
- https://developers.cloudflare.com/workers/examples/websockets/
- https://developers.cloudflare.com/workers/reference/protocols/

Cloudflare documents outbound WebSocket connections from Workers. Therefore this project must NOT claim that WebSockets are inherently unsupported by Workers.

Verified from the existing legacy source:
- `server/edgeTts.mjs` imports `ws` and `node:crypto`, and uses `Buffer` operations.
- The Pages implementation currently does not port this client; `/api/edge-tts` returns the structured `EDGE_TTS_NOT_MIGRATED` response without attempting an outbound connection.
- The new test verifies this intentional, explicit route behavior. It does NOT establish that Microsoft Edge TTS can or cannot successfully complete its provider-specific handshake from Workers.

Status:
- Workers outbound WebSocket capability: VERIFIED against official documentation.
- Microsoft Edge TTS end-to-end handshake/audio in Pages Functions: NOT VERIFIED — needs a dedicated provider-compatible port and live test; do not implement/declare migrated based on protocol support alone.
- Quality Check #1055 / run id `38234586990`: SUCCESS for the first corrective test commit `d34859ce084f26a9c5608bb44f33423dea262d04`.
- Later wording/test refinements are on the PR branch; their final CI run must be checked before this corrective phase can be called CI-verified.

No production runtime or external TTS endpoint was called for this qualification.
## 18. User-approved TTS and Web Push transition decisions (2026-10-12)

### TTS — temporary Edge route accepted, Sarvam optional

User decision:
- Keep existing Edge TTS available through the configured legacy backend temporarily because no Sarvam API key is currently available.
- If Sarvam is configured and actually succeeds, allow the existing legacy /api/tts auto-provider behavior to use it; otherwise Edge remains the fallback.
- This is a temporary migration bridge, NOT approval to retain an always-on legacy backend in the final website architecture.

PR #9 branch changes:
- Added a narrow HTTPS-only bridge in functions/_lib/tts.js; /api/tts, /api/edge-tts, and /api/sarvam-tts use HJ_WEB_BACKEND_URL only when that setting is present.
- /api/tts calls the legacy backend's existing auto-provider route. The legacy source already tries configured Sarvam according to its provider strategy and can fall back to Edge when Sarvam is unavailable/fails.
- With no HJ_WEB_BACKEND_URL, no proxy is attempted: Pages keeps its local Sarvam configuration check and explicit EDGE_TTS_NOT_MIGRATED response.
- /health now distinguishes the legacy bridge being configured from a live-verified provider. legacyBackend.liveVerified remains false.
- Added mocked tests for the three proxy routes and health reporting. They do not contact the actual backend or Microsoft/Sarvam endpoints.
- GitHub Actions Quality Check run #1066 (`38235388474`) on code/test commit `4c54fedfc80d05f9c1b765a343dee0074bf31a2d`: SUCCESS. Lint and production build passed; all 140 unit tests passed, 0 failed, including the new legacy bridge and health tests. The later status-document-only commit records the approved decision and does not change source code.

Status:
- Proxy source and mocked test coverage: implemented on PR #9 branch.
- Real Edge audio through the configured HTTPS backend: NOT VERIFIED here.
- Real Sarvam audio: NOT VERIFIED; no SARVAM_API_KEY was supplied/configured for this task and no provider request was made.
- Production or Preview environment settings were not changed. The Preview environment must have an appropriate HJ_WEB_BACKEND_URL to exercise this transitional bridge; do not add/change that setting without explicit operational approval.
- Before final legacy-backend retirement, the bridge must be replaced by a tested Workers-compatible Edge client or another explicitly approved provider and removed from the final runtime dependency chain.

### Edge TTS cost/reliability qualification

The existing open-source Edge TTS clients use Microsoft's consumer Edge Read Aloud service without an Azure/Sarvam API key (examples: https://github.com/travisvn/edge-tts and https://github.com/DejavuMoe/edgeTTS). This makes it available without a separate TTS API charge in the current implementation, but it is an undocumented consumer endpoint rather than a guaranteed developer API with an SLA. Upstream protocol changes, throttling, or blocking can break it; do not describe it as guaranteed free forever or production-SLA-backed. Source projects are independent of Microsoft and do not establish an official Microsoft service commitment.

### Web Push — delivery migration approved, not implemented by this TTS patch

User approved completing notification delivery later with a Workers-compatible implementation. This approval is scoped to the migration work; it does not authorize sending a real notification now or creating/changing VAPID secrets in production.

Current status:
- Subscription/preferences route tests remain mocked only; live Supabase writes are NOT VERIFIED.
- Admin notification delivery still returns 503 WEB_PUSH_SEND_NOT_MIGRATED.
- Workers-compatible delivery (including VAPID signing with Web Crypto or another tested compatible method), public/private key configuration, expiry handling, and test notifications are NOT IMPLEMENTED.
- No VAPID keys were created, changed, or exposed; no real subscription or notification was sent.

Safety and phase gates:
- PR #9 remains unmerged; no production Pages settings, Supabase data, Voroa, Telegram session/media, or Episode Analytics were changed by this patch.
- All newly added upstream/backend calls are represented in mocked tests only until a controlled preview/live verification is approved.
## 19. Phase 5U — Cover image egress migration (2026-10-12)

### VERIFIED — read-only Supabase Storage snapshot

Project: `yajkfglagnyvenddyvok`.
All SQL queries in this audit were SELECT/read-only. No production database writes, Storage uploads, or Storage removals were run.

Bucket summary from `storage.objects` and `storage.buckets`:

| Bucket | Objects | Stored size | Use / decision |
|---|---:|---:|---|
| `story-covers` | 13 | 12.95 MiB (about 13,581,971 bytes) | Cover source bucket; this is the only bucket in scope for cover migration |
| `audio` | 2 | 44.18 MiB | Media content, explicitly out of scope; not downloaded or changed |
| Total for these buckets | 15 | about 57.13 MiB | Stored size is not egress usage |

The 13 cover objects listed and measured by the read-only query are recorded in `tools/cover-source/README.md`. Four current `public.stories.cover_url` values wrap four larger PNG cover URLs (the original-image total is about 10.33 MiB). `public.stories` had 4 rows at the time of this query; `public.books` and `public.video_stories` had 0 rows. No data column was modified.

Decision qualification: 12.95 MiB of stored cover objects does not establish that covers caused the Supabase 42.5 GB cached-egress quota. In the queried 24-hour `2026-10-11T10:20:00Z` to `2026-10-12T10:20:00Z` window, `edge_logs` had 8,113 rows but no rows matched `/storage/v1/object` or `story-covers`; `storage_logs` had 3 rows and none evidenced image downloads. This query window does not prove that no cover traffic occurred. The same `edge_logs` query window contained 3,991 GETs to `/rest/v1/episodes` returning 402, 3,980 GETs to `/rest/v1/web_push_dispatch_state` returning 402, and 43 `/realtime/v1/websocket` GETs returning 402. These are candidate troubleshooting areas, not evidence that those failed requests caused 42.5 GB. Historical cached object traffic, other media/buckets, other API payloads, Realtime and traffic outside the log window remain unmeasured.

### VERIFIED — code changes on the stacked Phase 5U branch / PR

PR: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/10
Branch: `phase5u-cover-assets-20261012`.
Base branch is the still-open Phase 2 PR branch `phase2/containerless-pages-migration-20261008`. The Phase 5U branch was reconciled with PR #9 latest head `4dd122eb655023c0ae064acae47b130f94c51229` by merge commit `81b3864f65e0276638a94299658e331fb106f75d`. PR #9 is still open and unmerged. PR #10 remains draft and unmerged.

Implemented on the PR branch:
- Shared `src/components/CoverImage.jsx` + `src/lib/coverAssets.js` resolve known source URLs against the static manifest, unwrap old `wsrv.nl` URLs, use responsive `srcSet`/`sizes`, lazy-load catalogue covers (eager-load the hero), and fall back to the direct original URL and then a local SVG placeholder.
- Replaced all 16 `src/App.jsx` cover render sites and all remaining cover preview tags in `src/AdminPanel.jsx`; the current inspection found 0 direct story/book/video cover `<img>` expressions remaining in `src/AdminPanel.jsx`.
- Removed the external `wsrv.nl` transformation from `src/lib/storageUpload.js` and removed catalog URL rewriting through that transformation in `src/lib/telegramContent.js`.
- Added immutable cache headers for static `/covers/*` and a short cache for `/cover-manifest.json` in `public/_headers`.
- Added offline `scripts/optimize-covers.py` to make SHA-256 content-hashed 400px/800px WebP variants, preserve aspect ratio/orientation/transparency, target thumbnails <=80 KiB and large images <=2 MiB, and update both source and public manifests. The script refuses to generate output until all 13 expected originals are present and prints per-file measurements. Downloaded originals are gitignored.
- Added GET/HEAD `/api/covers/{hash}-400.webp` and `-800.webp` restricted to validated hashed WebP keys, and authenticated `/api/admin/covers/upload` for new uploads into a separate `COVERS_BUCKET` binding. The route only uses a public Supabase Auth key to validate `app_metadata.role=admin`; no service-role key is sent to the browser. The interim Pages route responds with immutable cache headers and does not proxy to Supabase Storage.
- New cover uploads are converted in-browser to WebP before POSTing the two variants. Only `bucket === 'story-covers'` uses the new path; existing audio/book/video-file upload behavior was not redirected.
- Added unit tests for manifest hits/misses, legacy URL unwrapping, fallback/placeholder, safe hashed-key routing, cache headers, admin authorization, mocked R2 variant writes and invalid custom-domain rejection.

CI evidence: Quality Check #1081 (`38239348824`) on commit `d904fb9d9482587b01bc8ba9953260ac593be970` completed SUCCESS. Lint, production build, Pages route smoke, Python script syntax and source/security checks passed. Test log reported `# pass 152`, `# fail 0`. This does not constitute real browser playback, real asset conversion, real R2 upload, or deployed Preview verification.

### VERIFIED — Cloudflare configuration safety

- Dedicated R2 bucket `hj-groups-covers` was created on 2026-10-12 and is separate from existing `hj-groups-media`; the cover bucket still has no uploaded cover objects.
- Pages project `hj-groups-web` Preview configuration has `COVERS_BUCKET -> hj-groups-covers`; production R2 binding remains empty. A read-after-write project config comparison confirmed Production's full deployment config object was unchanged by the Preview-only binding change. Existing Production environment keys and `HJ_WEB_BACKEND_URL` remain unchanged.
- No custom DNS zone/domain is present in the connected Cloudflare account. Do not use `r2.dev` for production; Cloudflare documents it as rate-limited. Until a user-owned custom domain is configured, new covers use the safe interim Pages Function path `/api/covers/*`. This incurs a Worker/Pages Function request per image miss/request and must be assessed against Free-tier request limits.

### NOT VERIFIED — existing cover binaries, egress savings, real upload and deployment

- `src/lib/cover-manifest.json` and `public/cover-manifest.json` currently contain an empty `covers` object. The 13 source images could not be downloaded or read by the current execution environment because outbound DNS resolution to Supabase failed; no conversion was run and no generated `.webp` files are in the repository. Do not claim that the existing covers have been migrated or optimized yet.
- Real image bytes and cold/warm measurements on the home page and a story page: NOT VERIFIED. No browser Network capture, `curl`/`curl -I` output, deployed cache hit or real response byte count was available. Code/CI test output is not a substitute for those measurements.
- Real preview render on mobile and desktop, fallback against a real broken URL, immutable HTTP response headers, and actual R2 admin upload: NOT VERIFIED. Tests mocked R2 and fetch.
- A new Pages deployment for `phase5u-cover-assets-20261012` is NOT VERIFIED. The Cloudflare deployment list only contains older Phase 2 previews (including `22bec75a`, commit `fda6f6d17d96669f1f8d5182cea1d16742c99d0e`); that URL is stale and must not be represented as the Phase 5U preview. PR #10 remains draft.
- Actual post-conversion byte savings and actual egress reduction: NOT VERIFIED until the user-provided originals are converted and real page bytes measured.

### Exact next steps / promotion gate

1. From Supabase Dashboard for project `yajkfglagnyvenddyvok`, go to Storage → Files → `story-covers` → `stories`, download only the 13 files listed in `tools/cover-source/README.md`, preserving filenames into `tools/cover-source/stories/`. Do not download the `audio` bucket. If quota blocks download, resolve access through the dashboard after quota/API recovery; do not run a Storage delete or change the production DB.
2. On Windows PowerShell at the repo root, run `py -m pip install --user Pillow` then `py scripts/optimize-covers.py`. Review the printed original and output bytes for each file. Commit only `public/covers/*.webp` plus the two generated manifests to this branch; never commit originals. Re-check Pages asset count (<20,000) and every asset (<25 MiB). The expected 26 WebP variants are not present until this step succeeds.
3. Wait for Quality Check on the updated PR head to finish. Cloudflare Dashboard → Workers & Pages → `hj-groups-web` → Deployments/Builds: verify a deployment whose branch is `phase5u-cover-assets-20261012` and whose commit SHA equals the current PR #10 head. If missing, check Settings → Builds → Git integration/preview deployment automation (`all`) and trigger/retry only the new Phase 5U branch deployment. Do not reuse the stale Phase 2 Preview URL as evidence.
4. Open the real Phase 5U Preview on desktop and mobile. Test manifest hit (one of the four real PNG covers), manifest miss (a URL not in manifest still tries its direct original), intentionally broken URL (placeholder), story-detail page and home list. In Chrome DevTools Network with cache disabled, record all image URL/status/Transferred+Resource size on cold load, then reload with cache enabled and record warm transfer. Use a separate fresh browser/session if needed; do not guess bytes. Compare home vs story page with screenshots/network output.
5. Check `curl -I https://<preview-host>/covers/<real-hash>-800.webp` for `200`, `image/webp`, `Cache-Control: public, max-age=31536000, immutable`, and the same URL again for cache behaviour; check `GET` + `HEAD`/404. Do not issue a test cover upload until authenticated Preview upload is explicitly tested in the browser with an approved image. Verify it creates only two objects in the separate `hj-groups-covers` bucket and returns no Supabase Storage URL.
6. The current account has no custom domain/zone. To switch new cover uploads to direct R2 delivery, first configure a user-owned domain in Cloudflare, then R2 → `hj-groups-covers` → Settings → Custom Domains → connect `covers.<your-domain>` and wait for active. Only then set the Preview-only `COVER_PUBLIC_BASE_URL=https://covers.<your-domain>` and test again. Do not use `r2.dev` for production. Keep Production settings unchanged until the user approves a separate production cutover.
7. Only after existing static assets are generated, current-head CI passes, a real Phase 5U Preview is deployed and the user accepts all tests should PR #10 be changed from draft and reviewed. Do not merge PR #10 or PR #9, and do not promote Production without explicit user approval.

Safety ledger: NO production database writes; NO Storage object uploads/deletes; NO production Pages setting changes; NO Episode Analytics changes; NO Telegram session/media changes; NO `hj-groups-media` binding changes. Preview-only `COVERS_BUCKET` binding and separate bucket creation are the only Cloudflare configuration/resource changes in this phase.

## 20. Phase 5U latest-head verification and audio request guard (2026-10-13)

### VERIFIED — PR and Preview control-plane evidence

Repository: `hilalaha1233203-tech/HJ-GROUPS-WEB`  
PR: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/10  
Branch: `phase5u-cover-assets-20261012`  
Code-bearing verification head before this status-only commit: `789a1380ebc8cd1e636a1e05782c70fa2c6b3fe7`

- PR #10 remains **OPEN / DRAFT / UNMERGED**, stacked on the still-unmerged Phase 2 branch. Do not merge #10 before #9.
- Cloudflare Pages project `hj-groups-web` reports the Git repository source enabled, preview deployment setting `all`, and preview branch include pattern `*`.
- A Preview deployment exists for the exact code-bearing head above:
  - Deployment ID: `849ff315-ec49-4bfb-9037-dec69b60a0c7`
  - Preview URL: https://849ff315.hj-groups-web.pages.dev
  - Branch alias returned by Cloudflare: https://phase5u-cover-assets-2026101.hj-groups-web.pages.dev
  - Cloudflare deployment check: SUCCESS at 2026-10-13 05:37:08 UTC.
  - Build log: Vite `✓ built in 905ms`; Wrangler compiled the Functions Worker successfully; Cloudflare reported `Success: Your site was deployed!`.
- This is a real Pages deployment/build record, not evidence that page images, live storage, HTTP headers, or authenticated upload were tested.
- The same Cloudflare check query returned no separate GitHub Actions Quality Check run for the latest SHA. The earlier Quality Check #1082 belongs to the prior commit `d75e6f85f9b9135046556ec50f182cc33071ed62` and must not be reported as tests for the current head. Latest-head full test suite / new source guards: **NOT VERIFIED**. Manually run Actions → Quality Check → Run workflow → select `phase5u-cover-assets-20261012`. The cover asset gate is expected to fail until the actual 26 generated files are committed.

### VERIFIED — committed cover inventory on the code-bearing head

A read-only Git tree query for `789a1380ebc8cd1e636a1e05782c70fa2c6b3fe7` returned 209 tree entries and:

- `public/covers/*.webp`: **0 files**.
- `tools/cover-source/stories/*`: **0 tracked original binaries**.
- `src/lib/cover-manifest.json`: `{"version":1,"covers":{}}`.
- `public/cover-manifest.json`: `{"version":1,"covers":{}}`.
- `.gitignore` excludes downloaded source originals under `tools/cover-source/*` (while retaining the README and `.gitkeep`).

Therefore the 13 originals have **not** yet been converted/committed in this branch. It is NOT VERIFIED that the requested 26 WebP files, per-file measurements, or 13-source manifest exist. The updated `scripts/verify-cover-assets.mjs` now checks the exact 13 filenames, identical manifests, 26 referenced WebP files, no unreferenced WebP files, thumbnail <=80 KiB, large variant <=2 MiB, Pages <=25 MiB/file, Free-plan <=20,000 files, and no tracked source originals. Its expected file list was checked against `tools/cover-source/README.md`. The guard cannot pass while the manifests/assets remain empty.

Official Cloudflare limits checked 2026-10-13:
- Pages Free: maximum 20,000 files per site; individual site asset <=25 MiB: https://developers.cloudflare.com/pages/platform/limits/
- Pages Function requests count against the Workers Free shared limit of 100,000 requests/day; requests that are served as static assets without invoking Functions are free/unlimited: https://developers.cloudflare.com/pages/functions/pricing/
- Production R2 delivery should use a user-owned custom domain; `r2.dev` is rate-limited and intended for development: https://developers.cloudflare.com/r2/buckets/public-buckets/

### IMPLEMENTED IN BRANCH — source URL and audio-load protections (test execution NOT VERIFIED)

Code-bearing commits:
- `77f6ad69ff356ecbadd2b66eb4d8e3b4efca786f` — audio URL selection/preload change and source guards.
- `789a1380ebc8cd1e636a1e05782c70fa2c6b3fe7` — exact 13-path cover inventory correction in the verification script.

Changes:
- Existing episode `<audio>` now sets `preload="none"`; default `audioAutoplay` is false. The separate video player is unchanged. TTS uses a different generated Blob audio path after a TTS request; that is not either of the two Supabase Storage audio objects.
- `src/lib/telegramContent.js` now prioritizes the Cloudflare Streaming Worker route when an episode has a Telegram message ID. Audio source selection refuses to fall back to a Supabase Storage object URL; an asset without a verified Cloudflare/non-Supabase source can therefore fail playback rather than silently re-download from Storage. This is intentional safety behavior, not a claim that every legacy audio asset is now routable.
- `public/hj-push-sw.js` contains Web Push event handling only; no audio fetch/preload behavior was found. `index.html` has no audio preload/prefetch link. No hard-coded request for either of the two unknown `audio` object keys was found. The exact two stored filenames and their catalogue references remain **NOT VERIFIED** because no production DB query or Storage object download was authorized/performed.
- The generic `uploadFileToBucket('audio', ...)` path in `src/lib/storageUpload.js` still uses Supabase Storage for new uploads and asks for `cacheControl: '3600'` (one hour). This is a remaining migration blocker for any audio uploads that do not have an established Worker/R2 route; do not use that path for new public audio until a Cloudflare destination and URL/metadata contract are verified and approved.
- New `scripts/check-cover-source-urls.mjs` scans runtime source for hard-coded Supabase Storage object URLs and fails on `wsrv.nl` references except the single documented legacy URL un-wrapper in `src/lib/coverAssets.js`. It also prevents Supabase URLs in manifest `src`/`srcSet` and allows the original story-cover URL only as a matching `originalUrl` fallback. The new scripts/tests were committed, but their execution on the latest head is **NOT VERIFIED** until Quality Check is run.

### NOT VERIFIED — HTTP headers, browser and egress measurements

The execution environment could not resolve these hostnames when attempting `curl -I`: the current Preview, production Pages hostname, and the Supabase hostname. This records a DNS limitation of that execution environment; it does not prove the public sites are down.

- Latest-preview HTTP `Cache-Control`, `Content-Type`, `Content-Length`, 404 behavior and cache-hit headers: **NOT VERIFIED**.
- Actual manifest hit/miss and broken-image placeholder in the deployed browser: **NOT VERIFIED**. Unit fixtures exist, but were not executed against a real manifest or deployed browser.
- Cold/warm image transfer bytes on home and a story page, desktop/mobile rendering, real authenticated admin upload producing exactly two variants in `hj-groups-covers`: **NOT VERIFIED**.
- Live audio-object `Cache-Control`/size, Supabase image/audio request referers, bot/hotlink traffic, cache-miss counts and reason for the reported ~700 downloads: **NOT VERIFIED / UNCONFIRMED**. The generator's empty manifest means old cover URLs are presently manifest misses and can use the original-URL fallback, which is a concrete route for continued Supabase requests; it does not prove this caused all reported downloads. The previous log window's repeated HTTP 402 catalog/push-state requests evidence an API retry/poll problem, not proof of Storage object traffic. `storageUpload.js`'s one-hour cache-control value applies to uploads created through that code path only; it is not evidence for the response headers of the two existing objects. Service-worker audio fetches and prefetch links were not found.
- Production Pages settings, live Supabase rows/objects, and bucket publicity were not changed. No DB query, Storage write/delete, R2 upload, or production promotion was performed.

#### Owner HTTP checks (run from PowerShell on a network that resolves the domains)

For the current Preview manifest and health endpoint:
```powershell
curl.exe -sS -I "https://849ff315.hj-groups-web.pages.dev/cover-manifest.json"
curl.exe -sS -I "https://849ff315.hj-groups-web.pages.dev/health"
```

For one existing cover:
```powershell
curl.exe -sS -I "https://yajkfglagnyvenddyvok.supabase.co/storage/v1/object/public/story-covers/stories/1788411106863-file_0000000014e882068f423cd2bef840db.png"
```

For each audio file, first copy its exact object key from Supabase Dashboard → Storage → Files → `audio` (do not guess the keys), then:
```powershell
$audioUrl = "https://yajkfglagnyvenddyvok.supabase.co/storage/v1/object/public/audio/<EXACT-OBJECT-PATH>"
curl.exe -sS -I $audioUrl
```
Record `Cache-Control`, `Content-Type`, `Content-Length`, `ETag` and any cache status header. For a converted cover, also test `curl.exe -sS -I "https://<current-preview-host>/covers/<real-sha256>-800.webp"`; the 26 files must actually exist first. Open the Preview in a logged-out desktop/mobile browser to compare cold-load/warm-reload Network transferred bytes for home and one story page. Never claim measurements without saving the actual outputs.

#### Preview admin-upload checklist (requires owner login; NOT VERIFIED)

1. Sign in as an admin in the current PR Preview and use one non-sensitive test cover image.
2. Confirm upload returns success and exactly two objects appear in the separate `hj-groups-covers` bucket: `*-400.webp` <=80 KiB and `*-800.webp` <=2 MiB.
3. Confirm both objects use `image/webp` and `public, max-age=31536000, immutable`, and returned URLs do not point to `supabase.co/storage`.
4. Do not perform this test against Production; do not delete any original Storage object.

### Interim Function-request cost and future R2 custom domain

- `/api/covers/*` uses a Pages Function and therefore shares the Workers Free allowance of 100,000 requests/day. Budget each request that reaches Function runtime as a counted request until deployed traffic measurements prove otherwise. By contrast `/covers/*` static assets do not invoke Functions and are free under the Pages static-asset rule. The no-domain interim route is therefore for Preview/controlled use; after existing cover WebPs are generated, the preferred route is static `/covers/` for those assets.
- After obtaining a user-owned domain and adding it as a Cloudflare zone in the same Cloudflare account: R2 → `hj-groups-covers` → Settings → Custom Domains → Add → enter `covers.<your-domain>` → Connect Domain → wait for Active. Then set/test `COVER_PUBLIC_BASE_URL=https://covers.<your-domain>` in Preview only. Verify real GET/HEAD, MIME, immutable cache headers and upload output before any Production change. Do not use `r2.dev` for production.
- Production bucket settings and the `audio` bucket must remain unchanged until paths are tested and the owner explicitly approves the exact change.

### PREPARED ONLY — reversible Supabase Storage privacy plan (DO NOT APPLY)

Apply only after the corresponding Cloudflare path is verified with real public traffic and owner gives an exact `APPROVED: ...` instruction.

1. Save the current settings and policies for `story-covers` and `audio`. Verify every catalogue cover resolves from the manifest/static `/covers/` or approved R2 path, and every public audio item resolves through the Cloudflare Worker/R2 route with Range/HEAD behavior where applicable. Verify the two legacy audio objects are accounted for individually.
2. For `story-covers` only, switch the bucket to Private in the Supabase Storage dashboard; remove/disable only public-read access that makes its objects public. Do not delete or rewrite objects/rows. Test all pages, admin upload, and cover fallback behavior.
3. Keep `audio` public until every legacy audio reference and new-upload path is proven to work through Cloudflare. Then, in a separate owner-approved step, make `audio` private and retest each item and seek/range behavior.
4. Expected breakage if done too early: direct `stories.cover_url`/legacy Supabase URLs, old clients, third-party hotlinks, and any audio source with no Worker/R2 mapping can start returning authorization errors. An empty manifest would send cover requests to the legacy original URL fallback and those requests will break after making `story-covers` private.
5. Rollback: in Supabase dashboard restore the original bucket Public setting and the saved public-read policy exactly as before; verify old direct links again. Do not delete objects. Rollback does not require DB writes.

Safety ledger for this checkpoint: no Episode Analytics changes; no production DB writes; no Supabase Storage object upload/delete; no Telegram session/media changes; no production Pages configuration change; no R2 upload; no merge or Production promotion.

#### Follow-on audio autoplay enforcement (2026-10-13)

Code commit: `1e2905e8c45d7a95973846661e30d2fed52cbf53`.

- The audio player no longer auto-advances to another episode, even if an old local/cloud setting still contains `audioAutoplay: true`. The Account Settings default is aligned to false and the old audio auto-next checkbox is replaced by a clear bandwidth note.
- Video autoplay behavior/settings remain unchanged.
- Manual source diff confirms this change is limited to the audio ended-handler and its account-settings presentation. Cloudflare Pages check returned **Deploy successful** for source commit `1e2905e8c45d7a95973846661e30d2fed52cbf53`, Preview `https://0d3f661f.hj-groups-web.pages.dev`, deployment ID `0d3f661f-eca5-49b3-b041-8b36c3bd6f04`. Its build log recorded `✓ built in 812ms`, `Compiled Worker successfully`, and `Success: Your site was deployed!`. This proves build/deploy only; real browser playback remains NOT VERIFIED. Production was not promoted.

#### Latest code-bearing Preview evidence (2026-10-13)

- Cloudflare confirmed deployment of audio preload/auto-next code commit `1e2905e8c45d7a95973846661e30d2fed52cbf53`: `0d3f661f-eca5-49b3-b041-8b36c3bd6f04`, URL https://0d3f661f.hj-groups-web.pages.dev, successful build log at 2026-10-13 05:40 UTC.
- An intermediate status-only commit `84813dbc603d69b100e0e33fff67f010830fdeb2` was deployed at `f9bff42a-f977-46d4-bf81-7ac9d5bf1f64`. The next status-record commit `f7a9751211660f7a6cf7b50b69ce8c09cb990452` was also deployed successfully: deployment `8ffc3442-3ff9-43c8-a7a6-818480c940a0`, URL https://8ffc3442.hj-groups-web.pages.dev, Cloudflare check SUCCESS. That status-only Preview does not add missing cover assets.
- No GitHub Actions Quality Check run was recorded for these latest code commits. Cloudflare's build is not a replacement for lint/unit/source-guard/asset-gate tests. Run the branch's Quality Check manually; the cover gate should block merge while the required 26 WebP files and manifests are absent.

#### Official limit confirmation refresh (2026-10-13)

Cloudflare's official documentation search was re-run for this checkpoint:
- Pages Free: **20,000 files per site**, individual asset **25 MiB** — https://developers.cloudflare.com/pages/platform/limits/ (documentation marked last updated 2026-09-05).
- Pages Functions count against Workers plan requests; Workers Free daily request limit is **100,000**, resetting at midnight UTC. Requests served as static assets without invoking a Function are free/unlimited — https://developers.cloudflare.com/pages/functions/pricing/ (last updated 2026-09-08) and https://developers.cloudflare.com/workers/platform/limits/.
- R2's `r2.dev` public development URL is rate-limited and is not intended for production. Production delivery should use a custom domain on a zone in the same Cloudflare account — https://developers.cloudflare.com/r2/buckets/public-buckets/ (last updated 2026-09-25).

These are official service-plan limits, not guarantees of free use forever. Cloudflare usage and product terms may change; re-check the account dashboard before production cutover.



## 21. Four active story covers — quota-limited workflow (2026-10-13)

Owner confirmed that the current HJ story catalog has four stories and the four associated local original covers are available under `tools/cover-source/stories/`. Supabase displayed: "Your projects are unable to serve requests as your organization has used up its quota"; direct public object requests returned HTTP 402. Dashboard access and additional Storage downloads are therefore BLOCKED by the current organization quota.

For this batch, Phase 5U's cover generator and verifier were narrowed from the previous 13-object bucket inventory to the four currently active cover originals:
- `1790866658189-Epic-Fantasy-Warriors_-75M-Plays.png`
- `1790951665948-Cinematic-King_-H7-Groups-Boss-Poster.png`
- `1790951925575-Mythic-Cobra-Fortress-Heroes.png`
- `1790952513979-Warrior-of-the-Golden-Battlefield.png`

The expected output is four manifest source paths and eight hashed WebP files (400px + 800px per cover). The remaining nine objects from the earlier inventory have not been fetched, altered, or deleted; this checkpoint does not claim they are absent from Storage. Originals remain local and must not be committed.

The four local filenames were confirmed, optimized, built and validated on 2026-10-13. The eight generated WebP assets and both manifests were committed and pushed to the Phase 5U PR branch; evidence and exact byte measurements are recorded in Section 22 below. Remaining work is full GitHub Quality Check execution, Preview/browser checks, and status sync to the local worktree. Do not commit source originals or unrelated `package-lock.json` changes. No Supabase database/Storage writes, no source object deletions, no Episode Analytics changes, no PR merge, and no production promotion were performed.

## 22. Four-cover optimization committed and Preview deployed (2026-10-13)

### VERIFIED — local output supplied by owner

Local isolated worktree: `E:\HILAL @ SIS PLN\PRODUCTS\HJ-GROUPS-WEB-PHASE5U`  
Local branch: `phase5u-covers-quota-20261013`  
Remote PR branch: `phase5u-cover-assets-20261012`  
Asset commit pushed: `b94fffb7b3be93431645bbb91679d9946435a2a4`

The owner supplied PowerShell output proving:
- The optimizer processed four local originals at 1254×1254, creating one 400w and one 800w WebP for each.
- Total input bytes: **10,829,851**. Total eight WebP output bytes: **795,560**. Reduction: **10,034,291 bytes (~92.66%)**.
- 400w thumbnail byte sizes: 48,388; 38,548; 44,172; 45,424 — all below the 80 KiB target.
- 800w image byte sizes: 175,784; 130,272; 157,482; 155,490 — all below the 2 MiB target.
- Manifest reports 24 lookup entries for 4 source objects. Both manifests were staged with the eight WebP files.
- `npm run build`: PASS, Vite 8.2.2, built in 857 ms, 21 files in dist including 8 WebP. Vite emitted non-blocking warnings about a mixed static/dynamic import and a large JS chunk.
- `npm run check:cover-assets`: PASS — 4 active source covers, matching manifests, 8 optimized assets, no originals tracked, Pages file/count limits satisfied.
- `npm run check:cover-source-urls`: PASS — no hard-coded Supabase Storage object URLs in runtime code outside documented fallback rules.
- `npm run lint`: exit 0; 0 errors, 2 warnings for existing `openPlayer` and `openStoryDetails` React hook dependencies in `src/App.jsx` (lines 4439, 4915). This checkpoint did not alter those unrelated functions.
- `npm ci` completed under Node v24.19.0 but emitted EBADENGINE because `package.json` expects Node 22.x. Future CI verification should use Node 22.x. It also reported 2 high-severity audit findings; `npm audit fix` was not run.
- `git diff --cached --check` and staged diff checks passed. Exactly 10 files were staged: 8 `public/covers/*.webp`, `public/cover-manifest.json`, and `src/lib/cover-manifest.json`. No original images or package-lock file were committed.
- Commit `b94fffb7b3be93431645bbb91679d9946435a2a4` was pushed successfully to the existing PR head branch. Owner's post-push `git status --short --branch` showed a clean worktree.

### VERIFIED — GitHub and Cloudflare control-plane evidence

PR #10: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/10 — **OPEN / DRAFT / UNMERGED**, still stacked on PR #9. Do not merge #10 before #9.

- GitHub PR head SHA: `b94fffb7b3be93431645bbb91679d9946435a2a4`.
- GitHub commit checks for that SHA:
  - Cloudflare Pages: **success**, https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/runs/115239735545
  - Supabase Preview: **skipped**, https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/runs/115239513249
  - No separate full Quality Check run was present on that SHA at the time of this check.
- Cloudflare Pages Preview deployment for the exact asset commit:
  - Deployment ID: `b2719257-6a84-4c98-b91a-2b2519a202d5`
  - URL: https://b2719257.hj-groups-web.pages.dev
  - Environment: preview; stage: success; branch: `phase5u-cover-assets-20261012`.
- This is deployment control-plane evidence, not a substitute for live browser and HTTP header tests.

### NOT VERIFIED / pending

- Full GitHub Quality Check (test suite, lint/route smoke, secret scan, new asset gate on the remote PR head) remains **NOT VERIFIED**. Manually run Actions → Quality Check → Run workflow, select `phase5u-cover-assets-20261012`, and capture the result: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions
- Public HTTP HEAD/GET responses for all 8 WebP assets, immutable cache headers, content type/length, broken-image placeholder behavior, cold/warm home/story byte measurements, mobile/desktop browser verification, and authenticated R2 admin upload remain **NOT VERIFIED**.
- The previously attempted nine extra public Storage downloads returned HTTP 402 because Supabase organization quota had been exhausted. They are outside the owner's stated four-active-story scope; no repeated retry, object mutation or object deletion was performed in this phase. The previous 13-object inventory does not prove that all 13 stories are active.
- PR branch's Pages Preview is not Production. No Production promotion, database write, Storage write/deletion, R2 upload, Telegram session/media change, or Episode Analytics change occurred.

### Local follow-up after the status-only commit

If this status update advances the remote PR branch after the owner's asset commit, sync only the isolated worktree using:
```powershell
git fetch origin phase5u-cover-assets-20261012
git merge --ff-only origin/phase5u-cover-assets-20261012
```
Do not run this from the original `main` worktree. Keep the four source originals local-only.



## 23. Phase 5V — request storm prevention, source trace, and verification (2026-10-13)

### Current PR/branch evidence
- Phase 5V PR: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/11 (keep OPEN/DRAFT; do not merge yet).
- The previous PR head diverged from the current Phase 5U base and GitHub marked it not mergeable. This revision is rebuilt on the current `phase5u-cover-assets-20261012` branch to retain its current cover work.
- No production DB query/write, migration apply, Cloudflare production setting/deploy, media/storage deletion, Telegram session action, or Episode Analytics edit was performed.

### Caller trace (source-inspected; live volume is NOT VERIFIED)

| Source / endpoint | Caller and frequency | Columns, cache and failure handling |
|---|---|---|
| `src/App.jsx` → `fetchTelegramContent()` → `GET /api/public-catalog` | One call on app mount per loaded document; no catalog interval or Realtime channel on this branch. | Public catalog only; error displays a friendly status, and there is no direct browser Supabase fallback. |
| `functions/api/public-catalog.js` → `/rest/v1/episodes` | One of five server-side table reads, only on public catalog cache MISS. | Explicit columns including IDs, story/episode metadata, media URL references, availability/access and timestamps. Success response uses `Cache-Control: public, max-age=300, s-maxage=300`; upstream errors become `503` + `no-store`; only successful results are cached. Cloudflare Cache API is per data-center, not globally replicated. |
| `src/lib/telegramImport.js` | Admin/import actions check next episode number using `number` and legacy `episode_number` when needed. | Explicit single-column reads; no poll/cache. Failures are reported by the user-initiated import flow. |
| `src/App.jsx` admin episode insert guard | Admin/import flow checks numbering before insert/recovery. | Reads `number` and `episode_number`, not full rows; not executed for anonymous page visits. |
| `server/rewardedAdUnlock.mjs` | User-requested rewarded-ad unlock. | Reads explicit fields for the selected episode; range checks select only episode number and availability. No poll/cache found in these call paths. |
| `server/shortenerUnlock.mjs` | User-requested shortener unlock. | Selects explicit episode fields or requested range columns. No poll/cache found in these call paths. |
| `supabase/functions/telegram-webhook/index.ts` | Inbound Telegram webhook content-ingest path. | Upserts episodes; not a repeated public catalog reader. |
| `server/webPush.mjs` → `web_push_dispatch_state` | Legacy dispatcher calls one initial tick and then every 15 seconds while configured. Each tick reads the state cursor, followed by up to 100 newly-created episodes. | Cursor query selects only `last_episode_created_at` with `id=1`; episode query selects `id,story_id,episode_number,title,created_at`. Server-side service-role client; not a browser caller. The timer catches/logs failures and retries on the next tick. Actual production runtime of this legacy Node server is NOT VERIFIED; target Pages Web Push delivery remains deferred/disabled. |
| Browser calls to `web_push_dispatch_state` | No browser/client caller found in the searched repository source. | The earlier migration enables RLS and revokes `anon`, but does not explicitly revoke every privilege from `authenticated` and `PUBLIC`. The proposal below fully revokes client-role table privileges. Live grants/policies remain NOT VERIFIED until dashboard/API access is restored. |
| `public/hj-push-sw.js` service worker | Source inspection found no Supabase REST request, `web_push_dispatch_state` access, timer, or polling loop. | Handles push notifications and notification-click navigation; it is not a catalog/state-table caller. |

The supplied 24-hour log snapshot had 3,991 GETs to `/rest/v1/episodes` and 3,980 GETs to `/rest/v1/web_push_dispatch_state`, all returning HTTP 402. This proves failed-request volume in that snapshot, not caller identity, response bytes, or how much egress those failures caused. The old 15-second dispatcher is a plausible source of repeated state reads, but the source plus aggregate status logs do **not CONFIRM** that it was the deployed caller. The reported 42.5 GB Cached Egress root cause remains UNCONFIRMED by this phase; the owner separately identified repeated Storage cover delivery as the primary issue addressed in Phase 5U.

### Implemented in this PR revision
- Network failures: maximum two attempts with exponential delay + jitter. HTTP 402/429/5xx opens a five-minute in-memory circuit breaker; non-transient 4xx errors fail immediately. No direct `select('*')` browser fallback remains.
- Catalog errors show a `role="status"` message and avoid repeated detailed error logs; no interval/poll is scheduled.
- Audio player remains `preload="none"`.
- The public catalog response uses explicit column lists and a 300-second cache header. Removed `stale-while-revalidate` because Cloudflare Cache API `put/match` does not support that directive.
- Proposed migration `supabase/migrations/20261012190000_phase5v_dispatch_state_lockdown.sql` enables RLS and revokes all privileges from `anon`, `authenticated`, and `PUBLIC`. File only; NOT applied. It does not grant any browser role access.
- Episode Analytics source files were not changed.

### Read-only SQL — user must run manually after access is restored
Tuple size is a database-storage metric; JSON text approximates an uncompressed payload but is not exact PostgREST wire size.

```sql
select 'episodes' as table_name, count(*) as row_count,
       round(avg(pg_column_size(e)))::bigint as avg_tuple_bytes,
       max(pg_column_size(e))::bigint as max_tuple_bytes,
       round(avg(octet_length(to_jsonb(e)::text)))::bigint as avg_json_bytes,
       sum(octet_length(to_jsonb(e)::text))::bigint as total_json_bytes
from public.episodes as e
union all
select 'web_push_dispatch_state', count(*),
       round(avg(pg_column_size(s)))::bigint,
       max(pg_column_size(s))::bigint,
       round(avg(octet_length(to_jsonb(s)::text)))::bigint,
       sum(octet_length(to_jsonb(s)::text))::bigint
from public.web_push_dispatch_state as s;
```

Read-only RLS/grant inspection (do not run until dashboard/API is available):

```sql
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema='public'
  and table_name='web_push_dispatch_state'
  and grantee in ('anon','authenticated','service_role');

select c.relrowsecurity as rls_enabled, c.relforcerowsecurity as force_rls
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname='web_push_dispatch_state';

select policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname='public' and tablename='web_push_dispatch_state';
```

### Exact dashboard checks — no setting changes
1. Supabase Organization → Usage → select project `yajkfglagnyvenddyvok` → Cached Egress. Set cycle 28 Sep–28 Oct 2026 and inspect service/category breakdown + daily graph/export.
2. Project → Reports → API. Inspect Total Requests, Response Errors, Network Traffic; filter the available 24-hour window for `/rest/v1/episodes` and `/rest/v1/web_push_dispatch_state`. Save path/status evidence.
3. Project → Reports → Storage. Inspect Total Requests, Network Traffic, Request Caching and top object paths for cover/audio. Do not delete or rewrite source objects.
4. Project → Logs / Log Explorer. Inspect API Gateway/edge log entries around both paths and any available database role, auth/client, user-agent or request-origin fields. A caller is CONFIRMED only if the logs actually identify it. Logs may not contain response-byte counts.
5. Usage → Log Ingestion: select the same cycle and view the daily ingestion graph by date; compare it to the dashboard's reported free allowance. Save screenshots/exports. The dashboard labels/window may differ by plan; use the selectable window available for this project.
6. Do not apply migration or run SQL against production unless separately approved with the exact action.

Official references: https://supabase.com/docs/guides/platform/manage-your-usage/egress ; https://supabase.com/docs/guides/platform/reports ; https://supabase.com/docs/guides/telemetry/logs ; https://supabase.com/docs/guides/database/postgres/row-level-security ; https://developers.cloudflare.com/workers/runtime-apis/cache/.

### Preview DevTools checklist — NOT VERIFIED; needs owner action
1. Open the actual Phase 5V Preview matching the latest PR head SHA (not the old Phase 2/5U preview). DevTools → Network → Preserve log. For a cold pass, enable Disable cache and reload Home; record total requests + transferred KB. Filter `public-catalog`, `rest/v1/episodes`, `web_push_dispatch_state`, `storage/v1/object`, `realtime/v1`, and audio/video paths.
2. Home expectation: one browser `GET /api/public-catalog`; zero direct browser `/rest/v1/episodes` and `/rest/v1/web_push_dispatch_state`; zero catalog Realtime/poll connection. A cold Cache API MISS may make five server-side Supabase requests; a same-data-center warm hit should return `X-HJ-Public-Catalog-Cache: HIT` without those upstream reads.
3. Reload Home warm and record request count + KB. To test expiry, wait over five minutes; do not force production requests.
4. Open a Story page and record additional requests/KB. Navigation alone should not trigger another catalog fetch or any direct browser episode/state request.
5. Open Player without pressing Play: expected audio requests = 0. Then Play + seek; confirm playback and record actual Range/media request count + transferred KB.
6. In Preview only, intercept/mock `/api/public-catalog` with 402, 429 and 503 separately. Confirm first failure does not immediately retry; repeated loader calls within cooldown are blocked, and friendly status appears. Failed function response should be `no-store`; success should be `public, max-age=300, s-maxage=300`; warm response should show cache HIT.
7. Record Preview URL, head SHA, request counts and transferred KB for Home cold/warm, Story, Player idle/playing, headers and screenshots. Preview deployment, browser metrics, responsive behavior and real cache HIT are NOT VERIFIED until measured.

### GitHub Actions evidence — VERIFIED for the tested code/test commit

- Quality Check run **38424223726** completed **SUCCESS** against code/test SHA `251094bca86d79221259eafc3e8756c226c54437`: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/38424223726
- Job `verify` (job ID `115389235412`) completed successfully. Unit test log: **164 tests, 164 pass, 0 fail**. The Phase 5V regression tests were subtests **77–83**, all marked `ok`: direct fallback/realtime/poll check; 402/429/503 circuit breaker; exponential+jitter retry; non-transient 4xx no-retry; cache headers + explicit columns + MISS/HIT; auth no-store + upstream failure not cached; audio preload/friendly warning.
- The same run passed dependency audit (production), lint, production build, server/payment/shortener tests, migration filename checks, Pages route smoke tests, frontend secret-access scan and remaining source/asset sanity steps.
- This run tests the exact source/test commit above. The status-only evidence update after it leaves source/tests unchanged and triggers another CI run; check the latest PR head's run before any merge.
- CI does **not** verify production Supabase grants/policies, Cloudflare data-center cache behavior, a deployed Phase 5V Preview, or browser request/byte measurements.

### Status ledger
- Caller patterns/source: VERIFIED by source inspection above. Exact runtime attribution and request counts: NOT VERIFIED.
- Retry/circuit-breaker/cache/header/column behavior: dynamic tests added; latest-run output pending.
- Live RLS/grants, SQL payload sizes, API/Storage service breakdown, log-ingestion per-day graph: NOT VERIFIED — user action needed.
- No production DB writes/migrations, production deployment/settings, Episode Analytics edits, original media/Storage deletions, or Telegram session changes.


## 24. Independent merge-readiness re-audit — 2026-10-14

### Decision: NO-GO — do not merge PR #9/#10/#11 or promote to production yet

This checkpoint supersedes any earlier optimistic merge-readiness wording in this status document where it conflicts with the evidence below. Audit-only work: no code logic, production setting, production database, original media, Telegram session, or Episode Analytics was changed by this checkpoint.

### GitHub and CI evidence re-checked on 2026-10-14

- PR #9 is OPEN / UNMERGED; GitHub head `2f3324147924cb2f4645f4883177b421aadf6b69`, base `main`. Quality Check run #1112 / ID `38347626582` succeeded: `143 tests, 143 pass, 0 fail, 0 skipped`; lint had 0 errors and 2 React Hook warnings; build and local Pages route smoke passed.
- PR #10 is OPEN / DRAFT / UNMERGED and GitHub reports `mergeable=false`. Its base SHA is `c31f451f3132d04bd3fbedbe32ff124f37d68b9f`, head SHA `62fa1e88e907a5feeb372f323523466605d52988`. A branch comparison reports `diverged`, `ahead_by=58`, `behind_by=23`. Reconcile the branch history and obtain fresh CI before attempting to merge it.
- PR #11 is OPEN / DRAFT / UNMERGED; base is Phase 5U SHA `62fa1e88e907a5feeb372f323523466605d52988`, head `6eb2861ff77a405971f0d13332f100cd5efb56d8`. Quality Check run #1114 / ID `38424518223` succeeded: `164 tests, 164 pass, 0 fail, 0 skipped`. Build and Pages route smoke passed; lint had 0 errors and 2 React Hook warnings. Cover assets audit reported 4 active source covers mapped, 8 optimized WebP files, and the asset-limit check passed.
- Latest confirmed Phase 5V Preview deployment in Cloudflare control-plane: ID `ccd3cb7c-5905-4236-9ffd-b1b5bbafdba0`, URL `https://ccd3cb7c.hj-groups-web.pages.dev`, deploy stage SUCCESS. This is deployment evidence only, not successful browser or live HTTP acceptance.
- No dedicated Pages deploy workflow exists in the listed `.github/workflows/` directory. Preview deployments are being created by the Cloudflare Pages Git integration. Production branch remains `main`; do not add a Cloudflare API token to GitHub Actions unless an explicit Wrangler-based deploy workflow is deliberately added.

### Confirmed source/config blockers

1. **Legacy backend/TTS bridge remains in the Pages production path.** `functions/[[path]].js` invokes `handleLegacyTtsProxy()` before `handleTtsRequest()` for `/api/tts`, `/api/edge-tts`, and `/api/sarvam-tts`. `functions/_lib/tts.js` reads `HJ_WEB_BACKEND_URL` and fetches the legacy backend. The read-only Cloudflare Pages project configuration currently lists `HJ_WEB_BACKEND_URL` in both Production and Preview. This conflicts with the agreed requirement that Pages TTS must not depend on the legacy backend and Edge TTS remain disabled. `EDGE_TTS_ENABLED` is not consulted by this bridge. Remove/disable the bridge in a code PR and add a regression test before merge.
2. **The CI no-container/backend grep gate is defective.** `.github/workflows/quality-check.yml` uses `! grep ... HJ_WEB_BACKEND_URL ...` under `set -euo pipefail`. When a match is found, Bash exempts the negated command from `errexit`; the workflow can continue. Real run #1114 printed the three `HJ_WEB_BACKEND_URL` references in `functions/_lib/tts.js` while the overall run still passed. Replace the gate with explicit `if grep ...; then exit 1; fi` logic, and test both positive and negative cases.
3. **Cover images can still request Supabase Storage at runtime.** `src/lib/coverAssets.js` returns an unmapped original `source` as `src`; mapped entries set `fallbackSrc` from `entry.originalUrl`; `handleCoverImageError` switches to that fallback. Current tests explicitly expect an unmapped cover to fall back to the direct original URL rather than `wsrv.nl`. The URL guard permits the matching `story-covers` original URL for this reason. This conflicts with the agreed rule that covers must not be re-served from Supabase Storage at request time. Use a Cloudflare asset or local placeholder instead; preserve original objects untouched.
4. **TTS R2 caching is not implemented in the inspected Pages TTS module.** `functions/_lib/tts.js` requests Sarvam audio and returns it directly; it has no `MEDIA_CACHE` binding use, R2 read/write, or `tts/` cache path. `Cache-Control: private, max-age=3600` is not the agreed R2 cache. Implement and test the approved provider cache, or explicitly mark that functionality deferred and do not claim it is implemented.
5. **Production/Preview bindings differ.** Read-only Cloudflare project metadata lists `COVERS_BUCKET -> hj-groups-covers` only for Preview; Production has no R2 bucket binding returned. No `MEDIA_CACHE` binding is returned for either environment. Production's exposed plain environment-variable names were `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, and `VITE_SUPABASE_URL`; Preview additionally lists `VITE_HJ_CLIENT_KEY`. Do not infer secret values from this metadata. Confirm the publishable key and all required encrypted secrets in the Dashboard: public catalog requires a publishable/anon key at runtime, and privileged Pages routes require `SUPABASE_SERVICE_ROLE_KEY`. Production cover uploads will return `503 COVER_STORAGE_NOT_CONFIGURED` until the Production `COVERS_BUCKET` binding is set.
6. **Branch stack is not merge-ready.** Do not use the green PR #11 status as proof that PR #10 can merge. After PR #9 merges, reconcile/rebase Phase 5U onto the new main, inspect the changed-file diff to prevent duplicate/out-of-order history, run Quality Check on the exact updated head, then rebase/rebuild Phase 5V on that exact Phase 5U head and re-run CI.

### Checks with real output

- PR #9 run #1112: Quality Check SUCCESS; 143/143 tests; 0 failed; build PASS; lint PASS with two warnings; Pages local route smoke PASS; source/secret checks reported PASS.
- PR #11 run #1114: Quality Check SUCCESS; 164/164 tests; 0 failed; build PASS; lint PASS with two warnings; Pages local route smoke PASS; cover asset validation PASS; source URL guard PASS; server-only secret-access identifier scan PASS.
- No standalone TypeScript typecheck command is defined in `package.json`; typecheck is therefore NOT RUN / NOT VERIFIED.
- The source URL guard allows exactly the legacy `wsrv.nl` URL un-wrapper in `src/lib/coverAssets.js` and matching `story-covers` `originalUrl` manifest fallbacks. It does not prove a zero-Supabase-Storage runtime path; source behavior above disproves that stronger claim.
- The secret scan checks for forbidden secret-environment identifier access in the frontend/build. It does not prove that no arbitrary real secret value exists anywhere in repository history.
- Live preview HTTP headers, cache MISS/HIT in real Cloudflare requests, browser request counts/bytes, all auth/admin and monetization regression flows, and live Supabase settings/log attribution remain NOT VERIFIED — user action required.

### Reconciled Cloudflare deployment/rollback identifiers

- Latest current Production deployment ID: `69a61def-c1f7-481f-bf34-26c2c2d14a1e`, URL `https://69a61def.hj-groups-web.pages.dev`, commit SHA `95e0d181e2c34ef3a17b6e31d168af101a52d275`.
- Earlier successful Production deployment ID: `7624f08c-1894-4792-b5f0-6b51590ba8e9`, same commit SHA `95e0d181e2c34ef3a17b6e31d168af101a52d275`. `95e0d181...` is a commit SHA, not a Pages deployment ID.
- An older successful deployment ID is `07e89db1-b418-4c08-b895-794321e7a1ba`, commit `f3416210bed6c91866057d063b898aa2835c8c76`. Before using any rollback target, open the Cloudflare Deployments record and verify its content/settings. Cloudflare's rollback feature targets successful Production deployments; Preview deployments are not valid rollback targets.
- Keep Voroa available and do not delete/change its settings during cutover. Production promotion/rollback is a manual owner operation; no production promotion was performed in this audit.

### Supabase egress evidence and limits

The owner-provided dashboard numbers and 24-hour failed-call counts are historical observations, not a fresh dashboard read in this audit. The available repository logs cannot identify the source of the 3,980 dispatch-state reads or quantify response bytes. Supabase's official documentation says API Gateway logs do not currently include response-byte data and recommends Usage, Reports/Explorer, frequent-query, and Storage-report analysis. Cached Egress and uncached egress have separate quotas. The overall 42.5 GB Cached Egress root cause therefore remains **NOT CONFIRMED by this audit**.

Official references:
- https://supabase.com/docs/guides/platform/manage-your-usage/egress
- https://supabase.com/docs/guides/observability/reports
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://developers.cloudflare.com/pages/functions/bindings/
- https://developers.cloudflare.com/workers/runtime-apis/cache/
- https://developers.cloudflare.com/pages/configuration/rollbacks/

### Exact next steps before any merge

1. Remove the legacy `HJ_WEB_BACKEND_URL` TTS bridge from the Pages runtime, respect `EDGE_TTS_ENABLED=false`, and add tests proving the bridge is never called.
2. Fix the grep guard; test it against an intentionally matching fixture and a clean fixture.
3. Change cover fallback so manifest miss/load error returns a Cloudflare asset or `/cover-placeholder.svg`, never a Supabase Storage URL. Update tests accordingly.
4. Implement/test `MEDIA_CACHE` TTS caching or explicitly defer that feature. Confirm Production and Preview bindings/secrets by names in Cloudflare Dashboard.
5. Reconcile PR #10's diverged history; run CI on the exact reconciled head. Then rebase/recreate Phase 5V against that head and rerun CI.
6. Complete user preview matrix and capture Supabase Usage → Cached Egress, API/Storage Reports and Log Explorer evidence. No production DB migration or settings changes without the exact approval phrase for that action.


## 25. Current-head revalidation and cutover checklist — 2026-10-14

Snapshot basis: PR #11 code head `99050a14fc543e2b9d63082fcd52e1f259e5014f`. This section supersedes older volatile head/deployment IDs above when those differ. This is a status-only audit update; no application code or production state is changed here.

### Current GitHub / Cloudflare control-plane evidence

- PR #9: OPEN / UNMERGED; base `main`; head `2f3324147924cb2f4645f4883177b421aadf6b69`. Quality Check for this exact commit: run ID `38347626582` SUCCESS, 143 tests passed, 0 failed, 0 skipped; lint 0 errors / 2 React Hook warnings; production build and local Pages route smoke passed.
- PR #10: OPEN / DRAFT / UNMERGED; base branch `phase2/containerless-pages-migration-20261008`, base SHA `c31f451f3132d04bd3fbedbe32ff124f37d68b9f`, head SHA `62fa1e88e907a5feeb372f323523466605d52988`; GitHub currently reports `mergeable=false`. The base is not the current PR #9 head, so this stack must be rebased/reconciled before merge.
- PR #11: OPEN / DRAFT / UNMERGED; base branch `phase5u-cover-assets-20261012` at `62fa1e88e907a5feeb372f323523466605d52988`, head `99050a14fc543e2b9d63082fcd52e1f259e5014f`.
- Current-head Quality Check run ID `38522124611`, job ID `115713994636`: SUCCESS. Real log output: `# tests 164`, `# pass 164`, `# fail 0`, `# skipped 0`; Vite production build succeeded (`built in 655ms`); lint reported 0 errors / 2 warnings; migration filename check passed for 31 files; cover audit passed with 4 manifest source paths, 8 committed WebP variants, 8 built WebP files, and no tracked source originals; cover-source guard passed under its current allowlist.
- Current Phase 5V Preview deployment: ID `6aab483b-0a35-401f-9c63-e9bafd4a3fda`, URL `https://6aab483b.hj-groups-web.pages.dev`, exact code SHA `99050a14fc543e2b9d63082fcd52e1f259e5014f`; Cloudflare reports queued/init/clone/build/deploy stages SUCCESS. Browser interaction, live headers, cache HIT/MISS, request counts and transferred bytes remain NOT VERIFIED.
- Current Production Pages deployment: ID `69a61def-c1f7-481f-bf34-26c2c2d14a1e`, URL `https://69a61def.hj-groups-web.pages.dev`, commit SHA `95e0d181e2c34ef3a17b6e31d168af101a52d275`. This confirms Production still runs the old deployment. `95e0d181...` is the commit SHA, not the Pages deployment ID.
- Cloudflare's read-only project metadata shows Git integration enabled, production branch `main`, preview deployments enabled. No dedicated Pages deployment workflow is present in the current workflow list; Preview deployment was created by Cloudflare Pages Git integration. Do not add a GitHub Cloudflare API token solely for the existing Git integration.

### New CI findings that prevent treating green CI as full merge readiness

- The `Verify production path has no container backend` step in `.github/workflows/quality-check.yml` uses `! grep ...` under `set -euo pipefail`. Actual Quality Check logs for this current head printed `functions/_lib/tts.js:59`, `:113`, and `:151` matches for `HJ_WEB_BACKEND_URL`, then continued to later steps and marked the job SUCCESS. The guard is therefore defective and must be replaced with explicit `if grep ...; then ... exit 1; fi` logic, with a positive fixture that must fail and a clean fixture that must pass.
- Confirmed in current source: `functions/[[path]].js` invokes `handleLegacyTtsProxy()` for `/api/tts`, `/api/edge-tts`, and `/api/sarvam-tts`; `functions/_lib/tts.js` reads `HJ_WEB_BACKEND_URL`. The branch's Preview/Production project metadata still lists this variable. This violates the agreed no-legacy-backend runtime and means `EDGE_TTS_ENABLED=false` is not sufficient: the inspected code does not consult that flag. Remove the legacy bridge and add tests before cutover.
- No `typecheck` script or standalone TypeScript typecheck step exists in `package.json`/the inspected Quality Check; typecheck is NOT RUN / NOT VERIFIED. Build/lint/tests are not a substitute for a typecheck.
- CI's frontend secret-identifier check passed, but it checks prohibited server-secret variable access in source/build; it is not a whole-repository/history secret scanner and does not prove arbitrary literal secrets are absent from all history.

### Confirmed cover, audio and TTS gaps

- The current Phase 5U source manifest maps four active cover source paths and the Quality Check verifies eight static WebP variants (400w/800w); this is real committed-build evidence, not a real browser transfer measurement. The other nine historical bucket inventory objects were not migrated, and their active-catalog status has not been established by this code check.
- `src/lib/coverAssets.js` still permits a manifest miss to use the original URL as `src` and sets `fallbackSrc` from `entry.originalUrl`; `handleCoverImageError()` then switches to the direct Supabase Storage URL. `scripts/check-cover-source-urls.mjs` explicitly allows the matching `story-covers` original URL and legacy `wsrv.nl` URL un-wrapper. Thus the green guard is not proof of zero Supabase Storage requests. For the agreed design, manifest miss and WebP load failure must use Cloudflare/local placeholder only; do not delete or privatize original Storage objects in this phase.
- `src/lib/storageUpload.js` retains the generic Supabase Storage upload path for the `audio` bucket. New public audio uploads are not proven to use the Streaming Worker/R2 route; test/replace that path before telling admins that all public audio is Cloudflare-served.
- `functions/_lib/tts.js` calls Sarvam and returns audio directly with `Cache-Control: private, max-age=3600`; it does not use the `MEDIA_CACHE` R2 binding or the `tts/` object-cache prefix. The inspected code implements Sarvam only; Google Cloud TTS and Azure Speech are not currently wired into this module. The accepted browser-device `speechSynthesis` fallback and structured no-provider error must be verified in the real browser. Web Push delivery remains intentionally deferred (`WEB_PUSH_SEND_NOT_MIGRATED`) and is a known parity difference, not a claim of successful delivery.
- Cloudflare Pages project's visible binding metadata shows `COVERS_BUCKET -> hj-groups-covers` in Preview only; no Pages `MEDIA_CACHE` binding is listed for Preview or Production. Production has no visible `COVERS_BUCKET` binding. The visible Production plain-variable names are `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, `VITE_SUPABASE_URL`; Preview additionally has `VITE_HJ_CLIENT_KEY`. `SUPABASE_URL`, `CORS_ALLOWED_ORIGINS`, and `SUPABASE_SERVICE_ROLE_KEY` do not appear in the visible deployment variable list; encrypted secret configuration may be omitted from this API view, so the owner must verify their names in Dashboard → Variables and Secrets. Do not infer values or print secrets.
- `functions/api/public-catalog.js` uses explicit column lists and a five-minute Cache API response; the public catalog path accepts the public/publishable key rather than needing the service-role key. Privileged/admin Pages routes use `SUPABASE_SERVICE_ROLE_KEY`. Real deployed cache headers and warm-cache behavior remain NOT VERIFIED.

### Supabase egress interpretation — no fresh dashboard export supplied

- The 42.5 GB Cached Egress, 57.13 MiB total Storage, and roughly 700 re-serves are previously owner-reported observations; the current prompt's dashboard breakdown/day-graph fields were placeholders, and no fresh Usage/Reports/Log Explorer export was available to this audit.
- Arithmetic consistency check: re-serving 57.13 MiB about 700 times is approximately 41.9 GB decimal, close to the reported 42.5 GB. This strongly supports the owner's Storage-re-serving explanation as a plausible dominant contributor, but it is not independent per-object request attribution or measured response bytes.
- The 3,991 `/rest/v1/episodes` and 3,980 `/rest/v1/web_push_dispatch_state` GETs with HTTP 402 show repeated blocked API traffic in the supplied 24-hour snapshot. Source inspection found the old browser catalog path/Reatime refresh path and the legacy server Web Push cursor dispatcher (`server/webPush.mjs` is invoked from `server.mjs`); the current source fixes the browser-side catalog fallback/polling. The counts alone do not identify which caller made each request, do not reveal response bytes, and do not independently explain 42.5 GB. Live caller attribution, current RLS/grants, exact payload sizes and daily graphs remain NOT VERIFIED. Do not run SQL or apply the Phase 5V dispatch-state migration without the exact production approval phrase.

### Required owner actions before merge or production promotion

1. Fill in and run the complete Preview regression matrix: login (Google/email OTP/password reset), admin login, settings, Ads, shortener, Premium/VIP, TTS provider/no-provider fallback, catalog, covers, Episode Analytics, books/video/audio playback, and exact Network request count/Transferred KB for Home, Story, and Player. The supplied matrix/dashboard entries remain placeholders in this audit.
2. Remove the legacy TTS proxy from Pages code; prove `/api/edge-tts` cannot call the old backend and that `EDGE_TTS_ENABLED=false` cannot be bypassed. Implement and test R2 `MEDIA_CACHE` TTS caching, or explicitly defer it and do not claim the final cache exists.
3. Change every cover failure/missing-manifest branch to `/cover-placeholder.svg` or another checked-in Cloudflare asset, never a direct Supabase Storage URL. Update tests/guard accordingly. Replace or deliberately block new audio uploads that currently write public media into Supabase Storage until an approved Cloudflare audio destination/path is implemented.
4. Fix and positively test the CI grep guard. Reconcile/rebase PR #10 onto the latest PR #9 head and rerun checks on that exact commit; after PR #9 and PR #10 are merged, rebase Phase 5V on the exact updated Phase 5U head and rerun checks. Do not merge PR #10 while GitHub reports `mergeable=false`.
5. In Pages → Settings → Variables and Secrets and Settings → Bindings, verify/configure Preview and Production separately by **names only**: `SUPABASE_URL`, encrypted `SUPABASE_SERVICE_ROLE_KEY`, `CORS_ALLOWED_ORIGINS`, the public auth key name the code uses (`VITE_HJ_CLIENT_KEY` or a deliberately mapped accepted publishable-key name), `VITE_SUPABASE_URL`, `VITE_STREAMING_SERVER_URL`, `COVERS_BUCKET` bound to existing `hj-groups-covers`, and `MEDIA_CACHE` bound to the existing approved media-cache bucket only after the Pages TTS code is implemented. Set `EDGE_TTS_ENABLED=false`, but remember current code does not enforce it. Configure `SARVAM_API_KEY` only if enabling the provider currently implemented; Google/Azure keys must not be treated as supported until code exists and is tested. Configure `COVER_PUBLIC_BASE_URL` only after a user-owned custom domain has been configured and verified. Do not create another bucket or change Production before explicit approval.
6. Keep the current `HJ_WEB_BACKEND_URL` project variable available only as a rollback aid until the legacy deployment is no longer needed, while ensuring the new Pages code does not read or fetch it. Keep Voroa running. The project's Cloudflare Git integration will deploy Preview pushes and will promote merges to `main`, so each merge may create an intermediate Production deployment.
7. Only after the Preview gates pass, merge in the required order: PR #9 → rebase/reconcile and merge PR #10 → rebase/rebuild and merge Phase 5V. Observe each resulting Production deployment and run the smoke checks immediately; do not skip the review between steps.

### Cutover smoke tests (owner-run; NOT VERIFIED until outputs are saved)

Use PowerShell on a network that resolves the Pages hostname. Replace `$base` with the latest successful Phase 5V Preview URL (the URL in this audit was `https://6aab483b.hj-groups-web.pages.dev`; a documentation-only commit can create a newer Preview). After cutover repeat against the current production URL.

```powershell
$base = 'https://<latest-successful-pages-url>'
curl.exe -sS -D - "$base/health" -o NUL
curl.exe -sS -D - "$base/api/public-settings" -o NUL
curl.exe -sS -D - "$base/api/public-catalog" -o "$env:TEMP\hj-catalog.json"
curl.exe -sS -D - "$base/api/public-catalog" -o NUL
curl.exe -sS -I "$base/cover-manifest.json"
curl.exe -sS -I "$base/covers/9f9518a728bb35d5b37ee783643c6f00ed95912949ea1b86da0e8b1e226ff64d-400.webp"
curl.exe -sS -I "$base/covers/9f9518a728bb35d5b37ee783643c6f00ed95912949ea1b86da0e8b1e226ff64d-800.webp"
curl.exe -sS -D - "$base/api/admin/analytics" -o NUL
```

Expected after proper configuration: `/health` 200 with Pages runtime and `containerRuntime:false`; `/api/public-settings` 200; first `/api/public-catalog` 200 with cache `MISS` (or `HIT` if already warm) and `Cache-Control: public, max-age=300, s-maxage=300`; a same-POP second request should return `HIT`; cover manifest/WebPs 200, WebP MIME and immutable cache header; unauthenticated `/api/admin/analytics` 401. The catalog must not be accepted as healthy if it is 503, empty unexpectedly, or still returns 402 from Supabase. Run authenticated flows in the browser, not by pasting tokens into shell history.

Also test the player with a verified existing message ID (do not invent one):

```powershell
$worker = 'https://hj-telegram-streaming.hilalaha1233203.workers.dev'
curl.exe -sS -D - -H 'Range: bytes=0-0' "$worker/audio/message/<verified-message-id>" -o NUL
```

Expected for a valid publicly accessible item: an appropriate `206 Partial Content`, `Content-Range` and one-byte payload; authenticated/ticket-protected items must be tested through the logged-in application with its normal ticket flow. Do not put bot tokens, service-role keys, session material or tickets in screenshots/logs.

### Rollback — no action executed

- Cloudflare Pages → `hj-groups-web` → Deployments → All deployments → select the successful Production deployment whose source commit is `95e0d181e2c34ef3a17b6e31d168af101a52d275`; its current deployment ID is `69a61def-c1f7-481f-bf34-26c2c2d14a1e` and URL is `https://69a61def.hj-groups-web.pages.dev`. Choose **Rollback to this deployment** and confirm. Do not enter the commit SHA as the deployment ID. The older successful deployment `7624f08c-1894-4792-b5f0-6b51590ba8e9` uses the same commit. Cloudflare does not allow Preview deployments as rollback targets.
- Keep `HJ_WEB_BACKEND_URL` configured and the old backend available during the rollback window so the old proxy deployment can work. If that variable was removed in a later owner action, restore its previous value before expecting the old proxy/TTS path to work; the new Pages source must never use it.
- If the Pages rollback itself is unavailable or broken, keep the Voroa service `hj-groups-website` running and restore the established Voroa entry URL/origin using its existing operator procedure. No Cloudflare custom domain/zone was present in the current account metadata, so do not claim a DNS switch is available; no Voroa setting or deployment was changed in this audit.

### Final decision

**NO-GO**. CI/build/unit tests are green, but the legacy TTS bridge and defective grep gate are confirmed; cover fallback and audio-upload path still permit Supabase Storage requests; the TTS R2 cache is absent; Production R2/auth/CORS settings and live Preview/regression/egress measurements are unverified; and PR #10 is not mergeable. No merge, Production promotion, database query/write, migration application, Cloudflare Production setting change, Storage object deletion, media migration, Telegram session operation or Episode Analytics change occurred in this audit.

## 26. Approval-gated production cutover preflight — 2026-10-14

Read-only preflight only. No numbered cutover step was executed because the required exact `APPROVED: <step>` instruction was not supplied. No merge, production promotion, Production configuration mutation, production database query/write, migration application, smoke-test step, Voroa change, media change, Telegram session operation, or Episode Analytics change occurred.

### Fresh GitHub verification

- PR #9 remains OPEN / UNMERGED / not draft; base `main`, head commit `2f3324147924cb2f4645f4883177b421aadf6b69`; mergeable reported true. Latest connector-returned relevant checks on that exact head: Quality Check run ID `38347626582` SUCCESS and Edge TTS Workers viability probe run ID `38347626491` SUCCESS.
- PR #10 remains OPEN / DRAFT / UNMERGED; base `phase2/containerless-pages-migration-20261008`, base SHA `c31f451f3132d04bd3fbedbe32ff124f37d68b9f`, head `62fa1e88e907a5feeb372f323523466605d52988`; GitHub reports `mergeable=false`. The commit-specific workflow-run lookup returned no run for this exact head during this check, so a current green CI result on its exact head is NOT VERIFIED.
- PR #11 remains OPEN / DRAFT / UNMERGED; base `phase5u-cover-assets-20261012` at `62fa1e88e907a5feeb372f323523466605d52988`; head was `63c0d9ce9a212acaeccf0737f390c70b05e41f8c` at audit start. Quality Check run ID `38543378074` SUCCESS for that exact code/status commit; log showed 164 passed / 0 failed / 0 skipped, build succeeded, lint 0 errors / 2 warnings, and cover assets audit passed. These automated checks do not clear the confirmed runtime blockers in Section 24/25.

### Fresh Cloudflare control-plane verification (names only for configuration)

- Pages project `hj-groups-web`, production branch `main`, Git integration enabled.
- Production deployment still reports commit SHA `95e0d181e2c34ef3a17b6e31d168af101a52d275`, deployment ID `69a61def-c1f7-481f-bf34-26c2c2d14a1e`, URL `https://69a61def.hj-groups-web.pages.dev`, final stage SUCCESS.
- Latest Preview deployment at preflight time: commit `63c0d9ce9a212acaeccf0737f390c70b05e41f8c`, deployment ID `2ede5329-efd7-4d0b-90b2-d7c7b0a14869`, URL `https://2ede5329.hj-groups-web.pages.dev`, final stage SUCCESS.
- Visible Preview variable names: `HJ_WEB_BACKEND_URL`, `VITE_HJ_CLIENT_KEY`, `VITE_STREAMING_SERVER_URL`, `VITE_SUPABASE_URL`. Visible Production variable names: `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, `VITE_SUPABASE_URL`. These are names only; no variable values are copied into this status.
- Preview R2 bindings list `COVERS_BUCKET` → existing `hj-groups-covers`. Production R2 binding list is empty. No `MEDIA_CACHE` binding appears in either list.
- The Cloudflare metadata API may omit encrypted secrets; therefore `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL`, `CORS_ALLOWED_ORIGINS`, and the publishable auth key configuration still require an owner check by name in the Pages dashboard. This is NOT proof that encrypted secrets are absent.

### Approval gate / next eligible action

- No exact approval phrase was present in the current user instruction. Do not merge PR #9 or perform any of the five numbered cutover steps until the user explicitly supplies the exact action phrase.
- If the owner approves step 1, merge PR #9 only, capture the resulting merge SHA and Production deployment ID/URL, stop, update this status, and report evidence. Do not continue to PR #10 without a separate approval.
- Existing NO-GO blockers remain: the legacy Pages TTS bridge / `HJ_WEB_BACKEND_URL`, defective CI grep guard, possible Supabase Storage cover fallback, Supabase-backed audio upload path, absent Pages TTS R2 cache, missing Production R2 bindings in metadata, and unverified manual regression/egress evidence.
- The latest Preview ID above is a snapshot prior to this status-only commit; Cloudflare Git integration may create a new Preview deployment for this documentation update. Refresh control-plane metadata before referring to the newest Preview URL.

## 24. Fresh audit and isolated blocker-fix preparation — 2026-12-03

### VERIFIED — live GitHub PR state (2026-12-03)

Repository: `hilalaha1233203-tech/HJ-GROUPS-WEB`.

- PR #9: OPEN, UNMERGED, non-draft; head `2f3324147924cb2f4645f4883177b421aadf6b69`; mergeable=true. Latest retrieved Quality Check run `38347626582` completed SUCCESS (run #1112).
- PR #10: OPEN, UNMERGED, DRAFT; head `62fa1e88e907a5feeb372f323523466605d52988`; mergeable=false. No Quality Check workflow run was returned for that exact SHA by the queried pull_request or push event filters. Cloudflare Preview deploy comment exists for short SHA `62fa1e8`; this is not a substitute for full Quality Check.
- PR #11: OPEN, UNMERGED, DRAFT; head `d1939c78e9feea50f2e19a871c3f3c09515b13c4`; mergeable=true. Quality Check run `38594173092` completed SUCCESS (run #1117).
- PR #9/#10/#11 inline review thread lists returned zero threads; submitted review lists returned zero reviews. This does not rule out all top-level issue comments.
- PR #10 base SHA is `c31f451f3132d04bd3fbedbe32ff124f37d68b9f`, which is 24 commits behind PR #9's current head `2f3324147924cb2f4645f4883177b421aadf6b69`; compare result: PR #9 head is ahead by 24, behind by 0. Reconcile this stacked-branch relationship before any merge decision.

### VERIFIED — Cloudflare Pages current control plane

- Pages project `hj-groups-web`, production branch `main`, build `npm run build`, output `dist`, Functions enabled.
- Latest returned Production deployment: `69a61def-c1f7-481f-bf34-26c2c2d14a1e`, commit `95e0d181e2c34ef3a17b6e31d168af101a52d275`, success, created 2026-10-13.
- Production still has the legacy `HJ_WEB_BACKEND_URL` variable. Production environment key names returned: `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, `VITE_SUPABASE_URL`. Production R2 binding list is empty.
- Preview latest returned deployment: `785b5120-522f-4311-b423-50da6205f134`, commit `d1939c78e9feea50f2e19a871c3f3c09515b13c4`, success, created 2026-10-14. Preview R2 binding: `COVERS_BUCKET`; no `TTS_CACHE_BUCKET` binding was returned.
- Preview environment key names returned: `HJ_WEB_BACKEND_URL`, `VITE_HJ_CLIENT_KEY`, `VITE_STREAMING_SERVER_URL`, `VITE_SUPABASE_URL`. Values deliberately not copied into this report.
- The Cloudflare API returned no newer deployment records than the dates above. This is the latest state exposed by the connected account at audit time, not proof that no out-of-band deployment exists.

### VERIFIED — Supabase project health

- HJ Web project `yajkfglagnyvenddyvok`: `ACTIVE_HEALTHY`.
- HJ GROUPS OF FILES project `tvnxwzrergujgvzvvlim`: `INACTIVE`.
- Health status is control-plane readiness only. No production SQL, DB writes, migrations, Storage operations or settings were run.

### VERIFIED — actionable source blockers found on PR #11 head

1. **Secret scan false-negative:** `.github/workflows/quality-check.yml` defines grep ERE patterns with over-escaped backslashes. A direct pattern test showed the current expression fails to match the literal source expression `import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY`. Therefore the green CI secret scan is not valid evidence until the expression is corrected and positive-match self-tests pass.
2. **Legacy TTS bridge remains active:** `functions/[[path]].js` calls `handleLegacyTtsProxy` for `/api/tts`, `/api/edge-tts`, and `/api/sarvam-tts`. `functions/_lib/tts.js` forwards to `HJ_WEB_BACKEND_URL`; existing tests explicitly assert this legacy behavior. Edge TTS is not fully disabled by policy.
3. **No Pages TTS R2 cache:** Sarvam TTS currently returns generated bytes without a persistent R2 cache. Current Cloudflare Preview binding list contains `COVERS_BUCKET` only; Production has no R2 binding. Provider calls must remain disabled until an official provider key and dedicated TTS R2 binding are present.
4. **Public cover Storage fallback:** `src/lib/coverAssets.js` returns the original source URL on manifest miss and uses `originalUrl` as a mapped-image fallback. This can still request Supabase Storage at runtime, contrary to the no-public-cover-Storage-request requirement.
5. **Supabase audio upload path remains:** `src/lib/storageUpload.js` still sends generic audio uploads through `supabase.storage.from(bucket).upload()` and returns a public Supabase Storage URL. No replacement public audio upload contract was verified. Do not use this route for new public audio until a Cloudflare destination is implemented and tested.
6. **No production acceptance:** PR #10 has no current-head Quality Check evidence. Browser transfer sizes, mobile/desktop visuals, authenticated cover upload, production caller identity, RLS/grants and live playback remain NOT VERIFIED.

### IMPLEMENTED ON ISOLATED BRANCH — not merged/deployed

A separate branch was created from PR #11 head:
- Branch: `fix/pages-guard-cover-tts-cache-20261203`
- Base SHA: `d1939c78e9feea50f2e19a871c3f3c09515b13c4`

Prepared source fixes:
- Correct the secret-scan ERE escaping and add positive-match self-tests.
- Remove the legacy HJ backend TTS proxy from Pages routes.
- Make Edge TTS explicitly disabled.
- Require an official Sarvam provider key plus `TTS_CACHE_BUCKET` R2 binding before provider calls; use deterministic SHA-256 keys and R2 HIT/MISS caching; fail closed when R2 reads/writes fail.
- Change cover manifest misses and failed mapped images to a local placeholder; never fall back to Supabase Storage URLs.
- Add unit coverage for TTS cache hit/miss, missing provider/cache, Edge disablement and cover fallback prohibition.

The code changes are not production-ready until the isolated branch Quality Check is run and the Preview-only R2 binding is separately configured/verified. No R2 binding was changed by this audit.

### NOT VERIFIED / outstanding blockers

- Supabase-backed audio upload path still requires a separate design/implementation for a verified Cloudflare destination. No new Worker route, upload API, or public URL contract has been approved or implemented here.
- TTS R2 bucket lifecycle/retention is not configured or verified. Do not alter R2 lifecycle without exact approval.
- Existing active cover manifest coverage and actual browser request suppression need Preview browser checks. No production cover URL was fetched.
- Production and Preview environment secret values were not printed. Secret values and tokens were not logged or committed.
- Live Voroa status was not accessible; keep Voroa running.
- No changes to Episode Analytics, Telegram session, Telegram originals, Supabase Production DB/settings/Storage objects, R2 lifecycle/bucket visibility, production Pages settings, deployments, merges, or Voroa.

### Exact owner checks before any cutover

1. Run Quality Check on `fix/pages-guard-cover-tts-cache-20261203` after the branch is pushed; verify regex self-tests, lint, build, and all unit tests.
2. In Cloudflare Pages Preview only, configure a dedicated private R2 binding named `TTS_CACHE_BUCKET` only after deciding the bucket and retention policy. Do not add it to Production in this phase.
3. Browser-test the latest Preview with logged-out and admin accounts. Check cover Network requests: no `supabase.co/storage` cover requests. Test TTS disabled without both key+binding, then provider cache MISS followed by HIT only after approved Preview configuration.
4. Verify admin audio upload path is blocked from writing public Supabase Storage until its Cloudflare replacement is ready; separately approve implementation of the new upload path.
5. Do not merge PR #9, #10, #11 or the blocker-fix PR, do not promote/deploy Production, and do not change production settings until each exact approval gate is supplied.

Overall audit result: **BLOCKED — actionable code fixes prepared on an isolated branch; full runtime and production acceptance remain NOT VERIFIED.**


### Preview automation note — 2026-12-03

A push to the isolated blocker-fix branch automatically triggered the Cloudflare Pages Preview pipeline because the Pages project is configured to deploy all preview branches. This was not a Production deployment and no Production configuration was changed. The current Preview deployment record is:
- Deployment ID: `ef5389d7-5426-4a7e-b195-eb08d929cb16`
- Commit: `97274678263b12c8f9f6e1a170d1b7bda43356bc`
- Preview URL: https://ef5389d7.hj-groups-web.pages.dev
- At the time checked, the build stage was active; deployment success/failure was NOT VERIFIED.
- The Preview configuration still has only the `COVERS_BUCKET` R2 binding; `TTS_CACHE_BUCKET` was not configured. The new code therefore keeps provider TTS unavailable until that binding and an official provider key exist.

No PR was opened because creating a PR may trigger another automated Preview deployment. No Production deployment, merge, settings change, R2 mutation, database change, or Voroa change was performed.


### Final audit checkpoint — 2026-12-03

- Secret-scan patterns were re-read after the first edit and normalized so every literal dot uses a single ERE escape (for example `import\.meta\.env\.VITE_`). The positive-match probes were manually checked with GNU grep against VITE, `process.env`, and `context.env` samples: all three matched. The GitHub Actions workflow itself has NOT run on this isolated branch; do not call the guard VERIFIED until CI executes.
- Final code-bearing commit: `1d47b9571dbccb56b9da955f29bae43f5860599a`. Branch contains seven code/docs commits at the previous checkpoint plus the final regex correction; current status-file update is a documentation-only commit.
- Cloudflare auto-created Preview deployment for code commit `1d47b9571dbccb56b9da955f29bae43f5860599a`: deployment `74e40106-e527-42f3-a15f-44cea3f84dd5`, URL https://74e40106.hj-groups-web.pages.dev. Latest queried stage was queued/active; final build result NOT VERIFIED.
- No Quality Check workflow run was returned for the isolated branch commit. Build/lint/unit tests remain NOT VERIFIED.
- Audio runtime distinction: `src/lib/audioUrlPolicy.js` filters Supabase Storage object URLs from the public episode playback candidate list. However, `src/lib/storageUpload.js` still writes new generic audio uploads into Supabase Storage and returns a public Storage URL. The write path is therefore still a blocker even though the playback resolver rejects that Storage URL.
- No pull request was opened: opening one could trigger additional automatic Preview deployments. The branch is prepared but not submitted for review. Do not merge or promote it without explicit owner approval.


## 25. Follow-up hardening and CI verification — 2026-12-03

### VERIFIED — isolated blocker branch latest code

Branch: `fix/pages-guard-cover-tts-cache-20261203`
Latest code commit: `789aad9318537caf72e5867e781851cb831eeb87`.

- CI Quality Check run `47128165585` (run #1124) completed with SUCCESS. Job `verify` passed all 21 steps, including dependency audit, lint, Vite production build, all Node unit tests, Pages Functions syntax/routes, container-runtime guard, Pages preview route smoke tests, frontend secret-access guard, source sanity, cover asset checks and Supabase Storage/wsrv runtime URL regression guard.
- The first CI attempt `47127334972` failed correctly because npm audit found high-severity `ws@8.21.3` (GHSA-37g9-w4hg-h9qr). Updated `ws` to patched compatible `8.23.1` in package.json and lockfile; the next audit passed. This is an actual dependency vulnerability fix, not a suppressed audit.
- Cloudflare Pages Preview deployment `fa42039e-a53c-4e2c-a0b2-937e15ddfc96` succeeded for exact latest commit `789aad9318537caf72e5867e781851cb831eeb87`: https://fa42039e.hj-groups-web.pages.dev.
- The workflow trigger was expanded to run on the isolated blocker branch and PRs targeting Phase 5V.
- Added bounded TTS request parsing (32 KiB body) and enforced Sarvam's 3,500-character provider limit before provider calls.
- Added bounded multipart parsing for admin cover upload; unauthenticated and oversized bodies are rejected before R2 writes.
- Added `uploadPolicy.js` and UI feedback to block public audio uploads to the Supabase `audio` bucket. This prevents new public audio writes through the old Supabase Storage path. Existing Telegram URL/import flow remains available.
- Added tests for TTS body/text bounds, cover upload auth/size/R2 writes, and audio-upload policy. They ran under the successful unit-test step.

### NOT VERIFIED / still blocked — do not claim full completion

1. **Local audio/video upload replacement is NOT IMPLEMENTED.** The old Supabase public audio upload path is now blocked, but there is not yet a verified Cloudflare Pages → Telegram Bot API upload path with a confirmed bot channel, permission model, max size, response mapping, and integration with the existing streaming Worker. Admin must use existing Telegram message URL/import flow for audio until that separate upload feature is implemented and tested. No fabricated file_id or media mapping is created.
2. **TTS provider is intentionally disabled in Preview/Production until official `SARVAM_API_KEY` and a dedicated `TTS_CACHE_BUCKET` binding exist.** Current Preview R2 binding remains `COVERS_BUCKET` only. No R2 binding, bucket lifecycle or secrets were changed. Tests verify R2 cache behavior with a fake bucket, not a live Sarvam call or live R2 object.
3. **Production still uses old runtime.** `main` still contains `HJ_WEB_BACKEND_URL` and old proxy/runtime code; Production deployment has not been promoted. Voroa must remain running.
4. **Cover upload has automated unit coverage and successful Preview build, but a real authenticated admin upload and browser request/transfer-size verification were not performed.**
5. **Manual mobile/desktop browser acceptance, login/admin/access/premium/VIP/Ads/shortener/Cashfree, live streaming Range/HEAD and playback regression, live RLS/grants, production caller identity and Supabase egress root-cause verification remain NOT VERIFIED.**
6. **PR #9, #10, #11 remain open/unmerged.** The blocker-fix PR is a separate review-only change; no merge or deployment to Production is authorized here.
7. HJ-Telegram-Streaming and HJ-GROUPS-OF-FILES were inspected only for the available metadata/source needed to assess upload integration; neither repository was changed. Telegram session was not regenerated.

### Current safe state

- CI: PASS for latest blocker branch commit.
- Cloudflare Pages Preview build/deploy: PASS for latest blocker branch commit.
- Production: UNCHANGED; still old runtime.
- Audio direct public Supabase Storage writes: BLOCKED in new admin upload helper.
- Audio upload replacement: NOT IMPLEMENTED; Telegram message URL/import required.
- TTS: fail-closed until official provider key + dedicated R2 binding.
- Covers: manifest misses use local placeholder; admin upload route has bounded request parsing.
- No Production DB/settings/Storage object changes; no R2 settings/lifecycle/bucket visibility changes; no merges; no Production promotion; no Voroa change; no Episode Analytics changes; no Telegram session/media originals changes; no 950-episode bulk migration.

Overall: **AUTOMATED SOURCE/CI/PREVIEW GATES PASS, BUT FULL PRODUCT COMPLETION AND PRODUCTION CUTOVER ARE BLOCKED by the unimplemented local audio upload replacement and owner-only live acceptance/configuration gates.**


### Review PR created — 2026-12-03

- Separate blocker-fix Draft PR: **#13** https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/13
- Base: `phase5v-egress-polling-20261012`; head: `fix/pages-guard-cover-tts-cache-20261203`.
- PR #13 is OPEN / DRAFT / UNMERGED; GitHub mergeable=true at latest metadata check. No reviews, inline review threads or issue comments were returned at creation check.
- PR #9, #10, #11 remain OPEN / UNMERGED. No PR was merged.
- PR #13 exists for review only. It does not authorize merge, Production settings changes, R2 configuration/lifecycle changes, or Production promotion.
- Quality Check #1124 passed on code commit `789aad9318537caf72e5867e781851cb831eeb87`. The following documentation-only commit adding this PR reference will trigger another branch push workflow; final CI status for the new head must be checked before treating the updated PR head as fully verified.

## 26. Final merge-readiness audit — 2026-12-03

### GitHub — fresh evidence

- PR #9: OPEN, unmerged, mergeable=true; head 2f3324147924cb2f4645f4883177b421aadf6b69. Quality Check #1112 passed.
- PR #10: OPEN, DRAFT, unmerged, mergeable=false; head 62fa1e88e907a5feeb372f323523466605d52988. Its recorded base c31f451f3132d04bd3fbedbe32ff124f37d68b9f is 24 commits behind current PR #9 head. Rebase/update required; exact conflict files were not returned.
- PR #11 Phase 5V: OPEN, DRAFT, unmerged, mergeable=true; head d1939c78e9feea50f2e19a871c3f3c09515b13c4. Quality Check #1117 passed.
- PR #13: OPEN, DRAFT, unmerged, mergeable=true; head before this audit note 961fba7c0899e92c17c6c686b4df9bb56b0f5f31. Quality Check #1128 passed all 21 steps; 169 tests, 169 pass, 0 fail; no high/critical production dependency vulnerabilities. Preview deployment 0fa40cb4-6644-4f02-80a7-961300bfa4f7 succeeded for that code head.
- PRs #9, #10, #11 and #13 returned zero review threads and zero submitted reviews at audit time.
- PR #10's preview comment reports success for its head commit, but the current workflow lookup returned no CI run for the exact PR #10 head SHA. Do not treat old run #1082 as fresh evidence until its SHA is matched.

### Cloudflare Pages — fresh evidence

- Production branch main; Git deployments enabled; preview deployments set to all.
- Latest listed successful Production deployment remains commit 95e0d181e2c34ef3a17b6e31d168af101a52d275, deployment ID 69a61def-c1f7-481f-bf34-26c2c2d14a1e, created 2026-10-13. Production still has HJ_WEB_BACKEND_URL; no cutover occurred.
- Production env names returned: HJ_WEB_BACKEND_URL, VITE_STREAMING_SERVER_URL, VITE_SUPABASE_URL. Production R2 bindings list is empty. COVERS_BUCKET, MEDIA_CACHE, SUPABASE_SERVICE_ROLE_KEY, CORS_ALLOWED_ORIGINS and VITE_HJ_CLIENT_KEY were not present in returned Production configuration.
- Preview env names returned: HJ_WEB_BACKEND_URL, VITE_HJ_CLIENT_KEY, VITE_STREAMING_SERVER_URL, VITE_SUPABASE_URL; Preview has COVERS_BUCKET only. MEDIA_CACHE, TTS_CACHE_BUCKET, SUPABASE_SERVICE_ROLE_KEY, SARVAM_API_KEY and CORS_ALLOWED_ORIGINS were not present.
- Preview deployments for PR #13 code commits 789aad9318537caf72e5867e781851cb831eeb87, 57ffcd8f87d9080975fd2675aa5b52d701735447 and 961fba7c0899e92c17c6c686b4df9bb56b0f5f31 all reached successful deploy stage. This proves build/deploy only, not authenticated product acceptance.
- The old Production deployment remains listed and is a successful rollback target. No rollback was performed.

### Code and CI findings

- PR #13 Quality Check #1128 passed lint, Vite build, 169 Node unit tests, Pages route smoke tests, secret-identifier guard, cover manifest verification and source URL guard.
- package.json has no typecheck script. Playwright E2E is not run by the Quality Check workflow. Both remain NOT VERIFIED.
- Secret guard checks forbidden secret-identifier access in dist, src and functions. It is not a repository-history or high-entropy secret scanner; no Gitleaks/TruffleHog run was evidenced.
- Legacy wsrv.nl text remains only as a historical URL un-wrapper; cover manifest misses now use the local placeholder and mapped cover errors do not fall back to original Supabase URLs. CI cover URL guard passed.
- PR #13 TTS is a regression against the agreed provider contract: Sarvam only (Google/Azure removed), separate TTS_CACHE_BUCKET instead of shared MEDIA_CACHE, and /api/tts is routed without user authentication or an application rate/daily-usage limit. Do not configure paid provider keys or promote until authentication, abuse controls, provider support and shared R2 tts/ cache are restored and tested.
- PR #13 blocks the Supabase audio bucket upload and displays Telegram-import guidance, but does not implement Cloudflare Pages to Telegram Bot API audio upload.
- PR #13 cover upload has bounded multipart parsing and unit coverage; real authenticated browser upload is NOT VERIFIED.
- PR #11 catalog code selects explicit columns, caches for 300 seconds, and client cooldowns 402/429/5xx for 5 minutes with at most two jittered network attempts. Code behavior passed CI; real egress reduction is NOT VERIFIED without before/after dashboard metrics.
- PR #11 migration 20261012190000_phase5v_dispatch_state_lockdown.sql enables RLS and revokes browser-role access to web_push_dispatch_state. No production migration was applied. Preview migration-history reconciliation remains an owner-side gate.

### R2, Supabase, Worker and Files

- Supabase project reports ACTIVE_HEALTHY; organization plan reports Free. Spend Cap and current cached-egress/log-ingestion breakdown were not available. Supabase issue checks returned one warning: Leaked Password Protection Disabled. No SQL or migration was run.
- R2 hj-groups-media has streaming-cache/ at 172800 seconds and tts-usage/ at 172800 seconds, but the tts-7d rule prefix is a literal tab followed by tts/, not tts/. The agreed 7-day TTS cleanup prefix is misconfigured. No lifecycle settings were changed.
- Production Streaming Worker deployment is present at 100% traffic (deployment ca60bd79-f4e9-46c7-af26-22196c997798, version bc5e771d-1024-474a-a298-605194cdc401) with MEDIA_CACHE bound to hj-groups-media. Secret names exist for bot token and service-role access; values were not read or printed.
- Streaming Worker main source still queries telegram_media_index and optionally episode_chunks; it does not query streaming_media_sources. HJ Files status describes public.streaming_media_sources as the intended HJ Web mapping table and says it is empty.
- Streaming Worker PR #8 is OPEN/DRAFT/mergeable=false, 14 commits ahead and 31 behind main. CI run #148 failed at the live Telegram runtime check: HTTP 503 while telegramConfigured=true; later checks were skipped. Its review branch is not production code.
- Worker main has no Durable Object implementation or binding. Its current lazy mapping path is still tied to telegram_media_index; live episode_chunks absence was user-supplied and was not rechecked with Production SQL.
- HJ-GROUPS-OF-FILES PR #8 is merged. Its status says manual one-message mapping/splitting workflows exist but have not been run with real GitHub Actions secrets. No bulk 950-item operation occurred. Reviewed website/Worker source does not call the Files repository at runtime.

### Limits and NOT VERIFIED

- Telegram Bot API cloud getFile download limit is 20 MB (official docs). <=19 MiB chunk sizing is this project's safety margin/design, not a Telegram guarantee.
- Cloudflare R2 lifecycle deletion is age-based and may take up to 24 hours after the expiration timestamp; 2-day/7-day values are not exact deletion deadlines.
- Supabase plan is Free; current spend cap/quota remaining and cached-egress/log-ingestion day-by-day metrics are NOT VERIFIED. Voroa usage figures in the user brief were not independently checked. GitHub Actions quota and account-specific Cloudflare plan limits are NOT VERIFIED; check dashboards.
- Manual Preview results (login, admin, settings, Ads, shortener, VIP/Premium, TTS, catalog, analytics, covers and request counts) were not supplied. All remain NOT VERIFIED — needs user action.
- Live curl/browser smoke tests against Pages Production/Preview and authenticated Worker media playback/Range/HEAD remain NOT VERIFIED — needs user action.

### Audit decision

NO-GO for PR #9/#10/#11/#13 merge or Production cutover. Reasons: PR #10 is mergeable=false and behind its base; Production Pages lacks required runtime bindings/secrets and still uses the old backend proxy; PR #13 introduces unauthenticated paid-provider TTS and a separate cache binding; TTS lifecycle prefix is malformed; audio upload replacement is absent; Worker PR #8 is stale and failed; live user acceptance and Supabase egress metrics are missing.

No merges, Production promotion, Production DB/settings changes, R2 lifecycle changes, Worker deployment, Telegram session regeneration, Episode Analytics changes, original media/Storage object changes, or Voroa changes were performed.


## Section 27 — Cloudflare production preparation and Telegram upload replacement (2026-12-03)

### Code changes prepared on review branches
- TTS now requires a Supabase-authenticated user before parsing/synthesizing a request.
- TTS usage is limited per user/day using conditional writes under `MEDIA_CACHE/tts-usage/`; cache objects use `MEDIA_CACHE/tts/`.
- TTS readiness requires both an official provider key and the shared R2 cache binding.
- Sarvam, Google Cloud TTS and Azure Speech fallback support is restored; unofficial Edge TTS remains disabled.
- Admin audio/video upload UI now splits files into <=19 MiB parts and calls the streaming Worker `POST /admin/media/upload` route.
- The Worker branch verifies admin role, uploads parts using Telegram Bot API `sendDocument`, checks Telegram-returned sizes, and writes only verified Bot API file IDs to `public.streaming_media_sources`.
- Worker ticket generation now awaits the asynchronous HMAC result.
- New Worker hot-cache objects use `streaming-cache/`.
- Worker deployment workflow is changed to PR verification + manual Production deploy; R2 lifecycle mutation is no longer automatic.
- R2 lifecycle reference JSON now uses exact `tts/` (no leading tab), `tts-usage/`, and `streaming-cache/` prefixes.

### Database evidence and schema
- Read-only Supabase check confirms `public.streaming_media_sources` exists, RLS is enabled, and service-role-only write access is configured.
- Last verified row count was 0; no existing episode mappings were populated.
- Table already contains `part_index`, `part_count`, `source_group`, `original_telegram_message_id`, and `assembled_file_size`; a separate `episode_chunks` table is not required by the current Worker design.
- Added a pending migration for a partial unique index on `(source_group, media_kind, part_index)` to protect idempotent upload retries. Migration is in the PR only and has NOT been applied to Production.
- Existing 950-episode catalog has not been bulk mapped, uploaded, split, or altered. Use the HJ Files single-message lazy mapping/split workflows only for deliberately selected items.

### Current Cloudflare Production configuration — read-only audit
- Pages Production branch is `main`.
- Pages Production has only `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, and `VITE_SUPABASE_URL` in the latest settings read; no Production R2 bindings were present.
- Pages Preview has `COVERS_BUCKET` but not the shared `MEDIA_CACHE` binding. Preview also has `VITE_HJ_CLIENT_KEY`; Production does not.
- Pages Production still has the legacy `HJ_WEB_BACKEND_URL` variable.
- Current Worker Production still has `MEDIA_CACHE` bound to `hj-groups-media` and existing secret bindings for bot token, Supabase service role, and ticket signing. Secret values were not read.
- Current Worker Production does not show `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `HJ_WEB_BASE_URL`, `CORS_ALLOWED_ORIGINS`, or `STORAGE_CHAT_ID` in its live bindings. Public vars are prepared in the Worker branch config; `STORAGE_CHAT_ID` remains owner-provided and is not guessed.
- Current live R2 lifecycle still contains the malformed prefix `\\ttts/` for the 7-day TTS rule. Correct JSON is in the Worker PR only; live R2 rules have NOT been changed.
- Worker Production remains on the existing deployed version; the new upload endpoint is NOT live.

### Verification status
- Web Quality Check runs through #1176 passed lint/build but failed in TTS unit tests because the mocked Supabase auth fixture returned 401. The fixture was changed and run #1177 is the current verification attempt; its final result must be recorded after completion.
- Worker PR #8 has the new upload/ticket tests, but a successful current-head GitHub Actions verification run has not yet been evidenced.
- No live authenticated browser upload, Telegram Bot API storage-channel test, multipart playback, range/seek test, TTS provider call, or end-to-end Production smoke test was performed.
- Supabase daily Cached Egress / Log Ingestion measurements and manual Preview acceptance results remain unavailable.

### Production safety boundary
- No PRs were merged.
- No Worker or Pages Production deployment was made.
- No Production Pages/Worker bindings or secrets were changed.
- No Supabase migration or production SQL write was executed.
- No R2 lifecycle change was made.
- No Telegram session was regenerated, original Telegram media or Supabase Storage objects deleted, or Episode Analytics code changed.
- Keep Voroa running as the website rollback option until the complete Cloudflare Pages + Worker + R2 + Supabase smoke suite passes.

### Status
**PREPARED ON REVIEW BRANCHES — NOT PRODUCTION READY / NO-GO.**


## Section 28 — Current cross-repository verification (2026-12-03, supersedes earlier Section 27 test status)

### Current review branches and automated checks
- HJ-GROUPS-WEB PR #13: head `fd005b9a17636f54c45878177faba4c297595ac0`, draft, mergeable, 0 review threads. Quality Check run #1196 PASS: lint, production build, route smoke, source/security guards, migration checks; 172 unit tests passed, 0 failed; production dependency audit 0 high/0 critical. Cloudflare Pages Preview deployment `c31b815a-351c-4450-9492-1713c1437414` for this exact head completed build and deploy successfully.
- HJ-Telegram-Streaming PR #9: head `03a4311d8af352a61c56a70e466a1a1a85cf806e`, draft, mergeable, 0 review threads. Verify streaming server run #180 PASS: 15 Worker integration tests passed, syntax/Node compatibility passed, Wrangler 4.146.0 dry-run passed, containerless source guard passed. Informational live config/CORS probes are not authenticated media-upload tests.
- HJ-GROUPS-OF-FILES PR #10: head `ea94b9f06bca0a835e5b4fc75e9972d0b5fcb30a`, draft, mergeable, 0 review threads. Store Keeper feature checks run #58 PASS: Python 3.11 syntax compile and 10 compression unit tests passed. No live Telegram/Supabase mapping workflow was executed.
- HJ-Telegram-Streaming PR #8 is a stale branch and is marked SUPERSEDED; do not merge it. PR #9 is based on current Worker `main` and preserves the latest streaming/access/cache implementation.

### Integrated media mapping design
- HJ Web PR #13 migration adds nullable `sha256`, a SHA-256 format check, and a partial unique index on `(source_group, media_kind, part_index)` to `public.streaming_media_sources`. This migration is pending and has NOT been applied.
- Worker PR #9 reads `streaming_media_sources` first, validates part order/count, source group, Telegram file IDs, part sizes and SHA-256, and uses the existing R2/Range/HEAD pipeline. Legacy `telegram_media_index` and `episode_chunks` paths remain fallback paths.
- HJ Files PR #10 computes SHA-256 for a single <=19 MiB Bot API source using bounded streaming, and for each manually selected split part. Split-one is limited to <=19 MiB per part and <=20 parts.
- The HJ Files workflows remain manually triggered, one selected message at a time. No bulk mapping of the approximately 950 episodes was performed.
- A separate `episode_chunks` table is not required for the new `streaming_media_sources` design, but legacy fallback support remains in the Worker.

### Public catalog and TTS resilience
- TTS now rejects anonymous callers with 401; user-authenticated Supabase requests use the publishable key with the user's bearer token. Service-role access is reserved for privileged server operations.
- Daily per-user TTS usage is stored using conditional writes under `MEDIA_CACHE/tts-usage/`; TTS cache uses `MEDIA_CACHE/tts/`. Official provider fallback is Sarvam/Google/Azure; unofficial Edge TTS stays disabled.
- Public catalog now writes a last-good R2 snapshot at `streaming-cache/public-catalog-v1.json` and can serve it as a bounded stale response during Supabase outages, but only after `MEDIA_CACHE` is configured and a successful fetch seeds the snapshot.
- The Preview route smoke suite still permits a 503 public catalog response when Preview lacks `MEDIA_CACHE` or Supabase is quota-limited. The stale-fallback behavior is unit-tested, not live-verified in Pages Preview.

### Current Production configuration audit — read-only
- Pages Production still has only the legacy `HJ_WEB_BACKEND_URL`, `VITE_STREAMING_SERVER_URL`, and `VITE_SUPABASE_URL` from the latest configuration read. Production lacks `COVERS_BUCKET`, `MEDIA_CACHE`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CORS_ALLOWED_ORIGINS`, and `VITE_HJ_CLIENT_KEY`.
- Pages Preview has `COVERS_BUCKET` and `VITE_HJ_CLIENT_KEY`, but no `MEDIA_CACHE` binding. Official TTS provider secrets are not configured.
- Current Worker Production still has its existing `MEDIA_CACHE` binding and secret bindings; no secret values were read. It does not show the public Supabase/site variables added by PR #9 or `STORAGE_CHAT_ID`.
- Worker PR #9 requires `STORAGE_CHAT_ID` to target the verified Telegram storage chat. It is not present in Production; `uploadConfigured` must remain false until the owner supplies and configures the correct value.
- Live R2 lifecycle still has the malformed tab-prefixed TTS rule. Corrected lifecycle reference is in Worker PR #9 only; no live R2 rule was changed.
- Supabase `public.streaming_media_sources` last read had 0 rows, RLS enabled, service-role-only writes. No mapping rows have been populated.
- Supabase Free plan was confirmed. Spend cap, daily Cached Egress per service, daily Log Ingestion, and remaining quota were not verified. Leaked Password Protection remains a Supabase security warning.

### Production status and safety
- **NO-GO for Production merge/cutover.** All three review PRs have passing automated checks, but they remain drafts and unmerged.
- Manual Preview acceptance, authenticated browser upload, Telegram Bot API storage-channel permission, mapping insert, multipart media playback, seek/Range/HEAD, provider TTS, and end-to-end entitlement regression have not been performed.
- Pages Production bindings/secrets, Worker `STORAGE_CHAT_ID`, Supabase migration, and live R2 lifecycle correction remain owner-approved configuration gates.
- No PR was merged; no Worker or Pages Production deployment was made; no Supabase migration or production SQL write was run; no R2 lifecycle, Production settings, Telegram session, original media, or Episode Analytics was changed.
- Keep Voroa running as the website rollback option until the approved Cloudflare Production smoke suite passes.


## Section 29 — Phase-stack mergeability and final audit pass

- HJ-GROUPS-WEB PR #9 (Phase 2 migration) remains open, non-draft, mergeable, and has 0 review threads.
- HJ-GROUPS-WEB PR #10 (Phase 5U covers) remains unmergeable. Its recorded base SHA is `c31f451f3132d04bd3fbedbe32ff124f37d68b9f`, while its Phase 2 base branch has advanced to PR #9 head `2f3324147924cb2f4645f4883177b421aadf6b69`. The PR #10 head remains `62fa1e88e907a5feeb372f323523466605d52988`; GitHub compare reports it behind the current base. It changes overlapping files including `src/App.jsx`, `src/AccountSettings.jsx`, `package.json`, the quality workflow and this status file. It was not force-rebased or overwritten because doing so without a reviewed three-way merge could drop either Phase 2 fixes or Phase 5U cover behavior.
- HJ-GROUPS-WEB PR #11 (Phase 5V egress polling) is stacked on the Phase 5U branch and cannot be treated as independently merge-ready until PR #10 is reconciled. PR #13 is stacked on Phase 5V.
- PR #13 current head has passing Quality Check run #1199: 172 tests passed, lint/build/route/source guards passed, and production dependency audit reported 0 high/critical. Cloudflare Preview build/deploy succeeded at https://a241b881.hj-groups-web.pages.dev; direct HTTP smoke from the audit environment was blocked by DNS resolution, so runtime routes remain NOT VERIFIED. The public catalog route's live stale-R2 behavior remains unverified because Preview lacks `MEDIA_CACHE`.
- HJ-Telegram-Streaming PR #9 current-main branch has passing Verify run #180: 15 tests and Wrangler dry-run passed; it remains a draft and has not been deployed. Old Worker PR #8 is marked superseded.
- HJ-GROUPS-OF-FILES PR #10 has passing Store Keeper run #58: 10 unit tests and Python syntax checks passed; no live mapping workflow was run.
- Final source/config recheck: Worker R2 lifecycle reference contains the correct `tts/` prefix; Worker deploy workflow has manual dispatch only; Worker R2 binding is `MEDIA_CACHE` -> `hj-groups-media`; Pages upload limit is aligned to 20 parts. These are branch changes only, not Production settings changes.
- No current review threads were found on the reviewed active PRs. This is not equivalent to proving zero runtime bugs: authenticated browser, Telegram, Supabase mapping, live R2 lifecycle, real media Range/seek, provider TTS and entitlement regression remain unverified.
- **Final status remains NO-GO.** Do not merge or deploy the stacked Phase 5U/5V/PR13 work until PR #10 is reconciled and each PR is separately approved. Do not change Production bindings/secrets, apply the Supabase migration or R2 lifecycle without the exact approval. Keep Voroa running.


## Section 30 — Latest final verification snapshot (2026-12-03)

This section supersedes the earlier head/run numbers in Sections 28–29; it does not change the Production NO-GO decision.

- HJ-GROUPS-WEB PR #13 current head `6961c6b24183bcdbdd79f552f4736b41746d34fd`: Quality Check #1202 PASS, lint/build/source/route guards PASS, 172 tests passed, 0 failed, production dependency audit 0 high/0 critical. Cloudflare Preview deployment `7fd32228-38bf-4f96-92a8-a2fa6dd46d20` build/deploy stages all SUCCESS. Direct HTTP route smoke from the audit container could not resolve the Preview hostname; live runtime routes remain NOT VERIFIED.
- HJ-Telegram-Streaming PR #9 current head `ba1ddc717e8fb868943316e8018f7befb9fa50c2`: Verify run #181 PASS, 16 tests passed, Wrangler 4.146.0 dry-run PASS, syntax/Node compatibility and containerless source guard PASS. PR remains draft, unmerged, undeployed, 0 review threads.
- HJ-GROUPS-OF-FILES PR #10 current head `7f5738e8793eff8fa85c313e60df7c9b973b8e25`: Store Keeper run #59 PASS, Python syntax compilation PASS, 10 tests passed. No live Telegram/Supabase workflow execution; PR remains draft, unmerged, 0 review threads.
- Bot identity requirement: HJ Files secret `BOT_TOKEN` must be identical to Worker secret `TELEGRAM_BOT_TOKEN`; Bot API file IDs cannot be shared across different bots.
- HJ-GROUPS-WEB PR #10 remains unmergeable and behind its Phase 2 base; PR #11 and PR #13 are stacked behind the Phase 5U/5V chain. PR #10 has overlapping edits in `App.jsx`, `AccountSettings.jsx`, `package.json`, quality workflow and status file. No force rebase was attempted.
- Supabase read-only check confirms `streaming_media_sources.sha256` is still absent and the table still has 0 rows. The migration in Web PR #13 is not applied.
- Production Pages bindings/secrets, Worker `STORAGE_CHAT_ID`, and live R2 lifecycle remain unchanged. The malformed tab-prefixed TTS lifecycle rule remains in Production; corrected reference is in Worker PR #9 only.
- No Production deployment, PR merge, Supabase migration, R2 lifecycle update, Telegram session regeneration, original media deletion, bulk mapping, or Episode Analytics change was performed. Voroa remains the rollback option.
- **Final result: NO-GO for Production cutover.** Automated branch gates are green; live acceptance and owner-approved Production configuration are not complete.


---

## 2026-12-19 — current continuation checkpoint

This addendum supersedes earlier historical checkpoint statements where they conflict with the current evidence below. Historical entries are retained as history, not current production status.

### Production boundary

- HJ GROUPS WEB production main remains at `5b4ecbed1d9f5e27d4464654c13e01f9659b2d2f` (PR #22 Supabase secret-key alias fix).
- No PR listed below has been merged or promoted to production in this continuation.
- No production deployment, Supabase schema migration, Telegram session regeneration, Telegram scan, bulk episode mapping, original-media deletion, or Episode Analytics change was performed.

### HJ GROUPS WEB — current Draft PRs

| PR | Scope | Current verification | Boundary |
|---|---|---|---|
| #24 | Selected-only legacy Telegram episode linking and source-peer persistence | Quality Check `50521372312`: PASS | No scan/import run; explicit confirmation required for each legacy-link batch. |
| #25 | Website + admin UI refresh | Quality Check `50520738559`: PASS; Preview Playwright `50520738584`: **12 passed, 3 skipped, 0 failed** | Draft preview only; authenticated production export/data checks not claimed. |
| #26 | Featured story artwork activation + player minimize | Quality Check latest run `50520370729`: PASS; unit regression checks added | Draft preview only; full real-media playback not claimed. |
| #27 | Admin Excel export schema correction | Quality Check `50520273060`: PASS, including Pages and legacy fallback query regression | Authenticated XLSX download against production Supabase not verified; no production secret copied into Preview. |
| #23 | Older overlapping E2E/UI patch | Open Draft; overlaps later #25 work | Retained for review; not treated as a separate production dependency. |

PR #25 Preview browser coverage passed for admin dashboard/tabs, Create/Manage navigation, XLSX export action visibility, story description/read-more, home/featured hero, public tabs/modals, login/signup/recovery UI, Latest Episodes ordering, and mobile episode range controls.

The three intentional Playwright skips are:
1. TTS endpoint — no official TTS provider configured; this is intentional.
2. Worker streaming CORS preflight — preview-origin CORS change is isolated in Worker PR #19 and is not deployed.
3. Actual preview audio range playback — no channel-pinned test episode is available.

### Telegram Worker — current Draft PRs

- Worker PR #19, “Allow Cloudflare Pages preview origins in streaming CORS”: integration tests, dependency audit, Wrangler dry-run, and containerless guard passed. Deploy job was **skipped** because this is a Draft PR. It allows only validated HTTPS origins under the exact HJ Pages project hostname; no wildcard origin was added.
- Worker PR #20, “Allow MTProto scans from already-joined private invite links”: Worker integration tests and isolated Teleproto bundle proof passed. It uses Telegram's read-only invite membership check and never calls an invite-join method. If the authorized account is not already a member, the scan is rejected.
- Both Worker PRs remain Draft and are not deployed.
- Worker main remains `1c534088e501a3e5540a7a3de5d2041957fd66f3`; the deployed Worker has not received PR #19 or #20.

### Telegram import UI dependency update

- Web PR #24 now allows the saved private invite URL to reach the Worker membership check instead of rejecting it locally.
- The invite URL is not a credential for joining. The authorized MTProto account must already be a member; the Worker must include PR #20 for the read-only membership resolution.
- PR #24 Quality Check `50521372312` passed after this adjustment.
- The private invite link itself is not reproduced in this report.

### Live Supabase data snapshot — read-only query

Project: `yajkfglagnyvenddyvok`.

| Measure | Current result |
|---|---:|
| `public.episodes` | 951 |
| `public.video_episodes` | 0 |
| `public.telegram_source_mappings` | 0 |
| `public.streaming_media_sources` | 0 |
| Audio/book episodes with message ID but no source peer ID | 951 |
| Video episodes with message ID but no source peer ID | 0 |

The saved Active Scan Channel setting is a private Telegram invite URL. The value was classified without copying its hash into this report.

No database rows were changed. No legacy episode was automatically mapped. The 951 records remain untouched pending an authorized scan and explicit selected import/link action.

### Current blockers / user-side final-stage prerequisites

1. MTProto session authorization is still not verified. Do not infer authorization from configured secret presence or the Bot API status endpoint.
2. The Telegram account represented by that session must already be a member of the saved private channel. No automatic join is implemented.
3. After Worker PR #20 is reviewed and deployed with explicit approval, perform one bounded metadata-only channel scan; inspect the results before selecting any episode.
4. Only explicitly selected episodes may be linked/imported. No bulk mapping of the 951 legacy rows.
5. End-to-end playback (GET, Range, HEAD), source-peer mapping persistence, R2 cache fill/hit, and two-day auto-expiry remain NOT VERIFIED with real Telegram media.
6. Authenticated Excel file download and production analytics data remain NOT VERIFIED until the production Pages binding is reviewed and the change is approved for production verification.
7. TTS remains intentionally unavailable until an official provider is configured; no Sarvam key is expected.

### Verification language

- “PASS” above means the named GitHub Actions checks or Preview browser tests completed successfully.
- It does not mean a live Telegram session, live channel scan, production media playback, production XLSX download, or production cutover has been verified.
- All implementation PRs remain Draft. Production main and its deployment remain unchanged.


### Post-checkpoint update — 2026-12-19 18:11 UTC
- Web PR #24 advanced to `a81617d17fb5424df9f6f1bd88667bc6ed275fc4`; Quality Check `50521718845`: PASS.
- The selected-import UI now sends the saved private invite URL to the Worker membership check; it does not attempt to join the channel.
- The channel scan URL helper now strips a single optional leading `?` consistently; regression assertion passed in the same Quality Check.
- Live Supabase schema inspection confirms the legacy audio `episodes` table contains both `number` and `episode_number`, plus `telegram_source_channel` and `telegram_source_peer_id`. The `video_episodes` table contains `number` but not `episode_number`, confirming the PR #27 query correction.
- No Supabase rows or schema were changed by these read-only checks.


### R2 live configuration re-check — 2026-12-19 18:13 UTC
- R2 bucket `hj-groups-media` exists and is bound to Worker `MEDIA_CACHE`.
- Live lifecycle API confirms `streaming-cache/` objects expire after `172800` seconds (48 hours); the MTProto cache key prefix is `streaming-cache/`.
- The same bucket also has a separate `media/` expiration rule of 600 seconds, `tts/` of 604800 seconds, and `tts-usage/` of 172800 seconds. These rules were read only and not changed.
- Live object listing returned **0 objects** in the bucket, including `streaming-cache/mtproto-media/` and `streaming-cache/`. This is consistent with no verified live MTProto playback/cache fill yet; do not claim cache HIT or media playback.
- Worker telemetry query over the last 24 hours returned 0 events for `/telegram/scan`, `/audio/message/21`, and `/audio/message/`. No live scan or playback request was triggered during this continuation.


### Pages Production bindings and secret-name check — 2026-12-19 18:15 UTC
Read-only Cloudflare Pages project metadata confirms:
- Production has `SUPABASE_SECRET_KEY` configured as `secret_text`; the secret value was not read or exposed. Production also has `SUPABASE_PUBLISHABLE_KEY` as `secret_text`.
- Production has both `COVERS_BUCKET -> hj-groups-covers` and `MEDIA_CACHE -> hj-groups-media` bindings.
- Preview intentionally has no `SUPABASE_SECRET_KEY` secret; only non-production public settings are present. The production secret was not copied to Preview.
- `HJ_WEB_BACKEND_URL` still appears in the Cloudflare Pages environment configuration, but the current source/CI guard rejects its use in `src/`, `functions/`, and built output. It is a stale configured variable, not evidence of an active runtime dependency. It was not removed because that would be a production configuration mutation.
- This corrects the older historical status paragraphs that said the Production secret or R2 bindings were absent. No secret values were accessed.


### Worker MTProto secret inventory — names only — 2026-12-19 18:16 UTC
Read-only Cloudflare Worker secret inventory confirms these secret names exist: `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, and `TELEGRAM_SESSION`, alongside the existing Bot API and Supabase secrets. No secret values were read, copied, logged, or changed. Secret presence is not proof that the MTProto session is authorized or usable. The only safe verification is an approved authenticated MTProto status/scan operation; none was triggered here because no admin JWT/browser session is available through the connected tools.


### PR #24 branch alignment — 2026-12-19 18:17 UTC
- Retargeted Web PR #24 to current `main` at `5b4ecbed1d9f5e27d4464654c13e01f9659b2d2f`; no code rebase or production change was performed.
- GitHub recomputed the PR as `mergeable=true`, `mergeable_state=clean` on head `a81617d17fb5424df9f6f1bd88667bc6ed275fc4`.
- The head's Quality Check `50521718845` remains PASS.


### Preview E2E shared-database write guard — 2026-12-19 18:18 UTC
- Review of `tests/e2e/admin-health.spec.js` found the earlier Preview browser run clicked `Save All Settings`. Preview uses the same Supabase project as Production, so that QA action upserted the current admin settings and content-access defaults.
- Read-only verification after the run shows the visible settings remain at the established values: site name `HJ GROUPS`, free audio/video limits 10, book limit 50, Ads enabled, shortener enabled (AroLinks primary / Earn4Link fallback), payments disabled, and content-access limits 10/10/50. The row timestamps advanced to the E2E run time. No evidence of a changed setting value was found in these checked fields.
- The test has now been changed on Web PR #25 to intercept both `app_settings` and `content_access_settings` upserts and return a mock success. It still verifies the save UX but cannot write to the shared Supabase database.
- The updated Playwright/Quality Check run is pending. Do not treat the earlier 12-pass result as the final safe QA run until the updated workflow completes.


### Final shared-Supabase-safe Preview E2E rerun — 2026-12-19 18:20 UTC
- Web PR #25 head `ae6c25ddce9dae68e8efbce86fcf14630f17a795` Quality Check `50522594100`: PASS.
- Playwright Preview run `50522594166`: **12 passed, 3 skipped, 0 failed**. Admin dashboard/tabs and settings UX test passed with both Supabase settings upserts intercepted in the browser.
- Post-run read-only check confirms `app_settings.updated_at` remained `2026-12-19 18:01:58.338+00` and `content_access_settings.updated_at` remained `2026-12-19 18:01:58.638+00`; the new E2E run did not write to either production table.
- Three skips remain: TTS (provider intentionally unconfigured), Worker preview CORS (Worker PR #19 not deployed), and real Telegram audio range playback (no source-pinned test media/session verification).


## Section 31 — Cross-platform read-only continuation audit (2026-12-20 IST)

### GitHub and Pages state
- Web repository `main` remains at `5b4ecbed1d9f5e27d4464654c13e01f9659b2d2f`; no Production merge or deployment was performed.
- Web PR #25 UI refresh head `ae6c25ddce9dae68e8efbce86fcf14630f17a795`: Quality Check, Pages Preview and Playwright E2E all PASS; Playwright result is 12 passed, 3 intentionally skipped, 0 failed.
- Web PR #24 selected legacy Telegram linking: Quality Check and Pages Preview PASS. Actual channel authorization, scan, selected import and playback remain NOT VERIFIED.
- Web PR #27 admin XLSX schema correction: Quality Check and Pages Preview PASS. Authenticated XLSX download remains NOT VERIFIED because Preview intentionally lacks the production Supabase secret.
- Worker PR #19 preview CORS and PR #20 already-joined private invite resolution: their current-head verification checks PASS; both remain Draft and undeployed.
- Latest Pages Preview deployment is successful. Canonical Production deployment remains the existing main deployment at commit `5b4ecbed...`.
- Pages Production and Preview are configured with the expected Supabase and R2 bindings; secret values were not read or changed.

### Live Cloudflare configuration — read-only
- `hj-telegram-streaming` is deployed and its Worker settings include the `MEDIA_CACHE` binding to `hj-groups-media`, `STORAGE_CHAT_ID`, and secret bindings for Telegram/MTProto and Supabase. Presence of the session secret binding does NOT prove that the MTProto session is valid or authorized.
- The live R2 lifecycle is correctly configured for the active Worker key namespace: `streaming-cache/` objects expire after 172800 seconds (48 hours). The separate `media/` rule expires after 600 seconds, but the current Worker uses `MEDIA_CACHE_PREFIX = "streaming-cache/"`; therefore that 10-minute rule does not match the current streaming cache keys.
- Current `hj-groups-media` listing has one object under `streaming-cache/`: `streaming-cache/public-catalog-v2.json` (514004 bytes). There are zero objects under the legacy `media/` and `tts/` prefixes. No actual media hot-cache fill or cache hit has been observed.
- The legacy `hj-groups-web-backend` Worker has its workers.dev endpoint disabled. Pages still contains the legacy `HJ_WEB_BACKEND_URL` setting pointing to that endpoint. This needs a call-site/dependency audit before any setting is changed; do not enable or remove it speculatively.

### Supabase — read-only verification
- Project status: `ACTIVE_HEALTHY`.
- `public.episodes`: 951 rows; all 951 have `telegram_message_id`.
- Channel-pinned episodes: 0.
- `public.telegram_source_mappings`: 0 rows.
- `public.streaming_media_sources`: 0 rows.
- No SQL writes, migration, bulk mapping, or media changes were performed.
- Supabase security issue still present: Leaked Password Protection is disabled (warning).

### Current release decision
- **NO-GO for Production cutover.** The automated preview checks are green, but no channel-pinned media exists and live MTProto authorization, scan, selected import, media cache fill, playback/Range/HEAD/seeking and authenticated XLSX download are not verified.
- Keep all PRs Draft and unmerged; do not deploy or modify Production settings, database schema/data, Telegram session, R2 lifecycle, original media or Episode Analytics without the required explicit approval.
- The next safe engineering task is a source-level call-site audit of the legacy `HJ_WEB_BACKEND_URL` dependency, followed by review of the remaining PR set and Phase 5 regression gates. Final MTProto authorization/channel scan still requires the owner at the final stage.


### Section 31 follow-up — legacy backend URL call-site audit (2026-12-20 IST)
- GitHub code search on the current Web `main` for `HJ_WEB_BACKEND_URL` returned only the migration status document, a TTS unit-test fixture, and the Quality Check workflow's source guard.
- The current `functions/` and `src/` source guard explicitly rejects runtime references to `HJ_WEB_BACKEND_URL`; the searched production source therefore has no direct call-site for this legacy Pages variable.
- This makes the Pages `HJ_WEB_BACKEND_URL` variable a removal candidate, but it has NOT been removed: first verify all deployed/preview routes and any dynamically generated references in the complete source/build, then remove only in a separately reviewed configuration change. The old Worker remains disabled.


### Section 31 follow-up — regression gate and PR consolidation audit (2026-12-20 IST)
- Documentation PR #29 head `bbc4d2fd6388c6e80e48a6a7e5234da600f05c5c`: Quality Check `50555608279` completed PASS (dependency audits, lint, production build, unit tests, route smoke, security/startup checks); Cloudflare Pages Preview completed SUCCESS. Supabase Preview was SKIPPED because this docs branch has no Supabase branch. PR remains Draft/open.
- Current Web PR #25, #24, #27 and #26 heads all report successful Quality Check and Cloudflare Preview; #25 additionally has a successful Playwright E2E check. This does not verify live Telegram playback or production-secret-dependent flows.
- PR #20 (Phase 5 E2E branch) is stale: 202 commits ahead and 3 behind current Web main, and its historical E2E run failed 2 tests (12 passed, 1 skipped). The log identifies HTTP 500 from `/api/ads/entitlements` and `/api/shortener/entitlements`, plus a Supabase Google identity authorization 404 in its older Preview. Do not rerun or merge this stale branch as-is; rebase/rebuild it from current main and use the current Preview-safe mocks before considering its E2E gate resolved.
- PR #23 is a superseded test/UI patch whose own description says its overlapping changes are included in PR #25; keep it out of any independent merge sequence.
- PR #16 is an older non-Draft UI-only player/hero change based on an older merge base; the rebased replacement PR #26 contains that scope. Do not merge #16 independently.
- Supabase Security Advisor currently reports one warning: Leaked Password Protection is disabled. This was not changed because it is an Auth policy setting and should be enabled only after owner approval and review of its sign-in/password-reset impact.
- Consolidation recommendation: review #24, #25, #26, #27 and Worker #19/#20 as the current focused set; treat #23, #16 and the old Phase 5 PR #20 as superseded/stale. No PR was merged or closed in this audit.


## Section 32 — December 20 continuation: mapping and deployed Worker verification

### GitHub verification refresh
- Documentation PR #29 latest head `b407a85b93d54ed2d5c7f01a967ab8a1286c96a4`: Quality Check completed PASS, including production dependency audits, lint, build, unit tests, Pages route smoke checks, frontend secret-identifier guard, and source sanity checks.
- Focused Web PRs #24, #25, #26, #27 and Worker PRs #19, #20 remain Draft/open and unmerged. Their latest head Quality Check runs are successful; PR #25 Playwright remains 12 passed, 3 skipped, 0 failed.
- Worker PR #19 and #20 are based directly on current Worker main with no behind commits at the time of comparison. #19 changes only preview CORS workflow/source/tests; #20 changes private invite membership resolution and its tests.
- No merge, Production deployment, secret change, or production setting mutation was performed.

### Supabase live schema and catalog counts — read-only
- Supabase project remains `ACTIVE_HEALTHY`.
- `public.episodes`: 951 rows; all 951 have `telegram_message_id`, `file_url`, and `audio_url`; 0 have a non-empty `telegram_source_peer_id`.
- `public.episodes` schema includes `telegram_source_channel` and `telegram_source_peer_id`; `public.video_episodes` also includes both source identity columns.
- `public.telegram_source_mappings`: 0 rows. `public.streaming_media_sources`: 0 rows.
- No rows, migrations, source mappings, or media objects were written by this audit. Existing episode media URLs and Telegram message IDs remain intact.

### Worker scan-to-mapping path — source review
- Current Worker main source includes the authenticated `/telegram/scan` route. It requires an authenticated Supabase admin, performs the MTProto channel scan, then calls `persistPrivateTelegramSourceMappings` to upsert each scanned message's media kind, canonical peer ID, message ID, account-scoped access hash, and available document metadata into `telegram_source_mappings`.
- The scan response uses `sanitizeTelegramScanMessages` and removes `sourceAccessHash` before returning messages to the browser. Mapping write failures fail the scan rather than returning an apparently successful but unplayable result.
- Worker PR #20's invite-link path checks membership using Telegram's invite-check operation and resolves only an already-joined channel; it does not join the channel automatically. This change is tested but not deployed.
- Worker PR #19 adds strict HTTPS Cloudflare Pages preview-origin CORS support. This change is tested but not deployed.

### Live Cloudflare Worker and R2 — read-only
- Current `hj-telegram-streaming` deployment API reports active deployment `cc146ee9-2891-4c58-a09f-e5365d8f20db`, version `77e55c53-162a-4116-9203-4d8fe2b71a16`, 100% traffic, created 2026-12-19 07:19 UTC.
- Live Worker settings include the `MEDIA_CACHE -> hj-groups-media` binding and secret bindings for Telegram API ID/hash/session, Bot API and Supabase. Secret binding presence is not proof of MTProto session authorization.
- Live R2 listing under `streaming-cache/` contains only `streaming-cache/public-catalog-v2.json` (514004 bytes). There are no media cache objects under that prefix and no objects under `media/`.
- Lifecycle remains `streaming-cache/` = 172800 seconds (48 hours); `media/` = 600 seconds. The Worker cache prefix is `streaming-cache/`, so the 10-minute `media/` rule is not applied to current MTProto media cache keys.
- This is not evidence of a live MTProto scan, media cache fill, cache hit, or playback. The Worker public endpoints were not accessible through the available read-only browser check; no scan or playback request was triggered.

### Release gate
- Production remains **NO-GO** for source-pinned streaming cutover. The production catalog is intact, but source peer IDs and private source mappings are still absent.
- Next required owner-side verification remains a valid MTProto session status and an authorized admin scan of the already-joined source channel. The scan must report saved mappings before a selected legacy episode is linked; then verify real playback, R2 cache fill, GET/HEAD/Range and seeking.
- Keep all focused PRs Draft/unmerged. Do not modify the Telegram session, run a bulk mapping/import, alter Episode Analytics, change R2 lifecycle, or deploy to Production without the required explicit approval.


## Section 33 — December 20 continuation: legacy link regression gate

### Web PR #24 — corrected test and verified preview
- Latest head: `4bfa8b92ffda1e9b04925fcf65552232988880a7`.
- Quality Check run `50580175932`: **PASS**. This run completed dependency audits, lint, production build, all 194 unit tests, Pages route smoke checks, frontend secret-identifier checks, Auth/settings/security sanity, and final source checks.
- The prior head's only failing test was a test-harness assertion: its regular expression over-escaped the dot in `query.select('id')`, and its source-range delimiter searched for a literal backslash-n rather than a newline. Both test assertions were corrected; application code was not weakened to satisfy the test.
- Cloudflare Pages Preview for the latest head completed successfully: `https://6d861900.hj-groups-web.pages.dev`.
- PR #24 remains Draft/open and mergeable. No production deployment, merge, database write, or live Telegram scan was performed.

### Focused PR verification refresh
- Web PR #25 UI refresh: Quality Check `50522594100` PASS; Playwright `50522594166` PASS (12 passed, 3 skipped, 0 failed).
- Web PR #26 featured-story/player fixes: Quality Check `50520370729` PASS.
- Web PR #27 Admin XLSX schema query correction: Quality Check `50520273060` PASS; authenticated XLSX download remains NOT VERIFIED.
- Worker PR #19 preview CORS: verification runs `50516970795`, `50516970831`, and `50516970820` PASS.
- Worker PR #20 private invite membership resolution: verification runs `50518012966` and `50518012849` PASS.
- These PRs remain Draft/open and unmerged. Worker PR #19/#20 are not deployed to the live Worker.

### Older Worker PR disposition
- Worker PR #11 (Phase 1 feasibility docs): 3 commits ahead / 3 behind current Worker main; GitHub reports diverged and not mergeable.
- Worker PR #12 (Phase 2 proof): 24 commits ahead / 3 behind current Worker main; GitHub reports diverged and not mergeable.
- Worker PR #13 (Phase 3 Admin Scan + Add): 104 commits ahead / 3 behind current Worker main; its base is the old PR #12 branch rather than current main. Do not merge these historical branches as-is; current live Worker main already contains the scan-to-private-mapping implementation, while the current focused deltas are PR #19 and #20.
- No stale PR was merged, force-pushed, or closed.

### Release boundary unchanged
- Production remains **NO-GO** for source-pinned streaming cutover. The 951 legacy episode rows remain unpinned; source mapping tables remain empty.
- MTProto authorization, already-joined channel scan, selected episode link, real GET/HEAD/Range/seeking playback, R2 media cache fill/hit, and authenticated XLSX download remain NOT VERIFIED.
- No production deploy, schema/data write, bulk mapping, Telegram session change, original media deletion, R2 lifecycle change, or Episode Analytics change was performed.


## Section 34 — December 20 continuation: Worker cache regression and Files boundary

### Streaming Worker source/test audit — current main, read-only
- Current Worker main commit remains `1c534088e501a3e5540a7a3de5d2041957fd66f3`; no Worker source changes were made in this continuation.
- `cloudflare-worker/src/pure.js` defines the active media cache namespace as `streaming-cache/`, and the production R2 lifecycle for that prefix remains 172800 seconds (48 hours).
- Current Worker `streaming.test.js` contains 40 named test cases. Coverage includes:
  - R2 MISS → Telegram fetch → atomic R2 write → HIT;
  - Range/seek, HEAD and unsatisfiable 416 behavior;
  - chunk boundary and final-chunk ranges;
  - source-pinned MTProto R2 fill, validated cache hits, and HEAD without an MTProto session;
  - stale Telegram document identity, size and media-type validation;
  - cache-fill failure cleanup and concurrent miss coalescing;
  - entitlement enforcement and protected ticket binding to the original source peer.
- These are mocked/unit integration tests. They do not establish that the production MTProto session is authorized, that a real channel scan has run, or that a real Telegram file has been cached and played. Live R2 media objects and source mappings remain absent as recorded above.

### HJ-GROUPS-OF-FILES maintenance boundary — read-only
- Main workflow `.github/workflows/telegram-maintenance.yml` is manual `workflow_dispatch` only; there is no cron schedule. Its legacy compression queue input defaults to `0`.
- The workflow checks required secrets before checkout or media-tool installation; if configuration is absent it exits as intentionally idle. No workflow was dispatched during this continuation.
- Files PR #9 remains Draft/open and diverged from current main (1 commit ahead, 4 behind); it contains only a status-document change. No rebase, merge, force-push, or workflow dispatch was performed.
- HJ-GROUPS-OF-FILES remains independent maintenance tooling and is not a website/Worker runtime dependency. No Telegram media, session, Supabase data, or R2 objects were changed.

### Current release boundary
- Automated Worker tests validate the intended cache and range behavior at code level, but production playback is still NOT VERIFIED.
- Keep all implementation PRs Draft/unmerged. The only remaining path to live streaming proof is the owner-authorized MTProto session/channel scan and one explicitly selected episode link, followed by actual playback/cache verification. No bulk operation is permitted.


## Section 35 — December 20 continuation: focused PR release-readiness checkpoint

### Current focused PR heads and CI
- Web PR #24 legacy Telegram linking: head `4bfa8b92ffda1e9b04925fcf65552232988880a7`; Quality Check `50580175932` PASS; mergeable against current `main`; Draft/open.
- Web PR #25 website/Admin UI refresh: head `ae6c25ddce9dae68e8efbce86fcf14630f17a795`; Quality Check `50522594100` PASS; Playwright `50522594166` PASS (12 passed, 3 skipped, 0 failed); mergeable; Draft/open.
- Web PR #26 featured story/player minimize: head `20b7b83b9a9bde0c356c69db9229a26072b86642`; Quality Check `50520370729` PASS; mergeable; Draft/open.
- Web PR #27 Admin XLSX video-episode schema correction: head `191a6b069627df4d2403a40c77d85bf82349e4e4`; Quality Check `50520273060` PASS; mergeable; Draft/open. Authenticated production XLSX download is still NOT VERIFIED.
- Web PR #29 migration/status documentation: head `d285374a1edd58827531d83b4b93356888497a9d`; Quality Check `50583379698` PASS; mergeable; Draft/open.
- Worker PR #19 preview CORS: head `8b86f233bb461bd1bd6c082f990f68595adb1258`; Worker verification, streaming verification and Teleproto bundle proof all PASS; mergeable; Draft/open; deploy job skipped.
- Worker PR #20 already-joined private invite resolution: head `ad398172735651f5d1c1d13e9d2d505a5391861b`; Worker verification and Teleproto bundle proof PASS; mergeable; Draft/open.

### Release-readiness decision
- The seven focused PRs above have no currently reported failing required checks and GitHub reports each mergeable against its base. This is code/CI readiness only, not production acceptance.
- Keep the PRs Draft and unmerged until the owner reviews and explicitly approves the release sequence. Do not deploy Worker PR #19/#20 or any website changes to production before approval.
- PR #27's authenticated XLSX download remains a post-approval production verification item. PR #24's live Telegram scan, selected legacy link and playback remain gated by authorized MTProto session and channel membership.
- Production main and live Worker remain unchanged by this checkpoint. No database writes, bulk mapping, Telegram session change, media deletion, R2 lifecycle change, or Episode Analytics change was performed.


## 2026-12-20 playback protection and regression audit addendum

### Owner-requested playback protection — implemented in Draft PRs, NOT deployed

The earlier architecture note in Section 4 that excluded listener/heartbeat Durable Objects is superseded only for the new owner-requested abuse/session guard. The media delivery architecture remains Cloudflare Worker + Telegram source + private R2 hot cache; Durable Objects are used only for coordination and short-lived abuse/session state.

- Streaming Worker PR #21: https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/pull/21
- HJ Web PR #32: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/32
- Maximum five active playback sessions per Cloudflare-observed public IP.
- One active slot per browser/device identity; expired leases are cleaned first. If a session has had no heartbeat for at least 100 seconds, the oldest such idle lease is evicted for a sixth session; if all five are live, the sixth receives HTTP 429 with a retry window up to 120 seconds.
- 45-second client heartbeat; 120-second session lease for mobile background-timer tolerance; session end releases immediately.
- Device-only 60-second cooldown for five invalid ticket/session attempts per minute, 15 playback starts per minute, or media request bursts.
- Actual media GET/HEAD/Range request guard uses the client device identity query parameter. Thresholds: 180 audio/video requests or 360 document requests per 60 seconds; the offending device alone is cooled down.
- SQLite-backed Durable Object coordinates cross-isolate R2 cache fills. Lock leases renew every 120 seconds while a fill is active; waiters use exponential-backoff R2 HEAD polling rather than rapid 250ms polling.
- Cache/origin log events include lock wait/acquire/renew/release and Telegram origin fetch start/completion.
- Private media response policy remains `private, no-store`; no public CDN caching of premium/VIP media.

### Verification state

- Streaming Worker latest head `ce812521cbe1fdfa253d855f0f5ab7222f6c6e3b`: Verify and Deploy workflow #67 completed SUCCESS; Verify streaming server #439 completed SUCCESS; MTProto Worker proof #50 completed SUCCESS. Worker integration suite: 69 passed, 0 failed, including actual media-route cooldown, idle-session eviction, five-session cap, cache-lock renewal, PDF/EPUB MIME and real EPUB streaming. Dependency audit, containerless source guard and Wrangler dry-run all passed. Production deploy job was SKIPPED because this is a Draft PR.
- HJ Web latest head `08daf1512033360c9da29607995fe6faf32481e3`: Quality Check #1648 completed SUCCESS; lint, production build, dependency audits, Pages route smoke tests and all 212 unit tests passed (212 passed, 0 failed).
- Playwright Website Health #1205 completed SUCCESS on the PR #32 Cloudflare Preview: 13 passed, 2 skipped, 0 failed. Browser diagnostics: 0 console errors, 0 page errors, 0 failed requests and 0 bad responses. The two intentional skips are TTS (disabled/unconfigured) and preview-to-Worker CORS preflight (separate Worker deployment dependency). Episode 951 playback and latest-episode ordering checks now pass.
- GitHub inline review threads/review submissions on PR #21 and PR #32: none observed at this checkpoint.
- Both PRs remain Draft and unmerged. No production deployment was performed.

### Document preview limitation

- Worker MIME inference and private mapping support include PDF (`application/pdf`) and EPUB (`application/epub+zip`).
- The current database audit found zero book records and zero document source mappings; therefore real Telegram PDF/EPUB scan/import/playback remains NOT VERIFIED.
- Protected PDF/EPUB preview derivatives are not configured. The client now fails clearly rather than requesting an unsupported preview route; the Worker returns `DOCUMENT_PREVIEW_NOT_CONFIGURED` (501) rather than exposing the complete protected source document. Full protected books still require the secure media-ticket path.
- Do not mark protected book free-preview functionality complete until a sanitized preview derivative and its authorization path are implemented and tested.

### Remaining owner-side storage cleanup

Two unreferenced Supabase Storage test objects remain in bucket `audio` (metadata query reconfirmed 2026-12-20):
- `1/episode-1-1787929478633.m4a` — 23,161,001 bytes
- `story-unassigned/1788253058402-Ep-605----.m4a` — 23,161,001 bytes

The current Supabase connector exposes SQL/database actions but no Storage object-delete operation. Do not delete rows directly from `storage.objects`; that is not a safe substitute for the Storage API. Owner must delete exactly these two objects through Supabase Dashboard → Storage → audio. Telegram originals remain untouched.

### Free-plan budget

Cloudflare's current official Durable Objects Free allocation is 100,000 DO requests/day, 100,000 SQL rows written/day, 5 million rows read/day and 5 GB total SQLite storage. Media-request rate tracking writes one DO row per identified media request, in addition to listener heartbeats and cache coordination; monitor usage after rollout:
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/

Strict five-per-public-IP enforcement can affect unrelated subscribers behind carrier-grade NAT/shared Wi-Fi. This is an explicit trade-off in the requested IP-wide cap; device cooldown remains isolated.

### Preservation

- Production merge/deploy: NO.
- Episode Analytics: untouched.
- 952 episodes and existing Telegram mappings: untouched.
- Telegram originals, Supabase records and R2 lifecycle rules: untouched.
- MTProto session: untouched.


### Production deployment cross-check — 2026-12-20

Cloudflare API read-only deployment inventory confirms the Draft PR branches have not changed Production:
- Pages Production latest: deployment `c389a308-3244-40ea-963e-3981b693d494`, created `2026-12-20T07:34:19Z`, commit `ed110f7edb5c882c28d17c124a8db98ad040578b`, status success.
- Streaming Worker latest deployment before this audit: deployment `0c2962c4-cf9f-49d5-a035-ff8eed663d7d`, created `2026-12-20T05:56:12Z`, version `f668e9e8-96e6-4ae9-88ad-b6115cc426fd`.
- Both PR heads were updated after those production deployments. The Worker PR deploy job remained skipped; the Web PR has no production deploy step.
- Production aliases remain unchanged. No production rollout was initiated by this audit.


## 2026-12-23 continuation — live-state correction (supersedes stale historical counts above)

This addendum records the latest verified state and supersedes earlier historical statements in this file wherever they conflict. Historical sections are retained as audit history, not current production truth.

### Current website and data evidence
- Website production URL: https://hj-groups-web.pages.dev
- Current verified HJ-GROUPS-WEB main commit at this checkpoint: `075f8b0fbc0415e472c46b04920545c325160db8`.
- Supabase project status: `ACTIVE_HEALTHY`.
- Read-only live SQL audit: `public.episodes` contains 950 rows.
- Read-only live SQL audit: `public.telegram_source_mappings` contains 1,150 rows and 1,150 distinct Telegram message IDs, all for one source peer and audio media.
- Join audit: all 950 episode rows have a Telegram message ID, match a `telegram_source_mappings` row, and have a pinned `telegram_source_peer_id`. This supersedes old statements that episode mappings were empty or all episodes remained unpinned.
- Video episode rows and video source mappings were not present in the latest audit; real video import/playback remains unverified. Real PDF/EPUB book import/playback also remains unverified.

### Streaming Worker and playback evidence
- Streaming Worker production URL: https://hj-telegram-streaming.hilalaha1233203.workers.dev
- Diagnostic Worker PR #28 is merged and deployed. Production deployment ID: `4d8c82d2-fedd-4cc5-9e4c-18e09fcbe2b8`; deployed version: `6483e9a6-52bb-489c-bf05-a8cdae1cbf25`; traffic allocation: 100%.
- The latest owner-reported episode switch test (801 → 820) showed a short loading/issue indication, then playback resumed continuously. This is partial functional evidence, not a smooth-switch acceptance pass.
- The diagnostic trace for Telegram message 984 recorded MTProto connect 520 ms, authorization 213 ms, source-message lookup 311 ms, message found, and direct stream start. The trace did not show a connect/auth/source-lookup failure. The remaining short player delay/notification is not yet isolated to a specific browser media event; do not apply a speculative playback behavior change.
- Protected playback has succeeded in a prior single-episode test, but full production GET/HEAD/Range/seek and cold-cache/R2-hit acceptance remains pending.

### Current release and PR boundary
- No production merge or deployment is authorized by this documentation update.
- Web PR #53 (Android native Telegram share chooser) is open, Ready for Review, mergeable, and has passing Quality Check run `51250090980` and Playwright Website Health run `51250091026` on head `11c0e4d6a9ff24d2def5b4cdb38b2092a71c8d23`. It is not merged or deployed to production.
- Web PR #48 remains Draft and is not mergeable against the current main. It contains overlapping Content Studio routing work already partly delivered by merged PR #52; re-audit and isolate only still-needed admin/report/scan-origin changes before considering it further.
- Older stacked Phase PRs must not be merged as-is. No PR merge or production deployment is performed by this addendum.
- Remaining live acceptance items: authenticated Admin Security Monitor scan; Admin Reports XLSX download; player 801 → 820 switch UX/event isolation; real Worker GET/HEAD/Range/seeking and R2 cold-miss/hit verification; optional video/book source verification.
- Supabase Security Advisor's latest reported warning: leaked-password protection is disabled. TTS, Web Push and Cashfree remain optional/unconfigured; do not treat them as launch blockers unless those features are explicitly enabled.

### Preservation
- Episode Analytics unchanged.
- No Telegram session regeneration or credential changes.
- No bulk mapping/import/migration, no deletion of Telegram originals, Supabase Storage objects, or R2 objects.
- No schema/data writes or production configuration changes were performed for this addendum.


## 2026-12-23 follow-up — post-PR #53 deployment and current checks

This follow-up supersedes the PR-state and migration-status details in the earlier 2026-12-23 addendum where they conflict.

### PR #53 and production Pages
- PR #53, Android native Telegram support-report share chooser, was squash-merged after explicit owner approval.
- Merge commit: `50372b9cf97d476467f16282a57b886d8e09659c`.
- Cloudflare Pages check for the merge commit: **SUCCESS**; production build/deployment ID `22021bdb-80c1-4f82-a8d6-9a23d913fe0c`.
- Verify, patch and repair GitHub workflows passed. The main-branch Playwright Website Health run `51274969732` was still running at the time of this update; do not mark the E2E suite passed until it completes.
- PR #53 changed only the Android support-report share flow. It did not change backend, Supabase, streaming, media, Episode Analytics, or production secrets.

### Current follow-up PRs
- PR #54 is this documentation-only correction; it remains open and must not be merged without owner approval.
- PR #55 is the safe Cloudflare Pages XLSX export error-guidance change. Quality Check passed; Playwright was skipped. It remains Draft and unmerged.
- PR #56 adds failure-time protected-playback diagnostics to Playwright. Quality Check passed and its Cloudflare preview deployed successfully; its production E2E check is intentionally skipped to avoid extra live Telegram/MTProto egress. It remains open and unmerged.
- No production playback smoke test was dispatched from these PRs.

### Supabase migration history — current read-only reconciliation
- The live Supabase migration history includes Phase 3 `20261217093720_phase3_telegram_source_mapping` and Phase 4 `20261218124022_phase4_mtproto_r2_metadata`; both are recorded in the current production migration list.
- The repository currently contains the Phase 3 and Phase 4 migration files with those exact versions.
- The Supabase Preview check still reports: `Remote migration versions not found in local migrations directory.`
- Earlier Analytics and streaming migration history contains version IDs that do not map one-to-one to current filenames (including historical Analytics versions and four 20261008 streaming-source versions while the current repository has consolidated/renamed migration files). This is migration-history drift, not evidence that the live Phase 3/4 schema is absent.
- Supabase branch status currently reports `MIGRATIONS_FAILED`. Do not reset, rebase, repair migration history, create empty placeholder migrations, or apply DDL as a workaround without first mapping every remote version to its exact historical SQL and reviewing the preview workflow.
- No production schema or data write was performed during this follow-up.

### Current production preservation and acceptance boundary
- Existing read-only checks still show 950 episode rows and 1,150 Telegram source mappings; 950/950 episodes are joined to a mapping and have a pinned source peer.
- Do not regenerate the Telegram session, alter Episode Analytics, bulk-map/re-upload the catalog, or delete original Telegram media or Supabase Storage objects.
- Protected playback 801 → 820 remains partially successful by owner report but is not a smooth-switch acceptance pass. The diagnostic trace shows MTProto connect/auth/message lookup succeeded; the remaining player delay/notification is not isolated.
- Admin Reports XLSX download, authenticated Admin scan, full playback Range/seek/cold-cache acceptance, and real video/book import/playback remain outstanding.
- Supabase Security Advisor still reports leaked-password protection disabled. No auth behavior setting was changed.

Date: 2026-12-23


## 2026-12-23 final continuation — PR #56 merge and main health verification

This addendum supersedes the earlier PR #53/#56 and main workflow states above.

- PR #56 (protected playback readiness diagnostics) was squash-merged after explicit owner approval.
- Merge commit: `eeca85589b795fa93a09025ef119299069b848d0`; main now points to this commit at this checkpoint.
- Main-branch Quality Check run `51300560299`: SUCCESS.
- Main-branch content sync run `51300560291`: SUCCESS.
- Main-branch app export repair run `51300560414`: SUCCESS.
- Main-branch Playwright Website Health run `51300560413`: SUCCESS; job step “Run public website health scan” completed successfully.
- PR #56 is closed/merged. It changes only `tests/e2e/player-autoplay-regression.spec.js`, adding safe media state and last-event diagnostics when readiness times out. It does not change player runtime behavior and is not a playback fix.
- PR #55 remains Draft/open, Quality Check SUCCESS, Playwright skipped. Its Pages XLSX error-message change has a successful Cloudflare preview deployment; authenticated Admin XLSX download remains unverified.
- PR #54 remains Draft/open, documentation-only, with its latest Quality Check SUCCESS. Its status text is historical and must be reconciled with this addendum before any review/merge.
- The reported 801 → 820 switch still resumes after a short loading/issue indication. This remains partial owner-reported evidence, not a smooth-switch acceptance pass. No extra live Telegram/MTProto playback smoke was dispatched.
- Production Pages URL remains https://hj-groups-web.pages.dev. A successful main Playwright health scan is not equivalent to full protected media, admin, book/video, or migration acceptance.

Preservation remains unchanged: no Episode Analytics changes, no Telegram session regeneration, no bulk catalog migration, no original Telegram media deletion, and no Supabase/R2 data writes from this documentation update.

Date: 2026-12-23


## 2026-12-23 continuation — refreshed GitHub state after PR #56

This section supersedes conflicting PR and main-branch checkpoints above.

### Main and verified workflows
- Git ref refs/heads/main was read directly; current main SHA is eeca85589b795fa93a09025ef119299069b848d0.
- Main push workflows on that exact SHA: Quality Check SUCCESS; Fix content sync SUCCESS; Repair App default export SUCCESS; HJ GROUPS Playwright Website Health SUCCESS.
- The Playwright result is the public website health workflow. It does not establish authenticated admin, protected-media range/seek, or book/video acceptance.

### Current HJ-GROUPS-WEB PR state
- PR #53 (Android native Telegram share chooser) is CLOSED/MERGED. Merge commit 50372b9cf97d476467f16282a57b886d8e09659c. Its earlier open/unmerged statement is historical only.
- PR #56 (protected playback readiness diagnostics) is CLOSED/MERGED. Merge commit eeca85589b795fa93a09025ef119299069b848d0. It adds test diagnostics only; it is not a playback runtime fix.
- PR #54 (this status-document correction) remains Draft/open; latest head 296ed12ba700878352532a8229a8b03f8104f7bd; Quality Check SUCCESS. It is mergeable according to GitHub, but no merge is authorized.
- PR #55 (safe Pages XLSX error guidance) remains Draft/open; head df45509a22ba4c01249376ad7cea92f03d917cd8; Quality Check SUCCESS; Playwright Website Health SKIPPED. Preview deployment succeeded at https://9508787e.hj-groups-web.pages.dev. This validates the preview build, not the authenticated XLSX download.
- PR #48 remains Draft/open and not mergeable; it is a 32-commit stacked branch with overlapping Content Studio changes. Do not merge as-is or duplicate changes already on main.
- PR #39 remains a Draft documentation/health-monitoring plan; no runtime incident ingestion or admin incident inbox is implemented by that document.

### Other repositories
- HJ-Telegram-Streaming PR #25 remains Draft/open and mergeable. Its Worker verification workflows pass. The production MTProto smoke is manual opt-in only and remains unrun; it would incur live Telegram egress. No approval to dispatch it is recorded.
- HJ-GROUPS-OF-FILES PR #9 remains Draft/open and not mergeable; it is a documentation-only runtime-independence audit. Files remains independent maintenance tooling, not website runtime.

### Outstanding acceptance — unchanged
- Authenticated Admin Security Monitor scan and Admin Reports XLSX download.
- Smooth 801 → 820 player transition: owner reports playback resumes after a short loading/issue indication; no clean-switch pass is claimed.
- Production Worker GET/HEAD/Range/seek and R2 cold-miss/hit verification.
- Real video and PDF/EPUB import/playback.
- Supabase migration-history reconciliation and leaked-password protection warning review.

### Preservation and release boundary
- No production merge/deploy or live Telegram smoke was performed by this update.
- No Supabase schema/data writes, Telegram session regeneration, bulk episode migration, original media deletion, R2 object deletion, or Episode Analytics changes.
- Keep PRs Draft until the remaining checks are independently evidenced and the owner approves the relevant release action.

Date: 2026-12-23


## 2026-12-23 continuation — Pages Admin XLSX environment audit

Read-only Cloudflare Pages project configuration was inspected for project `hj-groups-web`:
- Production deployment configuration lists `SUPABASE_SECRET_KEY` as a `secret_text` binding, along with `SUPABASE_PUBLISHABLE_KEY`. Secret values were not retrieved or exposed.
- Preview configuration does not list `SUPABASE_SECRET_KEY`; it has the publishable key and public Supabase URL only. This is consistent with preview intentionally not having server-side export credentials.
- PR #55 Playwright Website Health run `51252224791` was SKIPPED. The test source requires `E2E_ADMIN_EMAIL` and `E2E_ADMIN_PASSWORD`; without them, the authenticated admin navigation/export test skips. Therefore its XLSX download assertion has not run.
- PR #55 Quality Check run `51252224752` is SUCCESS. Its Cloudflare preview is not proof of authenticated export behavior.
- The production export handler checks for a server secret and bearer token, verifies the user as admin, reads the export datasets, and returns XLSX bytes. The handler catches internal errors and returns a generic 500; no production authenticated request was made in this audit.

### Next acceptance gate
- A real authenticated Admin test account and corresponding GitHub Actions secrets are required to enable the authenticated Playwright test. Do not put credentials in repository files or PR comments.
- Preview cannot prove the export route unless a separately controlled preview secret is configured; do not copy production secrets into Preview merely to make the test pass.
- Production XLSX acceptance remains pending until an authorized admin session downloads and opens the generated workbook successfully.

No secret values were read, changed, or copied. No production deployment, database write, user export, or Episode Analytics change was performed.

Date: 2026-12-23


## 2026-12-27 continuation — VIP episode-range release

This addendum records the release state after PR #75 and supersedes earlier PR #75/deployment statements where they conflict.

### PR #75 — VIP episode-range input
- PR #75, `fix(admin): accept episode ranges in temporary grants`, is CLOSED/MERGED.
- Head SHA: `3834ce954542e3a2ae7bd0bae85f8a24e1eef746`.
- Squash merge commit: `117559fd8c4e6af01fca7ad3e62da27e3471abd7`.
- The helper accepts comma-separated individual episode numbers and inclusive ranges (for example `1, 4, 1101-1110`), expands ranges, deduplicates and sorts the result, and caps a grant at 200 selected episodes.
- Validation rejects empty, malformed, descending, non-positive/non-integer, and over-limit input.
- Quality Check run #2030: SUCCESS. The authenticated Playwright Website Health run #1583 was SKIPPED because admin E2E credentials were not configured; actual authenticated grant/revoke/expiry/re-grant remains owner-side acceptance.

### Cloudflare Pages Production deployment
- Production deployment ID: `2614ed65-b867-42a7-8ac6-610107da01c6`.
- Deployment URL: https://2614ed65.hj-groups-web.pages.dev
- Commit: `117559fd8c4e6af01fca7ad3e62da27e3471abd7`.
- Build stage: SUCCESS; deploy stage: SUCCESS.

### Main-branch workflow checks for the release commit
- Quality Check run #2031: SUCCESS.
- Fix content sync run #1192: SUCCESS.
- Repair App default export run #1077: SUCCESS.
- HJ GROUPS Playwright Website Health run #1584 was IN_PROGRESS at the time this addendum was prepared. Do not mark it passed until its final conclusion is SUCCESS.

### Outstanding acceptance — unchanged unless independently verified
- Admin VIP exact Story/Book selection, range grant, expiry timer, revoke, and re-grant need a real authenticated admin/device test.
- Authenticated Admin Security Monitor scan and Admin Reports XLSX download remain pending; no admin credentials are stored in repository files or chat.
- Smooth player transition (Episode 801 → 820), persistent player/back/refresh behavior, production Worker GET/HEAD/Range/seek, and R2 cold-miss/hit remain pending full owner/device acceptance.
- Real PDF/EPUB and video import/playback remain unverified.
- Supabase migration-history drift and leaked-password protection warning remain review items; no migration reset, placeholder migration, auth-policy change, or production DDL was performed.

### Preservation
- Episode Analytics unchanged.
- No Telegram session regeneration, bulk catalog migration, original Telegram media deletion, Supabase Storage deletion, R2 deletion, or live MTProto/R2 cache-warming test was performed for this release.
- No Supabase schema/data write was performed.

Date: 2026-12-27


### 2026-12-27 workflow completion follow-up
- Main-branch Playwright Website Health run #1584 (run ID `52009086482`) completed after the preceding checkpoint.
- Job `e2e`: SUCCESS. Step `Run public website health scan`: SUCCESS.
- This is a public website health scan only; it does not verify authenticated Admin workflows, protected media playback, range/seek behavior, or real book/video imports.

Date: 2026-12-27


## 2026-12-27 continuation — VIP player countdown and Account Inbox request

### PR #77 — VIP countdown in the player
- PR #77, `feat(player): show remaining VIP access time in audio and video player`, is OPEN/DRAFT and mergeable.
- Branch: `feat/vip-player-countdown-20261227`.
- Head SHA: `5d68f7bd9c82364fce2d2052879771a341a0b095`.
- The mini-player and full player display the effective VIP entitlement timer for the current audio/video item, including global VIP grants, scoped content grants, selected episodes and inclusive episode ranges.
- Lifetime global VIP grants display `LIFETIME`; timed grants display a live HH:MM:SS countdown. The client turns off a timed global VIP entitlement when its server-provided expiry is reached.
- Quality Check run #2034: SUCCESS (lint, production build, unit tests, Pages route smoke checks and source sanity checks).
- Playwright Website Health run #1585: SKIPPED because authenticated E2E secrets are unavailable. Actual timed/lifetime grant display remains pending device acceptance.
- No production merge or deployment. No Supabase schema/data changes, Telegram/MTProto, R2, or Episode Analytics changes.

### Account Inbox — requested, not implemented yet
- User requested an Account Inbox for every account, with login-time unread notifications and persistent message history.
- Admin VIP grant remarks should be visible to the target user as the reason for access; internal admin audit details must remain separate.
- Current VIP grant tables store admin notes, and the existing Admin Notification Center sends Web Push, but no persistent user inbox table/API/UI was found in the current application paths.
- Implementation requires a new RLS-protected inbox table, authenticated user read/mark-read endpoints, admin-side grant/announcement delivery, and Account Inbox UI.
- No schema migration or production database change was attempted. The existing Supabase migration-history drift remains unresolved; do not reset or patch migration history or apply production DDL as a shortcut.

### Preservation
- PR #76 remains Draft/open; no merge or production deployment is authorized by this documentation update.
- Episode Analytics unchanged; Telegram session and originals untouched; no bulk episode migration or R2 cache warming.

Date: 2026-12-27


## 2026-12-27 continuation — Account Inbox Draft PR

### PR #78 — persistent Account Inbox and VIP grant messages
- PR #78, `feat(account): add persistent user inbox and VIP grant messages`, is OPEN/DRAFT and mergeable.
- Branch: `feat/account-inbox-vip-remarks-20261227`.
- Head SHA: `2f8936aa0c8fa2ed921baa34119b30e489f04463`.
- Adds a private `user_inbox_messages` table migration with service-role-only access, authenticated user-scoped inbox reads/mark-read, and 50-message pagination.
- Adds Account Inbox UI, unread login notice, older-message loading, and Admin all-user announcement composer (bounded to 5,000 registered non-anonymous accounts, batched writes).
- VIP / temporary content grant and revoke actions create user-visible inbox messages. The Admin grant reason field is explicitly labeled as visible to the target user.
- Quality Check run #2040: SUCCESS (lint, production build, unit tests, Pages route smoke tests and source sanity checks).
- Playwright Website Health run #1590: SKIPPED because authenticated E2E secrets are unavailable.
- Migration is Draft-only and has NOT been applied. Production deployment and user-wide announcement sends have NOT been performed.
- Supabase migration-history drift remains unresolved; map the full remote migration ledger before applying any new migration.

### Outstanding acceptance
- Authenticated user login notice, Account Inbox read/mark-read, VIP reason delivery, range access/revoke notices, and Admin announcement need real device/admin-session acceptance.
- Migration apply and production deployment remain blocked pending migration-history reconciliation and explicit owner approval.

Date: 2026-12-27


## 2026-12-27 continuation — Episode 1002 playback incident triage

### Exact support report
- Story: `கி. பி 2500` (`tg-story-3`); episode 1002; Supabase episode row ID 1411.
- Telegram message ID: 1568; source peer ID: `-1004407564857`; route: `/audio/message/1568`.
- Browser: Android 14 / Chrome 159; online.
- Playback failure: seeking at 585.2 seconds; duration 767.77 seconds; buffered to 582.77 seconds.
- Browser error: `PipelineStatus::PIPELINE_ERROR_READ: FFmpegDemuxer: data source error` (media error code 2).
- Report timestamp: `2026-12-26T05:02:34.182Z` UTC.
- Original report did not include Worker request ID, playback trace ID, `hj_trace_id`, response status/headers, or source document/file metadata.

### Deployed Worker source review (read-only)
- Inspected the currently deployed `hj-telegram-streaming` Worker bundle; no source mutation or deployment was made.
- The source-pinned direct path resolves the original Telegram message using MTProto, then uses `iterDownload` with a 1 MiB-aligned offset to serve the requested HTTP byte range.
- It emits `mtproto_direct_stream_started`, `mtproto_direct_stream_completed`, and `mtproto_direct_stream_failed` events. If Telegram's iterator ends before the requested range is complete, the response stream errors; this is consistent with the browser's generic media read error, but is not proof that this happened for message 1568.
- When complete source-document metadata is present, the Worker uses its MTProto-to-R2 path instead of direct streaming. The support report did not capture enough metadata to identify which branch served the failed request.
- Worker Observability settings currently show logs enabled, persisted, and 100% head sampling. A narrow historical query around the report timestamp did not return a matching message-1568 Worker event. Therefore no confirmed Worker-side root cause or status can be assigned from the available historical record.
- A separate same-path request appears in invocation metadata later, but it is not the report-time request and does not prove the original failure was resolved.

### Triage conclusion / safety
- Root cause remains UNCONFIRMED; no playback fix is claimed.
- Current application source attaches `hj_trace_id` to the media URL, and the support report allowlist preserves `playbackTraceId` and Worker request ID. The original report predates the diagnostics improvements and lacked those correlation values.
- No live playback/range request, MTProto download, R2 cache write/warm, Supabase query/write, or production code change was performed during this triage.
- Next reproduction should capture the Worker request ID and playback trace ID from the support report so the exact invocation can be correlated before changing the streaming implementation.

Date: 2026-12-27

## 2026-12-27 read-only Supabase migration ledger refresh

A fresh read-only Supabase migration-list call against project yajkfglagnyvenddyvok returned **39 remote migration entries**. This confirms the earlier 2026-12-16 audit statement that Phase 3/4 were absent is historical and superseded by the 2026-12-19 correction: the live ledger includes both Phase 3 and Phase 4, plus the later temporary content-access grant migrations.

Remote ledger (version + name):
- 20260828125241 telegram_content
- 20260923152212 add_ad_unlock_duration_setting
- 20260923152814 optimize_admin_rls_policies
- 20260926145837 remove_anonymous_media_upload_policies
- 20260929172637 add_cashfree_payment_orders
- 20260929172719 add_purchase_idempotency_index
- 20260929173013 lock_purchase_writes_to_payment_server
- 20261001112750 episode_range_ads_unlock
- 20261001113000 telegram_episode_idempotency
- 20261001183626 add_user_activity_analytics
- 20261001183911 refine_analytics_aggregates
- 20261001184142 lock_analytics_rpc_to_service_role
- 20261001184202 add_analytics_content_indexes
- 20261001184222 finalize_analytics_service_role_rpc
- 20261001184715 grant_analytics_select_for_rls
- 20261002023541 analytics_story_aggregation_from_episode_relationship
- 20261002105751 content_status_for_catalogue_items
- 20261003043756 separate_rewarded_and_shortener_user_counts
- 20261003044013 user_activity_actual_unlock_counts
- 20261003045148 link_analytics_sessions_to_accounts
- 20261003045204 show_known_account_for_visitor_analytics
- 20261003062059 harden_admin_role_authorization
- 20261003062306 lock_analytics_session_link_writes
- 20261003081544 security_monitoring_v2
- 20261003082028 analytics_timeline_grouping
- 20261003231259 exclude_admin_test_analytics
- 20261004043525 user_vip_grants
- 20261005122222 grant_analytics_session_link_insert
- 20261007164551 harden_internal_push_dispatch_rls
- 20261008105419 create_streaming_media_sources
- 20261008105514 add_streaming_media_sources_service_role_policy
- 20261008105641 prepare_streaming_media_sources_for_derivatives
- 20261008105742 add_streaming_media_sources_assembled_size
- 20261204031024 streaming_media_upload_idempotency
- 20261204031511 phase5v_dispatch_state_lockdown
- 20261217093720 phase3_telegram_source_mapping
- 20261218124022 phase4_mtproto_r2_metadata
- 20261225075349 user_content_access_grants
- 20261225105853 expand_temporary_access_grants

Repository search confirms exact local SQL filenames for several critical entries, including:
- supabase/migrations/20261217093720_phase3_telegram_source_mapping.sql
- supabase/migrations/20261218124022_phase4_mtproto_r2_metadata.sql
- supabase/migrations/20261225075349_user_content_access_grants.sql
- supabase/migrations/20261225105853_expand_temporary_access_grants.sql
- supabase/migrations/20261004030000_user_vip_grants.sql (the local filename version differs from the remote ledger version 20261004043525).

The Supabase Preview migration check still reports remote versions not found in the local migrations directory. Therefore the remote ledger is now captured, but full local-file-to-remote-version reconciliation is **NOT COMPLETE**. In particular, historical Analytics and four 20261008 streaming-source versions must each be matched to their exact SQL semantics before any CLI repair or migration operation.

Safety: this was a metadata-only read. No SQL execution, schema/data mutation, migration-history repair, migration apply, reset, placeholder file, or production deployment was performed. The Inbox migration remains Draft-only and is not part of the remote ledger.


## 2026-12-27 Inbox unread-count follow-up

- PR #78 remains OPEN/DRAFT; latest branch head is `566ac7c1a44e7281ff6e297088fe37c03b82a318`.
- Inbox unread count now requests the exact unread count using a bounded PostgREST HEAD/count request; the first 50 visible messages remain the paginated payload.
- The regression test covers a page with one unread row and a total unread count of seven. Its mocked fetch now accepts the request init argument.
- Quality Check #2043 failed lint due an over-escaped Content-Range regex; corrected in `d897a96`.
- Quality Check #2044 then failed one test because the fetch mock omitted its init parameter; corrected in `566ac7c`.
- Quality Check #2046 for the latest head is currently IN PROGRESS. Do not mark the unread-count fix verified until it completes successfully.
- Playwright Website Health #1593 was SKIPPED because authenticated E2E credentials are unavailable.
- No migration apply, production deployment, announcement send, or production schema/data write was performed.


### Inbox follow-up CI completion
- Quality Check #2046 (run ID `52063200199`) on PR #78 head `566ac7c1a44e7281ff6e297088fe37c03b82a318`: **SUCCESS**.
- Lint, production build, dependency audits, Pages route smoke tests, and source sanity checks passed.
- Unit tests: **279 passed, 0 failed**; Inbox unread-count regression tests passed.
- Playwright Website Health #1593: **SKIPPED** because authenticated E2E secrets are unavailable. This does not verify signed-in Inbox/device flows.
- PR #78 remains Draft. No migration apply, production deploy, or announcement send.


## 2026-12-27 continuation — migration file reconciliation and Inbox regression review

### Read-only local migration inventory
- Read the current main migration directory and confirmed **36 local SQL files** against the **39 remote ledger entries** recorded above.
- The 20261008 streaming-source end-state is represented locally by one consolidated file, `20261008110000_streaming_media_sources.sql`. It contains the `streaming_media_sources` table, `original_telegram_message_id`, `assembled_file_size`, and service-role-only grants/policy. The remote ledger records four separate versions (`20261008105419`, `20261008105514`, `20261008105641`, `20261008105742`). The local file appears to contain the final combined shape, but the remote migration SQL bodies are not available from the migration-list metadata, so exact per-version equivalence is NOT proven.
- Analytics local files have timestamp/name drift from the remote ledger. Examples include local `20261002000500_add_user_activity_analytics.sql`, `20261002000600_refine_analytics_aggregates.sql`, `20261002000700_lock_analytics_rpc_to_service_role.sql`, `20261002000800_add_analytics_content_indexes.sql`, `20261002001000_grant_analytics_select_for_rls.sql`, and `20261002001100_fix_story_analytics_episode_relationship.sql`, versus remote versions `20261001183626` through `20261002023541`.
- Local `20261003112000_lock_analytics_session_link_writes.sql` references `analytics_session_links` and adds the owner-scoped link function/policies, but no local migration file in the current directory visibly creates that table. Remote ledger entries `20261003045148 link_analytics_sessions_to_accounts` and `20261003045204 show_known_account_for_visitor_analytics` have no obvious one-to-one local filename.
- Remote `20261007164551 harden_internal_push_dispatch_rls` also has no obvious one-to-one local migration filename. The local `20261003190000_web_push_notifications.sql` creates Web Push tables and policies, but its presence alone does not prove equivalence to that later hardening migration.
- The local VIP grant file is `20261004030000_user_vip_grants.sql`, while the remote ledger records `20261004043525 user_vip_grants`; the later temporary content grant files match their remote versions exactly.
- Conclusion: local SQL end-state similarities are useful clues, not proof that the migration history is safely repairable. Full mapping remains **NOT COMPLETE**. Do not rename, synthesize, placeholder, squash, repair, reset, or apply migrations until every remote version has exact SQL/history evidence and a reviewed mapping.

### PR #78 review — preserve existing Web Push admin workflow
- Latest PR #78 head remains `566ac7c1a44e7281ff6e297088fe37c03b82a318`; Quality Check #2046 is SUCCESS (279 passed, 0 failed); Playwright Website Health #1593 is SKIPPED because authenticated E2E secrets are unavailable.
- A code review found that the new Inbox composer replaces `src/components/AdminNotificationCenter.jsx`'s existing Web Push notification composer and removes its existing targeting controls (notification-enabled users, story library/followers, inactive 30+ days).
- Posted a PR review comment asking to preserve the existing Web Push composer/endpoint unchanged and add the Inbox announcement composer as a separate Admin section or mode. This is a functional regression to resolve before the PR is considered ready.
- The GitHub review API rejected a REQUEST_CHANGES review because the connected account owns the PR; a COMMENT review was successfully posted instead.
- PR #78 remains OPEN/DRAFT. No production migration, merge, deployment, user-wide announcement, or database write has occurred.

### Latest PR workflow snapshot
- PR #76 documentation branch head `9f1bea7c5ffb748113f14caeb74a5d615dbb03f4`: Quality Check SUCCESS.
- PR #77 VIP player countdown head `5d68f7bd9c82364fce2d2052879771a341a0b095`: Quality Check SUCCESS; Playwright Website Health SKIPPED (authenticated E2E secrets unavailable).
- PR #78 Inbox head `566ac7c1a44e7281ff6e297088fe37c03b82a318`: Quality Check SUCCESS; Playwright Website Health SKIPPED (authenticated E2E secrets unavailable).
- CI success is code/build/unit verification only; it does not establish authenticated Admin, Inbox, VIP countdown, or real-device acceptance.

### Preservation
- No Supabase SQL, schema/data write, migration apply/history repair/reset, Telegram/MTProto request, R2 operation, production deployment, or Episode Analytics change was performed during this continuation.
- No user announcement was sent. No Web Push behavior was changed in production.
- PRs #76, #77, and #78 remain Draft/open; no merge is authorized by this documentation update.

Date: 2026-12-27


### PR #78 Web Push preservation fix — latest follow-up
- The earlier Admin Web Push composer regression is corrected on PR #78 head `641c449c9d70aa2726a5870b5fba2bc6f020c03c`: the original `AdminNotificationCenter` is restored unchanged and a separate `AdminInboxAnnouncementCenter` is rendered beside it.
- Latest PR #78 Quality Check `verify`: **SUCCESS**, unit tests **279 passed, 0 failed**; dependency audits, lint, production build, route smoke tests, and source sanity checks passed.
- Latest PR #78 Cloudflare Pages preview: **SUCCESS**. Authenticated Playwright E2E remains **SKIPPED** because admin E2E secrets are unavailable.
- The review comment documenting the regression has a follow-up comment confirming the correction. PR #78 remains Draft/open pending migration-history reconciliation and authenticated user/Admin acceptance.
- No production migration, merge, deployment, or Inbox announcement send occurred.

Date: 2026-12-27


## 2026-12-27 continuation — latest PR CI and Inbox code review

### Current open Draft PRs (fresh GitHub refresh)
- PR #76 documentation branch head: d0c4d81c05a4620d376ba61d2051579ba7a1ee1a; Quality Check run #2053: SUCCESS.
- PR #77 VIP player countdown head: 5d68f7bd9c82364fce2d2052879771a341a0b095; Quality Check run #2034: SUCCESS; Playwright Website Health #1585: SKIPPED (authenticated E2E secrets unavailable).
- PR #78 persistent Inbox head: 641c449c9d70aa2726a5870b5fba2bc6f020c03c; Quality Check run #2051: SUCCESS; Playwright Website Health #1595: SKIPPED (authenticated E2E secrets unavailable).
- PRs #76, #77, and #78 remain OPEN/DRAFT. No merge or production deploy is authorized by this status update.

### PR #78 follow-up source review
- Confirmed the existing Admin Web Push component is restored as a separate component; Inbox announcement composer is mounted alongside it. The prior Web Push replacement regression is corrected in the current PR head.
- Inbox API reads and marks messages using the authenticated user's ID as a server-side PostgREST filter; PATCH also limits updates to unread rows. Admin announcement delivery is admin-checked, excludes anonymous/deleted accounts, uses a 5,000-account cap and 100-row batches, and constrains destination links to local paths.
- VIP grant/revoke actions create user-facing Inbox messages after the grant operation; inboxDelivered is returned separately so an Inbox notification failure does not silently claim delivery.
- The new 20261227090000_user_inbox_messages.sql migration is still Draft-only and unapplied. Authenticated device/admin acceptance remains outstanding. Source review and CI are not substitutes for real account acceptance.

### Current verification boundaries
- Quality Check success establishes static/unit/build/route-smoke checks only. Authenticated Inbox, VIP timer, Admin grant/revoke, and real-device behavior remain unverified because authenticated Playwright runs were skipped.
- Supabase remote migration ledger still has 39 entries while the local inventory has 36 SQL files. Exact historical mapping for Analytics, Web Push hardening, VIP grant timestamp drift, and the four split streaming-source versions remains incomplete. Do not repair migration history, apply the Inbox migration, reset, or create placeholder files until exact historical SQL equivalence is established.
- No Supabase SQL execution, production schema/data write, Telegram/MTProto operation, R2 operation, Episode Analytics change, production deployment, or user announcement send occurred during this continuation.

Date: 2026-12-27


### Documentation follow-up CI completion — 2026-12-27
- The refreshed documentation commit f261008c8e220926f96788729bea7b939e9df15f completed Quality Check run #2054: SUCCESS.
- PR #76 remains Draft/open and mergeable. This documentation check does not authorize merge or production deployment.


## 2026-12-27 historical migration filename investigation (read-only)

The current main branch contains 36 SQL files under supabase/migrations. The production remote ledger snapshot previously recorded 39 versions. A GitHub history lookup by the exact remote-version-derived filenames for the following records returned no commit history; this only proves those guessed exact paths are not present in repository history, not that the SQL never existed under another filename:
- 20261001183626_add_user_activity_analytics
- 20261001183911_refine_analytics_aggregates
- 20261001184142_lock_analytics_rpc_to_service_role
- 20261001184202_add_analytics_content_indexes
- 20261001184222_finalize_analytics_service_role_rpc
- 20261001184715_grant_analytics_select_for_rls
- 20261002023541_analytics_story_aggregation_from_episode_relationship
- 20261003045148_link_analytics_sessions_to_accounts
- 20261003045204_show_known_account_for_visitor_analytics
- 20261007164551_harden_internal_push_dispatch_rls

Source-level observations from current main (not proof of remote historical SQL equivalence):
- Analytics migration files dated 20261002000500 through 20261002001100 implement the user_activity table, successive get_hj_admin_analytics function revisions, service-role execute restrictions, indexes, authenticated SELECT grant, and episode-to-story aggregation. Their local timestamps/names differ from the remote ledger versions; one or more remote analytics revisions may have been consolidated or superseded, but exact historical statements are unavailable from the current Git paths.
- Current 20261003112000_lock_analytics_session_link_writes.sql references public.analytics_session_links and defines the owner-scoped link function/policies, but current main contains no CREATE TABLE statement for analytics_session_links. GitHub code search for CREATE TABLE analytics_session_links returned no current-repository match. The table may have been created by one of the missing remote migrations; its exact DDL must be recovered before history repair.
- Current 20261003190000_web_push_notifications.sql creates the Web Push tables and RLS policies. It does not, by itself, prove equivalence to remote 20261007164551_harden_internal_push_dispatch_rls. Current source also includes later 20261204031511_phase5v_dispatch_state_lockdown.sql, which is a distinct later hardening step.
- Current 20261008110000_streaming_media_sources.sql combines the source table, metadata columns (including original_telegram_message_id and assembled_file_size), indexes, RLS and service-role-only policy into one file. Remote ledger records four separate versions on 20261008. Final-state similarity does not establish the exact SQL/order or side effects of each remote version.
- Current local 20261004030000_user_vip_grants.sql is timestamp/name-drifted from remote 20261004043525_user_vip_grants; semantic identity remains unproven without the historical SQL body.

Disposition: historical migration mapping remains INCOMPLETE. Do not rename files, add empty placeholders, rewrite migration versions, run repair/reset, or apply schema changes based on inferred equivalence. Next safe evidence source must be an authoritative historical SQL export or a reviewed repository artifact that preserves each exact remote migration body. No production database query/write was made during this filename investigation.

## 2026-12-29 continuation — VIP countdown + Account Inbox follow-up

### PR #77 — VERIFIED merged and deployed
- PR: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/77
- Squash merge commit: `aca0b7bb5e068551c265607ff72c35d656c70051`.
- Quality Check run `52462024727`: SUCCESS (dependency audits, lint, production build, unit tests, route smoke checks, auth/settings sanity, security monitor, Pages limits and cover-asset checks).
- Cloudflare Pages Production deployment: `b5bfb693-e120-4604-87d3-82438f54deb9`; deployment URL: https://b5bfb693.hj-groups-web.pages.dev; build/deploy SUCCESS.
- Public Website Health run `52462024660`: SUCCESS; 13 passed, 1 skipped; zero console/page errors, failed requests, or bad responses; public audio byte-range check passed. Cloud TTS was skipped because it remains disabled.
- This CI/public health evidence is NOT authenticated VIP/Admin acceptance. Moto device verification remains pending for timed VIP countdown, Lifetime label, and expiry/revocation behavior.

### PR #78 — Draft, CI green, NOT merged
- PR: https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/78
- Latest head: `0f5e86372e6af9c95dda70c09ed5d8f9c9d99525`.
- Quality Check run `52483142365` / #2063: SUCCESS.
- Added a two-step announcement review/confirmation before the all-registered-users send request. The review displays the audience scope (registered, non-anonymous accounts; bounded to 5,000) and message preview. It deliberately does not enumerate the Auth user list before send, avoiding an additional Auth pagination pass; exact targeted/sent counts are returned after delivery.
- Added same-page `hj-inbox-updated` event synchronization so read-state changes refresh the Account Inbox and login notice instances.
- Authenticated Playwright remains unavailable because authenticated E2E secrets are not configured. User/Admin device acceptance remains pending.
- PR remains Draft. No merge, production deployment, announcement send, or Supabase migration apply has occurred.

### Supabase migration safety — still NOT READY to apply
- The Inbox migration `20261227090000_user_inbox_messages.sql` is still only in Draft PR #78 and has NOT been applied.
- Historical remote/local migration mapping remains incomplete (39 remote ledger entries vs 36 local SQL files at the last audit). Similar end-state SQL is not proof of exact migration-history correspondence.
- Do not apply, repair, reset, rename, synthesize, or add placeholder migrations until every remote version has an exact reviewed SQL/history mapping and an explicit production-change approval.

### Outstanding manual acceptance
- VIP: test a timed grant countdown in mini-player and full-player, Lifetime label, expiry and access revocation, then re-grant.
- Inbox: as a normal user, verify VIP grant/revoke messages, persistent Inbox history, read state and popup unread count synchronization.
- Admin announcement: verify review/cancel/edit/confirm UI using a safe non-send inspection only. Do NOT send a user-wide announcement as part of acceptance.
- Player persistence and large-audio seek/reconnect acceptance remain separate pending items.

### Preservation / free-tier statement
- No user-wide announcement has been sent.
- No Supabase schema/data migration or migration-history repair has been performed.
- No Telegram/MTProto egress, R2 cache warming, bulk episode mapping, original Telegram media deletion, or Episode Analytics change was performed for this continuation.
- Production merge/deploy was limited to the previously approved PR #77. PR #78 and this status-document PR remain Draft.
