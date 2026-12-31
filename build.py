"""Package the single Thunderbird extension without machine-specific data."""
from pathlib import Path
import json
import zipfile

root = Path(__file__).resolve().parent
files = ('api.js', 'schema.json', 'publisher.js', 'publisher-schema.json',
         'background.js', 'manifest.json', 'options.html', 'options.js', 'LICENSE')
with zipfile.ZipFile(root / 'TBFilterSync.xpi', 'w') as out:
    for name in files:
        text = (root / name if name == 'LICENSE' else root / 'addon' / name).read_text(encoding='utf-8')
        if name.endswith('.json'):
            json.loads(text)
        info = zipfile.ZipInfo(name)
        info.external_attr = 0o100644 << 16
        out.writestr(info, text.encode(), compress_type=zipfile.ZIP_DEFLATED)
