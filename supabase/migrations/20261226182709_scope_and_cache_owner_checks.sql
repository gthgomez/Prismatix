-- Apply as one transaction. Keep table ownership, grants and existing RPC signatures.
-- Auth is constant per statement. Relation lookups must remain correlated per row.
set local lock_timeout = '2s';

-- Some older installations have permissive FOR ALL policies in addition to
-- the per-command rules. Permissive checks are ORed. Remove only the two
-- known redundant definitions. Leave the service role and storage untouched.
do $guard$
begin
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'conversations'
      and (
        policyname in ('Users can only access own conversations', 'Users own conversations')
        or (cmd = 'ALL' and permissive = 'PERMISSIVE'
            and roles && array['public','authenticated','anon']::name[])
      )
      and not (
        policyname in ('Users can only access own conversations', 'Users own conversations')
        and cmd = 'ALL' and permissive = 'PERMISSIVE'
        and roles = array['public']::name[] and qual is not distinct from '(auth.uid() = user_id)'
        and with_check is null
      )
  ) then
    raise exception 'Review unexpected conversation policies before upgrading';
  end if;
end
$guard$;

drop policy if exists "Users can only access own conversations" on public.conversations;
drop policy if exists "Users own conversations" on public.conversations;

-- A subquery on conversations inside its own write policy causes recursive
-- policy expansion. A non-inlined invoker function uses ordinary SELECT
-- policies, including when checking a branch's source message.
create or replace function prismatix_internal.owned_conversation_links(
  p_conversation uuid, p_project uuid, p_parent uuid, p_boundary uuid
) returns boolean
language sql stable security invoker
set search_path = ''
as $links$
  select
    (p_project is null or exists (
      select 1 from public.projects p
      where p.id = p_project and p.user_id = (select auth.uid())
    ))
    and (p_parent is null or (p_parent <> p_conversation and exists (
      select 1 from public.conversations c
      where c.id = p_parent and c.user_id = (select auth.uid())
    )))
    and (p_boundary is null or exists (
      select 1 from public.messages m
      where m.id = p_boundary and m.conversation_id = p_parent
    ))
$links$;

revoke all on function prismatix_internal.owned_conversation_links(uuid,uuid,uuid,uuid) from public, anon;
grant execute on function prismatix_internal.owned_conversation_links(uuid,uuid,uuid,uuid) to authenticated;

alter policy conversations_select_own on public.conversations to authenticated
  using (user_id = (select auth.uid()));
alter policy conversations_delete_own on public.conversations to authenticated
  using (user_id = (select auth.uid()));
alter policy conversations_insert_own on public.conversations to authenticated
  with check (
    user_id = (select auth.uid()) and
    prismatix_internal.owned_conversation_links(id, project_id, parent_conversation_id, forked_from_message_id)
  );
alter policy conversations_update_own on public.conversations to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid()) and
    prismatix_internal.owned_conversation_links(id, project_id, parent_conversation_id, forked_from_message_id)
  );

-- Update the named application policies only. Existing roles and command
-- types are preserved, including read-only policies on internal tables.

alter policy "access_grants_select_self" on prismatix_internal.access_grants
  using (subject_id = (select auth.uid()));

alter policy "executions_select_own" on prismatix_internal.executions
  using (subject_id = (select auth.uid()));

alter policy "model_calls_select_own" on prismatix_internal.model_calls
  using (exists (
    select 1 from prismatix_internal.executions e
    where e.id = model_calls.execution_id
      and e.subject_id = (select auth.uid())
  ));

alter policy "Users can delete their own artifacts" on public.artifacts
  using ((select auth.uid()) = user_id);

alter policy "Users can insert their own artifacts" on public.artifacts
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.conversations c
    where c.id = artifacts.conversation_id
      and c.user_id = (select auth.uid())
  ));

alter policy "Users can update their own artifacts" on public.artifacts
  using ((select auth.uid()) = user_id)
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.conversations c
    where c.id = artifacts.conversation_id
      and c.user_id = (select auth.uid())
  ));

alter policy "Users can view their own artifacts" on public.artifacts
  using ((select auth.uid()) = user_id);

alter policy "compare_groups_select_own" on public.compare_groups
  using (user_id = (select auth.uid()));

alter policy "conversation_memory_state_select_own" on public.conversation_memory_state
  using ((select auth.uid()) = user_id);

alter policy "cost_logs_select_own" on public.cost_logs
  using ((select auth.uid()) = user_id);

alter policy "messages_select_own" on public.messages
  using (exists (
    select 1 from public.conversations c
    where c.id = messages.conversation_id
      and c.user_id = (select auth.uid())
  ));

