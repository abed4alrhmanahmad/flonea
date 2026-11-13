"""
Generates the WebP copies the site actually serves, next to the original files (which are kept).

  public/images/<key>-sm.jpg (700px)   -> <key>-sm.webp (700px)
  public/images/<key>-lg.jpg (1600px)  -> <key>-md.webp (1100px) and <key>-lg.webp (1600px)
  src/assets/brand/flonea-logo.png     -> flonea-logo.webp (half size, alpha kept)

Run it again whenever you add or replace a photo (after `npm run images`, or after dropping in
new <key>-sm.jpg / <key>-lg.jpg files):

  npm run images:webp        (or: python scripts/make-webp.py [--force])

Requires Python 3 with Pillow (`pip install Pillow`). Existing .webp files are skipped unless they
are older than their source or --force is given.
"""
import os
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
IMAGES = ROOT / 'public' / 'images'
LOGO = ROOT / 'src' / 'assets' / 'brand' / 'flonea-logo.png'
QUALITY = 82
FORCE = '--force' in sys.argv


def stale(src: Path, dest: Path) -> bool:
    return FORCE or not dest.exists() or dest.stat().st_mtime < src.stat().st_mtime


def save_webp(src: Path, dest: Path, width: int | None = None, **opts) -> None:
    if not stale(src, dest):
        return
    with Image.open(src) as im:
        if width and im.width > width:
            im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
        im.save(dest, 'WEBP', method=6, **opts)
    print(f'✓ {dest.relative_to(ROOT)}  {src.stat().st_size // 1024} KB -> {dest.stat().st_size // 1024} KB')


def main() -> None:
    for sm in sorted(IMAGES.glob('*-sm.jpg')):
        key = sm.name[: -len('-sm.jpg')]
        lg = IMAGES / f'{key}-lg.jpg'
        save_webp(sm, IMAGES / f'{key}-sm.webp', quality=QUALITY)
        if lg.exists():
            save_webp(lg, IMAGES / f'{key}-md.webp', width=1100, quality=QUALITY)
            save_webp(lg, IMAGES / f'{key}-lg.webp', quality=QUALITY)
        else:
            print(f'! {lg.name} is missing — {key} needs both a -sm.jpg and a -lg.jpg', file=sys.stderr)
    if LOGO.exists():
        with Image.open(LOGO) as im:
            half = im.width // 2
        save_webp(LOGO, LOGO.with_suffix('.webp'), width=half, lossless=True)


if __name__ == '__main__':
    os.chdir(ROOT)
    main()
