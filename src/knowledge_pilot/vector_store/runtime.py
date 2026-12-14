"""Select the application store. Legacy evaluation imports Chroma directly."""
import atexit

from knowledge_pilot.config import EMBEDDING_MODEL
from knowledge_pilot.errors import ConfigurationError
from knowledge_pilot.vector_store.postgres import (
    PostgresCollection, backend_name, check_dependencies, database_url, ingestion_mode,
)


if backend_name() == "chroma":
    from knowledge_pilot.vector_store.chroma_store import (
        collection, delete_document, ingest_document, search, update_document,
    )
else:
    from knowledge_pilot.document.text_loader import load_text
    from knowledge_pilot.retrieval.embedding import embed_chunks
    from knowledge_pilot.vector_store.dense import search

    if EMBEDDING_MODEL not in ("bge-m3", "bge-m3:latest"):
        raise ConfigurationError("pgvector requires bge-m3 (1024 dimensions)")
    check_dependencies()
    collection = PostgresCollection(database_url(), worker=ingestion_mode() == "worker")
    atexit.register(collection.close)

    def ingest_document(file_path, document_id, collection):
        collection.index(document_id, str(file_path), load_text(file_path), embed_chunks)

    # Both operations replace the entire document in one transaction.
    update_document = ingest_document

    def delete_document(document_id, collection):
        collection.delete(where={"document_id": document_id})
