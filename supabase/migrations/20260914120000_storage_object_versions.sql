-- When each Storage object was last written, for many paths in one query.
--
-- Signed URLs get a new token on every signing, so the app's image cache
-- (keyed by URL) missed on every poll and every history load, re-downloading
-- the same stills. Storage was ~90% of this project's egress. `api/` pairs a
-- signed URL with this version so the app can cache by path + version, which
-- still changes when a still is rewritten in place (base skeleton, then the
-- flaw callout).
--
-- security invoker: service_role can already read storage.objects. Execution
-- is service-only, like the other hosting RPCs.
create function public.storage_object_versions(bucket text, paths text[])
returns table(name text, version text)
language plpgsql
stable
set search_path to ''
as $$
begin
  return query
  select o.name, (extract(epoch from o.updated_at) * 1000000)::bigint::text
  from storage.objects o
  where o.bucket_id = bucket and o.name = any(paths);
end;
$$;

revoke all on function public.storage_object_versions(text, text[]) from public, anon, authenticated;
grant execute on function public.storage_object_versions(text, text[]) to service_role;
