# Assignment evidence for the Model Intelligence Registry

This offline Python 3.10+ tool accepts authorized, de-identified exports. It does not connect to any harness or provider. All sample receipts are fictional and flagged synthetic. No real model outcome is supplied.

From the repository root, reproduce the sample and run the tests.

```sh
python3 -B tools/outcomes/outcomes.py --as-of 2026-12-17 tools/outcomes/sample.jsonl
python3 -B -m unittest discover -s tools/outcomes -v
```

For a real study, grade the frozen cohort independently, include every assigned case and retry, and provide the UTC analysis day. Redirect the CLI output to a **new** private candidate file. Compare cohort size and identity against the original assignment manifest before review. Check that every charge is settled, the exact model served matches its receipt, and prompts, user IDs, keys, paths and answer text are absent. Inspect the source and evaluator versions before approving a replacement for `supabase/functions/_shared/reviewed_outcomes.json`. Never pipe the CLI straight into the reviewed file. Only approved aggregates should enter the shared checkout.

## Input contract

One JSON object per line, one completed assignment per exact model, effort and serving endpoint. See [sample.jsonl](sample.jsonl) for examples of all three harnesses. Use one complete replacement export for any corrected grades or charges.

| Field | Meaning |
|---|---|
| harness | prismatix, babel or crossharness |
| task | routine, summary, factual, coding, terminal, automation, reasoning, visual or unknown |
| evaluator | Frozen grader and protocol ID including version. Change it on rubric or acceptance changes. |
| assignment | Stable random assignment identifier, 32–64 lowercase hexadecimal characters. Reuse across matched arms only. Give repetitions of a single item the same ID so they cannot inflate the independent sample count. |
| observed | UTC completion day, YYYY-MM-DD |
| modelId | For Prismatix learned ranking use the verified dated slug such as deepseek/deepseek-v4.1-flash-20261214 with endpoint openrouter and effort default. Preserve the revision and do not guess a successor. |
| endpoint | Exact serving route or measured gateway. Use openrouter for observations of the gateway as a whole. Use provider-specific IDs for endpoint studies. |
| effort | Exact reasoning configuration, or default for the unchanged provider default |
| synthetic | Boolean. True for simulations, fixtures, shadow decisions without observed execution and generated data. Never relabel these as real. |
| independent | Boolean. True only for an independent verifier or blinded assessment against the acceptance criteria. |
| grade | accepted or rejected with independent grading. Use ungraded and independent=false when evidence is missing. A delivered stream alone cannot establish acceptance. |
| elapsedMs | Total assignment wall time through terminal outcome including backoff, in whole milliseconds |
| attempts | Nonempty list of sequential same-route attempts. Each has status (delivered, empty, timeout, error or cancelled), ms (integer duration) and usdMicros (settled integer microdollars or null when unknown). Include terminal failures and retries. Zero means confirmed zero. |

Prismatix exports should join final execution receipts to the independent evaluation outside this tool. Use the served model and endpoint. Keep a degraded or unverified response ungraded. For Babel, use the independent task verifier and sum provider billing across all same-route calls in an assignment. For CrossHarness, use the blind evaluator result, original assignment IDs and a versioned worker protocol. Keep adversarial fixtures synthetic. A failure with no delivered answer may receive a rejected grade from an independent completion check. Do not silently remove it. Mixed-model escalation chains, parallel branches and debate sessions require a separate policy-level study. Never attribute the entire chain to its last model or split a failed case into invented assignments.

## Output and controls

[Sample output](sample.json) shows the version 1 schema. The tool processes the as-of day and 29 previous UTC days. Future dates, unknown fields, duplicate JSON keys, conflicting assignments, invalid durations, invalid charges and false acceptance of failed deliveries abort the whole run. Exact repeated receipts are counted once. The summary excludes assignment IDs. Identifier syntax checks cannot certify provenance or remove all personal information. The caller must validate approved input labels and receipts.

