"""Synthetic checks only. In-memory false flags exercise the real-evidence path."""
from datetime import date
import json
from pathlib import Path
from unittest import TestCase

from outcomes import build

DAY = date(2026, 12, 17)
HERE = Path(__file__).resolve().parent


def row(i=0, **values):
    result = dict(harness="prismatix", task="coding", evaluator="blind-v1", modelId="demo/a",
                  endpoint="openrouter", effort="default", synthetic=False, independent=True,
                  assignment=f"{i:032x}", observed=DAY.isoformat(), grade="accepted",
                  elapsedMs=25, attempts=[dict(status="delivered", usdMicros=200, ms=22)])
    result.update(values)
    return result


def group(**values):
    return [row(i, **values) for i in range(30)]


def report(rows):
    return build(map(json.dumps, rows), DAY)


class OutcomeTests(TestCase):
    def test_sample_replay(self):
        actual = build((HERE/"sample.jsonl").read_text().splitlines(), DAY)
        self.assertEqual(actual, json.loads((HERE/"sample.json").read_text()))
        self.assertEqual({r["harness"] for r in actual["rows"]}, {"babel", "crossharness", "prismatix"})

    def test_synthetic_data_cannot_promote(self):
        r = report(group(synthetic=True))["rows"][0]
        self.assertFalse(r["eligible"])
        self.assertIsNone(r["rank"])

    def test_unknown_grade_cannot_promote(self):
        r = report(group() + [row(31, grade="ungraded", independent=False)])["rows"][0]
        self.assertFalse(r["eligible"])
        self.assertEqual(r["ungraded"], 1)
        self.assertEqual(r["n"], 31)

    def test_incomplete_cost_blocks_promotion(self):
        rows = group()
        rows[-1]["attempts"][0]["usdMicros"] = None
        r = report(rows)["rows"][0]
        self.assertIsNone(r["usdPerSuccess"])
        self.assertFalse(r["eligible"])
        self.assertEqual(r["knownMicros"], 29*200)

    def test_unknown_task_and_small_sample_cannot_promote(self):
        for rows in (group(task="unknown"), group()[:-1]):
            self.assertFalse(report(rows)["rows"][0]["eligible"])

    def test_duplicate_and_conflict(self):
        self.assertEqual(report([row(), row()])["duplicates"], 1)
        for change in (dict(evaluator="blind-v2"), dict(task="summary"), dict(grade="rejected")):
            with self.assertRaises(ValueError):
                report([row(), row(**change)])

    def test_time_window(self):
        o = report([row(1, observed="2026-11-18"), row(2, observed="2026-11-17")])
        self.assertEqual(o["stale"], 1)
        self.assertEqual(o["rows"][0]["n"], 1)
        with self.assertRaises(ValueError):
            report([row(observed="2026-12-18")])

    def test_privacy_and_schema_errors_are_redacted(self):
        for attrs in (dict(prompt="private"),dict(endpoint="https://private"),
                      dict(evaluator="sk-private"),dict(synthetic=0), dict(assignment="private"),
                      dict(independent=False),dict(grade="ungraded"),dict(elapsedMs=5)):
            with self.assertRaisesRegex(ValueError, "^Invalid or conflicting outcome at line 1$"):
                report([row(**attrs)])
        with self.assertRaises(ValueError):
            build(['{"task":"summary","task":"coding"}'], DAY)

    def test_bad_attempts(self):
        for attrs in (dict(status="error"),dict(status="empty"),dict(status="timeout"),
                      dict(status="cancelled"),dict(usdMicros=-1),dict(usdMicros=True),
                      dict(usdMicros=float("nan")),dict(ms=.1),dict(ms=-2),dict(secret="private")):
            r = row()
            r["attempts"][0].update(attrs)
            with self.assertRaises(ValueError):
                report([r])

    def test_failures_and_retry_costs(self):
        a = row(elapsedMs=100)
        a["attempts"].insert(0, dict(status="timeout", usdMicros=80, ms=40))
        b = row(1, grade="rejected", attempts=[dict(status="empty", usdMicros=70, ms=20)])
        out = report([a,b])
        r, e = out["rows"][0], out["endpoints"][0]
        self.assertEqual(r["usdPerSuccess"], .00035)
        self.assertEqual((r["n"], r["accepted"], e["retries"], e["attempts"]), (2,1,1,3))
        self.assertEqual((r["p95Ms"], e["p95Ms"], e["reliability"]), (100,40,1/3))
        self.assertNotIn(a["assignment"], json.dumps(out))

    def test_no_acceptance(self):
        r = report(group(grade="rejected"))["rows"][0]
        self.assertEqual(r["lower95"], 0)
        self.assertIsNone(r["usdPerSuccess"])

    def test_ranks_only_comparable_and_qualified_groups(self):
        a = group()
        b = group(modelId="demo/b", elapsedMs=28)
        b[0]["grade"] = "rejected"
        c = group(modelId="demo/c")
        c[0]["assignment"] = "a"*32
        d = group(modelId="demo/d")
        for item in d[:4]:
            item["grade"] = "rejected"
        e = group(modelId="demo/e", task="summary")
        f = group(modelId="demo/f", harness="babel")
        g = group(modelId="demo/g", evaluator="blind-v2")
        h = group(modelId="demo/h")
        for item in h[:2]:
            item["attempts"].insert(0, dict(status="timeout", usdMicros=10, ms=2))
        rows = a+b+c+d+e+f+g+h
        o = report(rows)
        self.assertEqual(o, report(reversed(rows)))
        by_model = {x["modelId"]: x for x in o["rows"]}
        self.assertEqual([by_model["demo/"+k]["rank"] for k in "abcdefgh"],
                         [1,2,None,None,None,None,None,None])
        self.assertAlmostEqual(by_model["demo/a"]["lower95"], .8864866, places=6)

    def test_endpoint_and_effort_are_separate(self):
        o = report([row(), row(endpoint="alternate"), row(effort="max")])
        self.assertEqual(len(o["rows"]), 3)
        self.assertEqual(len(o["endpoints"]), 3)
