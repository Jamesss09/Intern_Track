begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(14);

insert into auth.users (id, email, raw_user_meta_data)
values
  (
    '11111111-1111-4111-8111-111111111111',
    'internship-owner@example.com',
    '{"full_name":"Internship Owner"}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'internship-other@example.com',
    '{"full_name":"Internship Other"}'::jsonb
  );

insert into public.internships (
  id, user_id, company_name, position, required_hours, start_date, is_active
)
values
  (
    '33333333-3333-4333-8333-333333333333',
    '11111111-1111-4111-8111-111111111111',
    'Owner Company',
    'IT Intern',
    486,
    '2026-06-01',
    true
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    '22222222-2222-4222-8222-222222222222',
    'Other Company',
    'Support Intern',
    486,
    '2026-06-01',
    true
  );

set local role anon;

select throws_ok(
  $$select * from public.internships$$,
  '42501',
  null,
  'anon cannot read internships'
);
select throws_ok(
  $$insert into public.internships
      (id, user_id, company_name, position, required_hours, start_date, is_active)
    values
      ('55555555-5555-4555-8555-555555555555',
       '11111111-1111-4111-8111-111111111111',
       'Anonymous', 'Intern', 100, '2026-06-01', false)$$,
  '42501',
  null,
  'anon cannot insert internships'
);
select throws_ok(
  $$update public.internships set company_name = 'Anonymous'$$,
  '42501',
  null,
  'anon cannot update internships'
);
select throws_ok(
  $$delete from public.internships$$,
  '42501',
  null,
  'anon cannot delete internships'
);

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select count(*) from public.internships$$,
  array[1::bigint],
  'an owner reads only their internship'
);
select results_eq(
  $$insert into public.internships
      (id, user_id, company_name, position, required_hours, start_date, is_active)
    values
      ('55555555-5555-4555-8555-555555555555',
       '11111111-1111-4111-8111-111111111111',
       'Archived Company', 'Intern', 100, '2025-01-01', false)
    returning company_name$$,
  array['Archived Company'],
  'an owner creates their own internship'
);
select throws_ok(
  $$insert into public.internships
      (id, user_id, company_name, position, required_hours, start_date, is_active)
    values
      ('66666666-6666-4666-8666-666666666666',
       '22222222-2222-4222-8222-222222222222',
       'Stolen Company', 'Intern', 100, '2025-01-01', false)$$,
  '42501',
  null,
  'a user cannot create an internship for another owner'
);
select results_eq(
  $$update public.internships
       set company_name = 'Owner Company Updated'
     where id = '33333333-3333-4333-8333-333333333333'::uuid
     returning company_name$$,
  array['Owner Company Updated'],
  'an owner updates their internship'
);
select throws_ok(
  $$delete from public.internships
     where id = '33333333-3333-4333-8333-333333333333'::uuid$$,
  '42501',
  null,
  'an owner cannot hard-delete an internship'
);

set local request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';

select is_empty(
  $$select company_name from public.internships
     where id = '33333333-3333-4333-8333-333333333333'::uuid$$,
  'another user cannot read the owner internship'
);
select is_empty(
  $$update public.internships
       set company_name = 'Stolen'
     where id = '33333333-3333-4333-8333-333333333333'::uuid
     returning company_name$$,
  'another user cannot update the owner internship'
);
select is_empty(
  $$update public.internships
       set deleted_at = now()
     where id = '33333333-3333-4333-8333-333333333333'::uuid
     returning id$$,
  'another user cannot soft-delete the owner internship'
);

set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select company_name from public.internships
     where id = '33333333-3333-4333-8333-333333333333'::uuid$$,
  array['Owner Company Updated'],
  'denied changes left the owner internship unchanged'
);
select throws_ok(
  $$insert into public.internships
      (id, user_id, company_name, position, required_hours, start_date, is_active)
    values
      ('77777777-7777-4777-8777-777777777777',
       '11111111-1111-4111-8111-111111111111',
       'Second Active Company', 'Intern', 100, '2026-07-01', true)$$,
  '23505',
  null,
  'the database permits only one active internship per owner'
);

select * from finish();
rollback;
