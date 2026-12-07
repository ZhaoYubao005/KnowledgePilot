"""Offline backups for a newly initialized dedicated KnowledgePilot directory.

Call only with all writers stopped. Never restore over an existing directory.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile
import io
import os

MARKER = '.knowledgepilot-owned'
IDENTITY = 'KnowledgePilot private ECS data v1\n'


def initialize(root):
    root = Path(root)
    if not root.is_absolute() or root == root.parent:
        raise ValueError('use an absolute dedicated directory')
    root.mkdir(mode=0o750, parents=False, exist_ok=False)
    (root / MARKER).write_text(IDENTITY, encoding='utf-8')
    (root / 'data').mkdir(mode=0o770)


def owned(root):
    root = Path(root)
    if (not root.is_absolute() or root.is_symlink() or (root / MARKER).is_symlink()
            or not (root / MARKER).is_file()
            or (root / MARKER).read_text(encoding='utf-8') != IDENTITY
            or (root / 'data').is_symlink() or not (root / 'data').is_dir()):
        raise ValueError('refuse unowned data directory')
    return root.resolve()


def manifest(data):
    result = {}
    for path in sorted(Path(data).rglob('*')):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError('links and special files are not supported')
        if path.is_file():
            digest = hashlib.sha256()
            with path.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(chunk)
            result[path.relative_to(data).as_posix()] = digest.hexdigest()
    return result


def backup(root, archive):
    root = owned(root)
    archive = Path(archive).absolute()
    if archive.resolve().is_relative_to(root):
        raise ValueError('archive must be outside managed data')
    before = manifest(root / 'data')
    with os.fdopen(os.open(archive, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
        with tarfile.open(fileobj=output, mode='w:gz') as tar:
            tar.add(root / 'data', arcname='data', recursive=True)
            raw = json.dumps(before, sort_keys=True).encode('utf-8')
            info = tarfile.TarInfo('.kp-manifest.json')
            info.size = len(raw)
            info.mode = 0o600
            tar.addfile(info, io.BytesIO(raw))
    archive.chmod(0o600)
    if manifest(root / 'data') != before:
        raise ValueError('data changed during backup; do not use archive')
    return before


def restore(archive, destination):
    destination = Path(destination)
    if not destination.is_absolute() or destination.exists() or destination.is_symlink():
        raise ValueError('restore requires a fresh absolute destination')
    with tarfile.open(archive, 'r:gz') as tar:
        members = tar.getmembers()
        seen = set()
        total = 0
        for member in members:
            path = PurePosixPath(member.name)
            if (path.is_absolute() or '..' in path.parts or '\\' in member.name
                    or ':' in member.name or member.name in seen
                    or not (member.isfile() or member.isdir())
                    or (member.name != '.kp-manifest.json' and (not path.parts or path.parts[0] != 'data'))):
                raise ValueError('unsafe archive member')
            seen.add(member.name)
            total += member.size
        if (len(members) > 100000 or total > 5 * 1024**3 or '.kp-manifest.json' not in seen
                or tar.getmember('.kp-manifest.json').size > 16 * 1024**2):
            raise ValueError('missing manifest or archive exceeds restore budget')
        expected = json.load(tar.extractfile('.kp-manifest.json'))
        if not isinstance(expected, dict):
            raise ValueError('invalid manifest')
        initialize(destination)
        for member in members:
            if member.name == '.kp-manifest.json':
                continue
            target = destination.joinpath(*PurePosixPath(member.name).parts)
            if member.isdir():
                target.mkdir(mode=0o770, parents=True, exist_ok=True)
            else:
                target.parent.mkdir(mode=0o770, parents=True, exist_ok=True)
                with tar.extractfile(member) as source, target.open('xb') as output:
                    for chunk in iter(lambda: source.read(1024 * 1024), b''):
                        output.write(chunk)
                target.chmod(0o660)
        if manifest(destination / 'data') != expected:
            raise ValueError('restore integrity mismatch; do not activate destination')
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    init = sub.add_parser('init'); init.add_argument('root', type=Path)
    save = sub.add_parser('backup'); save.add_argument('root', type=Path); save.add_argument('archive', type=Path)
    save.add_argument('--writers-stopped', action='store_true', required=True)
    load = sub.add_parser('restore'); load.add_argument('archive', type=Path); load.add_argument('destination', type=Path)
    args = parser.parse_args()
    if args.action == 'init':
        initialize(args.root)
    elif args.action == 'backup':
        print(json.dumps(backup(args.root, args.archive), sort_keys=True))
    else:
        print(json.dumps(restore(args.archive, args.destination), sort_keys=True))


if __name__ == '__main__':
    main()
