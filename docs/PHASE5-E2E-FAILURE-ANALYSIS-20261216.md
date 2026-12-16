# Phase 5 — Preview E2E failure analysis

Date: 2026-12-16  
Branch: `phase5-e2e-regression-20261216`  
Status: **QUALITY CHECK PASS; BROWSER E2E BLOCKED BY UNAPPLIED DATABASE MIGRATIONS.**

## Evidence from the first full browser run

- Initial Playwright run [#49797391608](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49797391608) completed with 10 failed, 4 passed and 1 skipped tests. The subsequent full run [#49798526958](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49798526958) completed with 5 failed, 9 passed and 1 skipped tests. The five remaining failures were: Admin console-error guard, authenticated navigation console-error guard, public tabs console-error guard, password-reset telemetry CORS, and the real public-catalog integration check (HTTP 503).
- The Pages Preview health endpoint returned `ok: true`; the UI shell rendered.
- `GET /api/public-catalog` returned HTTP 503. The UI displayed “The story catalog is temporarily unavailable”.
- Admin Manage smoke test had an ambiguous `Edit` locator that also matched `Bulk Edit`; the locator has been changed to exact accessible names.
- Preview Cloudflare Web Analytics RUM emitted third-party cross-origin telemetry errors. The E2E harness now isolates that telemetry request; this does not suppress application/API failures.
- The first run's mobile episode-range test had no story card because the catalog was unavailable. The test now uses an isolated 105-episode fixture so pagination UI can be checked without production content.

## Root cause — Production Supabase schema is behind Phase 3/4

Read-only inspection of Supabase project `yajkfglagnyvenddyvok` established:

- `public.episodes` contains **951 rows** and has `telegram_import_key`, but does not yet have `telegram_source_channel` or `telegram_source_peer_id`.
- `public.books` does not yet have `telegram_source_channel` or `telegram_source_peer_id`.
- `public.video_episodes` does not yet have `telegram_source_channel` or `telegram_source_peer_id`.
- `public.telegram_source_mappings` does not yet exist.
- The applied migration list currently ends at `20261204031511_phase5v_dispatch_state_lockdown`. It does not include Phase 3 migration `20261208160000_phase3_telegram_source_mapping` or Phase 4 migration `20261211120000_phase4_mtproto_r2_metadata`.

Supabase Postgres logs from the E2E window record SQLSTATE `42703` errors including:
- `column episodes.telegram_source_channel does not exist`
- `column books.telegram_source_channel does not exist`
- `column video_episodes.telegram_source_channel does not exist`

The public catalog currently requests those Phase 3 source-identity columns from all content tables. A missing column causes that table request to return HTTP 400; the catalog endpoint correctly fails the overall snapshot with HTTP 503 rather than publishing a partial catalog. This is the direct cause of the empty story catalog in Preview.

## Migration dependency order

1. Phase 3 `20261208160000_phase3_telegram_source_mapping.sql` must create the private RLS-protected `telegram_source_mappings` table and add source-channel / peer-ID columns.
2. Phase 4 `20261211120000_phase4_mtproto_r2_metadata.sql` extends that table with document ID, size, MIME type and filename.
3. Refresh the PostgREST schema cache and re-run read-only schema/catalog checks.
4. Re-run the full Preview E2E suite and only then continue to live MTProto authorization and playback acceptance.

Phase 4 depends on the Phase 3 table. Do not apply Phase 4 first.

## Safety / no production mutation

- No SQL migration was applied.
- No table, row, index, policy, secret, binding or R2 object was changed.
- Existing 951 episodes and original Telegram media were not touched.
- Episode Analytics was not changed.
- Telegram session authorization and live channel scanning remain deferred.
- The two migration files are already present in the Draft Phase 3/4 PR chain; applying them to Production requires the owner's explicit approval.

## Current test-harness changes

- Admin Manage buttons use exact accessible names to avoid matching `Edit` inside `Bulk Edit`.
- UI-only tests use a deterministic empty public-catalog fixture where live database data is not part of the behavior under test.
- The mobile episode-range test uses a deterministic 105-episode fixture.
- Cloudflare RUM telemetry is isolated from application errors.
- The real public-catalog integration test remains live and is expected to stay red until the schema migration dependency is approved and applied. It must not be converted into a passing test that merely expects the catalog outage.


## Follow-up after second full Playwright run

- Run [#49798526958](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49798526958): **9 passed, 5 failed, 1 skipped**.
- The mobile 105-episode range/pagination fixture passed; streaming server health/CORS preflight passed; live media playback remained intentionally skipped.
- Confirmed the public tabs test had not installed the isolated empty-catalog fixture. Added that fixture so navigation smoke does not depend on the broken Preview catalog.
- Corrected the Cloudflare Insights RUM test stub to echo the exact Preview origin and allow credentials; wildcard ACAO is invalid for credentialed requests.
- Admin/navigation tests already install the catalog fixture. Their remaining console errors include several 400/500/503 responses from other application API calls; those have **not** been hidden or reclassified as successful.
- The dedicated live public-catalog integration test still fails at `response.ok()` because the current Supabase schema is missing the Phase 3 source-identity columns. This is a real integration blocker, not a test-only failure.
- Latest harness correction commit: `cf160ccfa69bfa82c1d54b7f8288bf76fed0e98f`. Quality Check run #1393 was still in progress at the time of this update. The Playwright workflow has not yet been observed running on this newest commit, so the fixture/CORS corrections are **not yet re-verified by a fresh browser run**.
