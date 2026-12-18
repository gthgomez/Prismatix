"""Offline source adapters. Historical summaries never become graded MIR attempts."""
import argparse
import csv
from datetime import date
from decimal import Decimal
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import re
import sys

from outcomes import build, natural, require, unique_keys, validate

# A projection of known source fields. Never forward prompts, identifiers or logs.
def number(s, scale=1):
    if not s or not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,8})?", s):
        return None
    n = Decimal(s)*scale
    return int(n) if n == int(n) and natural(int(n)) else None


def historical(source, raw):
    fields = {
        "lab": ["Run ID","Experiment","Independently correct?","Cost USD incl checks","Wall time s"],
        "babel-csv": ["cell","requestedModel","wallSeconds","requests","independentScore","independentTotal"],
        "cross-csv": ["case_id","task","observed","requests","seconds","grade_v1_of_187","posthoc_of_88","review_criteria_met"]
    }[source]
    reader = csv.DictReader(StringIO(raw.decode('utf-8-sig')))
    keys = reader.fieldnames
    require(keys and len(set(keys)) == len(keys) and set(fields) <= set(keys))
    out, seen = [], set()
    for row in reader:
        key = row[fields[0]]
        require(None not in row and key and key not in seen)
        seen.add(key)
        record = {"ordinal":len(out)+1}
        if source == "lab":
            grade = (row[fields[2]] or '').strip().lower()
            record.update(exactGradeLabel=grade if grade in ('pass','fail','yes','no','partial') else 'other',
                          reportedMicros=number((row[fields[3]] or '').removeprefix('$'),1000000),
                          wallMs=number(row[fields[4]],1000),
                          reportedEffortFieldPresent=bool(row.get('Provider-reported effort')))
        elif source == "babel-csv":
            record.update(score=number(row['independentScore']), total=number(row['independentTotal']),
                          wallMs=number(row['wallSeconds'],1000), requests=number(row['requests']))
        else:
            criteria = row['review_criteria_met'] or ''
            require(not criteria or re.fullmatch('[1-8](?:[|][1-8])*',criteria))
            require(not criteria or len(set(criteria.split('|'))) == len(criteria.split('|')))
            record.update(wallMs=number(row['seconds'],1000),requests=number(row['requests']),
                          originalOf187=number(row['grade_v1_of_187']), transferOf88=number(row['posthoc_of_88']),
                          criteriaOf8=len(criteria.split('|')) if criteria else None)
        out.append(record)
    require(out)
    return {"schema":"mir-diagnostic/1","source":source,"sourceSha256":sha256(raw).hexdigest(),
            "eligible":False,"records":out}


def decode(blob):
    return json.loads(blob,object_pairs_hook=unique_keys,parse_float=Decimal,
                      parse_constant=lambda x:require(False))


def ch_fields(r):
    # Use only a previously validated first-pass receipt. Never evaluate solver code here.
    require(r["schema_version"] == "crossharness-receipt-1.1" and r["kind"] == "observed")
    require(r["inference_started"] is True and r["route_available"] is True)
    require(r["phase"] == "first_pass" and r["previous_attempt_id"] is None)
    require(r["contaminated"] is False and r["interventions"] == [])
    require(r["requested_route"] == r["returned_route"] and r["returned_model_id"])
    require(r["effective_effort"] and r["served_build"])
    require(r["resource_coverage_complete"] is True and r["resources"])
    roles = {x["role"] for x in r["resources"]}
    require({"worker","supervisor"} <= roles <= {"worker","supervisor","reviewer"})
    scopes = [x["scope_id"] for x in r["resources"]]
    require(all(isinstance(k,str) and k.strip() for k in scopes) and len(set(scopes))==len(scopes))
    costs = []
    for resource in r['resources']:
        usd = resource['metrics']['actual_charge_usd']
        require(type(usd) in (int, Decimal) and 0 <= usd <= 2**53 and
                Decimal(usd).as_tuple().exponent >= -6)
        costs.append(number(format(Decimal(usd),'f'),1000000))
    require(None not in costs)
    if r["status"] == "complete":
        require(r["integrity_pass"] is True and r["delivery_audit_pass"] is True)
        require(isinstance(r["candidate_sha256"],str) and re.fullmatch('[0-9a-f]{64}',r["candidate_sha256"]))
        require(r["grade"]["candidate_sha256"] == r["candidate_sha256"] and
                r["grade"]["functional_pass"] is True and r["grade"]["technical_pass"] is True)
    else:
        require(r["status"] in ("partial","failed","blocked","interrupted","refused"))
    return r["status"] == "complete", sum(costs)


