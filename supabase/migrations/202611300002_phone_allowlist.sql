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

-- Exactly one shared family space in this private installation.
create or replace function public.family_enforce_single_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $family_group$
begin
  perform pg_advisory_xact_lock(74102026);
  if (select count(*) from public.family_phone_allowlist) <> 4 then
    raise exception 'Add exactly four approved phone numbers before creating the family space';
  end if;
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
  v_phone text;
  v_slot smallint;
begin
  -- Serialize joins for this family so two simultaneous invites cannot exceed four.
  select id into v_family_id
  from public.family_groups
  where id = new.family_id
  for update;

  if v_family_id is null then
    raise exception 'Family space not found';
  end if;

  select phone into v_phone
  from auth.users
  where id = new.user_id;

  if v_phone is null then
    raise exception using
      errcode = '42501',
      message = 'A verified phone number is required to join this family';
  end if;

  -- Each of the four allowlisted numbers may be linked to one Supabase account.
  select slot into v_slot
  from public.family_phone_allowlist
  where phone_e164 = v_phone
    and (auth_user_id is null or auth_user_id = new.user_id)
  for update;

  if v_slot is null then
    raise exception using
      errcode = '42501',
      message = 'This account does not match one of the four approved family numbers';
  end if;

  select count(*) into v_count
  from public.family_members
  where family_id = new.family_id;

  if v_count >= 4 then
    raise exception 'The family space is limited to four members';
  end if;

  update public.family_phone_allowlist
  set auth_user_id = new.user_id
  where slot = v_slot
    and (auth_user_id is null or auth_user_id = new.user_id);

  return new;
end;
$family_member$;

drop trigger if exists family_member_limit_guard on public.family_members;
create trigger family_member_limit_guard
before insert on public.family_members
for each row execute function public.family_enforce_member_limit();
