begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(18);

select ok(to_regclass('public.profiles') is not null, 'profiles table exists');
select ok(to_regclass('public.internships') is not null, 'internships table exists');
select ok(to_regclass('public.time_records') is not null, 'time_records table exists');

select ok(
  (select relrowsecurity
     from pg_class
    where oid = 'public.profiles'::regclass),
  'profiles has RLS enabled'
);
select ok(
  (select relrowsecurity
     from pg_class
    where oid = 'public.internships'::regclass),
  'internships has RLS enabled'
);
select ok(
  (select relrowsecurity
     from pg_class
    where oid = 'public.time_records'::regclass),
  'time_records has RLS enabled'
);

select is(
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'profiles'),
  2::bigint,
  'profiles has one select and one update policy'
);
select is(
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'internships'),
  3::bigint,
  'internships has select, insert, and update policies'
);
select is(
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'time_records'),
  3::bigint,
  'time_records has select, insert, and update policies'
);

insert into auth.users (id, email, raw_user_meta_data)
values (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'schema-owner@example.com',
  '{"full_name":"Schema Owner","student_id":"2026-0001"}'::jsonb
);

select results_eq(
  $$select full_name from public.profiles
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  array['Schema Owner'],
  'an Auth insert creates the matching profile'
);
select results_eq(
  $$select student_id from public.profiles
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  array['2026-0001'],
  'the profile trigger copies non-authorizing metadata'
);
select results_eq(
  $$select version from public.profiles
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  array[1::bigint],
  'new rows begin at sync version 1'
);

update public.profiles
   set full_name = 'Schema Owner Updated'
 where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

select results_eq(
  $$select version from public.profiles
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  array[2::bigint],
  'an update increments the server-owned version'
);
select ok(
  (select updated_at >= created_at
     from public.profiles
    where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  'server timestamps remain ordered'
);

select ok(
  (select attgenerated = 's'
     from pg_attribute
    where attrelid = 'public.time_records'::regclass
      and attname = 'total_hours'
      and not attisdropped),
  'total_hours is generated from authoritative minutes'
);

select ok(
  not has_table_privilege('authenticated', 'public.profiles', 'delete'),
  'authenticated users cannot hard-delete profiles'
);
select ok(
  not has_table_privilege('authenticated', 'public.internships', 'delete'),
  'authenticated users cannot hard-delete internships'
);
select ok(
  not has_table_privilege('authenticated', 'public.time_records', 'delete'),
  'authenticated users cannot hard-delete time records'
);
select ok(
  exists (
    select 1
      from pg_constraint
     where conrelid = 'public.time_records'::regclass
       and conname = 'time_records_session_order'
  ),
  'time_records rejects a PM session that starts before AM ends'
);

select * from finish();
rollback;
