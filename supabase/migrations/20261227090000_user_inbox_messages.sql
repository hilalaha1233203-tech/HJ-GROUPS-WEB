-- Persistent, private in-app messages for HJ GROUPS accounts.
create table if not exists public.user_inbox_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  message_type text not null default 'announcement',
  title text not null,
  body text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint user_inbox_messages_title_check check (char_length(title) between 1 and 120),
  constraint user_inbox_messages_body_check check (char_length(body) <= 2000)
);

create index if not exists user_inbox_messages_user_created_idx
  on public.user_inbox_messages (user_id, created_at desc);
create index if not exists user_inbox_messages_unread_idx
  on public.user_inbox_messages (user_id, created_at desc)
  where read_at is null;

alter table public.user_inbox_messages enable row level security;
revoke all on table public.user_inbox_messages from anon, authenticated;
grant all on table public.user_inbox_messages to service_role;
