"""Import immutable work archives and the question bank into private runtime storage."""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def load_catalog(archive, name, variable):
    source = archive.read(name).decode('utf-8-sig').strip()
    declaration, data = source.split('=', 1)
    if declaration.strip() != 'const ' + variable:
        raise ValueError(f'Unexpected catalogue in {name}')
    return json.loads(data.strip().removesuffix(';'))


def add_image(archive, archive_name, target, expected=None):
    data = archive.read(archive_name)
    if expected and hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'Archive image checksum mismatch: {archive_name}')
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def result_path(name):
    result = PurePosixPath(name)
    if (result.is_absolute() or len(result.parts) < 2 or result.parts[0] != 'images'
            or '..' in result.parts or '\\' in name or ':' in name or result.suffix.lower() not in {'.png', '.jpg', '.jpeg'}):
        raise ValueError(f'Unexpected image path: {name}')
    return result.name


def import_all(packs, question_bank, runtime):
    groups, package_ids = [], set()
    for number, archive_path in enumerate(packs, 1):
        with ZipFile(archive_path) as archive:
            manifest = json.loads(archive.read('data/manifest.json'))
            catalogue = load_catalog(archive, 'data/catalog.js', 'ANNOTATION_CATALOG')
            identity = manifest['package_id']
            if identity in package_ids or catalogue['id'] != identity:
                raise ValueError(f'Duplicate or unexpected package {identity}')
            package_ids.add(identity)
            items = {item['id']: item for item in manifest['items']}
            images = catalogue['images']
            images_by_id = {item['id']: item for item in images}
            if set(items) != set(images_by_id) or len(images) != len(items):
                raise ValueError(f'Image list differs from manifest: {identity}')
            draft = catalogue.get('modelDraft', {})
            for offset in range(0, len(images), 10):
                batch = images[offset:offset + 10]
                group = f'{number:02d}-{offset // 10 + 1:02d}'
                for item in batch:
                    row = items[item['id']]
                    image = result_path(row['image'])
                    add_image(archive, 'data/' + row['image'], runtime / 'images' / group / image, row.get('png_sha256'))
                    item['image'] = image
                scenes = {item['id'] for item in batch}
                present_draft = [row for row in draft.get('images', []) if row['id'] in scenes]
                groups.append(dict(id=group, name=f'Группа {len(groups) + 1:02d}',
                                   package=identity, legacy=catalogue.get('previous_id'),
                                   images=batch, draft={**draft, 'images': present_draft} if present_draft else None))
    with ZipFile(question_bank) as archive:
        quick = load_catalog(archive, 'data/catalog.js', 'QUICK_CATALOG')
        for frame in quick['frames'].values():
            name = result_path(frame['image'])
            add_image(archive, 'data/' + frame['image'], runtime / 'quick' / name, frame.get('image_sha256'))
            frame['image'] = name
    (runtime / 'catalog.json').write_text(json.dumps(dict(groups=groups, quick=quick), ensure_ascii=False), encoding='utf-8')
    print(f"Imported {len(groups)} groups / {sum(len(group['images']) for group in groups)} scenes / {len(quick['tasks'])} questions")


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--runtime', required=True, type=Path)
    cli.add_argument('--quick', required=True, type=Path)
    cli.add_argument('packs', type=Path, nargs='+')
    args = cli.parse_args()
    import_all(args.packs, args.quick, args.runtime)
