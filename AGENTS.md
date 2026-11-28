# AGENTS.md — Prismatix

Purpose: sole instruction authority and quick entrypoint for agents working in Prismatix.

**Instruction authority:** this root `AGENTS.md` is the only agent instruction file in this repository. Model/vendor instruction files (`CLAUDE.md`, `GEMINI.md`, `CODEX.md`) and nested `AGENTS.md` files are prohibited. Normative content from the retired `docs/AGENTS.md` and `docs/GEMINI.md` was merged here; factual context lives in `docs/PROJECT_CONTEXT.md` and `docs/prismatix_PROJECT_CONTEXT.md`.

## Read Order

1. `../PROJECT_SAAS_BIBLE.md` (workspace file one level above this repository; if present)
2. `docs/PROJECT_CONTEXT.md`
3. `docs/prismatix_PROJECT_CONTEXT.md`
4. This file
5. Only the exact implementation files needed for the task

## Project memory

For project intent or handoff context, look up `prismatix` in the Engineering
Knowledge System Project Registry and open its Start Here record when you have
owner-authorized access, or use owner-provided portable context. Continue with
repository guidance when neither is available. Verify current status against
source and verification evidence.
Return material findings and their evidence as a proposed handoff.

## Babel Local Mode

If the user says `use Babel`, `read the Bible`, `use the Babel system`, or asks for prompt-stack assembly, layer routing, or control-plane guidance, treat Babel Local Mode as active.

Canonical entrypoint: `BABEL_BIBLE.md` in the workspace `Babel-private` checkout (`../../Babel-private/BABEL_BIBLE.md` relative to this repository).

In Babel Local Mode:

1. Read `BABEL_BIBLE.md`.
2. Read the `Babel-private` checkout's `PROJECT_CONTEXT.md`.
3. Read this repo's `docs/PROJECT_CONTEXT.md`.
4. Load only the relevant Babel layers and any repo rules or skills.
5. Follow the assembled stack before planning or acting.

Do not improvise the Babel stack from memory.

## Repo Map

- `src/` - frontend UI, auth hooks, pricing displays, and fetch logic
- `supabase/functions/router/` - routed generation, provider payloads, SSE normalization, cost accounting
- `supabase/migrations/` - schema and policy history

## High-Risk Zones

- `supabase/functions/router/index.ts`
- `supabase/functions/router/router_logic.ts`
- `supabase/functions/router/provider_payloads.ts`
- `supabase/functions/router/provider_availability.ts`
- `supabase/functions/router/provider_resolver.ts`
- `supabase/functions/router/sse_normalizer.ts`
- `supabase/functions/router/cost_engine.ts`
- `supabase/functions/provider-settings/index.ts`
- `supabase/functions/_shared/byok_crypto.ts`
- `supabase/functions/_shared/provider_registry.ts`
- `supabase/migrations/`
- `src/lib/supabase.ts`

## Non-Negotiables

- Preserve conversation ownership checks and user scoping.
- Preserve normalized SSE behavior across providers; SSE normalization is a contract surface, not a cosmetic detail.
- Keep provider secrets server-side only.
- Keep cost logs aligned with actual provider/model execution.
- Treat migrations as compatibility-sensitive contract changes; state impacted tables and rollback implications before editing.

## How To Work Here

- Identify whether the task is frontend, router, stream-shape, or schema work before editing.
- Be concise, file-backed, and explicit about unknowns; separate observed facts, inference, and unknowns in non-trivial analysis.
- Name the exact provider, model, function, route, or migration before proposing edits.
- For stream or provider issues, inspect the owning router file before proposing broader refactors; do not refactor the whole routing layer to fix a localized bug.
- For auth or data-boundary issues, verify the exact query path and user scoping logic before changing behavior.
- Use PowerShell-native commands on Windows.

## Hallucination Controls

- Do not invent provider fields, SSE event shapes, or migration column names.
- Verify payload shapes against `provider_payloads.ts`, `router_logic.ts`, and `sse_normalizer.ts` before editing.
- Do not claim routing behavior from memory; inspect the current router code.
- For frontend changes, verify the actual props and fetch contract in the owning component and utility file.

## Verification Gates

- Frontend-only changes: `npm run type-check` and `npm run build`
- Frontend logic changes: run relevant Vitest tests when available
- Router changes: `deno check .\supabase\functions\router\index.ts`
- Provider plug-in / BYOK changes: `deno check .\supabase\functions\provider-settings\index.ts` and verify user keys are encrypted at rest (never plaintext, never returned to the client)
- Router stream or payload changes: inspect adjacent router files for contract alignment
- Migration changes: state impacted tables and rollback implications before editing

## Quick Commands

```powershell
npm run type-check
npm run test
npm run build
deno check .\supabase\functions\router\index.ts
deno lint .\supabase\functions\router\
```

## Response Expectations

- Name the exact files inspected.
- If the task touches auth, routing, streaming, costs, or migrations, call out the risk before editing.
- Do not call work complete without naming the checks actually run.

## Cursor Cloud specific instructions

- This VM is Linux. Use bash. The PowerShell snippets in Quick Commands are for Windows workstations; the same npm scripts and `deno check supabase/functions/router/index.ts` apply here.
- Tool versions below are observations from one Cloud Agent image, rechecked on 2026-10-17. They are not repository pins. That image's login shell resolved `node` to v22.14.0 at `/exec-daemon/node` and `npm` to 10.9.9. `deno` 2.9.7 was at `/usr/local/bin/deno` because the environment install script placed it there. `package.json` `engines` accept Node `^20.19.0 || >=22.12.0`. `.nvmrc` pins 22.12.0 for local development. CI uses Node 20.
- `vite.config.ts` sets the dev server port to 3000. `server.open` is true; a missing display does not stop the server.
- `/demo` and `/about` render without Supabase env vars. `src/main.tsx` skips its anon-key check on those routes, and those pages do not load the Supabase client.
- Every other route lazy-loads `AuthenticatedApp`, which constructs the shared client before auth state is known. That includes the signed-out screens on `/` and `/reset-password`, not only a signed-in session. Those screens need a resolved Supabase URL and `VITE_SUPABASE_ANON_KEY`. `src/config.ts` uses `VITE_SUPABASE_URL` when it is set. Otherwise it derives the project URL by stripping a trailing `/functions/v1/router` from `VITE_ROUTER_ENDPOINT`. When a URL resolves and `VITE_ROUTER_ENDPOINT` is unset or its host differs, the router URL becomes `${SUPABASE_URL}/functions/v1/router`. `VITE_ROUTER_ENDPOINT` is not a third mandatory variable. `createClient` throws `supabaseUrl is required.` when the resolved URL is empty. When that URL is present and the anon key is empty, it throws `supabaseKey is required.` `src/main.tsx` also logs a missing `VITE_SUPABASE_ANON_KEY` on non-public routes and still mounts React; the client throw is the failure that stops those screens.
- On that same image, `deno check supabase/functions/router/index.ts` exited 0, and `deno lint supabase/functions/router/` reported existing `no-explicit-any` findings in router sources. Re-run both after router edits. That lint output is repository code, not a missing toolchain. Unit tests, `npm run type-check`, `npm run lint`, and `npm run build` do not need Supabase env vars.
