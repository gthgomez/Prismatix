"""Stage immutable public catalog candidates. Never authorizes account routes."""
import argparse
import csv
import hashlib
import json
import re
import sys
import tempfile
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

URL = 'https://openrouter.ai/api/v1/models'
MAX_BYTES = 32 * 1024 * 1024
SEED = Path(__file__).with_name('seed.csv')
SCHEMA = 'openrouter-review/1'


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def read_catalog(path):
    if path is None:
        client = build_opener(ProxyHandler({}), NoRedirect())
        stream = client.open(Request(URL, headers={'Accept': 'application/json'}), timeout=20)
    else:
        stream = path.open('rb')
    with stream:
        raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError('Catalog exceeds size limit')
    obj = json.loads(raw, parse_float=Decimal)
    if not isinstance(obj, dict) or not isinstance(obj.get('data'), list) or not obj['data']:
        raise ValueError('Missing or empty catalog')
    if obj.get('has_more') or obj.get('next') or obj.get('total', len(obj['data'])) != len(obj['data']):
        raise ValueError('Partial catalog')
    links = obj.get('links',{})
    if not isinstance(links,dict) or links.get('next') or obj.get('total_count',len(obj['data']))!=len(obj['data']):
        raise ValueError('Incomplete response')
    return obj['data']


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'~?[A-Za-z0-9._-]+/[A-Za-z0-9._:/-]+', value):
        raise ValueError('Invalid qualified ID')
    return value


def amount(value, multiplier=1):
    # Unknown / dynamic (-1) rates must never become a zero quote.
    if not isinstance(value, (str, int, Decimal)) or isinstance(value, bool):
        return None
    try:
        n = Decimal(value)
    except InvalidOperation:
        return None
    if not n.is_finite() or n < 0 or abs(n.adjusted()) > 100 or len(n.as_tuple().digits) > 24:
        return None
    return format((n * multiplier).normalize(), 'f') if n else '0'


def strings(values):
    if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
        return None
    return sorted(set(values))


def positive_int(value):
    return value if type(value) is int and value > 0 else None


def normalize(rows):
    models = {}
    for raw in rows:
        if not isinstance(raw, dict):
            raise ValueError('Malformed model entry')
        model = identifier(raw.get('id'))
        if model in models:
            raise ValueError('Duplicate catalog ID')
        prices = raw.get('pricing') or {}
        arch = raw.get('architecture') or {}
        top = raw.get('top_provider') or {}
        if not all(isinstance(x, dict) for x in (prices, arch, top)):
            raise ValueError('Malformed metadata')
        slug = raw.get('canonical_slug')
        expires = raw.get('expiration_date')
        if expires is not None:
            expires = date.fromisoformat(expires).isoformat()
        models[model] = {
            'slug': identifier(slug) if slug is not None else None,
            'expires': expires,
            'context': positive_int(raw.get('context_length')),
            'max_output': positive_int(top.get('max_completion_tokens')),
            'inputs': strings(arch.get('input_modalities')),
            'outputs': strings(arch.get('output_modalities')),
            'parameters': strings(raw.get('supported_parameters')),
            'usd_per_million': {k: amount(prices.get(k), 1_000_000) for k in
                                ('prompt', 'completion', 'input_cache_read',
                                 'input_cache_write', 'internal_reasoning')},
            'request_usd': amount(prices.get('request')),
            # Preserve variable pricing as source data, never a flat quote.
            'overrides': json.loads(json.dumps(prices.get('overrides', []), default=str)),
            'extended_write_per_million': amount(prices.get('input_cache_write_1h'), 1_000_000),
        }
    if not models:
        raise ValueError('Empty catalog')
    return models


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def load_seed(path):
    with path.open(newline='', encoding='utf-8-sig') as stream:
        seed = {}
        for row in csv.DictReader(stream):
            key = identifier(row['openrouter_id'])
            if key in seed:
                raise ValueError('Duplicate benchmark ID')
            seed[key] = {
                'observed': date.fromisoformat(row['observed']).isoformat(),
                'slug': row.get('reviewed_slug'),
                'configuration': row['AA_configuration'],
                'rates': [amount(row[k]) for k in ('input_usd_per_M', 'output_usd_per_M')],
            }
    if not seed:
        raise ValueError('Empty seed')
    return seed


