alter table public.profiles
  add column username text,
  drop constraint profiles_full_name_present,
  add constraint profiles_username_length
    check (username is null or char_length(btrim(username)) between 1 and 40),
  add constraint profiles_full_name_present
    check (char_length(btrim(full_name)) between 1 and 120 or (full_name = '' and username is not null));

grant update (username) on table public.profiles to authenticated;

create or replace function private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  display_username text := nullif(left(btrim(new.raw_user_meta_data ->> 'username'), 40), '');
begin
  insert into public.profiles (id, username, full_name, student_id, course, year_level, block)
  values (
    new.id,
    display_username,
    left(
      coalesce(
        nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
        case when display_username is not null then '' end,
        nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
        'Student'
      ),
      120
    ),
    nullif(left(btrim(coalesce(new.raw_user_meta_data ->> 'student_id', '')), 50), ''),
    nullif(left(btrim(coalesce(new.raw_user_meta_data ->> 'course', '')), 120), ''),
    nullif(left(btrim(coalesce(new.raw_user_meta_data ->> 'year_level', '')), 50), ''),
    nullif(left(btrim(coalesce(new.raw_user_meta_data ->> 'block', '')), 50), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
