# Public model review

The source is the [OpenRouter model list](https://openrouter.ai/docs/api/api-reference/models/get-models). The unfiltered public request covers text-output listings. Account eligibility, provider-specific prices, policy restrictions, endpoint health and settlement are separate. This command cannot grant access, promote models or replace router tariffs.

## Offline operation

Use Python 3.10+ from the repository root. Supply an unfiltered public response shaped as a JSON object with a data array. Use a dedicated writable directory outside the checkout for each source, with one writer per directory.

    python3 -B tools/intelligence/refresh.py --catalog /path/to/public-models.json --output /path/to/offline-candidates
    python3 -B -m unittest discover -s tools/intelligence -p test_refresh.py -v

The tests use synthetic metadata and a mocked HTTP client. No key or package installation is needed. To explicitly stage the public list, use the command below. It issues a single unauthenticated GET to a fixed URL, without redirects, inference, account reads or external writes.

    python3 -B tools/intelligence/refresh.py --fetch-public --output /path/to/public-candidates

The cron example is inactive. Adapt its absolute paths to a managed machine if scheduling is wanted. It runs four times per day with a single-writer lock. No per-chat lookup is needed. Monitor exit codes and stdout to distinguish freshness from changes. The last changed snapshot may be old despite a successful recent check. Do not treat it as an entitlement cache.

## Candidate format and review

Each changed result writes a timestamped JSON archive and replaces latest-candidate.json atomically. The SHA-256 covers the normalized content, including the seed fingerprint. It detects accidental edits and does not authenticate the source. Duplicate scans produce an unchanged receipt. Empty, duplicate-ID, explicitly partial, malformed, oversized or failed requests cannot replace the last candidate. Silent partial responses can still occur. Missing IDs are a review signal only.

- Inspect content.models by exact OpenRouter ID. The canonical slug is separate. Verify release and effort before linking benchmarks. Different IDs never inherit a previous score.
- Rates are decimal strings. Token prices are USD per million, request fees are USD per request. Unknown or variable rates are null. Explicit zero stays zero. Public metadata does not establish that a task is free. Model-level prices do not express every long-context tier, modality, provider or cache arrangement.
- Inspect content.review for changes against the previous candidate and the dated seed. Review archive history in order because transition flags refer to the last changed catalog. Confirm missing entries against official retirement notices and actual account inventory before retiring a route. Check expires against UTC date. Unknown launches remain unbenchmarked.
- The seed is a dated research input. On benchmark_date_review (age at least seven days or future observation), open each benchmark_url and price_url. Match exact revision, serving ID, reasoning configuration, methodology and units. Keep different benchmark versions separate. Verify raw values and capture evidence in a reviewed seed revision, preserving the old revision. There is no automatic benchmark scraping or score transfer.
- Validate changes in shadow against unseen task outcomes, representative account routes, measured costs, latency and negative controls before adapting runtime data. Review changes through normal code review. Never load candidate output directly into production. Preserve the prior approved source for rollback.

After reviewing seed changes, run `python3 -B tools/intelligence/build_registry.py` from the root and inspect the resulting `supabase/functions/_shared/model_intelligence.json` diff. The compiler consumes the reviewed seed CSV and does not ingest refresh candidates.

## Hosted review

The model-intelligence workflow uses a standard Linux runner for public metadata on main, manual dispatch and a six-hour schedule. Each ephemeral run compares with the reviewed seed and writes a review queue in its job summary. It does not create provider requests for completions, upload artifacts or modify the checkout. Each run is independent. The optional local cron example is an alternative for persistent snapshot diffs. Do not run both by default. Disable the workflow if the project becomes private.

Keep observed rankings bound to the reviewed canonical release slug. OpenRouter receipts for learned routing must use the dated slug as modelId and the gateway as endpoint. Mutable IDs may supply public priors but cannot prove the served release. New benchmark evidence is reviewed weekly. A review reminder never approves a model.
