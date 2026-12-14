"""Exercise document services against a disposable pgvector database and real Ollama."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


def main():
    dsn = os.environ["KP_TEST_POSTGRES_DSN"]
    with TemporaryDirectory() as temp:
        os.environ.update(KP_VECTOR_BACKEND="pgvector", KP_POSTGRES_DSN=dsn, KP_DATA_DIR=temp,
                          KP_PGAI_MODE="sync")
        from knowledge_pilot.vector_store.postgres import initialize
        from knowledge_pilot.api import services
        from knowledge_pilot.vector_store.runtime import search, collection
        from knowledge_pilot.errors import ModelUnavailable
        from knowledge_pilot.tools.knowledge_base_tool import search_knowledge_base
        from knowledge_pilot.rag.pipeline import collection as rag_store

        initialize(dsn)
        text = ("知识库用混合检索查找文档。" * 25 + "\n\n" + "蓝色海豚生活在海洋中。" * 25)
        doc = services.create_document("rag.txt", text.encode())
        key = doc["document_id"]
        try:
            assert rag_store is collection
            assert doc["chunk_count"] == 2 and doc in services.list_documents()
            assert "海豚" in search_knowledge_base("海豚生活在哪里？", document_id=key)[0]["content"]
            hits = search("海豚生活在哪里？", collection, document_id=key)
            assert len(hits) == 2 and "海豚" in hits[0][0]
            with patch("knowledge_pilot.vector_store.runtime.embed_chunks",
                       side_effect=ModelUnavailable("embedding")):
                try:
                    services.update_document_service(key, "rag.txt", b"broken")
                except ModelUnavailable:
                    pass
                else:
                    raise AssertionError("expected simulated embedding failure")
            assert (Path(temp) / "raw_documents" / key / "rag.txt").read_text(encoding="utf8") == text
            assert collection.get(where={"document_id": key})["documents"] == text.split("\n\n")
            updated = services.update_document_service(key, "v2.txt", "新版本介绍了向量数据库。".encode())
            assert updated["chunk_count"] == 1
            result = search("向量数据库", collection, document_id=key)
            assert len(result) == 1 and "新版本" in result[0][0]
            assert not (Path(temp) / "vector_store").exists()
        finally:
            services.delete_document_service(key)
        assert not collection.get(where={"document_id": key})["ids"]
        print("PASS: recursive split, bge-m3 ranking, update, recovery, delete")


if __name__ == "__main__":
    main()
