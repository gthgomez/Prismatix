import csv
import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import refresh as r


DAY = datetime(2026, 12, 17, tzinfo=timezone.utc)
ID = 'z-ai/glm-5.3-flash'
ROW = {'id': ID, 'canonical_slug': ID + '-20260826', 'pricing': {'prompt': '4.2e-8', 'completion': '0.000000184',
                              'request': '0.003', 'input_cache_read': '0.000000041'},
       'context_length': 2048, 'top_provider': {'max_completion_tokens': 256},
       'architecture': {'input_modalities': ['text'], 'output_modalities': ['text']},
       'supported_parameters': ['tools', 'reasoning']}


class RefreshTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.latest = self.folder / 'latest-candidate.json'

    def write(self, rows, days=0):
        return r.stage(self.folder, rows, r.SEED, DAY + timedelta(days=days), 'offline')

    def flags(self):
        return json.loads(self.latest.read_bytes())['content']['review']

    def test_seed_and_exact_normalization(self):
        seed = r.load_seed(r.SEED)
        self.assertGreaterEqual(len(seed), 38)
        self.assertEqual(seed[ID]['rates'], ['0.042', '0.184'])
        row = r.normalize([ROW])[ID]
        prices = row['usd_per_million']
        self.assertEqual([prices['prompt'], prices['completion']], seed[ID]['rates'])
        self.assertEqual(prices['input_cache_read'], '0.041')
        self.assertEqual(row['request_usd'], '0.003')
        self.assertEqual(row['parameters'], ['reasoning', 'tools'])
        self.assertNotIn('score', row)

    def test_release_identity_and_effort(self):
        seed = r.load_seed(r.SEED)
        pairs = {
            'mistralai/mistral-5-nano': ('mistralai/mistral-5-nano-20261217', 'Mistral 5 Nano (Max)'),
            'mistralai/mistral-5-flash': ('mistralai/mistral-5-flash-20261217', 'Mistral 5 Flash (Max)'),
            'meta/muse-ember-1.1': ('meta/muse-ember-1.1-20261208', 'Muse Ember 1.1 (Max)'),
            'qwen/qwen4-35b-a3b': ('qwen/qwen4-35b-a3b-20261203', 'Qwen4 35B A3B (Xhigh)'),
            'deepseek/deepseek-v4.1-flash-1017': (
                'deepseek/deepseek-v4.1-flash-20261017', 'DeepSeek V4.1 Flash 1017 (Max)'),
            'deepseek/deepseek-v4.1-flash-1214': (
                'deepseek/deepseek-v4.1-flash-20261214', 'DeepSeek V4.1 Flash 1214 (Max)'),
        }
        for model, expected in pairs.items():
            self.assertEqual((seed[model]['slug'], seed[model]['configuration']), expected)
        for model in ('~deepseek/deepseek-flash-latest', 'google/gemma-4-26b-a4b-it:free'):
            self.assertNotIn(model, seed)
        key = 'deepseek/deepseek-v4.1-flash-1017'
        wrong = dict(ROW, id=key, canonical_slug=seed['deepseek/deepseek-v4.1-flash-1214']['slug'])
        self.assertIn('unreviewed_revision', r.review(r.normalize([wrong]), seed, DAY.date())[key])

    def test_reviewed_seed_currency_and_links(self):
        with r.SEED.open(newline='', encoding='utf-8') as handle:
            for row in csv.DictReader(handle):
                key = row['openrouter_id']
                with self.subTest(model=key):
                    self.assertEqual(row['price_url'], 'https://openrouter.ai/' + key)
                    self.assertTrue(row['benchmark_url'].startswith('https://artificialanalysis.ai/models/'))
                    if row['status'] == 'no endpoint':
                        self.assertFalse(row['usd_1000_requests_1k_in_200_out'])
                        continue
                    self.assertEqual(row['status'], 'public price')
                    self.assertTrue(row['reviewed_slug'].startswith(key.split('/')[0] + '/'))
                    prompt = Decimal(row['input_usd_per_M'])
                    completion = Decimal(row['output_usd_per_M'])
                    self.assertGreaterEqual(min(prompt, completion), 0)
                    self.assertEqual(prompt + completion / 5, Decimal(row['usd_1000_requests_1k_in_200_out']))

    def test_unknown_cost_is_never_zero(self):
        for value in (None, -1, 'NaN', True, 'Infinity', '1e100000', [], '', Decimal('-1.00')):
            self.assertIsNone(r.amount(value))
        self.assertEqual(r.amount('0'), '0')
        self.write([dict(ROW, pricing={'prompt': '-1'})])
        self.assertIn('unpriced_or_dynamic', self.flags()[ID])

    def test_renamed_model_gets_no_evidence(self):
        new = ID + '-new'
        self.write([dict(ROW, id=new, canonical_slug=ID)])
        self.assertIn('unbenchmarked', self.flags()[new])
        self.assertIn('missing_check_retirement_or_partial_response', self.flags()[ID])

    def test_invalid_ingest_keeps_previous(self):
        self.write([ROW])
        before = self.latest.read_bytes()
        for rows in ([], [ROW, ROW], [None], [dict(ROW, id='other')], [dict(ROW, expiration_date='x')]):
            with self.assertRaises(ValueError):
                self.write(rows, 1)
        self.assertEqual(self.latest.read_bytes(), before)

    def test_diffs_and_dedup(self):
        self.write([ROW])
        self.assertNotIn(ID, self.flags())
        changed = dict(ROW, canonical_slug=ID + '-v2', pricing={'prompt': '0', 'completion': '0'},
                       supported_parameters=['tools'], expiration_date='2026-12-20')
        self.write([changed], 1)
        for key in ('unreviewed_revision', 'changed_parameters', 'changed_usd_per_million', 'changed_slug',
                    'seed_price_or_availability_change', 'expiry_announced'):
            self.assertIn(key, self.flags()[ID])
        self.assertEqual(self.write([changed], 2)['status'], 'unchanged')
        self.assertEqual(len(list(self.folder.glob('*.json'))), 3)
        self.write([changed], 7)
        self.assertIn('expiry_reached', self.flags()[ID])
        self.assertIn('benchmark_date_review', self.flags()[ID])

    def test_removed_untracked_and_new_listing(self):
        before = dict(ROW, id='vendor/before')
        after = dict(ROW, id='vendor/after')
        self.write([before])
        self.write([after], 1)
        self.assertIn('new_listing', self.flags()['vendor/after'])
        self.assertIn('missing_check_retirement_or_partial_response', self.flags()['vendor/before'])
        self.assertEqual(self.write([after], 2)['status'], 'unchanged')

    def test_source_and_digest_guard(self):
        self.write([ROW])
        with self.assertRaises(ValueError):
            r.stage(self.folder, [ROW], r.SEED, DAY, r.URL)
        self.latest.write_text(self.latest.read_text().replace('2048', '4096'))
        with self.assertRaises(ValueError):
            self.write([ROW], 1)

    def test_floating_alias(self):
        model = '~brand/flash-latest'
        models = r.normalize([{**ROW, 'id':model}])
        self.assertIn('floating_alias_do_not_score',r.review(models,{},r.date.today())[model])

    def test_offline_ingest_and_partial_rejection(self):
        path = self.folder / 'test.json'
        with patch.object(r, 'build_opener', side_effect=AssertionError):
            for value in ({'data': [ROW], 'has_more': True}, {'data': [ROW], 'total': 2},
                          {'data': [ROW], 'links': {'next':'more'}}, {'data':[ROW], 'total_count':2}, {'data': []}, {'error': 'unavailable'}):
                path.write_text(json.dumps(value))
                with self.assertRaises(ValueError):
                    r.read_catalog(path)
            path.write_text(json.dumps({'data': [ROW]}))
            self.assertEqual(r.read_catalog(path), [ROW])

    def test_public_request_is_unauthenticated_and_fixed(self):
        with patch.object(r, 'build_opener') as opener:
            call = opener.return_value.open
            call.return_value = io.BytesIO(json.dumps({'data': [ROW]}).encode())
            self.assertEqual(r.read_catalog(None), [ROW])
            req = call.call_args.args[0]
            self.assertEqual(req.full_url, 'https://openrouter.ai/api/v1/models')
            self.assertEqual(req.get_method(), 'GET')
            self.assertEqual(req.header_items(), [('Accept', 'application/json')])
            self.assertIsNone(r.NoRedirect().redirect_request())