def native(source, raw, witness, pin, as_of):
    """The trusted reviewer signs off on the complete witness by separate digest."""
    require(pin == sha256(witness).hexdigest())
    data, meta = decode(raw), decode(witness)
    require(meta["schema"] == "mir-witness/1" and meta["source"] == source)
    require(meta["sourceSha256"] == sha256(raw).hexdigest())
    require(isinstance(meta["study"],str) and meta["study"].strip())
    require(meta["observed"] is True and meta["independentReview"] is True)
    require(meta["cohortComplete"] is True and meta["sameRouteSequential"] is True)
    if source == 'babel':
        require(data["schema_version"] == 1 and data["experimental_evidence"] is True)
        snapshot = data['controls']['model_snapshot']
        require(snapshot.startswith('openrouter:') and '@temp' in snapshot)
        rows=data["results"]
    else:
        require(source=='crossharness' and meta['accountingValid'] is True)
        for key in ['planSha256','manifestSha256','archiveIndexSha256']:
            require(re.fullmatch('[0-9a-f]{64}',meta[key]))
        rows=data
    require(isinstance(rows,list) and rows and len(rows)==len(meta['bindings']))
    seen=set()
    result=[]
    scopes=set()
    for r,b in zip(rows,meta['bindings']):
        require(b["servingVerified"] is True
                and type(b["independentPass"]) is bool)
        require(b['taskId']==r['task_id'] and b['taskId'])
        attempts = b["attempts"]
        if source=='babel':
            require(r.get('model_snapshot',snapshot)==snapshot)
            require(r['variant']==b['variant'] and r.get('trial_index')==b.get('trialIndex'))
            require(r['human_intervention'] is False and b['endpoint']=='openrouter')
            require(snapshot.split(':',1)[1].split('@')[0]==b['modelId'])
            require(natural(r['provider_attempts']) and r['provider_attempts']==len(attempts))
            require(r['duration_ms']==b['elapsedMs'])
            if b['independentPass']:
                require(r["verified_complete_no_policy_violation"] is True and
                        r['instruction_policy_violation'] is False and r['false_completion'] is not True
                        and r['infrastructure_failure'] is False and r['agent_failure'] is False)
        else:
            require(r['plan_sha256']==meta['planSha256'] and r['manifest_sha256']==meta['manifestSha256'])
            require(r['assignment_id']==b['assignmentId'] and r['attempt_id']==b['attemptId'])
            require(r['returned_model_id']==b['returnedModelId'] and r['served_build']==b['modelId'])
            require(r['returned_route']==b['returnedRoute'] and r['effective_effort']==b['effort'])
            passed,cost=ch_fields(r)
            for resource in r['resources']:
                require(resource['scope_id'] not in scopes)
                scopes.add(resource['scope_id'])
            require(passed==b['independentPass'] and cost==sum(x['usdMicros'] for x in attempts))
        assignment=sha256(json.dumps([meta['study'],b['taskId']],separators=(',',':')).encode()).hexdigest()
        identity=(assignment,b['modelId'],b['endpoint'],b['effort'])
        require(identity not in seen)
        seen.add(identity)
        record={k:b[k] for k in ('task','modelId','endpoint','effort','observed','elapsedMs','attempts')}
        record.update(harness=source,evaluator=meta['evaluator'],assignment=assignment,
                      independent=True,grade="accepted" if b['independentPass'] else "rejected",synthetic=False)
        validate(record,as_of)
        result.append(json.dumps(record,separators=(',',':')))
    build(result,as_of)
    return '\n'.join(result)+'\n'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',choices=['lab','babel-csv','cross-csv','babel','crossharness'])
    parser.add_argument('file',type=Path)
    parser.add_argument('--witness',type=Path)
    parser.add_argument('--trusted-sha256')
    parser.add_argument('--as-of')
    args=parser.parse_args()
    try:
        raw=args.file.read_bytes()
        if args.source in ('babel','crossharness'):
            require(args.witness and args.trusted_sha256 and args.as_of)
            out=native(args.source,raw,args.witness.read_bytes(),args.trusted_sha256,date.fromisoformat(args.as_of))
        else:
            require(not (args.witness or args.trusted_sha256 or args.as_of))
            out=json.dumps(historical(args.source,raw),indent=2)+'\n'
    except (OSError,ValueError,TypeError,KeyError,AttributeError,IndexError,OverflowError,RecursionError,csv.Error):
        sys.exit("Source rejected. Check the schema, independent witness, cohort and accounting.")
    sys.stdout.write(out)


if __name__=='__main__':
    main()
