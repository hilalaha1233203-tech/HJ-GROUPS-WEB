-- Phase 3: immutable Telegram origin identity.
-- source_peer_id is the canonical Telegram channel peer (for example -100...).
-- source_channel is retained only as the human-entered/display reference.
-- This migration is intentionally NOT applied automatically to Production.

alter table if exists public.episodes
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text,
  add column if not exists telegram_source_access_hash text;

alter table if exists public.video_episodes
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text,
  add column if not exists telegram_source_access_hash text;

alter table if exists public.books
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text,
  add column if not exists telegram_source_access_hash text;

create index if not exists episodes_telegram_source_lookup_idx
  on public.episodes (telegram_source_peer_id, telegram_message_id)
  where telegram_source_peer_id is not null and telegram_message_id is not null;

create index if not exists video_episodes_telegram_source_lookup_idx
  on public.video_episodes (telegram_source_peer_id, telegram_message_id)
  where telegram_source_peer_id is not null and telegram_message_id is not null;

create index if not exists books_telegram_source_lookup_idx
  on public.books (telegram_source_peer_id, telegram_message_id)
  where telegram_source_peer_id is not null and telegram_message_id is not null;

create index if not exists books_volumes_source_mapping_idx
  on public.books using gin (volumes jsonb_path_ops);

-- Old message-only unique indexes incorrectly prevent the same Telegram message
-- number from existing in two different source channels. Keep episode-number
-- uniqueness; replace only message identity with channel-peer + message ID.
drop index if exists public.episodes_story_telegram_message_unique;
drop index if exists public.video_episodes_story_telegram_message_unique;

create unique index if not exists episodes_story_source_peer_message_unique
  on public.episodes (story_id, telegram_source_peer_id, telegram_message_id)
  where telegram_source_peer_id is not null and telegram_message_id is not null;

create unique index if not exists video_episodes_story_source_peer_message_unique
  on public.video_episodes (video_story_id, telegram_source_peer_id, telegram_message_id)
  where telegram_source_peer_id is not null and telegram_message_id is not null;

comment on column public.episodes.telegram_source_channel is
  'Original channel link/username captured at import time for admin reference; never rewritten by changing the active scan channel.';

comment on column public.episodes.telegram_source_peer_id is
  'Canonical immutable Telegram channel peer ID captured during scan; playback identity is peer ID + message ID.';

comment on column public.episodes.telegram_source_access_hash is
  'Account-session-scoped Telegram channel access hash required to resolve the peer after Worker isolate restarts.';

comment on column public.video_episodes.telegram_source_channel is
  'Original channel link/username captured at import time for admin reference; never rewritten by changing the active scan channel.';

comment on column public.video_episodes.telegram_source_peer_id is
  'Canonical immutable Telegram channel peer ID captured during scan; playback identity is peer ID + message ID.';

comment on column public.video_episodes.telegram_source_access_hash is
  'Account-session-scoped Telegram channel access hash required to resolve the peer after Worker isolate restarts.';

comment on column public.books.telegram_source_channel is
  'Original Telegram channel reference for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

comment on column public.books.telegram_source_peer_id is
  'Canonical Telegram channel peer ID for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

comment on column public.books.telegram_source_access_hash is
  'Account-session-scoped Telegram access hash for a book main file; individual volumes retain their own source access hash in the volumes JSON array.';
