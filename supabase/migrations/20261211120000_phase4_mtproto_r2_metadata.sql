-- Phase 4: extend the private Telegram source mapping with stable media metadata.
-- This is additive only; existing mappings remain valid for the Phase 3 direct-stream fallback.
-- This migration is NOT applied automatically to Production.

alter table public.telegram_source_mappings
  add column if not exists document_id text,
  add column if not exists file_size bigint,
  add column if not exists mime_type text,
  add column if not exists file_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'telegram_source_mappings_document_id_positive'
      and conrelid = 'public.telegram_source_mappings'::regclass
  ) then
    alter table public.telegram_source_mappings
      add constraint telegram_source_mappings_document_id_positive
      check (document_id is null or document_id ~ '^[1-9][0-9]*$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'telegram_source_mappings_file_size_positive'
      and conrelid = 'public.telegram_source_mappings'::regclass
  ) then
    alter table public.telegram_source_mappings
      add constraint telegram_source_mappings_file_size_positive
      check (file_size is null or file_size > 0);
  end if;
end $$;

comment on column public.telegram_source_mappings.document_id is
  'Telegram MTProto document ID captured during Admin Scan; used as stable R2 cache identity.';
comment on column public.telegram_source_mappings.file_size is
  'Telegram MTProto document size in bytes captured during Admin Scan.';
comment on column public.telegram_source_mappings.mime_type is
  'Telegram document MIME type captured during Admin Scan.';
comment on column public.telegram_source_mappings.file_name is
  'Telegram document filename captured during Admin Scan.';
