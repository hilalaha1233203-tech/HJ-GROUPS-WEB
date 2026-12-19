# Phase 4 — Private MTProto media metadata for R2

Status: **ADMIN IMPORT + PRIVATE MAPPING + CI VERIFIED; MIGRATION NOT APPLIED.**

## Data flow

- Admin Scan returns channel peer ID, message ID, access hash, Telegram document ID, file size, MIME type, and filename.
- Audio/video imports pass the metadata to the App data layer.
- Book-volume imports pass metadata in memory to the App data layer.
- The App upserts the access hash and media metadata into `public.telegram_source_mappings`.
- Public episode/video/book rows retain only the non-secret source channel and peer identity needed for routing.
- Book `volumes` JSON retains source channel + peer + message ID but strips access hash and cache metadata before persistence.
- Public catalog serialization also strips legacy access hashes and the Phase 4 metadata fields from volume JSON.

## Migration

File: `supabase/migrations/20261218124022_phase4_mtproto_r2_metadata.sql`

The migration adds nullable `document_id`, `file_size`, `mime_type`, and `file_name` columns to the Phase 3 RLS-protected `telegram_source_mappings` table. It does not add metadata columns to publicly readable `episodes`, `video_episodes`, or `books` tables and does not backfill existing rows.

**This migration is NOT applied to Production.** It requires explicit user approval.

## Read-only Production schema inspection (2026-12-16)

- Supabase migration history currently ends at `20261204031511_phase5v_dispatch_state_lockdown`; neither the Phase 3 Telegram source-mapping migration nor the Phase 4 metadata migration is recorded as applied.
- Read-only `information_schema.columns` inspection found no `public.telegram_source_mappings` table and no Telegram source peer columns on `episodes`, `books`, or `video_episodes`.
- Therefore the Phase 3/4 source-pinned MTProto mapping path is not production-operational yet. The Phase 3 migration must be reviewed/applied first, followed by the Phase 4 metadata migration. Both require explicit owner approval; neither was applied.
- Cloudflare Pages project inspection shows no `SUPABASE_SERVICE_ROLE_KEY` binding in the current production or preview environment. The Admin User Export endpoint returned HTTP 401 in the live Playwright run; this is consistent with the missing server-side key. Adding it is a secret change and requires explicit owner approval.

## Compatibility

- Existing Phase 3 mappings with only an access hash remain valid for direct source-pinned streaming.
- The Worker falls back to Phase 3 direct streaming when the private mapping has no Phase 4 metadata.
- New Admin Scan imports require complete document metadata before writing the private mapping.
- Ordinary book metadata edits preserve existing private mappings even when sanitized volume JSON no longer contains the access hash.

## Verification

- Latest GitHub Actions runs [#49791382282](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791382282) and [#49791373887](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791373887) on commit `b6438580ca7139535465ed18ed981f8ac06395ae`: **SUCCESS**. Production dependency audit, lint, build, unit tests, Pages route smoke tests, secret scan, migration checks, public-catalog privacy checks, and regression sanity checks passed. A further full development-dependency advisory report and Wrangler 4.173.1 preview check are now running on the latest branch head.
- Live Admin Scan → private mapping write → R2 cache playback remains unverified until final pre-production Telegram authorization.
- No production migration, deployment, secret/binding update, or media copy was performed.
