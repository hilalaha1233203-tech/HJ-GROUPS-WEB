-- Admin-managed temporary free-access grants for a single user.
-- Supports all content, one story, or selected episode numbers within one story.
create table if not exists public.user_content_access_grants (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  scope_type text not null check (scope_type in ('all', 'story', 'episodes')),
  content_type text check (content_type in ('audio', 'video')),
  story_id bigint,
  episode_numbers integer[] not null default '{}',
  starts_at timestamptz not null default now(),
  expires_at timestamptz not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  constraint user_content_access_grants_window_check check (expires_at > starts_at),
  constraint user_content_access_grants_scope_check check (
    (scope_type = 'all' and content_type is null and story_id is null and cardinality(episode_numbers) = 0)
    or
    (scope_type = 'story' and content_type is not null and story_id is not null and cardinality(episode_numbers) = 0)
    or
    (scope_type = 'episodes' and content_type is not null and story_id is not null and cardinality(episode_numbers) between 1 and 100)
  ),
  constraint user_content_access_grants_episode_values_check check (
    cardinality(episode_numbers) = 0 or array_position(episode_numbers, null) is null
  )
);

create index if not exists user_content_access_grants_user_expiry_idx
  on public.user_content_access_grants (user_id, expires_at desc);
create index if not exists user_content_access_grants_user_story_idx
  on public.user_content_access_grants (user_id, content_type, story_id);

alter table public.user_content_access_grants enable row level security;
revoke all on table public.user_content_access_grants from anon, authenticated;
grant select, insert, update, delete on table public.user_content_access_grants to authenticated;

drop policy if exists user_content_access_grants_admin_all on public.user_content_access_grants;
create policy user_content_access_grants_admin_all
on public.user_content_access_grants
for all
to authenticated
using ((select public.is_hj_admin()))
with check ((select public.is_hj_admin()));
