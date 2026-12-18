from pathlib import Path
from tempfile import TemporaryDirectory
import json, unittest
from build_registry import compile_seed,root

class Registry(unittest.TestCase):
    def test_generated(self):
        seed = root/'tools/intelligence/seed.csv'
        self.assertEqual(compile_seed(seed),json.loads((root/'supabase/functions/_shared/model_intelligence.json').read_text()))
    def test_reject(self):
        with TemporaryDirectory() as path:
            file=Path(path)/'bad.csv'
            base=(root/'tools/intelligence/seed.csv').read_text().splitlines()
            # Derive mutations from the first record, not any specific model.
            import csv
            head,row=list(csv.reader(base[:2]))
            for index,value in [(1,'x'),(3,'NaN'),(6,'-1'),(10,'wrong'),(0,'unknown'),(12,'unknown')]:
                changed=row.copy()
                changed[index]=value
                with file.open('w') as f: csv.writer(f).writerows([head,changed])
                with self.assertRaises(ValueError): compile_seed(file)
            file.write_text('\n'.join([base[0],base[1],base[1]]))
            with self.assertRaises(ValueError): compile_seed(file)
