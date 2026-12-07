"""Real private HTTP acceptance. Owns only its new session/document, never mocks.

Run prepare, restart services externally, then verify. State file is private.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import secrets
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlsplit


def run(base, phase, state_path, evidence_path):
    origin = urlsplit(base)
    if (origin.hostname not in {'127.0.0.1', 'localhost', '::1'} or origin.scheme != 'http'
            or origin.username or origin.password or origin.query or origin.fragment
            or origin.path != '/api'):
        raise ValueError('acceptance requires the private SSH-forwarded loopback /api origin')
    evidence = {'scope': 'real_private_http_model_index_memory_tools', 'phase': phase,
                'time_utc': datetime.now(timezone.utc).isoformat(), 'status': 'failed', 'checks': [], 'requests': []}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(method, route, payload=None, file=None):
        headers = {}
        body = None
        if payload is not None:
            headers['Content-Type'] = 'application/json'
            body = json.dumps(payload).encode()
        if file is not None:
            boundary = uuid.uuid4().hex
            headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
            body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="ecs-owned-probe.txt"\r\n'
                    'Content-Type: text/plain\r\n\r\n').encode() + file.encode() + f'\r\n--{boundary}--\r\n'.encode()
        req = urllib.request.Request(base + route, data=body, headers=headers, method=method)
        with opener.open(req, timeout=240) as response:
            safe_route = '/sessions/{id}' if route.startswith('/sessions/') else '/documents/{id}' if route.startswith('/documents/') else route
            evidence['requests'].append({'method': method, 'route': safe_route, 'status': response.status,
                                         'request_id': response.headers.get('X-Request-ID')})
            return json.load(response)

    def check(label, valid):
        evidence['checks'].append({'name': label, 'passed': bool(valid)})
        if not valid:
            raise RuntimeError(label)

    try:
        if phase == 'prepare':
            if state_path.exists():
                raise ValueError('refuse to overwrite acceptance state')
            state = {'nonce': 'ORCHID' + secrets.token_hex(4).upper()}
            session = request('POST', '/sessions')
            state['session_id'] = session['session_id']
            state_path.write_text(json.dumps(state), encoding='utf-8')
            state_path.chmod(0o600)
            memory = {'session_id': state['session_id'], 'route': 'direct',
                      'query': f'Remember: the validation code is {state["nonce"]}. Reply briefly with ACK.'}
            check('real_chat', request('POST', '/workflow/chat', memory)['status'] == 'completed')
            memory['query'] = 'What validation code did I tell you? Reply only the code.'
            answer = request('POST', '/workflow/chat', memory)
            check('real_memory', state['nonce'] in answer['answer'])
            document = request('POST', '/documents', file='The recovery validation code is ' + state['nonce'] + '.')
            state['document_id'] = document['document_id']
            state_path.write_text(json.dumps(state), encoding='utf-8')
            check('real_embedding_index', document['chunk_count'] > 0)
            result = request('POST', '/workflow/chat', {'route': 'rag', 'document_id': state['document_id'],
                             'query': 'What is the recovery validation code? Reply with the exact code.'})
            check('real_rag_evidence', result['status'] == 'completed' and state['nonce'] in result['answer'] and bool(result['evidence']))
            tool = request('POST', '/workflow/chat', {'route': 'tool', 'query': 'Calculate 17 plus 25.',
                'tool': {'name': 'calculator', 'arguments': {'a': 17.0, 'b': 25.0, 'operation': 'add'}}})
            check('workflow_explicit_tool', tool['status'] == 'completed' and tool['tool_result'] == 42 and bool(tool['trace']))
            auto = request('POST', '/workflow/chat', {'route': 'auto', 'query': 'Use the calculator tool to add 17 and 25.'})
            check('real_model_auto_tool_route', auto['status'] == 'completed' and auto['route'] == 'tool' and auto['tool_result'] == 42)
            failed = request('POST', '/workflow/chat', {'route': 'tool', 'query': 'Divide 1 by zero.',
                'tool': {'name': 'calculator', 'arguments': {'a': 1.0, 'b': 0.0, 'operation': 'divide'}}})
            check('tool_failure_is_explicit', failed['status'] == 'failed' and failed['error'] == 'tool_failed')
        else:
            state = json.loads(state_path.read_text(encoding='utf-8'))
            session = request('GET', '/sessions/' + state['session_id'])
            check('persisted_session_turns', len(session['turns']) >= 2 and state['nonce'] in json.dumps(session['turns']))
            documents = request('GET', '/documents')
            check('persisted_document', any(d['document_id'] == state['document_id'] for d in documents))
            result = request('POST', '/workflow/chat', {'route': 'rag', 'document_id': state['document_id'],
                             'query': 'What is the recovery validation code? Reply with the exact code.'})
            check('persisted_vector_rag', result['status'] == 'completed' and state['nonce'] in result['answer'] and bool(result['evidence']))
            if phase == 'cleanup':
                updated = state['nonce'] + '_UPDATED'
                request('PUT', '/documents/' + state['document_id'], file='The recovery validation code is ' + updated + '.')
                result = request('POST', '/workflow/chat', {'route': 'rag', 'document_id': state['document_id'],
                                 'query': 'What is the recovery validation code? Reply with the exact code.'})
                check('restored_document_update', result['status'] == 'completed' and updated in result['answer'])
                request('DELETE', '/documents/' + state['document_id'])
                check('owned_document_deleted', not any(d['document_id'] == state['document_id'] for d in request('GET', '/documents')))
                request('DELETE', '/sessions/' + state['session_id'])
        evidence['status'] = 'passed'
    except Exception as error:
        evidence['failure'] = {'type': type(error).__name__, 'check': str(error) if isinstance(error, RuntimeError) else 'See private diagnostic logs'}
    evidence_path.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(evidence, ensure_ascii=False))
    return 0 if evidence['status'] == 'passed' else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True, help='Private forwarded origin with /api suffix')
    parser.add_argument('--phase', choices=['prepare', 'verify', 'cleanup'], required=True)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--evidence', type=Path, required=True)
    args = parser.parse_args()
    raise SystemExit(run(args.base.rstrip('/'), args.phase, args.state, args.evidence))
