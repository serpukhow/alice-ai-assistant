-- Family Assistant beta schema.
-- This migration adds new family_* tables and does not modify Alice's existing tables.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.family_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.family_members (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now()
);

create table if not exists public.family_invites (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  code_hash text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  max_uses integer not null default 1 check (max_uses between 1 and 10),
  used_count integer not null default 0 check (used_count >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.family_conversations (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Новый разговор',
  mode text not null default 'auto' check (mode in ('auto', 'general', 'tutor', 'planner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.family_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.family_conversations(id) on delete cascade,
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  created_at timestamptz not null default now()
);

create table if not exists public.family_memories (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  owner_user_id uuid references auth.users(id) on delete cascade,
  visibility text not null check (visibility in ('private', 'shared')),
  content text not null check (char_length(content) between 1 and 240),
  category text not null default 'general',
  importance smallint not null default 2 check (importance between 1 and 5),
  source_conversation_id uuid references public.family_conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_memory_owner_visibility_check
    check (
      (visibility = 'private' and owner_user_id is not null) or
      (visibility = 'shared' and owner_user_id is null)
    )
);

create table if not exists public.family_memory_candidates (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  visibility text not null default 'shared' check (visibility = 'shared'),
  content text not null check (char_length(content) between 1 and 240),
  category text not null default 'family',
  confidence numeric(4,3) not null default 0.850 check (confidence between 0 and 1),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  source_conversation_id uuid references public.family_conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create index if not exists family_members_family_idx on public.family_members(family_id);
create index if not exists family_conversations_owner_updated_idx
  on public.family_conversations(user_id, updated_at desc);
create index if not exists family_messages_conversation_created_idx
  on public.family_messages(conversation_id, created_at);
create index if not exists family_memories_owner_idx
  on public.family_memories(family_id, owner_user_id, visibility);
create index if not exists family_memory_candidates_owner_idx
  on public.family_memory_candidates(family_id, user_id, status);

alter table public.family_groups enable row level security;
alter table public.family_members enable row level security;
alter table public.family_invites enable row level security;
alter table public.family_conversations enable row level security;
alter table public.family_messages enable row level security;
alter table public.family_memories enable row level security;
alter table public.family_memory_candidates enable row level security;


create or replace function public.is_family_member(p_family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.family_members fm
    where fm.family_id = p_family_id and fm.user_id = auth.uid()
  );
$$;

create or replace function public.is_family_owner(p_family_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.family_members fm
    where fm.family_id = p_family_id and fm.user_id = auth.uid() and fm.role = 'owner'
  );
$$;

grant execute on function public.is_family_member(uuid) to authenticated;
grant execute on function public.is_family_owner(uuid) to authenticated;


drop policy if exists family_groups_select_member on public.family_groups;
create policy family_groups_select_member on public.family_groups
for select to authenticated
using (public.is_family_member(family_groups.id));

drop policy if exists family_members_select_family on public.family_members;
create policy family_members_select_family on public.family_members
for select to authenticated
using (public.is_family_member(family_members.family_id));

drop policy if exists family_conversations_owner_all on public.family_conversations;
create policy family_conversations_owner_all on public.family_conversations
for all to authenticated
using (
  user_id = auth.uid() and
  public.is_family_member(family_conversations.family_id)
)
with check (
  user_id = auth.uid() and
  public.is_family_member(family_conversations.family_id)
);

drop policy if exists family_messages_owner_select on public.family_messages;
create policy family_messages_owner_select on public.family_messages
for select to authenticated
using (
  user_id = auth.uid() and
  exists (
    select 1 from public.family_conversations c
    where c.id = family_messages.conversation_id and c.user_id = auth.uid()
  )
);

drop policy if exists family_messages_owner_insert on public.family_messages;
create policy family_messages_owner_insert on public.family_messages
for insert to authenticated
with check (
  user_id = auth.uid() and
  exists (
    select 1 from public.family_conversations c
    where c.id = family_messages.conversation_id
      and c.user_id = auth.uid()
      and c.family_id = family_messages.family_id
  )
);

drop policy if exists family_memories_member_select on public.family_memories;
create policy family_memories_member_select on public.family_memories
for select to authenticated
using (
  public.is_family_member(family_memories.family_id)
  and (visibility = 'shared' or owner_user_id = auth.uid())
);

drop policy if exists family_memories_private_insert on public.family_memories;
create policy family_memories_private_insert on public.family_memories
for insert to authenticated
with check (
  visibility = 'private'
  and owner_user_id = auth.uid()
  and public.is_family_member(family_memories.family_id)
);

drop policy if exists family_memories_owner_delete on public.family_memories;
create policy family_memories_owner_delete on public.family_memories
for delete to authenticated
using (
  (visibility = 'private' and owner_user_id = auth.uid())
  or (
    visibility = 'shared'
    and public.is_family_owner(family_memories.family_id)
  )
);

drop policy if exists family_candidates_owner_select on public.family_memory_candidates;
create policy family_candidates_owner_select on public.family_memory_candidates
for select to authenticated
using (
  user_id = auth.uid()
  or public.is_family_owner(family_id)
);

drop policy if exists family_candidates_owner_insert on public.family_memory_candidates;
create policy family_candidates_owner_insert on public.family_memory_candidates
for insert to authenticated
with check (
  user_id = auth.uid()
  and public.is_family_member(family_memory_candidates.family_id)
);

drop policy if exists family_candidates_owner_update on public.family_memory_candidates;
create policy family_candidates_owner_update on public.family_memory_candidates
for update to authenticated
using (user_id = auth.uid() and status = 'pending')
with check (user_id = auth.uid());

grant select on public.family_groups to authenticated;
grant select on public.family_members to authenticated;
grant select, insert, update, delete on public.family_conversations to authenticated;
grant select, insert on public.family_messages to authenticated;
grant select, insert, delete on public.family_memories to authenticated;
grant select, insert, update on public.family_memory_candidates to authenticated;

create or replace function public.create_family(
  p_name text,
  p_display_name text
) returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_family_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if exists (select 1 from public.family_members where user_id = auth.uid()) then
    raise exception 'This account already belongs to a family';
  end if;
  if nullif(trim(p_name), '') is null or nullif(trim(p_display_name), '') is null then
    raise exception 'Family name and display name are required';
  end if;

  insert into public.family_groups(name, created_by)
  values (left(trim(p_name), 80), auth.uid())
  returning id into v_family_id;

  insert into public.family_members(family_id, user_id, display_name, role)
  values (v_family_id, auth.uid(), left(trim(p_display_name), 60), 'owner');

  return v_family_id;
end;
$$;

create or replace function public.create_family_invite(
  p_expires_hours integer default 168
) returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_family_id uuid;
  v_code text;
begin
  select family_id into v_family_id
  from public.family_members
  where user_id = auth.uid() and role = 'owner'
  limit 1;

  if v_family_id is null then
    raise exception 'Only a family owner can create invitations';
  end if;

  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));

  insert into public.family_invites(
    family_id, code_hash, created_by, expires_at, max_uses
  )
  values (
    v_family_id,
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    auth.uid(),
    now() + make_interval(hours => greatest(1, least(coalesce(p_expires_hours, 168), 720))),
    1
  );

  return v_code;
end;
$$;

create or replace function public.join_family(
  p_code text,
  p_display_name text
) returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_invite public.family_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if exists (select 1 from public.family_members where user_id = auth.uid()) then
    raise exception 'This account already belongs to a family';
  end if;
  if nullif(trim(p_display_name), '') is null then
    raise exception 'Display name is required';
  end if;

  select * into v_invite
  from public.family_invites
  where code_hash = encode(extensions.digest(upper(trim(p_code)), 'sha256'), 'hex')
    and expires_at > now()
    and used_count < max_uses
  for update;

  if not found then
    raise exception 'Invitation is invalid or expired';
  end if;

  insert into public.family_members(family_id, user_id, display_name, role)
  values (v_invite.family_id, auth.uid(), left(trim(p_display_name), 60), 'member');

  update public.family_invites
  set used_count = used_count + 1
  where id = v_invite.id;

  return v_invite.family_id;
end;
$$;

create or replace function public.approve_family_memory_candidate(
  p_candidate_id uuid
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_candidate public.family_memory_candidates%rowtype;
  v_owner boolean;
  v_memory_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select * into v_candidate
  from public.family_memory_candidates
  where id = p_candidate_id and status = 'pending'
  for update;

  if not found then
    raise exception 'Candidate not found or already reviewed';
  end if;

  select exists (
    select 1 from public.family_members fm
    where fm.family_id = v_candidate.family_id
      and fm.user_id = auth.uid()
      and fm.role = 'owner'
  ) into v_owner;

  if not v_owner then
    raise exception 'Only the family owner can publish shared memories';
  end if;

  insert into public.family_memories(
    family_id, owner_user_id, visibility, content, category, importance, source_conversation_id
  )
  values (
    v_candidate.family_id, null, 'shared', v_candidate.content,
    v_candidate.category, 3, v_candidate.source_conversation_id
  )
  returning id into v_memory_id;

  update public.family_memory_candidates
  set status = 'accepted', reviewed_at = now()
  where id = p_candidate_id;

  return v_memory_id;
end;
$$;

create or replace function public.reject_family_memory_candidate(
  p_candidate_id uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.family_memory_candidates
  set status = 'rejected', reviewed_at = now()
  where id = p_candidate_id
    and status = 'pending'
    and (
      user_id = auth.uid()
      or public.is_family_owner(family_id)
    );
end;
$$;

grant execute on function public.create_family(text, text) to authenticated;
grant execute on function public.create_family_invite(integer) to authenticated;
grant execute on function public.join_family(text, text) to authenticated;
grant execute on function public.approve_family_memory_candidate(uuid) to authenticated;
grant execute on function public.reject_family_memory_candidate(uuid) to authenticated;

-- The authenticated profile may change its own display name, but cannot promote itself to owner.
create or replace function public.update_my_family_display_name(
  p_display_name text
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or nullif(trim(p_display_name), '') is null then
    raise exception 'Authenticated user and display name are required';
  end if;
  update public.family_members
  set display_name = left(trim(p_display_name), 60)
  where user_id = auth.uid();
end;
$$;

grant execute on function public.update_my_family_display_name(text) to authenticated;
