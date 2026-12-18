"""Use fictional in-memory records only. No test emits a candidate file."""
import hashlib
import json
import unittest
from datetime import date

import export_receipts as adapter

DAY=date(2026,12,17)


def encoded(value):
    return json.dumps(value).encode()


def pin(value):
    return hashlib.sha256(value).hexdigest()


def project(native,review,source='babel'):
    blob=encoded(native)
    review['sourceSha256']=pin(blob)
    witness=encoded(review)
    return json.loads(adapter.native(source,blob,witness,pin(witness),DAY))


def setup(source='babel'):
    binding=dict(taskId='task1',task='coding',modelId='example/model',endpoint='openrouter',
                 observed=str(DAY),elapsedMs=100,effort='default',independentPass=True,
                 servingVerified=True,variant='chat',attempts=[dict(status='delivered',usdMicros=7,ms=80)])
    meta=dict(source=source,schema='mir-witness/1',observed=True,independentReview=True,
              sameRouteSequential=True,cohortComplete=True,evaluator='exp-1',study='demo',
              bindings=[binding])
    if source=='babel':
        row=dict(task_id='task1',variant='chat',duration_ms=100,provider_attempts=1,
                 human_intervention=False,verified_complete_no_policy_violation=True,
                 instruction_policy_violation=False,false_completion=False,
                 infrastructure_failure=False,agent_failure=False)
        return dict(schema_version=1,experimental_evidence=True,results=[row],
                    controls=dict(model_snapshot='openrouter:example/model@temp0')),meta
    meta.update(planSha256='f'*64,manifestSha256='a'*64,archiveIndexSha256='c'*64,accountingValid=True)
    binding.update(assignmentId='x',attemptId='y',returnedModelId='example',returnedRoute='example/model')
    row=dict(task_id='task1',assignment_id='x',attempt_id='y',requested_route='example/model',
             returned_route='example/model',returned_model_id='example',served_build='example/model',
             plan_sha256='f'*64,manifest_sha256='a'*64,effective_effort='default',
             schema_version='crossharness-receipt-1.1',kind='observed',status='complete',
             inference_started=True,route_available=True,phase='first_pass',previous_attempt_id=None,
             contaminated=False,interventions=[],resource_coverage_complete=True,
             resources=[dict(role='worker',scope_id='a',metrics=dict(actual_charge_usd=.000005)),
                        dict(role='supervisor',scope_id='b',metrics=dict(actual_charge_usd=.000002))],
             integrity_pass=True,delivery_audit_pass=True,candidate_sha256='d'*64,
             grade=dict(candidate_sha256='d'*64,functional_pass=True,technical_pass=True))
    return [row],meta


class TestAdapters(unittest.TestCase):
    def test_private_csv_projection(self):
        inputs={
            'lab':b'Run ID,Experiment,Independently correct?,Cost USD incl checks,Wall time s\nprivate,e,pass,$0.000012,1.5',
            'babel-csv':b'cell,requestedModel,wallSeconds,requests,independentScore,independentTotal\nprivate,m,1.5,2,3,5',
            'cross-csv':b'case_id,task,observed,requests,seconds,grade_v1_of_187,posthoc_of_88,review_criteria_met\nprivate,t,x,20,1.5,,,2|4'
        }
        for key,blob in inputs.items():
            x=adapter.historical(key,blob)
            self.assertFalse(x['eligible'])
            self.assertNotIn('private',json.dumps(x))
            self.assertEqual(x['records'][0]['wallMs'],1500)
            with self.assertRaises(ValueError):
                adapter.historical(key,blob+b'\n'+blob.splitlines()[-1])
        self.assertEqual(adapter.historical('lab',inputs['lab'])['records'][0]['reportedMicros'],12)
        self.assertIsNone(adapter.number("Unknown"))
        self.assertIsNone(adapter.number("2.0000001",1000000))

    def test_reports(self):
        for source in ('babel','crossharness'):
            data,meta=setup(source)
            result=project(data,meta,source)
            self.assertEqual(result['harness'],source)
            self.assertEqual(result['grade'],'accepted')
            self.assertNotIn('task1',str(result))

    def test_denials(self):
        for source in ('babel','crossharness'):
            for flag in ('independentReview','sameRouteSequential','observed','cohortComplete'):
                data,meta=setup(source)
                meta[flag]=False
                with self.assertRaises(ValueError):
                    project(data,meta,source)
            data,meta=setup(source)
            with self.assertRaises(ValueError):
                adapter.native(source,encoded(data),encoded(meta),'0'*64,DAY)
            meta['bindings'][0]['servingVerified']=False
            with self.assertRaises(ValueError):
                project(data,meta,source)

    def test_no_duplicate_or_mixed_babel(self):
        data,meta=setup()
        meta['bindings']*=2
        data['results']*=2
        with self.assertRaises(ValueError):
            project(data,meta)
        for field,value in [('variant','altered'), ('provider_attempts',2),
                            ('human_intervention',True),('instruction_policy_violation',True),
                            ('false_completion',None),('false_completion','true'),('model_snapshot','other')]:
            data,meta=setup()
            data['results'][0][field]=value
            with self.assertRaises(ValueError):
                project(data,meta)

    def test_harness_denials(self):
        for field,value in [('kind','template'), ('kind','synthetic'), ('requested_route','new'),
                            ('phase','assisted'), ('served_build',None), ('contaminated',True),
                            ('delivery_audit_pass',False),('resource_coverage_complete',False)]:
            data,meta=setup('crossharness')
            data[0][field]=value
            with self.assertRaises(ValueError):
                project(data,meta,'crossharness')
        data,meta=setup('crossharness')
        meta['bindings'][0]['attempts'][0]['usdMicros']=5
        with self.assertRaises(ValueError):
            project(data,meta,'crossharness')

    def test_release_pin_and_scope_reuse(self):
        data,meta=setup('crossharness')
        data[0]['grade']['candidate_sha256']=data[0]['candidate_sha256']=None
        with self.assertRaises(ValueError):
            project(data,meta,'crossharness')
        data,meta=setup('crossharness')
        data[0]['resources'][1]['scope_id']='a'
        with self.assertRaises(ValueError):
            project(data,meta,'crossharness')

    def test_rejected_attempt_is_preserved(self):
        data,meta=setup()
        row=data['results'][0]
        row.update(verified_complete_no_policy_violation=False,infrastructure_failure=True)
        b=meta['bindings'][0]
        b['independentPass']=False
        b['attempts'][0].update(status='timeout',usdMicros=None)
        result=project(data,meta)
        self.assertEqual(result['grade'],'rejected')
        self.assertIsNone(result['attempts'][0]['usdMicros'])