- `rows` separate harness, task, evaluator, model, endpoint, effort and synthetic status. `n` counts assignments. `lower95` is the lower endpoint of a two-sided 95% Wilson interval for the accepted fraction. `usdPerSuccess` divides all known spend, including failed attempts, by accepted assignments. It stays null for unresolved charges or no acceptances. `p50Ms` and `p95Ms` use nearest-rank assignment elapsed times.
- `endpoints` summarize per-attempt delivery and latency for a harness, endpoint, model, effort and synthetic flag across tasks. Reliability is the fraction delivering content, with timeouts, empty streams, errors and cancellations counted against it. This is observed delivery reliability for the exported mix, not provider uptime.
- `eligible` requires at least 30 assignments, known task, actual receipts, complete independent grades, settled costs and at least one success. This is an evidence completeness screen. Ranking additionally requires `lower95 >= 0.80`, delivery reliability of at least 95% and at least two qualified arms sharing harness, task, evaluator and SHA-256 digest of the same assignment ID set. Lowest cost per accepted result wins, then lower p95, then stronger lower bound. The router additionally checks its configured identity, freshness, permissions and task gates.
- Thresholds are provisional engineering choices. Pairing guards against differing task mixes, but cannot detect omissions shared across arms. Use a manifest, blind held-out tasks and independent review. A rank does not prove a significant difference or authorize rollout.

## Central exporters

Run these offline with authorized private exports. Keep the raw reports, digests and supervisor records outside all repositories. Exporters only read local files. They do not launch a model or invoke a grader. Run commands from the Prismatix checkout.

    python3 -B tools/outcomes/export_receipts.py lab run-receipts.csv
    python3 -B tools/outcomes/export_receipts.py babel-csv live-measurements.csv
    python3 -B tools/outcomes/export_receipts.py cross-csv runs.csv

The historical formats are Comparative Harness Lab Run Receipts, Babel live measurements and CrossHarness December 14 worker runs. Each produces one diagnostic document with eligible=false, row ordinals, numeric measurements and no free-text fields from the records. Missing values remain unknown. These documents are deliberately incompatible with the learning input.

    python3 -B tools/outcomes/export_receipts.py babel report.json --witness supervisor.json --trusted-sha256 "$PIN" --as-of 2026-12-17
    python3 -B tools/outcomes/export_receipts.py crossharness receipts.json --witness supervisor.json --trusted-sha256 "$PIN" --as-of 2026-12-17

Native input accepts a Babel HarnessEvalReport v1 with experimental evidence and a fixed OpenRouter snapshot, or an array of observed first-pass CrossHarness 1.1 receipts validated by evaluator 1.1.1. Before exporting, a separate trusted supervisor must check the original assignment manifest, returned route, actual serving build, independent grades, full accounting and artifact continuity. Run the private CrossHarness validator and summary with its own independent archive pin first. Preserve invalid assignments in the private audit. If any assignment lacks sufficient native evidence, withhold that cohort. Assisted, multi-route, parallel and shared-setup observations require a separate study.

The pin is the SHA-256 of the exact supervisor JSON bytes obtained from an independent trusted channel. It checks continuity, not reviewer authenticity. The adapter does not verify the original archive or authenticate the operator. The witness schema is mir-witness/1. test_export_receipts.py contains small fictional in-memory examples of each input. Never promote these examples.

- Bind source (babel or crossharness), sourceSha256 of the complete report bytes, study (frozen cohort namespace), evaluator (versioned protocol), and true flags observed, independentReview, cohortComplete, sameRouteSequential. Supply one bindings element per native row, in order. The trusted reviewer must reject synthetic inputs or unreviewed evidence.
- Every binding contains taskId matching the native record, servingVerified, independentPass, and the MIR task, modelId, endpoint, effort, observed day, elapsedMs and attempts. Use pseudonymous, allowlisted metadata only. Mirror all failed work. Do not infer zero from missing charges. Use a single task per assignment across arms. The adapter hashes study and taskId together for matching. Never export replicate work as fresh independent assignments.
- Babel binds variant and trialIndex when present, exact measured model, attempt count, wall time and gateway. Require an explicit false_completion=false for acceptance. Unknown flags withhold the cohort. Use one report per arm. Do not compare variants using a single model-only ranking. Separate protocols by evaluator ID.
- CrossHarness requires accountingValid and trusted planSha256, manifestSha256 and archiveIndexSha256. Bind assignmentId, attemptId, returnedModelId and returnedRoute per row. Use the exact served_build for modelId. Charges must exactly match all unique unshared role costs, including supervision. Unknown or sub-microdollar amounts block this conversion.
- Only after validation does the native command emit a complete MIR JSONL stream. Pipe to a fresh private candidate for review. Do not direct it to the checked-in registry.
