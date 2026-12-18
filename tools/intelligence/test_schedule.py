import unittest
from datetime import date
from refresh import normalize,review,digest,SCHEMA
from report import report


class Schedule(unittest.TestCase):
    def test_variable_rates_and_old_format(self):
        ident='example/model'
        pricing={'prompt':'1e-6','completion':'1e-6','overrides':[{'min_prompt_tokens':8000,'prompt':'3e-6'}]}
        models=normalize([{'id':ident,'pricing':pricing}])
        old={ident:{k:v for k,v in models[ident].items() if k!='overrides'}}
        review_flags=review(models,{},date.today(),old)
        self.assertIn('changed_overrides',review_flags[ident])
        self.assertIn('variable_price_review',review_flags[ident])
        data={'review':review_flags,'models':models}
        payload={'content':data,'digest':digest(data),'schema':SCHEMA}
        self.assertIn('example/model',report(payload))
        data['models'].clear()
        with self.assertRaises(ValueError):
            report(payload)
