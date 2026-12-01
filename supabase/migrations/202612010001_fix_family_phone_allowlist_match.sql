-- Fix family membership validation for accounts already verified and bound
-- through the private four-number allowlist during login.
-- The auth_user_id binding is established only after the login endpoint has
-- verified the submitted phone against family_phone_allowlist.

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
  -- Serialize joins for this family so two simultaneous invites cannot exceed the four-person cap.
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

  -- Prefer the verified allowlist-to-Auth binding created during login.
  -- Fall back to a normalized phone comparison only for an unbound allowlist row.
  select slot into v_slot
  from public.family_phone_allowlist
  where auth_user_id = new.user_id
     or (
       auth_user_id is null
       and v_phone is not null
       and regexp_replace(phone_e164, '[^0-9]', '', 'g') =
           regexp_replace(v_phone, '[^0-9]', '', 'g')
     )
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
