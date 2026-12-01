-- Separate personal and work/study chat lists and add one shared chat per family.
-- Existing conversations remain in the personal "Общение" section.

alter table public.family_conversations
  add column if not exists category text not null default 'personal';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'family_conversations_category_check'
      and conrelid = 'public.family_conversations'::regclass
  ) then
    alter table public.family_conversations
      add constraint family_conversations_category_check
      check (category in ('personal', 'work'));
  end if;
end;
$$;

create index if not exists family_conversations_category_updated_idx
  on public.family_conversations(user_id, family_id, category, updated_at desc);

create table if not exists public.family_group_messages (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  sender_name text not null,
  content text not null check (char_length(content) between 1 and 6000),
  created_at timestamptz not null default now()
);

create index if not exists family_group_messages_family_created_idx
  on public.family_group_messages(family_id, created_at);

alter table public.family_group_messages enable row level security;

drop policy if exists family_group_messages_member_select
  on public.family_group_messages;
create policy family_group_messages_member_select
  on public.family_group_messages
  for select to authenticated
  using (public.is_family_member(family_id));

drop policy if exists family_group_messages_member_insert
  on public.family_group_messages;
create policy family_group_messages_member_insert
  on public.family_group_messages
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and public.is_family_member(family_id)
  );

grant select, insert on public.family_group_messages to authenticated;

-- The display name is always taken from the authenticated family membership,
-- not from a value supplied by the browser.
create or replace function public.set_family_group_message_sender()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display_name text;
begin
  select display_name
    into v_display_name
  from public.family_members
  where family_id = new.family_id
    and user_id = auth.uid()
  limit 1;

  if v_display_name is null then
    raise exception 'Family membership is required to send a group message';
  end if;

  new.user_id := auth.uid();
  new.sender_name := v_display_name;
  return new;
end;
$$;

drop trigger if exists family_group_messages_set_sender
  on public.family_group_messages;
create trigger family_group_messages_set_sender
  before insert on public.family_group_messages
  for each row
  execute function public.set_family_group_message_sender();
