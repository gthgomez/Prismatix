-- Disposable PostgreSQL only. The replay harness supplies Supabase's schema and roles.
begin;
-- Mirror the existing Data API table grants in a plain PostgreSQL fixture.
grant select, insert, update, delete on public.conversations to authenticated;
grant select on public.conversations to anon;
grant select, update on public.messages, public.artifacts to authenticated;
grant select on public.projects, public.project_documents, public.project_document_chunks to authenticated;

insert into auth.users(id) values
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
insert into public.projects(id,user_id,name) values
  ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','A'),
  ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','B');
insert into public.conversations(id,user_id) values
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
  ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002');
insert into public.messages(id,conversation_id,role,content) values
  ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','user','a'),
  ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002','user','b');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
do $test$
declare
  own_parent uuid := '30000000-0000-4000-8000-000000000001';
  other_parent uuid := '30000000-0000-4000-8000-000000000002';
  own_project uuid := '20000000-0000-4000-8000-000000000001';
  other_project uuid := '20000000-0000-4000-8000-000000000002';
  own_message uuid := '40000000-0000-4000-8000-000000000001';
  other_message uuid := '40000000-0000-4000-8000-000000000002';
  child uuid := gen_random_uuid();
begin
  if exists(select from public.conversations where id=other_parent) then
    raise exception 'Unexpected foreign conversation';
  end if;
  insert into public.conversations(id,user_id,project_id,parent_conversation_id,forked_from_message_id)
    values(child,auth.uid(),own_project,own_parent,own_message);
  update public.conversations set title='Renamed',project_id=null where id=child;
  if not found then raise exception 'Could not update owned branch'; end if;

  begin
    update public.conversations set project_id=other_project where id=child;
    raise exception 'Foreign project accepted on update';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.conversations(id,user_id,project_id) values(gen_random_uuid(),auth.uid(),other_project);
    raise exception 'Foreign project accepted on insert';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.conversations set parent_conversation_id=other_parent,forked_from_message_id=null where id=child;
    raise exception 'Foreign parent accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.conversations set forked_from_message_id=other_message where id=child;
    raise exception 'Mismatched boundary accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.conversations set user_id='10000000-0000-4000-8000-000000000002' where id=child;
    raise exception 'Owner transfer accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.conversations set parent_conversation_id=child, forked_from_message_id=null where id=child;
    raise exception 'Self-parent accepted';
  exception when insufficient_privilege then null;
  end;
  perform public.increment_token_count(child,3);
  perform public.increment_token_count(other_parent,3);
  if (select total_tokens from public.conversations where id=child) is distinct from 3 then
    raise exception 'Owner counter failed';
  end if;
  perform public.px17_record_message_version(own_message,'revision',null);
  perform public.px22_search_project_knowledge(own_project,'fixture',5);
  delete from public.conversations where id=own_parent;
  if not exists(select from public.conversations where id=child and parent_conversation_id is null
                and forked_from_message_id is null) then
    raise exception 'Branch did not survive deletion of parent';
  end if;
end
$test$;
reset role;
do $test$
begin
  if (select total_tokens from public.conversations where id='30000000-0000-4000-8000-000000000002') is distinct from 0 then
    raise exception 'Foreign counter changed';
  end if;
  if exists (
    select 1 from pg_proc p where p.oid in (
      'public.increment_token_count(uuid,integer)'::regprocedure,
      'public.px17_record_message_version(uuid,text,text)'::regprocedure,
      'public.px22_search_project_knowledge(uuid,text,integer)'::regprocedure,
      'public.px29_save_artifact_revision(uuid,text,text)'::regprocedure
    ) and (p.prosecdef or has_function_privilege('anon',p.oid,'execute')
           or not has_function_privilege('authenticated',p.oid,'execute'))
  ) then raise exception 'Unexpected RPC privilege'; end if;
  if exists (
    select from pg_policies where schemaname in ('public','prismatix_internal')
      and replace(concat(qual,with_check),'SELECT auth.uid()', '') like '%auth.uid()%'
  ) then raise exception 'Uncached owner lookup'; end if;
end
$test$;
-- Even a stale subject claim cannot qualify the anonymous role.
set local role anon;
do $test$
begin
  if exists (select from public.conversations) then raise exception 'Anonymous read'; end if;
end
$test$;
rollback;
