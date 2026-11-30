-- Phone-only private family access: exactly four pre-approved numbers.
-- Keep the actual phone numbers out of Git. Insert them in Supabase SQL Editor
-- after this migration, using slots 1..4.

create table if not exists public.family_phone_allowlist (
  slot smallint primary key check (slot between 1 and 4),
  phone_e164 text not null unique
    check (
      phone_e164 like '+%'
      and char_length(phone_e164) between 9 and 16
      and substring(phone_e164 from 2) ~ '^[1-9][0-9]{7,14}$'
    ),
  member_label text,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.family_phone_allowlist enable row level security;
revoke all on public.family_phone_allowlist from anon, authenticated;
grant all on public.family_phone_allowlist to service_role;

create or replace function public.family_guard_auth_user_phone()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $family_phone$
begin
  if new.phone is null or not exists (
    select 1
    from public.family_phone_allowlist a
    where a.phone_e164 = new.phone
      and a.auth_user_id is null
  ) then
    raise exception using
      errcode = '42501',
      message = 'This phone number is not on the family allowlist';
  end if;
  return new;
end;
$family_phone$;

drop trigger if exists family_auth_phone_allowlist_guard on auth.users;
create trigger family_auth_phone_allowlist_guard
before insert on auth.users
for each row execute function public.family_guard_auth_user_phone();

create or replace function public.family_bind_auth_user_phone()
returns trigger
language plpgsql
security definer
set search_path = public
as $family_bind$
begin
  update public.family_phone_allowlist
  set auth_user_id = new.id
  where phone_e164 = new.phone
    and auth_user_id is null;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'This phone number is already assigned or not approved';
  end if;
  return new;
end;
$family_bind$;

drop trigger if exists family_auth_phone_allowlist_bind on auth.users;
create trigger family_auth_phone_allowlist_bind
after insert on auth.users
for each row execute function public.family_bind_auth_user_phone();

-- Exactly one shared family space in this private installation.
create or replace function public.family_enforce_single_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $family_group$
begin
  perform pg_advisory_xact_lock(74102026);
  if exists (select 1 from public.family_groups) then
    raise exception 'The family space already exists. Join it using an invitation.';
  end if;
  return new;
end;
$family_group$;

drop trigger if exists family_single_group_guard on public.family_groups;
create trigger family_single_group_guard
before insert on public.family_groups
for each row execute function public.family_enforce_single_group();

-- A user can join only if their verified Auth phone owns one of the four slots.
-- The family row lock serializes concurrent joins before checking the four-person cap.
create or replace function public.family_enforce_member_limit()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $family_member$
declare
  v_count integer;
  v_family_id uuid;
begin
  select id into v_family_id
  from public.family_groups
  where id = new.family_id
  for update;

  if v_family_id is null then
    raise exception 'Family space not found';
  end if;

  if not exists (
    select 1
    from auth.users u
    join public.family_phone_allowlist a
      on a.phone_e164 = u.phone and a.auth_user_id = u.id
    where u.id = new.user_id
  ) then
    raise exception using
      errcode = '42501',
      message = 'Only one of the four approved phone numbers can join this family';
  end if;

  select count(*) into v_count
  from public.family_members
  where family_id = new.family_id;

  if v_count >= 4 then
    raise exception 'The family space is limited to four members';
  end if;

  return new;
end;
$family_member$;

drop trigger if exists family_member_limit_guard on public.family_members;
create trigger family_member_limit_guard
before insert on public.family_members
for each row execute function public.family_enforce_member_limit();
