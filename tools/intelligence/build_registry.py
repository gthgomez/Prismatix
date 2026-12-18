"""Compile reviewed research, never a live provider response, into a portable artifact."""
import csv, datetime, json, pathlib, re
root=pathlib.Path(__file__).resolve().parents[2]
def compile_seed(path):
    records={}
    with path.open() as f:
        for row in csv.DictReader(f):
            key=row['openrouter_id']
            if key in records or not re.fullmatch(r'[a-z0-9.-]+/[a-z0-9.-]+',key):
                raise ValueError('duplicate or invalid identifier')
            metrics={k:float(row[v]) for k,v in dict(index='AA_index_v5.0.2',terminal='TerminalBench4.1_pct',coding='FrontierCodeAA2.0_pct',automation='AutomationBenchAA_pct',factual='AA_Omniscience1.1_accuracy_pct').items()}
            if not all(0<=n<=100 for n in metrics.values()): raise ValueError('invalid score')
            if row['status'] not in ('public price','no endpoint') or not row['benchmark_url'].startswith('https://artificialanalysis.ai/models/') or row['price_url']!='https://openrouter.ai/'+key: raise ValueError('invalid provenance')
            if row['status']=='public price' and not row['reviewed_slug'].startswith(key.split('/')[0]+'/'):
                raise ValueError('missing reviewed release')
            records[key]=dict(slug=row['reviewed_slug'],asOf=datetime.date.fromisoformat(row['observed']).isoformat(), configuration=row['AA_configuration'],source=row['benchmark_url'],listed=row['status']=='public price',**metrics)
    if not records: raise ValueError('empty registry')
    return dict(version='mir-1',suite='AA 5.0.2 / Terminal 4.1 / FrontierCode 2.0 / AutomationBench-AA / Omniscience 1.1',models=records)
if __name__=='__main__':
    dest=root/'supabase/functions/_shared/model_intelligence.json'
    dest.write_text(json.dumps(compile_seed(root/'tools/intelligence/seed.csv'),indent=2,allow_nan=False)+'\n')
