"""Compare two complete retrieval configurations on the six frozen V1 texts.

Run with PYTHONPATH=src and KP_TEST_POSTGRES_DSN set to a dedicated, disposable
database. No application collection is imported. The original chunk labels are
invalid after re-splitting, so score document relevance in the first three
returned chunks. Repeated documents occupy rank slots but count once for recall.
"""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
from statistics import mean, median
from time import perf_counter
from uuid import uuid4

import chromadb
from chromadb.config import Settings
import requests

from knowledge_pilot.config import EMBEDDING_MODEL, OLLAMA_BASE_URL
from knowledge_pilot.document.text_loader import chunk_text
from knowledge_pilot.evaluation.bm25 import BM25Index
from knowledge_pilot.evaluation.hybrid import retrieve_hybrid
from knowledge_pilot.retrieval.embedding import embed_text
from knowledge_pilot.vector_store.postgres import (
    PostgresCollection, connect, initialize, split_document,
)

ROOT = Path(__file__).resolve().parents[1]
CHROMA = "chroma_fixed"
POSTGRES = "pgvector_pgai"


def checked_text(entry):
    raw = (ROOT / entry["path"]).read_bytes()
    if sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError(f"Frozen input checksum mismatch: {entry['path']}")
    return raw.decode("utf-8")


def inputs():
    manifest = json.loads((ROOT / "data/evaluation/manifests/evaluation_v1.json")
                          .read_text(encoding="utf-8"))
    dataset = json.loads(checked_text(manifest["dataset"]))
    queries = [c for c in dataset["cases"] if c["case_type"] == "retrieval"]
    docs = {item["document_id"]: checked_text(item) for item in manifest["corpus_files"]}
    if len(docs) != 6 or len(queries) != 16:
        raise ValueError("Expected the six V1 documents and 16 retrieval cases")
    return docs, queries, manifest["embedding"]


def check_model(model):
    if EMBEDDING_MODEL not in (model["model_identifier"], model["resolved_model"]):
        raise ValueError("Set KP_EMBED_MODEL to bge-m3")
    tags = requests.get(f"{OLLAMA_BASE_URL}/api/tags", timeout=(5, 20))
    tags.raise_for_status()
    if not any(row["name"] == model["resolved_model"] and row["digest"] == model["digest"]
               for row in tags.json()["models"]):
        raise ValueError("Ollama model digest differs from the V1 manifest")


def index(store, docs, prefix, pg, cleanup):
    rows = []
    for doc, text in docs.items():
        parts = split_document(text) if pg else chunk_text(text, 500, 100)
        vectors = [embed_text(part) for part in parts]
        metadata = [dict(document_id=prefix + doc, chunk_index=i, source=doc)
                    for i in range(len(parts))]
        if pg:
            cleanup.callback(store.delete, where={"document_id": prefix + doc})
            store.replace(prefix + doc, doc, parts, vectors)
        else:
            store.add(ids=[f"{doc}_{i}" for i in range(len(parts))],
                      documents=parts, embeddings=vectors, metadatas=metadata)
        rows.extend(dict(text=part, **meta) for part, meta in zip(parts, metadata))
    return BM25Index(rows), len(rows)


def measure(store, bm25, case, embedding, prefix):
    def dense(_query, k):
        raw = store.query(query_embeddings=[embedding], n_results=k,
                          include=["documents", "metadatas", "distances"])
        return [(text, 1 - distance, meta) for text, distance, meta in zip(
            raw["documents"][0], raw["distances"][0], raw["metadatas"][0], strict=True)]

    start = perf_counter()
    result = retrieve_hybrid(case["query"], dense, bm25.search, branch_k=5, k=3)
    ms = (perf_counter() - start) * 1000
    if result["mode"] != "full_hybrid" or len(result["branches"]["dense"]["candidates"]) != 5:
        raise RuntimeError("Expected full hybrid retrieval with five dense candidates")
    if any(not item["document_id"].startswith(prefix)
           for item in result["branches"]["dense"]["candidates"]):
        raise RuntimeError("Unrelated database rows detected during evaluation")
    docs = [hit["document_id"].removeprefix(prefix) for hit in result["candidates"]]
    relevant = {ref["document_id"] for ref in case["relevant_chunks"]}
    rr = next((1 / rank for rank, doc in enumerate(docs, 1) if doc in relevant), 0)
    return dict(case=case["id"], documents=docs, relevant=sorted(relevant),
                hit=int(rr > 0), rr=rr, recall=len(relevant.intersection(docs)) / len(relevant),
                retrieval_ms=round(ms, 3))


def main():
    dsn = os.environ.get("KP_TEST_POSTGRES_DSN", "").strip()
    if not dsn:
        raise SystemExit("Set KP_TEST_POSTGRES_DSN to a disposable test database")
    docs, cases, model = inputs()
    check_model(model)
    with connect(dsn) as db:
        exists = db.execute("SELECT to_regclass('kp_document_chunks')").fetchone()[0]
        if exists and db.execute("SELECT 1 FROM kp_document_chunks LIMIT 1").fetchone():
            raise SystemExit("Refusing to benchmark a non-empty kp_document_chunks table")
    initialize(dsn)
    prefix = uuid4().hex + "_"
    with ExitStack() as cleanup:
        client = cleanup.enter_context(chromadb.EphemeralClient(
            settings=Settings(anonymized_telemetry=False)))
        chroma = client.create_collection("bench-" + uuid4().hex, embedding_function=None,
                                          configuration={"hnsw": {"space": "cosine"}})
        cleanup.callback(client.delete_collection, chroma.name)
        stores = {CHROMA: chroma, POSTGRES: PostgresCollection(dsn)}
        cleanup.callback(stores[POSTGRES].close)
        indexes = {key: index(store, docs, prefix, key == POSTGRES, cleanup)
                   for key, store in stores.items()}
        results = {key: [] for key in stores}
        for i, case in enumerate(cases):
            embedding = embed_text(case["query"])
            for key in (reversed(stores) if i % 2 else stores):
                results[key].append(measure(stores[key], indexes[key][0], case, embedding, prefix))
    summary = {}
    for key, rows in results.items():
        summary[key] = {
            "chunks": indexes[key][1],
            "document_hit@3": mean(r["hit"] for r in rows),
            "document_mrr@3": mean(r["rr"] for r in rows),
            "document_recall@3": mean(r["recall"] for r in rows),
            "median_retrieval_ms": median(r["retrieval_ms"] for r in rows),
            "mean_retrieval_ms": mean(r["retrieval_ms"] for r in rows),
        }
    print(json.dumps({
        "scope": "Document relevance over top 3 chunks; incompatible with original chunk metrics.",
        "timing": "Dense (pooled PostgreSQL), BM25 and RRF; excludes embedding and indexing.",
        "model": model["resolved_model"], "digest": model["digest"],
        "queries": len(cases), "branch_k": 5, "rrf_constant": 60,
        "summary": summary, "cases": results,
    }, indent=2))


if __name__ == "__main__":
    main()
