"""Package only published Squirrel assets. Run after node apps/landing/build.mjs."""
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import re

root = Path(__file__).resolve().parents[1]
site = root / 'apps/landing/dist'
out = root / 'dist'
files = [
    'index.html', 'de.html', 'sitemap.xml', 'style.css', 'sky.js', 'demos.js',
    'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'squirrel-de.jpg', 'squirrel-en.jpg',
    'squirrel-logo-hex-512.png', 'squirrel-logo-hex-64.png', 'squirrel-logo-circle-128.png',
    'overview.png', 'brain-product.png', 'local-stock.png', 'workflow-editor.png',
    'brain-product.mp4', 'find-stock.mp4', 'stock-review.mp4'
]
demo = {'demo/index.html', 'demo/de.html'}
for name in ('LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'squirrel-logo-hex-64.png',
             'squirrel-logo-hex-512.png', 'squirrel-logo-circle-128.png'):
    if (site / name).read_bytes() != (site / 'demo' / name).read_bytes():
        raise ValueError(f'Inconsistent demo file: {name}')
    demo.add('demo/' + name)
notices = (site / 'demo/THIRD-PARTY-NOTICES.txt').read_text(encoding='utf-8')
for package in ('react', 'react-dom', 'scheduler'):
    if not any(section.startswith(package + ' - ') and 'Copyright' in section
               and 'Permission is hereby granted' in section for section in notices.split('## ')):
        raise ValueError(f'Missing notice for {package}')
for page in ('index.html', 'de.html'):
    html = (site / 'demo' / page).read_text(encoding='utf-8')
    assets = re.findall(r'(?:src|href)="\./(assets/[\w.-]+\.(?:css|js))"', html)
    if not all(any(name.endswith(ext) for name in assets) for ext in ('.js', '.css')):
        raise ValueError(f'Missing demo assets in {page}')
    demo.update('demo/' + name for name in assets)


def package(target, names, prefix):
    with NamedTemporaryFile(dir=out, delete=False) as handle:
        temp = Path(handle.name)
    try:
        with ZipFile(temp, 'w') as archive:
            for name in sorted(names):
                file = site / name
                if file.resolve() != site.resolve() / name or not file.is_file() or not file.stat().st_size:
                    raise ValueError(name)
                data = file.read_bytes()
                if not prefix and name.endswith('.html'):
                    if data.count(b'<html lang=') != 1:
                        raise ValueError(f'Unexpected demo template: {name}')
                    data = data.replace(b'<html lang=', b'<html data-standalone lang=')
                entry = ZipInfo(prefix + name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
        with ZipFile(temp) as archive:
            if archive.testzip() is not None:
                raise ValueError('ZIP integrity check failed')
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)
    print(target, target.stat().st_size)


out.mkdir(exist_ok=True)
package(out / 'Squirrel-Landingpage-mit-Demo.zip', set(files) | demo, 'squirrel/')
package(out / 'Squirrel-Demo.zip', demo, '')
