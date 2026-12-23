"""构造和检查单席部署包。生产机只使用标准库，永远不执行解包钩子。"""
import hashlib
import io
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

MAX_BYTES = 8 * 1024 * 1024
SHA = re.compile(r'[0-9a-f]{40}')
MODULE = re.compile(r'plugin/(?:core|adapters/dsh)/[a-z][a-z0-9-]*\.mjs')
LAUNCHER = {'scripts/linux/' + name for name in (
    'arena.py', 'auto_start.py', 'tianyi-auto-start.service', 'tianyi-auto-start.timer')}
REQUIRED = {'REVISION', 'bin/dsh', 'scripts/linux/guard.py', 'plugin/package.json',
            'plugin/acp.patch.yml', 'plugin/acp.player.yml', 'plugin/core/engine.mjs',
            'plugin/adapters/dsh/index.mjs'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_bundle(data, sha):
    """只认规范的普通文件路径，不使用 extractall，也不接受归档内的权限和属主。"""
    require(SHA.fullmatch(sha) and len(data) <= MAX_BYTES, '无效版本或包过大')
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as archive:
        for entry in archive:
            name = entry.name
            require(entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not entry.pax_headers
                    and 0 < entry.size <= MAX_BYTES and name not in files
                    and (name in REQUIRED or name in LAUNCHER or MODULE.fullmatch(name)), '部署包含意外文件')
            files[name] = archive.extractfile(entry).read()
    require(REQUIRED <= files.keys() and files['REVISION'] == (sha + '\n').encode(), '部署包不完整或版本不符')
    require(not LAUNCHER.intersection(files) or LAUNCHER <= files.keys(), '自动开局文件不完整')
    return files


def unpack(files, directory):
    # directory 必须是调用方创建的全新私有暂存目录。
    for name, data in files.items():
        target = directory / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as output:
            output.write(data)
        target.chmod(0o755 if name == 'bin/dsh' else 0o644)


def build(root, sha):
    require(SHA.fullmatch(sha), '需完整提交号')
    files = {'REVISION': (sha + '\n').encode(), 'bin/dsh': (root / 'scripts/linux/dsh').read_bytes(),
             'scripts/linux/guard.py': (root / 'scripts/linux/guard.py').read_bytes()}
    for name in LAUNCHER:
        path = root / name
        if path.exists():
            require(path.is_file() and not path.is_symlink(), '开局文件必须为普通文件')
            files[name] = path.read_bytes()
    with tempfile.TemporaryDirectory() as temp:
        filename = subprocess.check_output(['node', 'scripts/pack.mjs', temp], cwd=root, text=True).strip()
        with tarfile.open(Path(temp) / filename, 'r:gz') as plugin:
            for entry in plugin:
                require(entry.isfile() and entry.name.startswith('package/'), '插件含意外文件')
                name = 'plugin/' + entry.name.removeprefix('package/')
                require(name not in files, '插件文件重名')
                files[name] = plugin.extractfile(entry).read()
    result = io.BytesIO()
    with tarfile.open(fileobj=result, mode='w:', format=tarfile.USTAR_FORMAT) as archive:
        for name, contents in sorted(files.items()):
            entry = tarfile.TarInfo(name)
            entry.size = len(contents)
            entry.mode = 0o755 if name == 'bin/dsh' else 0o644
            archive.addfile(entry, io.BytesIO(contents))
    data = result.getvalue()
    read_bundle(data, sha)
    return data


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[2]
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
    package = build(root, revision)
    output = root / 'dist/release.tar'
    output.parent.mkdir(exist_ok=True)
    output.write_bytes(package)
    print(digest(package))
