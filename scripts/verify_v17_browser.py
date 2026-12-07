"""Owned browser/API acceptance; fixture and real Ollama scopes remain explicit."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import uuid

from verify_step4_api import ApiProcess, ROOT
from verify_v16_memory import MemoryFixture, real_preflight


def verify(destination, real_origin=None):
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    artifacts = destination.parent / (destination.stem + '-artifacts')
    artifacts.mkdir(exist_ok=True)
    for name in ('playwright-report.json', 'browser-http-receipts.json', 'browser-version.json'):
        (artifacts / name).unlink(missing_ok=True)
    fingerprint_files = [Path(__file__), ROOT / 'frontend/tests/real.spec.ts', ROOT / 'frontend/package-lock.json',
                         ROOT / 'frontend/vite.config.ts', ROOT / 'frontend/playwright.config.ts']
    fingerprint_files.extend(p for p in sorted((ROOT / 'frontend/src').rglob('*')) if p.is_file())
    evidence = {'schema': 'kp_v17_browser_v1', 'status': 'failed',
        'time_utc': datetime.now(timezone.utc).isoformat(),
        'scope': 'browser_real_api_sqlite_chroma_' + ('real_host_ollama' if real_origin else 'simulated_model_http'),
        'requests': [], 'test_exit_code': None, 'cleanup': {},
        'versions': {name: importlib.metadata.version(name) for name in ['fastapi', 'chromadb', 'requests']},
        'sha256': {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
                   for p in fingerprint_files}}
    fixture = None
    api = None
    vite = None
    owned = None
    vite_log = None
    phase = 'preflight'
    try:
        head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True, timeout=10)
        status = subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT, capture_output=True, text=True, timeout=10)
        evidence['source_head'] = head.stdout.strip() if head.returncode == 0 else None
        evidence['source_dirty'] = bool(status.stdout.strip()) if status.returncode == 0 else None
        if real_origin:
            evidence['real_preflight'] = real_preflight(real_origin)
        else:
            fixture = MemoryFixture()
            fixture.start()
        owned = tempfile.TemporaryDirectory(prefix='kp-v17-browser-')
        root = Path(owned.name)
        nonce = uuid.uuid4().hex
        (root / '.step4-owned').write_text(nonce, encoding='utf-8')
        phase = 'api_start'
        api = ApiProcess(root, nonce, real_origin or fixture.origin, evidence['requests'], real=bool(real_origin))
        api.start()
        schema = api.session.get(api.base + '/openapi.json', timeout=10)
        schema.raise_for_status()
        evidence['openapi_paths'] = sorted(schema.json()['paths'])
        (artifacts / 'openapi.json').write_text(json.dumps(schema.json(), ensure_ascii=False, indent=2), encoding='utf-8')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        node = shutil.which('node')
        if not node:
            raise RuntimeError('Node unavailable')
        frontend = ROOT / 'frontend'
        evidence['versions']['node'] = subprocess.check_output([node, '--version'], text=True, timeout=10).strip()
        evidence['versions']['playwright'] = json.loads((frontend / 'node_modules/@playwright/test/package.json').read_text(encoding='utf-8'))['version']
        env = os.environ.copy()
        env.update(KP_API_TARGET=api.base, KP_E2E_BASE_URL=f'http://127.0.0.1:{port}',
                   KP_E2E_REAL='1' if real_origin else '0', KP_E2E_ARTIFACT_DIR=str(artifacts),
                   PLAYWRIGHT_JSON_OUTPUT_NAME=str(artifacts / 'playwright-report.json'))
        phase = 'vite_start'
        vite_log = (artifacts / 'vite.log').open('w', encoding='utf-8')
        vite = subprocess.Popen([node, str(frontend / 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', str(port), '--strictPort', '--bypass-lock'],
                                cwd=frontend, env=env, stdout=vite_log, stderr=vite_log)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if vite.poll() is not None:
                raise RuntimeError('Vite exited during startup')
            try:
                if api.session.get(env['KP_E2E_BASE_URL'], timeout=1).status_code == 200:
                    break
            except Exception:
                pass
            time.sleep(.2)
        else:
            raise RuntimeError('Vite startup deadline exceeded')
        phase = 'browser_tests'
        with (artifacts / 'playwright.log').open('w', encoding='utf-8') as log:
            result = subprocess.run([node, str(frontend / 'node_modules/@playwright/test/cli.js'),
                'test', 'tests/real.spec.ts', '--reporter=json', '--workers=1', '--retries=0'],
                cwd=frontend, env=env, stdout=log, stderr=log, timeout=600)
        evidence['test_exit_code'] = result.returncode
        report = artifacts / 'playwright-report.json'
        if report.exists():
            parsed_report = json.loads(report.read_text(encoding='utf-8'))
            evidence['test_stats'] = parsed_report.get('stats', {})
        receipts = artifacts / 'browser-http-receipts.json'
        if receipts.exists():
            evidence['requests'] = json.loads(receipts.read_text(encoding='utf-8'))
        if result.returncode:
            raise RuntimeError('Browser acceptance failed')
        stats = evidence.get('test_stats', {})
        if (stats.get('expected', 0) < (3 if real_origin else 2)
                or stats.get('unexpected') != 0 or stats.get('flaky') != 0
                or not evidence['requests']):
            raise RuntimeError('Browser report missing required passed tests or HTTP receipts')
        evidence['status'] = 'passed'
    except Exception as error:
        evidence['failure'] = {'phase': phase, 'type': type(error).__name__,
                               'message': str(error) if isinstance(error, RuntimeError) else 'See scoped local logs'}
    finally:
        if vite is not None:
            vite.terminate()
            try:
                vite.wait(timeout=10)
            except subprocess.TimeoutExpired:
                vite.kill()
                vite.wait(timeout=10)
            evidence['cleanup']['vite_stopped'] = vite.poll() is not None
        if vite_log:
            vite_log.close()
        if api:
            api.stop()
            api.session.close()
            evidence['cleanup']['api_stopped'] = all(p.poll() is not None for p in api.children)
            if api.log_path.exists():
                shutil.copyfile(api.log_path, artifacts / 'api.log')
        if fixture:
            fixture.close()
            evidence['upstream_requests'] = fixture.calls
            evidence['cleanup']['fixture_closed'] = fixture.closed
        if owned:
            owned_path = Path(owned.name)
            owned.cleanup()
            evidence['cleanup']['temporary_store_removed'] = not owned_path.exists()
        if evidence['status'] == 'passed' and (not evidence['cleanup'] or not all(evidence['cleanup'].values())):
            evidence['status'] = 'failed'
            evidence['failure'] = {'phase': 'cleanup', 'type': 'RuntimeError', 'message': 'Owned resources not fully cleaned'}
        evidence['artifacts'] = str(artifacts)
        destination.write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding='utf-8')
    return 0 if evidence['status'] == 'passed' else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', required=True, type=Path)
    parser.add_argument('--real-ollama')
    args = parser.parse_args()
    raise SystemExit(verify(args.evidence, args.real_ollama))
