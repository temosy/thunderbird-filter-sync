"""Build a Thunderbird XPI on the publisher; no dependencies beyond Python."""
import argparse
import ipaddress
import json
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument('--host', default='192.168.1.10', type=ipaddress.IPv4Address)
args = parser.parse_args()
files = ('api.js', 'background.js', 'manifest.json', 'options.html', 'options.js', 'schema.json')
for folder, filename in [('addon', 'TBFilterSync.xpi'), ('publisher', 'TBFilterPublisher.xpi')]:
    with zipfile.ZipFile(root / filename, 'w') as out:
        for name in files:
            text = (root / folder / name).read_text(encoding='utf-8')
            text = text.replace('192.168.1.10', str(args.host))
            if name.endswith('.json'):
                json.loads(text)
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o100644 << 16
            out.writestr(info, text.encode(), compress_type=zipfile.ZIP_DEFLATED)
