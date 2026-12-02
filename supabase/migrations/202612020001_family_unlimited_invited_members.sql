-- Invite-only family membership without a fixed four-phone/four-member cap.
-- Existing allowlist rows remain for legacy owner accounts and their Auth binding.

create or replace function public.family_enforce_single_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $family_group$
begin
  perform pg_advisory_xact_lock(74102026);

  if exists (
    select 1
    from public.family_groups
    where id <> new.id
  ) then
    raise exception 'Only one family space is supported';
  end if;

  return new;
end;
$family_group$;

drop trigger if exists family_member_limit_guard on public.family_members;
drop function if exists public.family_enforce_member_limit();

create or replace function public.family_enforce_member_access()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $family_member$
declare
  v_family_id uuid;
  v_phone text;
  v_phone_confirmed_at timestamptz;
begin
  if auth.uid() is null or new.user_id <> auth.uid() then
    raise exception using
      errcode = '42501',
      message = 'A signed-in account may only add itself to a family';
  end if;

  select id into v_family_id
  from public.family_groups
  where id = new.family_id
  for update;

  if v_family_id is null then
    raise exception 'Family space not found';
  end if;

  select phone, phone_confirmed_at
  into v_phone, v_phone_confirmed_at
  from auth.users
  where id = new.user_id;

  if v_phone is null or v_phone_confirmed_at is null then
    raise exception using
      errcode = '42501',
      message = 'A verified phone number is required to join this family';
  end if;

  if exists (
    select 1
    from public.family_members
    where user_id = new.user_id
  ) then
    raise exception 'This account already belongs to a family';
  end if;

  return new;
end;
$family_member$;

create trigger family_member_access_guard
before insert on public.family_members
for each row execute function public.family_enforce_member_access();
