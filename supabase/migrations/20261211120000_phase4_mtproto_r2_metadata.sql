-- Phase 4: non-secret Telegram document metadata for MTProto -> R2 cache.
-- Additive only. This migration is NOT applied automatically to Production.
-- Existing ~950 episode rows are intentionally untouched.

alter table if exists public.episodes
  add column if not exists telegram_source_document_id text,
  add column if not exists telegram_source_file_size bigint,
  add column if not exists telegram_source_mime_type text,
  add column if not exists telegram_source_file_name text;

alter table if exists public.video_episodes
  add column if not exists telegram_source_document_id text,
  add column if not exists telegram_source_file_size bigint,
  add column if not exists telegram_source_mime_type text,
  add column if not exists telegram_source_file_name text;

alter table if exists public.books
  add column if not exists telegram_source_document_id text,
  add column if not exists telegram_source_file_size bigint,
  add column if not exists telegram_source_mime_type text,
  add column if not exists telegram_source_file_name text;

comment on column public.episodes.telegram_source_document_id is
  'Telegram MTProto document ID captured during Admin Scan; used only as a stable media identity for R2 cache validation.';
comment on column public.episodes.telegram_source_file_size is
  'Telegram MTProto document size in bytes captured during Admin Scan; no media bytes are stored in this column.';
comment on column public.episodes.telegram_source_mime_type is
  'Telegram document MIME type captured during Admin Scan.';
comment on column public.episodes.telegram_source_file_name is
  'Telegram document filename captured during Admin Scan.';

comment on column public.video_episodes.telegram_source_document_id is
  'Telegram MTProto document ID captured during Admin Scan; used only as a stable media identity for R2 cache validation.';
comment on column public.video_episodes.telegram_source_file_size is
  'Telegram MTProto document size in bytes captured during Admin Scan; no media bytes are stored in this column.';
comment on column public.video_episodes.telegram_source_mime_type is
  'Telegram document MIME type captured during Admin Scan.';
comment on column public.video_episodes.telegram_source_file_name is
  'Telegram document filename captured during Admin Scan.';

comment on column public.books.telegram_source_document_id is
  'Telegram MTProto document ID for a book main file; individual volumes keep their own identity metadata in volumes JSON.';
comment on column public.books.telegram_source_file_size is
  'Telegram MTProto document size for a book main file in bytes.';
comment on column public.books.telegram_source_mime_type is
  'Telegram MIME type for a book main file.';
comment on column public.books.telegram_source_file_name is
  'Telegram filename for a book main file.';
