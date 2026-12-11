-- Phase 3: immutable Telegram origin identity.
-- source_peer_id is the canonical Telegram channel peer (for example -100...).
-- source_channel is retained only as the human-entered/display reference.
-- This migration is intentionally NOT applied automatically to Production.

alter table if exists public.episodes
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text;

alter table if exists public.video_episodes
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text,
  add column if not exists telegram_source_access_hash text;

alter table if exists public.books
  add column if not exists telegram_source_channel text,
  add column if not exists telegram_source_peer_id text,
  add column if not exists telegram_source_access_hash text;

-- Keep account-scoped Telegram access hashes out of the publicly readable content tables.
-- The mapping table is exposed to the Data API only for authenticated HJ admins and
-- server-side service_role requests. Anonymous clients receive no table privileges.
create table if not exists public.telegram_source_mappings (
  media_kind text not null check (media_kind in ('audio', 'video', 'document')),
  source_peer_id text not null,
  message_id bigint not null check (message_id > 0),
  source_access_hash text not null check (source_access_hash ~ '^-?[0-9]+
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

comment on column public.video_episodes.telegram_source_channel is
  'Original channel link/username captured at import time for admin reference; never rewritten by changing the active scan channel.';

comment on column public.video_episodes.telegram_source_peer_id is
  'Canonical immutable Telegram channel peer ID captured during scan; playback identity is peer ID + message ID.';

comment on column public.books.telegram_source_channel is
  'Original Telegram channel reference for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

comment on column public.books.telegram_source_peer_id is
  'Canonical Telegram channel peer ID for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

 and source_access_hash <> '0'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (media_kind, source_peer_id, message_id)
);

alter table public.telegram_source_mappings enable row level security;
revoke all on table public.telegram_source_mappings from anon;
grant select, insert, update, delete on table public.telegram_source_mappings to authenticated, service_role;

drop policy if exists "HJ admins manage Telegram source mappings" on public.telegram_source_mappings;
create policy "HJ admins manage Telegram source mappings"
  on public.telegram_source_mappings
  for all
  to authenticated
  using ((select public.is_hj_admin()))
  with check ((select public.is_hj_admin()));

comment on table public.telegram_source_mappings is
  'Private server/admin mapping from Telegram channel peer + message to the account-scoped MTProto access hash. Never include in public catalog payloads.';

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

comment on column public.video_episodes.telegram_source_channel is
  'Original channel link/username captured at import time for admin reference; never rewritten by changing the active scan channel.';

comment on column public.video_episodes.telegram_source_peer_id is
  'Canonical immutable Telegram channel peer ID captured during scan; playback identity is peer ID + message ID.';

comment on column public.books.telegram_source_channel is
  'Original Telegram channel reference for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

comment on column public.books.telegram_source_peer_id is
  'Canonical Telegram channel peer ID for a book main file; individual volumes retain their own immutable source metadata in the volumes JSON array.';

