"""Stage pinned, same-origin Japanese STT assets. No model download in fixture CI."""
import hashlib
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import urllib.request

root = Path(__file__).resolve().parents[1]
dest = root / 'public/assets/moonshine-0.1.6-ja'
cache = root / 'node_modules/.cache/moonshine'
if '--public' in sys.argv and os.getenv('VITE_PUBLIC_SITE') != 'true':
    sys.exit(0)
cache.mkdir(parents=True, exist_ok=True)
sources = {
    'latest.tar.gz': 'https://github.com/moonshine-ai/moonshine/releases/download/v0.1.6/moonshine-voice-wasm.tar.gz',
    'LICENSE': 'https://raw.githubusercontent.com/moonshine-ai/moonshine/v0.1.6/LICENSE',
}
with tempfile.TemporaryDirectory(dir=cache) as tmp:
    stage = Path(tmp)
    for line in (root / 'scripts/voice.sha256').read_text().splitlines():
        digest, name = line.split()
        file = cache / digest
        if not file.exists():
            url = sources.get(name, 'https://download.moonshine.ai/model/tiny-streaming-ja/quantized_26_08_23/' + Path(name).name)
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(name)
            file.write_bytes(data)
        if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError(file)
        if name == 'latest.tar.gz':
            with tarfile.open(file) as archive:
                for item in archive:
                    path = Path(item.name)
                    if item.isfile() and path.parent == Path('dist') and not path.name.startswith('.') and path.suffix in ('.js', '.mjs', '.wasm'):
                        (stage / path.name).write_bytes(archive.extractfile(item).read())
        else:
            shutil.copyfile(file, stage / Path(name).name)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(stage, dest)
