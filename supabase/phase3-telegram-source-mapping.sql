-- Phase 3: preserve the Telegram channel that owns each imported message.
-- Apply during the approved pre-production database migration window.
-- Existing rows remain NULL and keep their current playback behaviour.

alter table if exists public.episodes
  add column if not exists telegram_source_channel text;

alter table if exists public.video_episodes
  add column if not exists telegram_source_channel text;

create index if not exists episodes_telegram_source_lookup_idx
  on public.episodes (telegram_source_channel, telegram_message_id)
  where telegram_source_channel is not null and telegram_message_id is not null;

create index if not exists video_episodes_telegram_source_lookup_idx
  on public.video_episodes (telegram_source_channel, telegram_message_id)
  where telegram_source_channel is not null and telegram_message_id is not null;

comment on column public.episodes.telegram_source_channel is
  'Immutable Telegram channel reference captured at import time; never overwritten when the active scan channel changes.';

comment on column public.video_episodes.telegram_source_channel is
  'Immutable Telegram channel reference captured at import time; never overwritten when the active scan channel changes.';
