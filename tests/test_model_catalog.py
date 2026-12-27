"""Manufacturer provenance, validation and durable custom profiles."""

from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest


BACKEND = Path(__file__).resolve().parents[1] / 'backend'
sys.path.insert(0, str(BACKEND))
from model_catalog import ModelCatalog

LIBRARY = json.loads((BACKEND / 'data/components.json').read_text(encoding='utf-8'))
BUILTINS = BACKEND / 'data/component_models.json'


class ModelCatalogTests(unittest.TestCase):
    def setUp(self):
        home = self.enterContext(TemporaryDirectory())
        self.user_file = Path(home) / 'component_models.json'
        self.catalog = ModelCatalog(BUILTINS, self.user_file, LIBRARY)

    def test_offline_manufacturer_records_have_version_reference_and_supported_parameters(self):
        models = self.catalog.list()['models']
        self.assertEqual({model['component_type'] for model in models}, {'pump', 'ro_mem', 'pp', 'tank'})
        self.assertTrue(all(model['builtin'] and model['version'] and model['source'].startswith('https://')
                            for model in models))
        pump = next(model for model in models if model['component_type'] == 'pump')
        self.assertEqual(len(pump['params']['pump_curve']), 9)
        self.assertEqual(pump['params']['pump_curve'][0][0], 0.83)
        self.assertAlmostEqual(pump['params']['pump_curve'][0][1], 80 * 0.0689475729, places=5)
        self.assertFalse(self.user_file.exists())

    def test_upsert_edit_and_delete_persist_and_never_mutate_builtins(self):
        sample = deepcopy(self.catalog.list()['models'][0])
        with self.assertRaisesRegex(ValueError, '内置资料'):
            self.catalog.upsert([sample])
        sample.update(id='user-pump', model='本机测点', source_kind='measured', source='试验台记录')
        self.catalog.upsert([sample])
        sample.update(version='第二次测量')
        self.catalog.upsert([sample])
        reopened = ModelCatalog(BUILTINS, self.user_file, LIBRARY)
        saved = reopened.list()['models'][-1]
        self.assertEqual(saved['version'], '第二次测量')
        self.assertFalse(saved['builtin'])
        with self.assertRaisesRegex(ValueError, '内置资料'):
            reopened.delete(reopened.list()['models'][0]['id'])
        reopened.delete('user-pump')
        self.assertEqual(reopened.list()['models'], self.catalog.list()['models'])
        self.assertEqual(json.loads(self.user_file.read_text(encoding='utf-8'))['models'], [])

    def test_invalid_curve_or_source_rejects_the_entire_import(self):
        sample = deepcopy(self.catalog.list()['models'][0])
        sample['id'] = 'user-model-1'
        invalid = {**sample, 'id': 'user-model-2', 'params': {'pump_curve': [[0, 1], [1, 3]]}}
        with self.assertRaisesRegex(ValueError, '整体下降'):
            self.catalog.upsert([sample, invalid])
        with self.assertRaisesRegex(ValueError, '文档链接'):
            self.catalog.upsert([{**invalid, 'source': 'javascript:alert(0)'}])
        self.assertFalse(self.user_file.exists())


if __name__ == '__main__':
    unittest.main()
