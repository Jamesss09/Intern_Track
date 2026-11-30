begin;
set local role postgres;
set local search_path = public, extensions;
create extension if not exists pgtap with schema extensions;
select plan(7);

select has_function(
  'public',
  'sync_server_time',
  array[]::text[],
  'server-clock synchronization function exists'
);

select function_returns(
  'public',
  'sync_server_time',
  array[]::text[],
  'timestamp with time zone',
  'server-clock function returns timestamptz'
);

select ok(
  has_function_privilege('authenticated', 'public.sync_server_time()', 'execute'),
  'authenticated users can read the synchronization clock'
);

select ok(
  not has_function_privilege('anon', 'public.sync_server_time()', 'execute'),
  'anonymous users cannot read the synchronization clock'
);

select results_eq(
  $$select public, file_size_limit
      from storage.buckets
     where id = 'interntrack-avatars'$$,
  $$values (false, 2097152::bigint)$$,
  'avatar bucket is private and size-limited'
);

select results_eq(
  $$select allowed_mime_types
      from storage.buckets
     where id = 'interntrack-avatars'$$,
  $$values (array['image/jpeg']::text[])$$,
  'avatar bucket accepts JPEG files only'
);

select is(
  (
    select count(*)
      from pg_policies
     where schemaname = 'storage'
       and tablename = 'objects'
       and policyname like 'Users % their own InternTrack avatar'
  ),
  4::bigint,
  'avatar objects have owner-only select, insert, update, and delete policies'
);

select * from finish();
rollback;
