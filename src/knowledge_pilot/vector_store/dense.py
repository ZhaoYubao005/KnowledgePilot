"""Cosine search shared by Chroma and PostgreSQL."""
from knowledge_pilot.retrieval.embedding import embed_text


# 构建函数搜索；匹配用户向量
def search(query, collection, top_k=3, document_id=None):
    query_vector = embed_text(query)
    # V0.8 按 document_id 过滤检索范围
    where_filter = None

    if document_id is not None:
        where_filter = {
            "document_id": document_id
        }

    results = collection.query(
        query_embeddings=[query_vector],
        n_results=top_k,
        include=["documents", "metadatas", "distances"],
        where=where_filter,
    )
    documents = results["documents"][0]
    distances = results["distances"][0]
    metadatas = results["metadatas"][0]
    top_results = []
    for document, distance, metadata in zip(
        documents,
        distances,
        metadatas,
    ):
        similarity = 1 - distance
        top_results.append((document, similarity, metadata))

    return top_results
