-- Per-user, per-device Web Push subscriptions for incoming family group messages.

create table if not exists public.family_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null check (char_length(endpoint) between 20 and 2048),
  p256dh text not null check (char_length(p256dh) between 20 and 256),
  auth text not null check (char_length(auth) between 8 and 128),
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_push_subscriptions_user_endpoint_unique unique (user_id, endpoint)
);

create index if not exists family_push_subscriptions_family_user_idx
  on public.family_push_subscriptions(family_id, user_id);

alter table public.family_push_subscriptions enable row level security;

drop policy if exists family_push_subscriptions_owner_select
  on public.family_push_subscriptions;
create policy family_push_subscriptions_owner_select
  on public.family_push_subscriptions
  for select to authenticated
  using (user_id = auth.uid() and public.is_family_member(family_id));

drop policy if exists family_push_subscriptions_owner_insert
  on public.family_push_subscriptions;
create policy family_push_subscriptions_owner_insert
  on public.family_push_subscriptions
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_family_member(family_id));

drop policy if exists family_push_subscriptions_owner_update
  on public.family_push_subscriptions;
create policy family_push_subscriptions_owner_update
  on public.family_push_subscriptions
  for update to authenticated
  using (user_id = auth.uid() and public.is_family_member(family_id))
  with check (user_id = auth.uid() and public.is_family_member(family_id));

drop policy if exists family_push_subscriptions_owner_delete
  on public.family_push_subscriptions;
create policy family_push_subscriptions_owner_delete
  on public.family_push_subscriptions
  for delete to authenticated
  using (user_id = auth.uid() and public.is_family_member(family_id));

grant select, insert, update, delete on public.family_push_subscriptions to authenticated;
