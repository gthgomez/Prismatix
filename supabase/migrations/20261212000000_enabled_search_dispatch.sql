-- Search is not an inference route. Keep disabled credentials available to
-- provider settings, but never resolve one for a chargeable search.
create or replace function public.get_enabled_brave_search_key(p_subject_id uuid)
returns text
language sql stable security definer
set search_path = pg_catalog, prismatix_internal
as $$
  select k.key_ciphertext
  from prismatix_internal.user_provider_keys k
  where k.subject_id = p_subject_id and k.provider = 'brave' and k.enabled;
$$;

revoke all on function public.get_enabled_brave_search_key(uuid) from public, anon, authenticated;
grant execute on function public.get_enabled_brave_search_key(uuid) to service_role;
