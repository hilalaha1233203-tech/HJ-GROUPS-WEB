-- Temporary, scoped content access granted by HJ GROUPS admins.
-- Access is enforced server-side; client state is display-only.
create table if not exists public.user_content_access_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  scope_type text not null check (scope_type in ('all', 'story', 'episodes')),
  content_type text check (content_type in ('audio', 'video')),
  story_id bigint,
  episode_numbers integer[],
  starts_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  note text not null default '',
  created_at timestamptz not null default now(),
  constraint user_content_access_grants_scope_check check (
    (scope_type = 'all' and content_type is null and story_id is null and episode_numbers is null)
    or (scope_type = 'story' and content_type is not null and story_id is not null and episode_numbers is null)
    or (scope_type = 'episodes' and content_type is not null and story_id is not null and episode_numbers is not null and cardinality(episode_numbers) between 1 and 200)
  ),
  constraint user_content_access_grants_expiry_check check (expires_at > starts_at),
  constraint user_content_access_grants_revocation_check check ((revoked_at is null and revoked_by is null) or revoked_at is not null)
);

create index if not exists user_content_access_grants_user_active_idx
  on public.user_content_access_grants (user_id, starts_at, expires_at)
  where revoked_at is null;
create index if not exists user_content_access_grants_scope_idx
  on public.user_content_access_grants (content_type, story_id)
  where revoked_at is null;

alter table public.user_content_access_grants enable row level security;
revoke all on table public.user_content_access_grants from anon, authenticated;
grant all on table public.user_content_access_grants to service_role;
