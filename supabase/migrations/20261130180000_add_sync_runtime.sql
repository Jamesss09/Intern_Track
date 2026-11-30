-- Runtime support for Phase 6 synchronization.
--
-- The timestamp function lets a pull use a server-clock upper bound. The
-- private avatar bucket stores one fixed JPEG per Auth user, and every object
-- policy derives ownership from the first path segment rather than trusting a
-- client-supplied user identifier.

set lock_timeout = '10s';
set statement_timeout = '60s';

create or replace function public.sync_server_time()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select statement_timestamp();
$$;

revoke all on function public.sync_server_time() from public, anon;
grant execute on function public.sync_server_time() to authenticated;

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'interntrack-avatars',
  'interntrack-avatars',
  false,
  2097152,
  array['image/jpeg']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Users read their own InternTrack avatar"
on storage.objects for select
to authenticated
using (
  bucket_id = 'interntrack-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "Users upload their own InternTrack avatar"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'interntrack-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "Users replace their own InternTrack avatar"
on storage.objects for update
to authenticated
using (
  bucket_id = 'interntrack-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'interntrack-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "Users delete their own InternTrack avatar"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'interntrack-avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
