# Phase 5 — Preview runtime blockers (updated 2026-12-17)

Status: **QUALITY CHECK PASS; PREVIEW BROWSER E2E FAILS; PRODUCTION CUTOVER NO-GO.**

## Latest verified browser run

- Playwright run [#49823124591](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49823124591), commit `9257e17dfb6c8de712b7cfd1527b26576531113c`: **11 passed, 3 failed, 1 skipped**.
- Quality Check run [#49823136830](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49823136830): **PASS**.
- Preview health wait passed. Browser E2E reached the exact Preview deployment; this is not a Pages build/startup failure.
- The three failing tests are Admin health/navigation, navigation/export/auth boundary, and the live Latest Episodes public-catalog integration test.
- The catalog test fails because `GET /api/public-catalog` is not successful. Read-only schema checks and Supabase Postgres logs identify missing Phase 3 source identity columns as the cause.
- Admin API requests continue to return server errors. They are not being suppressed or reclassified as passes.

## Preview secret configuration — current correction

Earlier documentation incorrectly stated that neither Preview nor Production had a service-role credential. That statement is superseded.

- Current Cloudflare Pages project settings show `SUPABASE_SECRET_KEY` exists in the **Production** environment as `secret_text`.
- The Preview deployment details for deployment `b4458cc0-c4f2-4a22-a6fb-6a745e611ed7` do **not** list `SUPABASE_SECRET_KEY`.
- No secret values were read, copied, logged, or changed.
- Current branch code in `functions/_lib/runtime.js` resolves the server credential using `SUPABASE_SECRET_KEY` first, with `SUPABASE_SERVICE_ROLE_KEY` as a legacy fallback. Server-side handlers therefore accept the new `sb_secret_...` key format.
- The Preview environment is missing the server-only key required by those handlers. The Production key is present; do not replace or delete it.
- The user-facing Pages Settings screen currently shown by the owner does not expose a separate Preview selector or per-environment editor. Do not instruct the owner to add a plain-text variable or to change Preview Access; neither is an equivalent secret configuration.
- The exact supported Cloudflare mechanism for setting the Preview-only secret remains to be confirmed. Until then, keep this as an owner-controlled configuration blocker. Never request the secret value in chat.

## API regression evidence

The prior Preview run recorded these failures:
- `POST /api/analytics/link-session` → 400
- `GET /api/ads/entitlements` → 500
- `GET /api/shortener/entitlements` → 500
- `GET /api/push/status` → 500
- `GET /api/admin/analytics` → 500
- `POST /api/admin/playwright` → 503
- `GET /api/admin/vip-access` → 500
- `GET /api/shortener/status` → 500
- `POST /api/shortener/complete` → 400

The latest run still has two Admin/navigation-related test failures. Exact endpoint-by-endpoint attribution for the latest run remains pending; do not claim that every failure is solely caused by the missing Preview secret.

## Database dependency — independently confirmed

Read-only inspection of Supabase project `yajkfglagnyvenddyvok` established:
- `public.episodes` contains 951 rows and lacks `telegram_source_channel` and `telegram_source_peer_id`.
- `public.books` and `public.video_episodes` also lack the Phase 3 source identity columns.
- `public.telegram_source_mappings` does not exist.
- Applied migrations end at `20261204031511_phase5v_dispatch_state_lockdown`; Phase 3 `20261208160000_phase3_telegram_source_mapping` and Phase 4 `20261211120000_phase4_mtproto_r2_metadata` are not applied.
- Supabase Postgres logs from the Preview E2E window record SQLSTATE `42703` for missing `telegram_source_channel` columns in episodes, books and video_episodes.
- The public catalog requests those columns and correctly returns HTTP 503 rather than publishing an incomplete catalog.

Required migration order, only after explicit owner approval:
1. Apply reviewed Phase 3 `20261208160000_phase3_telegram_source_mapping`.
2. Apply Phase 4 `20261211120000_phase4_mtproto_r2_metadata`.
3. Refresh PostgREST schema cache and re-run read-only schema/catalog checks.
4. Re-run the full Preview E2E suite.

## Safety

- No Pages binding or secret was changed.
- No SQL migration was applied.
- No production deployment or PR merge was performed.
- No R2 object/lifecycle rule, original Telegram media, or Supabase Storage object was changed.
- No bulk episode migration/mapping was performed.
- Episode Analytics was not modified.
- MTProto authorization, live channel scanning, source mapping persistence and real playback remain unverified and deferred to the final stage.
