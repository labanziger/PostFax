"""Package compiled binaries and immutable rollback-source hashes; never flashes."""
from pathlib import Path
import hashlib
import json
import re
import shutil

root = Path(__file__).resolve().parents[1]
artifacts = root / 'artifacts'
artifacts.mkdir(exist_ok=True)
version = re.search(r'^version\s*=\s*(\S+)', (root / 'platformio.ini').read_text(encoding='utf-8'), re.M).group(1)
manifest = {'version': version, 'transport': 'https-v1', 'flashed': False, 'physicalVerified': False, 'buildVersions': {'platformio':'6.2.0','espressif32':'6.13.0','arduinoEsp32':'2.0.17','WiFiManager':'2.0.17','ArduinoJson':'7.4.3'}, 'boards': []}
for env, board in [('c3', 'lolin_c3_mini'), ('s3', 'lolin_s3_mini')]:
    source = root / '.pio' / 'build' / env / 'firmware.bin'
    if not source.exists():
        raise SystemExit(f'Missing build: {env}')
    name = f'postfax-{version}-{board}.bin'
    shutil.copyfile(source, artifacts / name)
    data = source.read_bytes()
    if len(data) > 1966080:
        raise SystemExit(f'Image exceeds existing OTA slot: {env}')
    manifest['boards'].append({'board': board, 'file': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'application_offset': '0x10000'})
    shutil.copyfile(source.with_name('firmware.elf'), artifacts / f'postfax-{version}-{board}.elf')  # for pfx crash
    for extra in ['bootloader.bin', 'partitions.bin']:
        shutil.copyfile(source.with_name(extra), artifacts / f'{env}-{extra}')
manifest['trust'] = json.loads((root / 'certs/ca-manifest.json').read_text(encoding='utf-8'))
(artifacts / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
(root / 'BUILD-MANIFEST.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
original = Path('C:/Users/laban/Downloads/printer/printer')
if not original.exists():  # only on the machine that holds the pre-HTTPS source
    print(json.dumps({'artifacts': manifest['boards'], 'rollbackHashes': 'skipped (original source not on this machine)', 'flashed': False}, indent=2))
    raise SystemExit(0)
hashes = {}
for folder in ['src', 'include', 'certs', 'scripts', 'docs']:
    for path in sorted((original / folder).rglob('*')):
        if path.is_file():
            hashes[path.relative_to(original).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
for name in ['platformio.ini', 'README.md', '.gitignore']:
    hashes[name] = hashlib.sha256((original / name).read_bytes()).hexdigest()
(root / 'ROLLBACK-SOURCE-HASHES.json').write_text(json.dumps(hashes, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'artifacts': manifest['boards'], 'originalSourceFilesHashed': len(hashes), 'flashed': False}, indent=2))
