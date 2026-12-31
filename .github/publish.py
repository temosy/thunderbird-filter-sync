"""Validate a stable release against its source and stage the public update feed."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import zipfile

BASE = 'https://raw.githubusercontent.com/temosy/thunderbird-filter-sync-updates/main/'
ID = 'tbfilter-lan@local.invalid'
NAME = 'TBFilterSync.xpi'


def version(text):
    if not re.fullmatch(r'(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}', text):
        raise ValueError('Use a stable numeric major.minor.patch version')
    return tuple(map(int, text.split('.')))


def stage(tag, asset, dest):
    if not tag.startswith('v'):
        raise ValueError('Expected a v-prefixed tag')
    v = tag[1:]
    number = version(v)
    with zipfile.ZipFile(asset) as xpi:
        names = sorted(xpi.namelist())
        if names != sorted(['api.js', 'schema.json', 'publisher.js', 'publisher-schema.json',
                            'background.js', 'manifest.json', 'options.html', 'options.js', 'LICENSE']):
            raise ValueError('Unexpected XPI contents')
        for name in names:
            if xpi.read(name) != (Path(name) if name == 'LICENSE' else Path('addon') / name).read_bytes():
                raise ValueError('Asset differs from tagged source: '+name)
        manifest = json.loads(xpi.read('manifest.json'))
    gecko = manifest['browser_specific_settings']['gecko']
    if (manifest['version'], gecko['id'], gecko['update_url']) != (v, ID, BASE+'updates.json'):
        raise ValueError('Tag, extension identity or update URL mismatch')
    feed = dest/'updates.json'
    digest = 'sha256:'+hashlib.sha256(asset.read_bytes()).hexdigest()
    if feed.exists():
        prev = json.loads(feed.read_bytes())['addons'][ID]['updates'][0]
        if number < version(prev['version']):
            raise ValueError('Refusing to roll back the update feed')
        if number == version(prev['version']) and digest != prev['update_hash']:
            raise ValueError('Never replace an already published version')
    target = dest/tag/NAME
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists() and target.read_bytes() != asset.read_bytes():
        raise ValueError('Version already distributed with different bytes')
    shutil.copyfile(asset, target)
    entry = dict(version=v, update_link=BASE+tag+'/'+NAME, update_hash=digest,
                 applications={'gecko':{k:gecko[k] for k in ('strict_min_version','strict_max_version') if k in gecko}})
    feed.write_text(json.dumps({'addons':{ID:{'updates':[entry]}}},indent=2)+'\n')
    print(tag, digest)


if __name__ == '__main__':
    stage(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