def review(models, seed, day, previous=None):
    """Compare only exact IDs. A missing model is a review event, never a deletion."""
    previous = previous or {}
    issues = {}
    for key in sorted(models.keys() | seed.keys() | previous.keys()):
        row, evidence = models.get(key), seed.get(key)
        flags = []
        if row is None:
            flags.append('missing_check_retirement_or_partial_response')
        else:
            if key.startswith('~'):
                flags.append('floating_alias_do_not_score')
            rates = row['usd_per_million']
            pair = [rates['prompt'], rates['completion']]
            if row.get('overrides'):
                flags.append('variable_price_review')
            if None in pair:
                flags.append('unpriced_or_dynamic')
            if not all(row[k] for k in ('context', 'max_output', 'inputs', 'outputs')):
                flags.append('incomplete_capabilities')
            if row['expires']:
                flags.append('expiry_reached' if row['expires'] <= day.isoformat() else 'expiry_announced')
            if evidence is None:
                flags.append('unbenchmarked')
            else:
                if evidence.get('slug') and row['slug'] != evidence['slug']:
                    flags.append('unreviewed_revision')
                age = (day - date.fromisoformat(evidence['observed'])).days
                if age < 0 or age >= 7:
                    flags.append('benchmark_date_review')
                if pair != evidence['rates']:
                    flags.append('seed_price_or_availability_change')
            if previous and key not in previous:
                flags.append('new_listing')
            if key in previous:
                for field, new in row.items():
                    if previous[key].get(field) != new:
                        flags.append('changed_' + field)
        if flags:
            issues[key] = flags
    return issues


def stage(folder, rows, seed_path, now, source):
    models = normalize(rows)
    seed = load_seed(seed_path)
    folder.mkdir(parents=True, exist_ok=True)
    last = folder / 'latest-candidate.json'
    old = json.loads(last.read_bytes()) if last.exists() else {}
    if last.exists() and (old.get('schema') != SCHEMA or old.get('source') != source
                          or old.get('digest') != digest(old['content'])):
        raise ValueError('Previous candidate failed integrity or source check')
    prev = old.get('content', {}).get('models')
    # Preserve an outstanding diff until a different catalog arrives.
    if prev == models and old['content']['seed_sha256'] == hashlib.sha256(seed_path.read_bytes()).hexdigest():
        prior_changes = old['content']['review']
        issues = review(models, seed, now.date())
        for key, flags in prior_changes.items():
            retained = [f for f in flags if f == 'new_listing' or f.startswith(('changed_', 'missing_'))]
            if retained:
                issues.setdefault(key, []).extend(f for f in retained if f not in issues[key])
    else:
        issues = review(models, seed, now.date(), prev)
    content = {'models': models, 'review': issues, 'seed_sha256': hashlib.sha256(seed_path.read_bytes()).hexdigest()}
    sha = digest(content)
    if old.get('digest') == sha:
        return {'status': 'unchanged', 'digest': sha}
    item = {'schema': SCHEMA, 'source': source, 'status': 'candidate_only',
            'staged_utc': now.isoformat(), 'digest': sha, 'content': content}
    payload = json.dumps(item, indent=2, sort_keys=True) + '\n'
    archive = folder / (now.strftime('%Y%m%dT%H%M%S%fZ') + '-' + sha + '.json')
    with archive.open('x', encoding='utf-8') as out:
        out.write(payload)
    with tempfile.NamedTemporaryFile(dir=folder, mode='w', delete=False, encoding='utf-8') as temp:
        temp.write(payload)
    Path(temp.name).replace(last)
    return {'status': 'candidate_only', 'digest': sha, 'models': len(models), 'review': len(issues)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--catalog', type=Path, help='Saved public unfiltered /models JSON')
    source.add_argument('--fetch-public', action='store_true', help='Single unauthenticated GET /models')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        rows = read_catalog(args.catalog)
        print(json.dumps(stage(args.output, rows, SEED, datetime.now(timezone.utc),
                               URL if args.fetch_public else 'offline')))
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        print('Candidate refresh failed:', type(error).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
