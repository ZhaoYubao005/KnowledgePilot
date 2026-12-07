"""Offline backup safety on owned test data, never the user's knowledge base."""
import importlib.util
from pathlib import Path
import io
import tarfile
import pytest

MODULE = Path(__file__).parents[1] / 'scripts/ecs/data_ops.py'


@pytest.fixture
def ops():
    spec = importlib.util.spec_from_file_location('ecs_data_ops', MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_round_trip_preserves_all_stores_and_refuses_overwrite(tmp_path, ops):
    root = tmp_path / 'dedicated'
    ops.initialize(root)
    for relative in ['sessions/sessions.sqlite3', 'vector_store/chroma.sqlite3', 'documents/probe.txt']:
        path = root / 'data' / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(('owned:' + relative).encode())
    archive = tmp_path / 'backup.tar.gz'
    ops.backup(root, archive)
    restored = tmp_path / 'restored'
    ops.restore(archive, restored)
    assert ops.manifest(root / 'data') == ops.manifest(restored / 'data')
    with pytest.raises((ValueError, FileExistsError)):
        ops.restore(archive, restored)
    with pytest.raises(FileExistsError):
        ops.backup(root, archive)


def test_init_and_backup_refuse_unowned_existing_data(tmp_path, ops):
    root = tmp_path / 'user-data'
    root.mkdir()
    (root / 'important.txt').write_text('keep')
    with pytest.raises(FileExistsError):
        ops.initialize(root)
    with pytest.raises(ValueError):
        ops.backup(root, tmp_path / 'unsafe.tar.gz')
    assert (root / 'important.txt').read_text() == 'keep'


@pytest.mark.parametrize('name', ['../escape', '/absolute', 'data/../../escape', 'data/file:stream'])
def test_restore_rejects_path_traversal_before_creating_destination(tmp_path, ops, name):
    archive = tmp_path / 'bad.tar.gz'
    with tarfile.open(archive, 'w:gz') as tar:
        info = tarfile.TarInfo(name)
        info.size = 1
        tar.addfile(info, io.BytesIO(b'x'))
    with pytest.raises(ValueError):
        ops.restore(archive, tmp_path / 'target')
    assert not (tmp_path / 'target').exists()


def test_restore_rejects_archive_links(tmp_path, ops):
    archive = tmp_path / 'link.tar.gz'
    with tarfile.open(archive, 'w:gz') as tar:
        info = tarfile.TarInfo('data/link')
        info.type = tarfile.SYMTYPE
        info.linkname = '/etc/passwd'
        tar.addfile(info)
    with pytest.raises(ValueError):
        ops.restore(archive, tmp_path / 'target')


def test_backup_refuses_archive_inside_live_data(tmp_path, ops):
    root = tmp_path / 'owned'
    ops.initialize(root)
    with pytest.raises(ValueError):
        ops.backup(root, root / 'data' / 'recursive.tar.gz')
