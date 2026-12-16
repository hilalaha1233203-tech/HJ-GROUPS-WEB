# Phase 5 — Preview runtime blockers (2026-12-16)

Status: **QUALITY CHECK PASS; LIVE PREVIEW API REGRESSION FAILS; PRODUCTION CUTOVER NO-GO.**

## Latest browser run

- Playwright run [#49803217643](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49803217643) on commit `d7a2946daad0dc431fc447a8714398a920ff20da`: **11 passed, 3 failed, 1 skipped**.
- Quality Check run [#49803230887](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49803230887): **PASS**.
- Preview health wait passed. The browser failures are from application API responses, not Pages shell availability.
- The live public catalog test fails because `GET /api/public-catalog` is not successful; prior direct schema checks established that Phase 3 source identity columns and the private mapping table are absent from Supabase production.
- Admin/navigation regression tests record actual HTTP failures and have deliberately NOT been changed to ignore them.

## Exact API failures from browser evidence

The Admin smoke test recorded:
- `POST /api/analytics/link-session` → 400
- `GET /api/ads/entitlements` → 500
- `GET /api/shortener/entitlements` → 500
- `GET /api/push/status` → 500
- `GET /api/admin/analytics` → 500
- `POST /api/admin/playwright` → 503
- `GET /api/admin/vip-access` → 500
- `GET /api/shortener/status` → 500
- `POST /api/shortener/complete` → 400

The navigation test also recorded 400/500 responses and a 404; the 404 endpoint is to be identified separately rather than hidden.

## Confirmed Preview/Production Pages configuration gap

Read-only Cloudflare Pages project inspection found that neither Preview nor Production has a `SUPABASE_SERVICE_ROLE_KEY` binding. The listed configured variables include the Supabase URL and publishable key, but not the server-only service-role key. No secret values were read.

Source inspection confirms:
- `functions/_lib/runtime.js` obtains server-side PostgREST credentials from `SUPABASE_SERVICE_ROLE_KEY` and throws `Supabase runtime credentials are not configured.` when the service key is absent.
- The Pages catch-all `functions/[[path]].js` converts uncaught failures to HTTP 500.
- Admin analytics catches the service-role RPC failure and returns HTTP 500.
- Ads and shortener entitlements call service-role PostgREST queries and return HTTP 500 on the missing credential.
- Analytics link-session tries to write through the service-role PostgREST client; missing credentials lead to the observed failed link-session request.

This is consistent with the observed 500/400 failures. The E2E logs do not expose the internal thrown exception, so the exact root cause of every individual endpoint is not claimed beyond the source/configuration correlation.

## Required owner-controlled configuration step

- Configure the existing server-only `SUPABASE_SERVICE_ROLE_KEY` secret separately in Pages Preview and Production, using the correct project service-role key from the owner's secure Supabase settings.
- Do not use a publishable/anon key as a substitute.
- Do not place the key in any `VITE_*` variable or browser bundle.
- After owner configuration, re-run Preview E2E, then verify Admin Analytics, VIP, Ads, Shortener, Push status and catalog API responses.
- This documentation does not request the user to paste the secret into chat.

## Database dependency remains separate

The missing server-role binding does not create the Phase 3/4 schema. The required database sequence remains:
1. Apply reviewed Phase 3 `20261208160000_phase3_telegram_source_mapping`.
2. Apply reviewed Phase 4 `20261211120000_phase4_mtproto_r2_metadata`.
3. Refresh PostgREST schema cache and re-run catalog checks.

Both migrations require explicit owner approval. No migration was applied.

## Safety

- No Pages binding, secret, production deployment, database schema, R2 object or lifecycle rule was changed.
- No original Telegram media or Supabase Storage object was changed.
- No bulk episode migration/mapping was performed.
- Episode Analytics code was not modified.
- MTProto authorization, Telegram channel scanning and live playback remain deferred to the final stage.
