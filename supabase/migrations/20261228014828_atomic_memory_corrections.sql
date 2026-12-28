-- Preserve the existing signature, owner and service-role-only execute grants.
-- Both legacy callers and memory_correct must use the same atomic write.
create or replace function public.memory_control(
  p_subject_id uuid,
  p_action text,
  p_item_id uuid default null,
  p_text text default null,
  p_enabled boolean default null,
  p_forget_on_chat_delete boolean default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  old_item public.memory_items;
  new_id uuid;
begin
  if p_action = 'settings' then
    insert into public.memory_settings(user_id, enabled, forget_on_chat_delete)
    values (p_subject_id, coalesce(p_enabled, true), coalesce(p_forget_on_chat_delete, true))
    on conflict (user_id) do update set
      enabled = coalesce(p_enabled, memory_settings.enabled),
      forget_on_chat_delete = coalesce(p_forget_on_chat_delete, memory_settings.forget_on_chat_delete),
      updated_at = now();
    return public.memory_status(p_subject_id);
  end if;

  if p_action = 'retry' then
    update prismatix_internal.memory_jobs
    set state = 'queued', attempts = 0, error_code = null, updated_at = now()
    where subject_id = p_subject_id and state in ('failed', 'deferred');
    return public.memory_status(p_subject_id);
  end if;

  if p_action in ('forget', 'correct') then
    -- A concurrent edit or forget may have completed while acquiring the lock.
    select * into old_item
    from public.memory_items
    where id = p_item_id and user_id = p_subject_id
    for update;

    if p_action = 'correct' then
      if not found or old_item.state <> 'active' or old_item.expires_at <= clock_timestamp() then
        raise exception 'memory_conflict' using errcode = 'PT409';
      end if;
    elsif not found then
      raise exception 'memory_not_found' using errcode = 'P0002';
    end if;

    insert into prismatix_internal.memory_suppressed_sources(user_id, message_id)
    select user_id, message_id from public.memory_sources
    where item_id = p_item_id and user_id = p_subject_id and message_id is not null
    on conflict do nothing;

    update public.memory_items
    set state = case when p_action = 'correct' then 'superseded' else 'forgotten' end,
        updated_at = now()
    where id = p_item_id and user_id = p_subject_id;

    if p_action = 'forget' then
      return jsonb_build_object('ok', true);
    end if;
  end if;

  if p_action is null or p_action not in ('remember', 'correct')
     or p_text is null or length(trim(p_text)) not between 3 and 500 then
    raise exception 'invalid_memory_action';
  end if;
  if not public.memory_allowed(p_subject_id) then
    raise exception 'memory_not_enabled' using errcode = '42501';
  end if;

  if p_action = 'correct' then
    -- Let the unique index resolve locale-specific equivalence and competing
    -- writes. A conflict must roll back suppression and supersession as well.
    insert into public.memory_items(user_id, kind, text, basis, supersedes_id)
    values (p_subject_id, 'fact', trim(p_text), 'manual', p_item_id)
    on conflict (user_id, fingerprint) do nothing
    returning id into new_id;
    -- The unique index or source suppression can also have blocked on a writer.
    if not found or old_item.expires_at <= clock_timestamp() then
      raise exception 'memory_conflict' using errcode = 'PT409';
    end if;
  else
    insert into public.memory_items(user_id, kind, text, basis)
    values (p_subject_id, 'fact', trim(p_text), 'manual')
    on conflict (user_id, fingerprint) do update
    set state = 'active', basis = 'manual', updated_at = now()
    returning id into new_id;
  end if;

  return (select public.memory_payload(i) from public.memory_items i where i.id = new_id);
end
$$;

-- The new endpoint calls this entry point exclusively, so an older database
-- cannot silently accept a correction through its legacy upsert.
create function public.memory_correct(p_subject_id uuid, p_item_id uuid, p_text text)
returns jsonb language sql security invoker set search_path = '' as $$
  select public.memory_control(p_subject_id, 'correct', p_item_id, p_text)
$$;

revoke all on function public.memory_correct(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.memory_correct(uuid, uuid, text) to service_role;
