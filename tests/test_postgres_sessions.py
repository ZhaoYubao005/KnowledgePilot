import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from knowledge_pilot.memory.service import get_session_store
from knowledge_pilot.memory.store import SessionConflict, SessionNotFound
from knowledge_pilot.errors import ConfigurationError


def test_bad_session_setting(monkeypatch):
    monkeypatch.setenv("KP_SESSION_BACKEND", "unknown")
    with pytest.raises(ConfigurationError):
        get_session_store()


@pytest.mark.skipif(not os.getenv("KP_TEST_POSTGRES_DSN"), reason="requires disposable PostgreSQL")
def test_postgres_sessions(monkeypatch):
    monkeypatch.setenv("KP_POSTGRES_DSN", os.environ["KP_TEST_POSTGRES_DSN"])
    monkeypatch.setenv("KP_VECTOR_BACKEND", "pgvector")
    monkeypatch.delenv("KP_SESSION_BACKEND", raising=False)
    monkeypatch.setenv("KP_SESSION_MAX_TURNS", "1")
    store = get_session_store()
    assert type(store).__name__ == "PostgresSessionStore"
    sid = store.create()["session_id"]
    other = store.create()["session_id"]
    barrier = Barrier(2)

    def write(answer):
        client = get_session_store()
        barrier.wait(timeout=10)
        try:
            return client.append(sid, "问题", answer, expected_revision=0)
        except SessionConflict:
            return None

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(write, ["甲", "乙"]))
    assert results.count(None) == 1
    assert get_session_store().read(sid) == next(filter(bool, results))
    assert store.read(other)["turns"] == []
    assert len(store.append(sid, "q", "a", expected_revision=1)["turns"]) == 1
    assert store.clear(sid)["revision"] == 3
    with pytest.raises(SessionConflict):
        store.append(sid, "old", "late", expected_revision=2)
    assert store.read(sid)["turns"] == []
    with pytest.raises(SessionNotFound):
        store.read("z" * 43)
