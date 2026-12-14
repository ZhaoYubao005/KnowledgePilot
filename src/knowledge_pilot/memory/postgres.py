"""PostgreSQL session storage. No locks span model calls."""
from contextlib import contextmanager
import json
import secrets

from .context import _valid_turn, _validate_limits, select_turns
from .store import SessionStore, SessionConflict, SessionDataError, SessionNotFound


class PostgresSessionStore(SessionStore):
    def __init__(self, dsn, *, max_turns=10, max_chars=12000):
        _validate_limits(max_turns, max_chars)
        self.max_turns = max_turns
        self.max_chars = max_chars
        self._dsn = dsn
        with self._connection() as db:
            if db.execute("SELECT to_regclass('public.kp_sessions')").fetchone()[0] is None:
                db.execute("SELECT pg_advisory_xact_lock(784332101)")
                db.execute("""CREATE TABLE IF NOT EXISTS public.kp_sessions (
                    session_id TEXT PRIMARY KEY,
                    revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
                    turns JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(turns) = 'array')
                )""")

    @contextmanager
    def _connection(self):
        try:
            import psycopg
        except ImportError:
            raise SessionDataError() from None
        try:
            with psycopg.connect(self._dsn, connect_timeout=5) as db:
                db.execute("SET LOCAL lock_timeout = '3s'")
                yield db
        except psycopg.Error:
            raise SessionDataError() from None

    def create(self):
        sid = secrets.token_urlsafe(32)
        with self._connection() as db:
            db.execute("INSERT INTO public.kp_sessions(session_id) VALUES (%s)", (sid,))
        return dict(session_id=sid, revision=0, turns=[])

    def read(self, session_id):
        self._validate_id(session_id)
        with self._connection() as db:
            row = db.execute("SELECT revision, turns::text FROM public.kp_sessions "
                             "WHERE session_id = %s", (session_id,)).fetchone()
        result = self._snapshot(session_id, row)
        result["turns"] = select_turns(result["turns"], self.max_turns, self.max_chars)
        return result

    def append(self, session_id, query, answer, *, expected_revision):
        self._validate_id(session_id)
        turn = dict(query=query, answer=answer)
        if not _valid_turn(turn):
            raise ValueError("Invalid session turn")
        if type(expected_revision) is not int or expected_revision < 0:
            raise ValueError("Invalid expected revision")
        with self._connection() as db:
            row = db.execute("SELECT revision, turns::text FROM public.kp_sessions "
                             "WHERE session_id = %s", (session_id,)).fetchone()
            current = self._snapshot(session_id, row)
            if current["revision"] != expected_revision:
                raise SessionConflict()
            turns = select_turns(current["turns"] + [turn], self.max_turns, self.max_chars)
            updated = db.execute("""UPDATE public.kp_sessions SET turns = %s::jsonb,
                revision = revision + 1 WHERE session_id = %s AND revision = %s
                RETURNING revision""", (json.dumps(turns), session_id, expected_revision)).fetchone()
            if updated is None:
                raise SessionConflict()
        return dict(session_id=session_id, revision=updated[0], turns=turns)

    def clear(self, session_id):
        self._validate_id(session_id)
        with self._connection() as db:
            row = db.execute("""UPDATE public.kp_sessions SET turns = '[]',
                revision = revision + 1 WHERE session_id = %s RETURNING revision""",
                (session_id,)).fetchone()
            if row is None:
                raise SessionNotFound()
        return dict(session_id=session_id, revision=row[0], turns=[])
