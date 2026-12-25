-- Extend temporary access grants to category-wide access, individual books,
-- and bounded episode ranges. Existing grants remain valid.
alter table public.user_content_access_grants
  add column if not exists episode_start_number integer,
  add column if not exists episode_end_number integer;

alter table public.user_content_access_grants
  drop constraint if exists user_content_access_grants_scope_check,
  drop constraint if exists user_content_access_grants_scope_type_check,
  drop constraint if exists user_content_access_grants_content_type_check;

alter table public.user_content_access_grants
  add constraint user_content_access_grants_scope_type_check
    check (scope_type in ('all', 'type', 'story', 'episodes', 'range')),
  add constraint user_content_access_grants_content_type_check
    check (content_type in ('audio', 'video', 'book') or content_type is null),
  add constraint user_content_access_grants_scope_check check (
    (scope_type = 'all' and content_type is null and story_id is null and episode_numbers is null and episode_start_number is null and episode_end_number is null)
    or
    (scope_type = 'type' and content_type is not null and story_id is null and episode_numbers is null and episode_start_number is null and episode_end_number is null)
    or
    (scope_type = 'story' and content_type is not null and story_id is not null and episode_numbers is null and episode_start_number is null and episode_end_number is null)
    or
    (scope_type = 'episodes' and content_type in ('audio', 'video') and story_id is not null and episode_numbers is not null and cardinality(episode_numbers) between 1 and 200 and episode_start_number is null and episode_end_number is null)
    or
    (scope_type = 'range' and content_type in ('audio', 'video') and story_id is not null and episode_numbers is null and episode_start_number is not null and episode_end_number is not null and episode_start_number between 1 and 100000 and episode_end_number between episode_start_number and 100000)
  );

create index if not exists user_content_access_grants_type_active_idx
  on public.user_content_access_grants (user_id, content_type, starts_at, expires_at)
  where revoked_at is null;
