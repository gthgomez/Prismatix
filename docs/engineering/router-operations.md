# Router follow-up checks

Use [the read-only queries](../../supabase/operations/inspect_router_health.sql) in the intended project. Measure allocated bytes and row counts together. A successful cron invocation can mean only that the HTTP request entered a queue. Compare the worker's actual response with the expected outcome.

## Video and retention

Keep video off until the operator has approved a rollout. A credential-free GET that reaches the worker returns 404 with `video_pipeline_disabled` when disabled. A 405 confirms the method guard, a 401 at the gateway tells us nothing about the flag, and OPTIONS tests only CORS.

Before scheduling, verify the router and worker flags agree, the queue is drained and the intended endpoint and authentication match. With no pending work in an isolated environment, send one authorized POST and require the expected no-work response. Then validate a single controlled job through completion, including downstream HTTP and ledger results. Stop on failures or unexpected costs. Only the staging operation can create a staging schedule. Never replay a historical scheduler migration to enable production.

Retain 30 days of completed successful video scheduler runs. Keep failures, unfinished runs, other jobs and unresolved incidents. This is an operator policy, with no automated deletion. Before any removal, identify the exact job and time range, confirm a secure backup and successful restore, preserve counts by status, and obtain deletion approval. Keep everything if any condition is missing. Use bounded batches when approved. Recheck row counts, allocation and queue state afterward. Do not schedule full compaction.

## Cost evidence

Match a provider usage record to the account, route, request ID, time and execution attempt. Check all attempts and the recorded tariff before settling a reservation. A failed HTTP response, zero placeholder tokens or missing usage cannot establish a zero bill. The reconciliation queue records unresolved work. It does not settle holds by itself. Preserve ambiguous holds and do not replay user prompts to infer historical charges.

## Database rollout

Run the fresh and existing database replays and the owner policy fixture on a disposable database. Inspect grants and current policy definitions for drift first. Apply the owner policy migration in one transaction. It checks project and branch ownership on inserts and updates. Token counts, message versions, project search and artifact revisions use caller permissions. Compare requires private receipt access or protected group writes. Branch and import require server-authored message inserts. Keep those five operations owner-checked and confined to authorized roles.

After the change, verify Advisors, an owner read and write, cross-account rejection in isolation and an unchanged service path. If a check fails before commit, roll back. If a routine needs its old execution mode afterward, restore only the affected reviewed definition in a follow-up migration. Preserve owner and link checks. Reverting application code alone leaves the additive schema compatible.
