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

File: `supabase/migrations/20261211120000_phase4_mtproto_r2_metadata.sql`

The migration adds nullable `document_id`, `file_size`, `mime_type`, and `file_name` columns to the Phase 3 RLS-protected `telegram_source_mappings` table. It does not add metadata columns to publicly readable `episodes`, `video_episodes`, or `books` tables and does not backfill existing rows.

**This migration is NOT applied to Production.** It requires explicit user approval.

## Compatibility

- Existing Phase 3 mappings with only an access hash remain valid for direct source-pinned streaming.
- The Worker falls back to Phase 3 direct streaming when the private mapping has no Phase 4 metadata.
- New Admin Scan imports require complete document metadata before writing the private mapping.
- Ordinary book metadata edits preserve existing private mappings even when sanitized volume JSON no longer contains the access hash.

## Verification

- GitHub Actions run [#48699225831](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/48699225831) on commit `c1604a29d92bc0d02f7d52f21b5fe921f6513d15`: **SUCCESS**. Production dependency audit, lint, build, unit tests, Pages route smoke tests, secret scan, migration checks, public-catalog privacy checks, and regression sanity checks passed.
- Live Admin Scan → private mapping write → R2 cache playback remains unverified until final pre-production Telegram authorization.
- No production migration, deployment, secret/binding update, or media copy was performed.
