"""Build an offline, versioned scorecard from de-identified assignment receipts."""
import argparse
from collections import defaultdict
from datetime import date
from hashlib import sha256
import json
from math import ceil, sqrt
import re
import sys

DIM = ("harness", "task", "evaluator", "modelId", "endpoint", "effort", "synthetic")
TASKS = "routine summary factual coding terminal automation reasoning visual unknown".split()
PERIOD = 30
MIN_N = 30


def require(condition):
    if not condition:
        raise ValueError("invalid outcome")


def unique_keys(items):
    obj = dict(items)
    require(len(obj) == len(items))
    return obj


def natural(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def validate(row, as_of):
    require(isinstance(row, dict) and set(row) == set(DIM) | {
        "assignment", "observed", "grade", "attempts", "elapsedMs", "independent"
    })
    require(type(row["synthetic"]) is bool and type(row["independent"]) is bool)
    require(row["harness"] in ("prismatix", "babel", "crossharness"))
    require(row["task"] in TASKS)
    for field in ("modelId", "endpoint", "effort", "evaluator"):
        require(isinstance(row[field], str) and re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,90}(/[a-zA-Z0-9][A-Za-z0-9_.:-]{0,90})?",
            row[field]) and not row[field].startswith(("sk-", "ghp_", "ghs_", "Bearer")))
    require(isinstance(row["assignment"], str) and re.fullmatch("[0-9a-f]{32,64}", row["assignment"]))
    day = date.fromisoformat(row["observed"])
    require(day.isoformat() == row["observed"] and day <= as_of)
    require(row["grade"] in ("accepted", "rejected", "ungraded"))
    require(row["independent"] == (row["grade"] != "ungraded"))
    require(natural(row["elapsedMs"]))
    attempts = row["attempts"]
    require(isinstance(attempts, list) and attempts)
    for attempt in attempts:
        require(isinstance(attempt, dict) and set(attempt) == {"status", "usdMicros", "ms"})
        require(attempt["status"] in ("delivered", "empty", "timeout", "error", "cancelled"))
        require(attempt["usdMicros"] is None or natural(attempt["usdMicros"]))
        require(natural(attempt["ms"]))
    require(row["elapsedMs"] >= sum(a["ms"] for a in attempts))
    require(row["grade"] != "accepted" or attempts[-1]["status"] == "delivered")
    return (as_of - day).days


def wilson(k, n):
    """Lower endpoint of the two-sided 95% Wilson interval."""
    z, p = 1.959963984540054, k / n
    return max(0., (p + z*z/(2*n) - z*sqrt(p*(1-p)/n + z*z/(4*n*n))) / (1+z*z/n))


def latency(durations):
    times = sorted(durations)
    return {f"p{p}Ms": times[ceil(p*len(times)/100)-1] for p in (50, 95)}


def transport(items):
    attempts = [a for item in items for a in item["attempts"]]
    counts = {s: sum(a["status"] == s for a in attempts)
              for s in ("delivered", "empty", "timeout", "error", "cancelled")}
    return {
        "attempts": len(attempts), "retries": len(attempts)-len(items),
        "statuses": counts, "reliability": counts["delivered"]/len(attempts),
        "missingCosts": sum(a["usdMicros"] is None for a in attempts),
        "knownMicros": sum(a["usdMicros"] or 0 for a in attempts),
    }


def summarize(key, items):
    n = len(items)
    k = sum(x["grade"] == "accepted" for x in items)
    unknown = sum(x["grade"] == "ungraded" for x in items)
    stats = transport(items)
    cost = stats["knownMicros"]/1e6/k if k and not stats["missingCosts"] else None
    result = dict(zip(DIM, key))
    digest = sha256("\n".join(sorted(x["assignment"] for x in items)).encode()).hexdigest()
    result.update(stats, n=n, accepted=k, ungraded=unknown, cohortDigest=digest,
                  lower95=wilson(k, n), usdPerSuccess=cost,
                  eligible=not result["synthetic"] and n >= MIN_N and not unknown
                  and result["task"] != "unknown" and cost is not None)
    result.update(latency(x["elapsedMs"] for x in items))
    return result


def build(lines, as_of):
    seen, groups, endpoints = {}, defaultdict(list), defaultdict(list)
    duplicates = stale = 0
    for i, line in enumerate(lines, 1):
        try:
            row = json.loads(line, object_pairs_hook=unique_keys)
            age = validate(row, as_of)
            key = tuple(row[field] for field in DIM)
            # Regrading or relabeling a receipt must not count its requests twice.
            identity = tuple(row[f] for f in (
                "harness", "modelId", "endpoint", "effort", "synthetic", "assignment"))
            if identity in seen:
                require(row == seen[identity])
                duplicates += 1
                continue
            seen[identity] = row
            if age >= PERIOD:
                stale += 1
                continue
            groups[key].append(row)
            endpoints[(row["harness"], row["modelId"], row["endpoint"],
                       row["effort"], row["synthetic"])].append(row)
        except (TypeError, ValueError, OverflowError, RecursionError):
            raise ValueError(f"Invalid or conflicting outcome at line {i}") from None
    rows = [summarize(key, groups[key]) for key in sorted(groups)]
    ranked = defaultdict(list)
    for row in rows:
        row["rank"] = None
        if row["eligible"] and row["lower95"] >= .8 and row["reliability"] >= .95:
            ranked[(row["harness"], row["task"], row["evaluator"], row["cohortDigest"])].append(row)
    for group in ranked.values():
        if len(group) < 2:
            continue
        for rank, row in enumerate(sorted(group, key=lambda r: (
                r["usdPerSuccess"], r["p95Ms"], -r["lower95"])), 1):
            row["rank"] = rank
    health = []
    for key, items in sorted(endpoints.items()):
        record = dict(zip(("harness", "modelId", "endpoint", "effort", "synthetic"), key))
        record.update(transport(items))
        record.update(latency(a["ms"] for item in items for a in item["attempts"]))
        health.append(record)
    return {"version": 1, "asOf": as_of.isoformat(), "windowDays": PERIOD, "stale": stale,
            "duplicates": duplicates, "rows": rows, "endpoints": health}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipts", type=argparse.FileType("r", encoding="utf-8"))
    parser.add_argument("--as-of", required=True, type=date.fromisoformat)
    args = parser.parse_args()
    try:
        result = build(args.receipts, args.as_of)
    except ValueError as error:
        sys.exit(str(error))
    print(json.dumps(result, indent=2, allow_nan=False))
