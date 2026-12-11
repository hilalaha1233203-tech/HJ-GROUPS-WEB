# Phase 3 — Admin Scan + Add

Date: 2026-12-11 continuation  
Status: **ADMIN SCAN + SOURCE-PINNED PLAYBACK CODE, PRIVATE MAPPING SECURITY HARDENING + CI VERIFIED; LIVE TELEGRAM VERIFICATION NOT DONE.**

## Required admin workflow

`Telegram single channel → Scan → Episodes list → Select → Add → Website playback`

- The active channel is saved in `app_settings.hj_admin_settings.value.telegram.sourceChannel`.
- A changed channel invalidates stale scan pagination/selection state.
- Scan is a separate admin-authenticated `/telegram/scan` route; the existing indexed `/telegram/messages` route remains unchanged.
- Page size is bounded, cursor pagination is stable, duplicate pages are removed, and selected items import oldest-first.
- Audio, Video, PDF and EPUB filtering and existing numbering/idempotency callbacks are preserved.
- Only explicitly selected items are imported. No bulk scan/import of the existing ~950 episodes is performed.

## Source identity and private access mapping

- Content rows and book volume JSON store the human-readable channel reference, canonical `telegram_source_peer_id`, and Telegram `message_id`.
- The account-scoped MTProto access hash is stored only in `public.telegram_source_mappings`, keyed by media kind + source peer ID + message ID.
- The mapping table has RLS enabled. Anonymous access is revoked; authenticated access is restricted to `public.is_hj_admin()`; the Worker reads mappings using its server-side Supabase service-role key.
- Audio/video rows and book volume JSON do not store `telegram_source_access_hash`.
- The public catalog strips legacy hash fields from existing volume JSON. It does not expose the private mapping table.
- Worker lookup first applies the normal content/entitlement policy, then retrieves the matching private mapping. Source-pinned playback uses the exact peer + message identity and cannot fall back to message-ID-only media lookup.

## Migration

- `supabase/migrations/20261208160000_phase3_telegram_source_mapping.sql`
- `supabase/phase3-telegram-source-mapping.sql` (matching review copy)

The migration adds nullable channel/peer columns, creates the private RLS-protected mapping table, and adds channel + message composite indexes/uniqueness. It does not backfill existing rows or touch original Telegram media, Supabase Storage objects, or Episode Analytics.

**The migration is NOT applied to Production.** Production SQL execution requires separate explicit approval.

## Phase 2 dependency and live verification

- The Teleproto Worker bundle/build proof and automated adapter tests exist on the stacked Phase 2/3 branches.
- Live MTProto handshake, authorized-session state, live channel history scan, selected import, and real playback remain **NOT VERIFIED**.
- The final pre-production Telegram session is intentionally deferred. No session, API hash, or Cloudflare secret is requested in this phase.

## Verification

- HJ Web GitHub Actions run [#48698489501](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/48698489501) on commit `c0a7206e4c70d5073dfe675f3c5b65345056525d`: **SUCCESS**. Production dependency audit, lint, build, unit tests, Pages route smoke tests, secret scan, migration checks, and regression sanity checks passed.
- Streaming Worker: Phase 3 CI passed on the earlier lifecycle-hardening commit. The private mapping service-role lookup and new tests are awaiting the current CI rerun.
- Live runtime checks in CI are informational and do not prove MTProto authorization or real Telegram playback.

## Hard safety constraints

- No Production Pages or Worker deployment, merge, secrets/bindings changes, or database migration execution.
- No bulk migrate/upload/map/compress of ~950 episodes.
- No deletion/modification of original Telegram media or Supabase Storage objects.
- No Episode Analytics changes.
- HJ-GROUPS-OF-FILES remains independent; neither website nor Streaming Worker calls it at runtime.
- Preserve Premium/VIP/Ads, shortener, admin, ticket, Range/HEAD/CORS, R2 cache and cleanup behavior.
- No Docker, Containers, Render, Railway, Vercel, Koyeb, VPS, Oracle, Voroa, or always-on Node runtime.
- No unlimited file-size or Free-plan claims without real runtime evidence.

## Review branches

- HJ Web: `phase3-admin-scan-add-20261208` (draft PR #17).
- Streaming Worker: `phase3-admin-scan-add-20261208` (draft PR #13, stacked on Phase 2 draft PR #12).
- Do not merge either Phase 3 PR independently ahead of its dependencies.
