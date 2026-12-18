# Phase 5 — Preview runtime blockers (updated 2026-12-17)

Status: **CURRENT QUALITY CHECK PASS; PREVIOUS PREVIEW BROWSER E2E HAD 3 FAILURES; PRODUCTION CUTOVER NO-GO.**

## Latest verified browser run

- Playwright run [#49823124591](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49823124591), commit `9257e17dfb6c8de712b7cfd1527b26576531113c`: **11 passed, 3 failed, 1 skipped**.
- Latest Quality Check run [#50014882365](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/50014882365): **PASS** on current PR #20 head `ef8f6d5c182c687ce55dffabbe5ea55be1316e53`.
- Preview health wait passed. Browser E2E reached the exact Preview deployment; this is not a Pages build/startup failure.
- The three failing tests are Admin health/navigation, navigation/export/auth boundary, and the live Latest Episodes public-catalog integration test.
- At the time of this Playwright run, `GET /api/public-catalog` failed because Phase 3 source identity columns were missing. Phase 3 has since been applied and verified on 2026-12-17; a fresh browser E2E run against a Preview deployment with the current database schema is still required.
- Admin API requests continue to return server errors. They are not being suppressed or reclassified as passes.

## Preview secret configuration — current correction

Earlier documentation incorrectly stated that neither Preview nor Production had a service-role credential. That statement is superseded.

- Current Cloudflare Pages project settings show `SUPABASE_SECRET_KEY` exists in the **Production** environment as `secret_text`.
- The Preview deployment details for deployment `b4458cc0-c4f2-4a22-a6fb-6a745e611ed7` do **not** list `SUPABASE_SECRET_KEY`.
- No secret values were read, copied, logged, or changed.
- Current branch code in `functions/_lib/runtime.js` resolves the server credential using `SUPABASE_SECRET_KEY` first, with `SUPABASE_SERVICE_ROLE_KEY` as a legacy fallback. Server-side handlers therefore accept the new `sb_secret_...` key format.
- The Preview environment is missing the server-only key required by those handlers. The Production key is present; do not replace or delete it.
- The user-facing Pages Settings screen currently shown by the owner does not expose a separate Preview selector or per-environment editor. Do not instruct the owner to add a plain-text variable or to change Preview Access; neither is an equivalent secret configuration.
- Cloudflare Wrangler Pages supports environment-targeted secret operations. The documented command is `npx wrangler pages secret put SUPABASE_SECRET_KEY --project-name hj-groups-web --env preview`; Wrangler prompts for the value so it need not appear in shell history or chat. The global `--env` flag selects the Pages environment. This is the recommended Preview-only path; it must be run by the owner from an authenticated local terminal, using the same existing `sb_secret_...` value already held securely. Never paste the secret into chat, source control, a plain-text variable, or a build variable. After setting it, create a new Preview deployment and verify the secret name appears in that deployment's runtime configuration (without printing its value). This does not modify Production.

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

## Database dependency — Phase 3 applied, Phase 4 pending

On 2026-12-17, the owner approved Phase 3 only. Migration `20261217093720_phase3_telegram_source_mapping` was applied successfully to project `yajkfglagnyvenddyvok`.

Post-apply verification confirmed:
- `public.telegram_source_mappings` exists with RLS enabled and one admin policy.
- Both Telegram source identity columns exist on `episodes`, `video_episodes`, and `books`.
- All eight expected migration indexes exist.
- `public.episodes` remains at 951 rows; mapping table remains empty (0 rows). No bulk import or media changes occurred.
- Migration history records `phase3_telegram_source_mapping`.

Phase 4 migration `20261211120000_phase4_mtproto_r2_metadata` remains unapplied and requires separate explicit approval. Do not apply it based only on a general “continue” request.

Next database steps after Phase 4 approval: apply Phase 4, verify the four metadata columns and constraints, then rerun the public catalog and Preview browser E2E tests.

## Safety

- No Pages binding or secret was changed.
- Phase 3 migration only was applied after explicit approval; Phase 4 remains unapplied.
- No production deployment or PR merge was performed.
- No R2 object/lifecycle rule, original Telegram media, or Supabase Storage object was changed.
- No bulk episode migration/mapping was performed.
- Episode Analytics was not modified.
- MTProto authorization, live channel scanning, source mapping persistence and real playback remain unverified and deferred to the final stage.


## Latest verification — 2026-12-18 (run #50289347947)

- Current PR #20 Preview deployment matched tested commit `6e233a85f89d125de68a1efb07786d1f4b0f44be`; health wait passed.
- Playwright: **12 passed, 2 failed**. Remaining failures are Admin health/navigation. Exact server errors include 500 from shortener entitlements/status, Ads entitlements, Admin analytics and VIP access; Google identity authorization returns 404.
- Preview `/health` explicitly reports `supabaseServerConfigured:false`. The Admin/entitlement endpoints rely on privileged server access. Supabase policies for `ad_unlocks` and `shortener_unlocks` deny browser roles, so switching to a public key is not a valid workaround.
- Owner action: add the existing `SUPABASE_SECRET_KEY` to Pages Preview only using the documented Wrangler Pages command with `--env preview`; do not disclose the value. Deploy a fresh Preview and rerun E2E.
- Google backup identity linking returns 404 from Supabase Auth. If that feature remains required, enable Manual Linking in Authentication → Providers and rerun its test. No Auth setting changed.
- Web Quality Check [#50289347914](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/50289347914) and Worker Verify [#50288315306](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/50288315306) both passed.
- Phase 4 metadata migration remains unapplied and requires separate approval. MTProto authorization, channel scan, mapping persistence, R2 cache fill/hit and real playback remain unverified.
- No Production deploy/merge, secret change, migration, data/media mutation, or Episode Analytics change was made. **Production remains NO-GO.**
