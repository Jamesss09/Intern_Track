begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, email, raw_user_meta_data)
values
  (
    '11111111-1111-4111-8111-111111111111',
    'profile-owner@example.com',
    '{"full_name":"Profile Owner"}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'profile-other@example.com',
    '{"full_name":"Profile Other"}'::jsonb
  );

set local role anon;

select throws_ok(
  $$select * from public.profiles$$,
  '42501',
  null,
  'anon cannot read profiles'
);
select throws_ok(
  $$insert into public.profiles (id, full_name)
    values ('11111111-1111-4111-8111-111111111111', 'Anonymous')$$,
  '42501',
  null,
  'anon cannot insert profiles'
);
select throws_ok(
  $$update public.profiles set full_name = 'Anonymous'$$,
  '42501',
  null,
  'anon cannot update profiles'
);
select throws_ok(
  $$delete from public.profiles$$,
  '42501',
  null,
  'anon cannot delete profiles'
);

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select full_name from public.profiles
     where id = '11111111-1111-4111-8111-111111111111'::uuid$$,
  array['Profile Owner'],
  'an owner reads their profile'
);
select results_eq(
  $$update public.profiles
       set full_name = 'Profile Owner Updated'
     where id = '11111111-1111-4111-8111-111111111111'::uuid
     returning full_name$$,
  array['Profile Owner Updated'],
  'an owner updates their profile'
);
select throws_ok(
  $$insert into public.profiles (id, full_name)
    values ('33333333-3333-4333-8333-333333333333', 'Direct Insert')$$,
  '42501',
  null,
  'clients cannot bypass trigger-created profiles'
);
select throws_ok(
  $$delete from public.profiles
     where id = '11111111-1111-4111-8111-111111111111'::uuid$$,
  '42501',
  null,
  'an owner cannot hard-delete their profile'
);

set local request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';

select is_empty(
  $$select full_name from public.profiles
     where id = '11111111-1111-4111-8111-111111111111'::uuid$$,
  'another user cannot read the owner profile'
);
select is_empty(
  $$update public.profiles
       set full_name = 'Stolen'
     where id = '11111111-1111-4111-8111-111111111111'::uuid
     returning full_name$$,
  'another user cannot update the owner profile'
);

set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select full_name from public.profiles
     where id = '11111111-1111-4111-8111-111111111111'::uuid$$,
  array['Profile Owner Updated'],
  'the denied update left the owner profile unchanged'
);

select * from finish();
rollback;
