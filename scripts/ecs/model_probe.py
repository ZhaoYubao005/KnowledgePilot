"""Real Ollama protocol probe; stdlib only, no model download or API mocks."""
import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import urllib.request
from urllib.parse import urlsplit
import uuid


def probe(origin, chat_model='gemma4:e2b'):
    parsed = urlsplit(origin)
    if (parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username
            or parsed.password or parsed.path or parsed.query or parsed.fragment):
        raise ValueError('use an origin without credentials or path')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def post(route, payload):
        request = urllib.request.Request(origin + route, data=json.dumps(payload).encode(),
                                         headers={'Content-Type': 'application/json'})
        with opener.open(request, timeout=180) as response:
            return json.load(response)

    nonce = 'KP_' + uuid.uuid4().hex[:12]
    chat = post('/api/chat', {'model': chat_model, 'stream': False,
        'messages': [{'role': 'user', 'content': f'Reply with exactly this marker: {nonce}'}]})
    text = chat.get('message', {}).get('content', '')
    if nonce not in text:
        raise RuntimeError('real chat did not return the per-run marker')
    embedding = post('/api/embed', {'model': 'bge-m3', 'input': 'Isolated deployment probe ' + nonce})
    vectors = embedding.get('embeddings', [])
    if (len(vectors) != 1 or len(vectors[0]) != 1024
            or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in vectors[0])):
        raise RuntimeError('invalid bge-m3 embedding')
    return {'scope': 'real_ollama_chat_and_embedding_only', 'status': 'passed',
            'time_utc': datetime.now(timezone.utc).isoformat(),
            'chat_model': chat_model, 'embed_model': 'bge-m3', 'dimensions': 1024,
            'note': 'Does not prove indexing, RAG, session memory or tool calling.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--chat-model', default='gemma4:e2b')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    try:
        result = probe(args.origin, args.chat_model)
        code = 0
    except Exception as error:
        result = {'scope': 'real_ollama_chat_and_embedding_only', 'status': 'failed', 'error_type': type(error).__name__}
        code = 1
    if args.output:
        args.output.write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result))
    raise SystemExit(code)
