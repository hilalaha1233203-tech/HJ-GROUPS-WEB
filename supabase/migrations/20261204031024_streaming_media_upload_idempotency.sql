-- Add SHA-256 integrity metadata and idempotent upload-part uniqueness.
-- Existing/manual rows remain valid: sha256 and source_group may be NULL.

ALTER TABLE public.streaming_media_sources
  ADD COLUMN IF NOT EXISTS sha256 text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'streaming_media_sources_sha256_format_check'
      AND conrelid = 'public.streaming_media_sources'::regclass
  ) THEN
    ALTER TABLE public.streaming_media_sources
      ADD CONSTRAINT streaming_media_sources_sha256_format_check
      CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$');
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.streaming_media_sources
    WHERE source_group IS NOT NULL
    GROUP BY source_group, media_kind, part_index
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate streaming_media_sources upload group parts exist; reconcile them before applying this index.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS streaming_media_sources_upload_group_part_unique
  ON public.streaming_media_sources (source_group, media_kind, part_index)
  WHERE source_group IS NOT NULL;

COMMENT ON INDEX public.streaming_media_sources_upload_group_part_unique
  IS 'Ensures each resumable Telegram upload group contains at most one mapping per media kind and part index.';
