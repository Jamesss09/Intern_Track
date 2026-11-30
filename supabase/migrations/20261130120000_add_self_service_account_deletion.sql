-- Client-safe account deletion.
--
-- The mobile app has only its publishable key. This SECURITY DEFINER function
-- can remove exactly the Auth user named by the caller's verified JWT; it takes
-- no user ID argument and cannot be used to target another account.

set lock_timeout = '10s';
set statement_timeout = '60s';

create function public.delete_own_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    raise exception using
      errcode = '42501',
      message = 'Authentication is required to delete an account.';
  end if;

  delete from auth.users
   where id = caller_id;

  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'The authenticated account no longer exists.';
  end if;
end;
$$;

revoke all on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;

comment on function public.delete_own_account() is
  'Deletes only the Auth account identified by auth.uid(); cascades all owned cloud data.';
