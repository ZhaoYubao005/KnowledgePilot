"""Run against a disposable database with the local bge-m3 model installed."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def main():
    with TemporaryDirectory() as temp:
        dsn = os.environ["KP_TEST_POSTGRES_DSN"]
        os.environ.update(KP_VECTOR_BACKEND="pgvector", KP_POSTGRES_DSN=dsn,
                          KP_DATA_DIR=temp, KP_PGAI_MODE="worker")
        from knowledge_pilot.vector_store.pgai_jobs import setup
        from knowledge_pilot.vector_store.postgres import connect
        from fastapi.testclient import TestClient
        from knowledge_pilot.api.app import app
        from knowledge_pilot.vector_store.runtime import search, collection

        setup(dsn)
        setup(dsn)
        client = TestClient(app)
        worker = subprocess.Popen([sys.executable, "-m", "knowledge_pilot.vector_store.pgai_jobs", "run"])
        key = None
        try:
            text = ("机器学习根据样本学习规律。" * 23 + "\n\n" + "长颈鹿的脖子很长。" * 29)
            response = client.post("/documents", files={"file": ("animal.txt", text.encode())})
            assert response.status_code == 201, response.text
            doc = response.json()
            key = doc["document_id"]
            route = f"/documents/{key}"
            assert doc["chunk_count"] == 2 and doc in client.get("/documents").json()
            hits = search("长颈鹿有什么特点？", collection, document_id=key)
            assert len(hits) == 2 and "长颈鹿" in hits[0][0]
            updated = client.put(route, files={"file": ("animal.txt", "新文档介绍机器学习。".encode())})
            assert updated.status_code == 200 and updated.json()["chunk_count"] == 1
            with connect(dsn) as db:
                assert not db.execute("SELECT 1 FROM public.kp_pgai_jobs").fetchone()
                assert not db.execute("SELECT 1 FROM public.kp_pgai_vectors").fetchone()
            assert worker.poll() is None
            worker.terminate()
            worker.wait(timeout=10)
            from unittest.mock import patch
            with patch("knowledge_pilot.vector_store.pgai_jobs.OLLAMA_READ_TIMEOUT", 0.5):
                failed = client.put(route, files={"file": ("animal.txt", b"must not publish")})
                assert failed.status_code == 504, failed.text
            assert collection.get(where={"document_id": key})["documents"] == ["新文档介绍机器学习。"]
            assert (Path(temp) / "raw_documents" / key / "animal.txt").read_text("utf8") == "新文档介绍机器学习。"
            with connect(dsn) as db:
                assert not db.execute("SELECT 1 FROM public.kp_pgai_jobs").fetchone()
        finally:
            if worker.poll() is None:
                worker.terminate()
                worker.wait(timeout=10)
            if key:
                assert client.delete(route).status_code == 200
            client.close()
        assert not collection.get(where={"document_id": key})["ids"]
        print("PASS: FastAPI, pgai queue, actual Ollama worker, replacement, 504 recovery, cleanup")


if __name__ == "__main__":
    main()
