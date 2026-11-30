begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(
  to_regprocedure('public.delete_own_account()') is not null,
  'the self-service account deletion function exists'
);
select ok(
  not has_function_privilege('anon', 'public.delete_own_account()', 'execute'),
  'anonymous clients cannot execute account deletion'
);
select ok(
  has_function_privilege('authenticated', 'public.delete_own_account()', 'execute'),
  'authenticated clients can execute account deletion'
);

insert into auth.users (id, email, raw_user_meta_data)
values
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'delete-owner@example.com',
    '{"full_name":"Delete Owner"}'::jsonb
  ),
  (
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'delete-other@example.com',
    '{"full_name":"Delete Other"}'::jsonb
  );

insert into public.internships (
  id, user_id, company_name, position, required_hours, start_date
)
values (
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'Delete Test Company',
  'Intern',
  100,
  '2026-11-30'
);

set local role anon;
select throws_ok(
  $$select public.delete_own_account()$$,
  '42501',
  null,
  'an anonymous caller cannot invoke deletion'
);

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select lives_ok(
  $$select public.delete_own_account()$$,
  'an authenticated user can delete their own account'
);

set local role postgres;
select is_empty(
  $$select id from auth.users
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  'the caller Auth row is deleted'
);
select is_empty(
  $$select id from public.profiles
     where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$,
  'the caller profile and owned cloud data cascade'
);
select results_eq(
  $$select id from auth.users
     where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid$$,
  array['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid],
  'another Auth account is untouched'
);

select * from finish();
rollback;
