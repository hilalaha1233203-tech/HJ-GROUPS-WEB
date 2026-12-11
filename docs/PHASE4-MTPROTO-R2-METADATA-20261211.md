# Phase 4 — MTProto media metadata for R2 cache

Status: **IMPLEMENTATION ADDED; CI PENDING; MIGRATION NOT APPLIED.**

## Scope

- Additive metadata columns for Telegram MTProto document ID, file size, MIME type, and filename on audio episodes, video episodes, and top-level books.
- Admin Scan + Add now carries the scanned document ID and media metadata into episode/video rows.
- Book volume metadata is persisted inside the existing `volumes` JSON records, alongside source peer ID, source access hash, and message ID.
- Filename fallback is derived from the MIME type when Telegram has no explicit filename.
- The Streaming Worker can use these values to derive a stable R2 cache identity without opening MTProto for a cache hit.

## Migration

File: `supabase/migrations/20261211120000_phase4_mtproto_r2_metadata.sql`

The migration only adds nullable columns and comments. It does not backfill or update any existing row. The existing ~950 episodes, Telegram media, Supabase Storage objects, and Episode Analytics are untouched.

**This migration has NOT been applied to Production.** It requires explicit user approval before application.

## Compatibility and safety

- Public catalog selects are unchanged; the new document metadata is not added to the browser catalog response.
- The source access hash remains a server-side playback mapping and is not added to public catalog fields.
- No original Telegram file is copied, edited, or deleted.
- HJ-GROUPS-OF-FILES remains independent.
- The quality-check workflow now includes the Phase 3 and Phase 4 stacked PR base branches.
- No production deployment, secret/binding update, or database operation was performed.

## Verification

- Automated tests and build checks are pending on this Phase 4 branch.
- Live Admin Scan → Add → R2 cache playback remains unverified until the final pre-production Telegram authorization stage.
