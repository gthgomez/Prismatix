"""Render the public review queue without publishing arbitrary provider strings."""
from collections import Counter
import json
from pathlib import Path
import sys
from refresh import digest, identifier, SCHEMA


def report(item):
    data = item['content']
    if item['schema'] != SCHEMA or digest(data) != item['digest']:
        raise ValueError('invalid snapshot')
    review = data['review']
    counts = Counter(reason for flags in review.values() for reason in flags)
    result = ['## Catalog review', '', f"{len(data['models'])} public entries. No changes promoted.",
              '', 'Snapshot ' + item['digest'], '']
    result.extend(f'- {key} — {count}' for key,count in sorted(counts.items()))
    result.extend(['', '### Reviewed IDs needing attention', ''])
    for model,flags in sorted(review.items()):
        if 'unbenchmarked' not in flags:
            result.append(f"- `{identifier(model)}` — {', '.join(flags)}")
    result.extend(['','### Unbenchmarked listings', ''])
    result.extend(f'- `{identifier(model)}`' for model in sorted(review) if 'unbenchmarked' in review[model])
    return '\n'.join(result)


if __name__ == '__main__':
    print(report(json.loads(Path(sys.argv[1]).read_bytes())))
