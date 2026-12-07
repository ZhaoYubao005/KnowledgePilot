"""Opt-in forced cold-load checks for the dedicated local model host only.

Unloads task model caches, never model files. Do not point at the daily 11434 host.
"""
import argparse
import json
import math
from pathlib import Path
import time
from urllib.parse import urlsplit
import uuid
import requests


def verify(origin, cycles):
    parsed = urlsplit(origin)
    if (parsed.hostname not in {'127.0.0.1', 'localhost'} or parsed.scheme != 'http'
            or parsed.port != 11437 or parsed.path or parsed.query or parsed.fragment
            or parsed.username or parsed.password):
        raise ValueError('cold-load checks require the dedicated loopback port 11437')
    evidence = {'scope': 'dedicated_local_ollama_forced_cold_cycles', 'status': 'failed', 'checks': []}
    session = requests.Session()
    session.trust_env = False
    try:
        for cycle in range(cycles):
            for model, route in [('gemma4:e2b', '/api/chat'), ('bge-m3', '/api/embed')]:
                session.post(origin + '/api/generate', json={'model': model, 'keep_alive': 0}, timeout=60).raise_for_status()
                nonce = uuid.uuid4().hex[:12]
                payload = ({'model': model, 'messages': [{'role': 'user', 'content': 'Reply exactly ' + nonce}], 'stream': False}
                           if route == '/api/chat' else {'model': model, 'input': 'Isolated cold load ' + nonce})
                start = time.monotonic()
                response = session.post(origin + route, json=payload, timeout=180)
                check = {'cycle': cycle + 1, 'operation': route, 'http': response.status_code,
                         'seconds': round(time.monotonic() - start, 3)}
                evidence['checks'].append(check)
                response.raise_for_status()
                body = response.json()
                valid = (nonce in body.get('message', {}).get('content', '') if route == '/api/chat'
                         else len(body['embeddings'][0]) == 1024 and all(math.isfinite(v) for v in body['embeddings'][0]))
                resident = session.get(origin + '/api/ps', timeout=10)
                resident.raise_for_status()
                check['resident_models'] = len(resident.json()['models'])
                check['passed'] = valid and check['resident_models'] <= 1
                if not check['passed']:
                    raise RuntimeError('cold-load contract failed')
        evidence['status'] = 'passed'
    except Exception as error:
        evidence['failure_type'] = type(error).__name__
    finally:
        session.close()
    return evidence


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', default='http://127.0.0.1:11437')
    parser.add_argument('--cycles', type=int, choices=range(1, 6), default=3)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    result = verify(args.origin, args.cycles)
    args.output.write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result))
    raise SystemExit(0 if result['status'] == 'passed' else 1)
