"""Optional pgai chunking and pgvector storage for KnowledgePilot."""
from importlib.util import find_spec
import math
import os

from knowledge_pilot.errors import ConfigurationError, ModelResponseError

SEPARATORS = ["\n\n", "\n", "。", "！", "？", "；", " ", ""]
CHUNK_SIZE, OVERLAP = 500, 100


def ingestion_mode():
    mode = os.getenv("KP_PGAI_MODE", "sync").strip().lower()
    if mode not in ("sync", "worker"):
        raise ConfigurationError("KP_PGAI_MODE must be sync or worker")
    return mode


def check_dependencies():
    # pgai.vectorizer calls sys.exit if its extras are missing.
    if any(find_spec(name) is None for name in (
            "pgai", "tiktoken", "filetype", "ijson", "pgvector", "langchain_text_splitters",
            "psycopg", "psycopg_pool", "ollama")):
        raise ConfigurationError("Install knowledge-pilot[postgres] for PostgreSQL support")


def backend_name():
    name = os.getenv("KP_VECTOR_BACKEND", "chroma").strip().lower()
    if name not in ("chroma", "pgvector"):
        raise ConfigurationError("KP_VECTOR_BACKEND must be chroma or pgvector")
    return name


def database_url():
    value = os.getenv("KP_POSTGRES_DSN", "").strip()
    if not value:
        raise ConfigurationError("KP_POSTGRES_DSN required for pgvector")
    return value


def split_document(text):
    check_dependencies()
    from pgai.vectorizer.chunking import LangChainRecursiveCharacterTextSplitter

    splitter = LangChainRecursiveCharacterTextSplitter(
        implementation="recursive_character_text_splitter",
        separators=SEPARATORS, chunk_size=CHUNK_SIZE, chunk_overlap=OVERLAP,
        is_separator_regex=False,
    )
    chunks = splitter.into_chunks({}, text)
    if not chunks:
        raise ValueError("No indexable chunks")
    return chunks


def vector_literal(values):
    if (len(values) != 1024 or not any(values) or
            not all(type(v) in (int, float) and math.isfinite(v) for v in values)):
        raise ModelResponseError("embedding")
    return "[" + ",".join(map(str, values)) + "]"


def connect(dsn):
    import psycopg
    return psycopg.connect(dsn, connect_timeout=5, prepare_threshold=None)


def initialize(dsn):
    """Run explicitly with database setup permissions, never on app import."""
    with connect(dsn) as db:
        db.execute("CREATE EXTENSION IF NOT EXISTS vector")
        db.execute("""CREATE TABLE IF NOT EXISTS kp_document_chunks (
            document_id text NOT NULL, chunk_index integer NOT NULL,
            source text NOT NULL, content text NOT NULL,
            embedding vector(1024) NOT NULL,
            PRIMARY KEY(document_id, chunk_index)
        )""")


def _scope(where):
    if not isinstance(where, dict) or set(where) != {"document_id"} or not where["document_id"]:
        raise ValueError("Expected a document_id filter")
    return where["document_id"]


def _result(rows, include):
    result = {"ids": [f"{r[0]}_chunk_{r[1]}" for r in rows]}
    if include is None or "documents" in include:
        result["documents"] = [r[3] for r in rows]
    if include is None or "metadatas" in include:
        result["metadatas"] = [
            dict(document_id=r[0], chunk_index=r[1], source=r[2]) for r in rows
        ]
    return result


class PostgresCollection:
    """Only the subset used by document services and dense retrieval."""

    def __init__(self, dsn, *, worker=False):
        from psycopg_pool import ConnectionPool

        self._dsn = dsn
        self.worker = worker
        self.pool = ConnectionPool(dsn, min_size=0, max_size=4, timeout=5,
                                   kwargs={"connect_timeout": 5}, open=True)

    def close(self):
        self.pool.close()

    def index(self, doc, source, text, embed):
        chunks = split_document(text)
        if self.worker:
            from knowledge_pilot.vector_store.pgai_jobs import vectorize
            vectors = vectorize(self._dsn, text, chunks)
        else:
            vectors = embed(chunks)
        self.replace(doc, source, chunks, vectors)

    @staticmethod
    def _lock(db, doc):
        db.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (doc,))

    def replace(self, doc, source, chunks, embeddings):
        if not chunks or len(chunks) != len(embeddings):
            raise ValueError("Expected one vector per chunk")
        rows = [(doc, i, source, chunk, vector_literal(vector))
                for i, (chunk, vector) in enumerate(zip(chunks, embeddings))]
        with self.pool.connection() as db:
            self._lock(db, doc)
            db.execute("DELETE FROM kp_document_chunks WHERE document_id = %s", (doc,))
            with db.cursor() as cursor:
                cursor.executemany(
                    """INSERT INTO kp_document_chunks
                       (document_id, chunk_index, source, content, embedding)
                       VALUES (%s, %s, %s, %s, %s::vector)""", rows)

    def delete(self, *, where):
        doc = _scope(where)
        with self.pool.connection() as db:
            self._lock(db, doc)
            db.execute("DELETE FROM kp_document_chunks WHERE document_id = %s", (doc,))

    def get(self, *, where=None, include=None):
        content = "content" if include is None or "documents" in include else "NULL"
        sql = f"SELECT document_id, chunk_index, source, {content} FROM kp_document_chunks"
        args = ()
        if where is not None:
            sql += " WHERE document_id = %s"
            args = (_scope(where),)
        with self.pool.connection() as db:
            rows = db.execute(sql + " ORDER BY document_id, chunk_index", args).fetchall()
        return _result(rows, include)

    def query(self, *, query_embeddings, n_results, where=None, include=None):
        if len(query_embeddings) != 1 or type(n_results) is not int or n_results < 1:
            raise ValueError("Expected a single query and a positive result limit")
        sql = """SELECT document_id, chunk_index, source, content,
                        embedding <=> %s::vector AS distance FROM kp_document_chunks"""
        args = [vector_literal(query_embeddings[0])]
        if where is not None:
            sql += " WHERE document_id = %s"
            args.append(_scope(where))
        sql += " ORDER BY distance, document_id, chunk_index LIMIT %s"
        with self.pool.connection() as db:
            rows = db.execute(sql, [*args, n_results]).fetchall()
        result = _result(rows, include)
        if include is None or "distances" in include:
            result["distances"] = [r[4] for r in rows]
        return {key: [values] for key, values in result.items()}


if __name__ == "__main__":
    initialize(database_url())
