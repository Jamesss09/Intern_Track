begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into auth.users (id, email, raw_user_meta_data)
values
  (
    '11111111-1111-4111-8111-111111111111',
    'record-owner@example.com',
    '{"full_name":"Record Owner"}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'record-other@example.com',
    '{"full_name":"Record Other"}'::jsonb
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

insert into public.time_records (
  id, user_id, internship_id, date, time_in, time_out,
  am_time_in, am_time_out, pm_time_in, pm_time_out,
  break_minutes, total_minutes, notes
)
values
  (
    '55555555-5555-4555-8555-555555555555',
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    '2026-09-01', '08:00', '17:00',
    '08:00', '12:00', '13:00', '17:00',
    0, 480, 'Owner record'
  ),
  (
    '66666666-6666-4666-8666-666666666666',
    '22222222-2222-4222-8222-222222222222',
    '44444444-4444-4444-8444-444444444444',
    '2026-09-01', '08:00', '17:00',
    '08:00', '12:00', '13:00', '17:00',
    0, 480, 'Other record'
  );

set local role anon;

select throws_ok(
  $$select * from public.time_records$$,
  '42501',
  null,
  'anon cannot read time records'
);
select throws_ok(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes)
    values
      ('77777777-7777-4777-8777-777777777777',
       '11111111-1111-4111-8111-111111111111',
       '33333333-3333-4333-8333-333333333333',
       '2026-09-02', '08:00', '12:00', '08:00', '12:00', 0, 240)$$,
  '42501',
  null,
  'anon cannot insert time records'
);
select throws_ok(
  $$update public.time_records set notes = 'Anonymous'$$,
  '42501',
  null,
  'anon cannot update time records'
);
select throws_ok(
  $$delete from public.time_records$$,
  '42501',
  null,
  'anon cannot delete time records'
);

set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select count(*) from public.time_records$$,
  array[1::bigint],
  'an owner reads only their time records'
);
select results_eq(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes, notes)
    values
      ('77777777-7777-4777-8777-777777777777',
       '11111111-1111-4111-8111-111111111111',
       '33333333-3333-4333-8333-333333333333',
       '2026-09-02', '08:00', '12:00', '08:00', '12:00', 0, 240,
       'New owner record')
    returning notes$$,
  array['New owner record'],
  'an owner creates their own time record'
);
select throws_ok(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes)
    values
      ('88888888-8888-4888-8888-888888888888',
       '22222222-2222-4222-8222-222222222222',
       '44444444-4444-4444-8444-444444444444',
       '2026-09-02', '08:00', '12:00', '08:00', '12:00', 0, 240)$$,
  '42501',
  null,
  'a user cannot create a time record for another owner'
);
select throws_ok(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes)
    values
      ('99999999-9999-4999-8999-999999999999',
       '11111111-1111-4111-8111-111111111111',
       '44444444-4444-4444-8444-444444444444',
       '2026-09-03', '08:00', '12:00', '08:00', '12:00', 0, 240)$$,
  '23503',
  null,
  'a time record cannot use another owner internship'
);
select results_eq(
  $$update public.time_records
       set notes = 'Owner record updated'
     where id = '55555555-5555-4555-8555-555555555555'::uuid
     returning notes$$,
  array['Owner record updated'],
  'an owner updates their time record'
);
select throws_ok(
  $$delete from public.time_records
     where id = '55555555-5555-4555-8555-555555555555'::uuid$$,
  '42501',
  null,
  'an owner cannot hard-delete a time record'
);

set local request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';

select is_empty(
  $$select notes from public.time_records
     where id = '55555555-5555-4555-8555-555555555555'::uuid$$,
  'another user cannot read the owner time record'
);
select is_empty(
  $$update public.time_records
       set notes = 'Stolen'
     where id = '55555555-5555-4555-8555-555555555555'::uuid
     returning notes$$,
  'another user cannot update the owner time record'
);
select is_empty(
  $$update public.time_records
       set deleted_at = now()
     where id = '55555555-5555-4555-8555-555555555555'::uuid
     returning id$$,
  'another user cannot soft-delete the owner time record'
);

set local request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select notes from public.time_records
     where id = '55555555-5555-4555-8555-555555555555'::uuid$$,
  array['Owner record updated'],
  'denied changes left the owner time record unchanged'
);
select throws_ok(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes)
    values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
       '11111111-1111-4111-8111-111111111111',
       '33333333-3333-4333-8333-333333333333',
       '2026-09-04', '08:00', '12:00', '08:00', null, 0, 240)$$,
  '23514',
  null,
  'a half-filled attendance session is rejected'
);
select throws_ok(
  $$insert into public.time_records
      (id, user_id, internship_id, date, time_in, time_out,
       am_time_in, am_time_out, break_minutes, total_minutes)
    values
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
       '11111111-1111-4111-8111-111111111111',
       '33333333-3333-4333-8333-333333333333',
       '2026-09-01', '08:00', '12:00', '08:00', '12:00', 0, 240)$$,
  '23505',
  null,
  'an active time record cannot duplicate internship, date, and time in'
);
select results_eq(
  $$select total_hours from public.time_records
     where id = '55555555-5555-4555-8555-555555555555'::uuid$$,
  array[8.00::numeric],
  'total hours are generated from total minutes'
);

select * from finish();
rollback;
