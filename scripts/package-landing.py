"""Package only published Squirrel assets. Run after node apps/landing/build.mjs."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import re

root = Path(__file__).resolve().parents[1]
site = root / 'apps/landing/dist'
target = root / 'dist/Squirrel-Landingpage-mit-Demo.zip'
files = [
    'index.html', 'de.html', 'sitemap.xml', 'style.css', 'sky.js', 'demos.js',
    'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'squirrel-de.jpg', 'squirrel-en.jpg',
    'squirrel-logo-hex-512.png', 'squirrel-logo-hex-64.png', 'squirrel-logo-circle-128.png',
    'overview.png', 'brain-product.png', 'local-stock.png', 'workflow-editor.png',
    'brain-product.mp4', 'find-stock.mp4', 'stock-review.mp4', 'demo/index.html', 'demo/de.html'
]
for page in ('index.html', 'de.html'):
    html = (site / 'demo' / page).read_text(encoding='utf-8')
    assets = re.findall(r'(?:src|href)="\./(assets/[\w.-]+\.(?:css|js))"', html)
    if not all(any(name.endswith(ext) for name in assets) for ext in ('.js', '.css')):
        raise ValueError(f'Missing demo assets in {page}')
    files.extend('demo/' + name for name in assets)
target.parent.mkdir(exist_ok=True)
temp = target.with_suffix('.tmp')
with ZipFile(temp, 'w', compression=ZIP_DEFLATED) as archive:
    for name in sorted(set(files)):
        file = site / name
        if not file.resolve().is_relative_to(site.resolve()) or file.stat().st_size == 0:
            raise ValueError(name)
        archive.write(file, 'squirrel/' + name)
with ZipFile(temp) as archive:
    if archive.testzip() is not None:
        raise ValueError('ZIP integrity check failed')
temp.replace(target)
print(target, target.stat().st_size)