alter policy "messages_update_own" on public.messages
  using (exists (
    select 1 from public.conversations c
    where c.id = messages.conversation_id
      and c.user_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.conversations c
    where c.id = messages.conversation_id
      and c.user_id = (select auth.uid())
  ));

alter policy "Users can delete their own document chunks" on public.project_document_chunks
  using ((select auth.uid()) = user_id);

alter policy "Users can insert their own document chunks" on public.project_document_chunks
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.project_documents d
    where d.id = project_document_chunks.document_id
      and d.project_id = project_document_chunks.project_id
      and d.user_id = (select auth.uid())
  ));

alter policy "Users can update their own document chunks" on public.project_document_chunks
  using ((select auth.uid()) = user_id)
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.project_documents d
    where d.id = project_document_chunks.document_id
      and d.project_id = project_document_chunks.project_id
      and d.user_id = (select auth.uid())
  ));

alter policy "Users can view their own document chunks" on public.project_document_chunks
  using ((select auth.uid()) = user_id);

alter policy "Users can delete their own project documents" on public.project_documents
  using ((select auth.uid()) = user_id);

alter policy "Users can insert their own project documents" on public.project_documents
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.projects p
    where p.id = project_documents.project_id
      and p.user_id = (select auth.uid())
  ));

alter policy "Users can update their own project documents" on public.project_documents
  using ((select auth.uid()) = user_id)
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.projects p
    where p.id = project_documents.project_id
      and p.user_id = (select auth.uid())
  ));

alter policy "Users can view their own project documents" on public.project_documents
  using ((select auth.uid()) = user_id);

alter policy "Users can delete own projects" on public.projects
  using ((select auth.uid()) = user_id);

alter policy "Users can insert own projects" on public.projects
  with check ((select auth.uid()) = user_id);

alter policy "Users can update own projects" on public.projects
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

alter policy "Users can view own projects" on public.projects
  using ((select auth.uid()) = user_id);

alter policy "prompt_templates_delete_own" on public.prompt_templates
  using ((select auth.uid()) = user_id);

alter policy "prompt_templates_insert_own" on public.prompt_templates
  with check (user_id = (select auth.uid()) and (project_id is null or exists (
    select 1 from public.projects p
    where p.id = prompt_templates.project_id
      and p.user_id = (select auth.uid())
  )));

alter policy "prompt_templates_select_own" on public.prompt_templates
  using ((select auth.uid()) = user_id);

alter policy "prompt_templates_update_own" on public.prompt_templates
  using ((select auth.uid()) = user_id)
  with check (user_id = (select auth.uid()) and (project_id is null or exists (
    select 1 from public.projects p
    where p.id = prompt_templates.project_id
      and p.user_id = (select auth.uid())
  )));

alter policy "Users can delete own routing feedback" on public.routing_quality_feedback
  using ((select auth.uid()) = user_id);

alter policy "Users can insert own routing feedback" on public.routing_quality_feedback
  with check ((select auth.uid()) = user_id);

alter policy "Users can update own routing feedback" on public.routing_quality_feedback
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

alter policy "Users can view own routing feedback" on public.routing_quality_feedback
  using ((select auth.uid()) = user_id);

alter policy "user_memories_delete_own" on public.user_memories
  using ((select auth.uid()) = user_id);

alter policy "user_memories_select_own" on public.user_memories
  using ((select auth.uid()) = user_id);

alter policy "user_preferences_insert_own" on public.user_preferences
  with check ((select auth.uid()) = user_id);

alter policy "user_preferences_select_own" on public.user_preferences
  using ((select auth.uid()) = user_id);

alter policy "user_preferences_update_own" on public.user_preferences
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

alter policy "video_artifacts_select_own" on public.video_artifacts
  using (exists (
    select 1 from public.video_assets va
    where va.id = video_artifacts.asset_id
      and va.user_id = (select auth.uid())
  ));

alter policy "video_assets_delete_own" on public.video_assets
  using ((select auth.uid()) = user_id);

alter policy "video_assets_insert_own" on public.video_assets
  with check ((select auth.uid()) = user_id);

alter policy "video_assets_select_own" on public.video_assets
  using ((select auth.uid()) = user_id);

alter policy "video_jobs_select_own" on public.video_jobs
  using (exists (
    select 1 from public.video_assets va
    where va.id = video_jobs.asset_id
      and va.user_id = (select auth.uid())
  ));

-- These routines need only the caller's existing table rights. The Compare
-- and import/branch paths still require restricted ledger or message writes.
alter function public.increment_token_count(uuid, integer) security invoker;
alter function public.px17_record_message_version(uuid, text, text) security invoker;
alter function public.px22_search_project_knowledge(uuid, text, integer) security invoker;
alter function public.px29_save_artifact_revision(uuid, text, text) security invoker;
