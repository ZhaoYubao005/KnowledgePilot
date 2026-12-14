"""Optional database-triggered pgai worker for the synchronous document API."""
import argparse
import asyncio
from datetime import timedelta
import json
import sys
import time
from uuid import uuid4

from knowledge_pilot.config import OLLAMA_BASE_URL, OLLAMA_READ_TIMEOUT
from knowledge_pilot.errors import ConfigurationError, ModelResponseError, ModelTimeout
from knowledge_pilot.vector_store.postgres import (
    CHUNK_SIZE, OVERLAP, SEPARATORS, check_dependencies, connect, database_url, initialize,
)


def _vectorizer_id(db):
    row = db.execute("""
        SELECT id, config FROM ai.vectorizer
        WHERE name = 'kp_bge_m3' AND source_schema = 'public' AND source_table = 'kp_pgai_jobs'
    """).fetchone()
    if not row:
        raise ConfigurationError("Run pgai_jobs setup in the dedicated database first")
    config = row[1]
    embedding = config["embedding"]
    chunking = config["chunking"]
    if (embedding.get("implementation") != "ollama" or embedding.get("model") != "bge-m3"
            or embedding.get("dimensions") != 1024 or embedding.get("base_url") != OLLAMA_BASE_URL
            or config["destination"].get("target_schema") != "public"
            or config["destination"].get("target_table") != "kp_pgai_vectors"
            or chunking.get("implementation") != "recursive_character_text_splitter"
            or chunking.get("chunk_size") != CHUNK_SIZE or chunking.get("chunk_overlap") != OVERLAP
            or chunking.get("separators") != SEPARATORS):
        raise ConfigurationError("Existing pgai configuration differs from this worker")
    return row[0]


def setup(dsn):
    """Explicit admin operation on a dedicated database. Does not start a worker."""
    check_dependencies()
    import pgai

    initialize(dsn)
    pgai.install(dsn)
    with connect(dsn) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS public.kp_pgai_jobs (
            job_id uuid PRIMARY KEY, body text NOT NULL, created_at timestamptz DEFAULT now()
        )""")
        db.execute("""
            SELECT ai.create_vectorizer(
                'public.kp_pgai_jobs'::regclass, name => 'kp_bge_m3',
                destination => ai.destination_table(target_table => 'kp_pgai_vectors'),
                loading => ai.loading_column('body'), parsing => ai.parsing_none(),
                embedding => ai.embedding_ollama('bge-m3', 1024, base_url => %s),
                chunking => ai.chunking_recursive_character_text_splitter(
                    chunk_size => %s::int, chunk_overlap => %s::int, separators => %s::text[]),
                indexing => ai.indexing_none(), scheduling => ai.scheduling_none(),
                if_not_exists => true)
        """, (OLLAMA_BASE_URL, CHUNK_SIZE, OVERLAP, SEPARATORS))
        _vectorizer_id(db)


def vectorize(dsn, text, expected):
    """Stage one revision. Never expose queued or failed rows to retrieval."""
    job = uuid4()
    with connect(dsn) as db:
        db.autocommit = True
        _vectorizer_id(db)
        db.execute("INSERT INTO public.kp_pgai_jobs(job_id, body) VALUES (%s, %s)", (job, text))
        try:
            deadline = time.monotonic() + OLLAMA_READ_TIMEOUT
            while time.monotonic() < deadline:
                rows = db.execute("""
                    SELECT chunk, embedding::text FROM public.kp_pgai_vectors
                    WHERE job_id = %s ORDER BY chunk_seq
                """, (job,)).fetchall()
                if rows:
                    # The worker publishes one source row in one transaction.
                    if [row[0] for row in rows] != expected:
                        raise ModelResponseError("embedding")
                    return [json.loads(row[1]) for row in rows]
                time.sleep(0.2)
            raise ModelTimeout("embedding")
        finally:
            # pgai's source DELETE trigger removes this job's target vectors.
            db.execute("DELETE FROM public.kp_pgai_jobs WHERE job_id = %s", (job,))


def run(dsn):
    check_dependencies()
    from pgai.vectorizer import Worker

    with connect(dsn) as db:
        vectorizer_id = _vectorizer_id(db)
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    worker = Worker(dsn, vectorizer_ids=[vectorizer_id], poll_interval=timedelta(seconds=1),
                    concurrency=1, exit_on_error=True)
    error = asyncio.run(worker.run())
    if error:
        raise RuntimeError("pgai worker stopped after an error") from error


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["setup", "run"])
    args = parser.parse_args()
    (setup if args.action == "setup" else run)(database_url())
