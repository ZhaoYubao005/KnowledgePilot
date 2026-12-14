"""Opt-in integration checks must use a disposable database."""
import os
import unittest
from uuid import uuid4
from unittest.mock import patch
from importlib.util import find_spec


class BackendTests(unittest.TestCase):
    def test_dependency_check_before_pgai_can_exit(self):
        from knowledge_pilot.vector_store.postgres import check_dependencies
        from knowledge_pilot.errors import ConfigurationError
        with patch('knowledge_pilot.vector_store.postgres.find_spec',
                   side_effect=lambda name: None if name == 'tiktoken' else True):
            with self.assertRaises(ConfigurationError):
                check_dependencies()

    def test_unknown_ingestion_mode_rejected(self):
        from knowledge_pilot.vector_store.postgres import ingestion_mode
        from knowledge_pilot.errors import ConfigurationError
        with patch.dict(os.environ, KP_PGAI_MODE='background'):
            with self.assertRaises(ConfigurationError):
                ingestion_mode()

    def test_invalid_backend_does_not_silently_use_chroma(self):
        from knowledge_pilot.vector_store.postgres import backend_name
        from knowledge_pilot.errors import ConfigurationError
        with patch.dict(os.environ, KP_VECTOR_BACKEND="postgre"):
            with self.assertRaises(ConfigurationError):
                backend_name()

    def test_rejects_bad_embeddings(self):
        from knowledge_pilot.vector_store.postgres import vector_literal
        from knowledge_pilot.errors import ModelResponseError
        for vector in ([1.0], [0.0]*1024, [float('nan')]*1024, [True]*1024):
            with self.assertRaises(ModelResponseError):
                vector_literal(vector)

    @unittest.skipUnless(find_spec('pgai'), 'install the postgres extra')
    def test_recursive_split(self):
        from knowledge_pilot.vector_store.postgres import split_document
        first = '第一段内容。' * 55
        second = '第二段内容。' * 55
        self.assertEqual(split_document(first + '\n\n' + second), [first, second])
        parts = split_document('甲' * 1200)
        self.assertEqual(list(map(len, parts)), [500, 500, 400])


@unittest.skipUnless(os.getenv('KP_TEST_POSTGRES_DSN'), 'requires disposable PostgreSQL')
class DatabaseTests(unittest.TestCase):
    def test_crud_cosine_filter_and_rollback(self):
        from knowledge_pilot.vector_store.postgres import PostgresCollection, initialize
        from knowledge_pilot.errors import ModelResponseError
        dsn = os.environ['KP_TEST_POSTGRES_DSN']
        initialize(dsn)
        initialize(dsn)
        store = PostgresCollection(dsn)
        self.addCleanup(store.close)
        a, b = str(uuid4()), str(uuid4())
        for doc in (a, b):
            self.addCleanup(store.delete, where={'document_id': doc})
        x, y = [1., 0.] + [0.]*1022, [0., 1.] + [0.]*1022
        store.replace(a, 'one.txt', ['alpha', 'beta'], [x, y])
        store.replace(b, 'two.txt', ['other'], [x])
        scope = {'document_id': a}
        result = store.query(query_embeddings=[y], n_results=4, where=scope)
        self.assertEqual(result['documents'], [['beta', 'alpha']])
        self.assertEqual(result['distances'], [[0., 1.]])
        self.assertEqual(result['metadatas'][0][0]['chunk_index'], 1)
        with self.assertRaises(ModelResponseError):
            store.replace(a, 'broken.txt', ['bad'], [[1.]])
        # Fail after DELETE inside the SQL transaction, not just during validation.
        from psycopg.errors import NotNullViolation
        with self.assertRaises(NotNullViolation):
            store.replace(a, 'broken.txt', ['first', None], [x, y])
        self.assertEqual(len(store.get(where=scope)['ids']), 2)
        store.replace(a, 'new.txt', ['new'], [x])
        self.assertEqual(store.get(where=scope)['documents'], ['new'])
        store.delete(where=scope)
        self.assertEqual(store.query(query_embeddings=[x], n_results=3, where=scope)['documents'], [[]])
        self.assertEqual(store.get(where={'document_id': b})['documents'], ['other'])
        self.assertEqual(store.pool.get_stats()['connections_num'], 1)
