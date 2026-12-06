"""Turn the product photo links into clean, matching shop photos.

    python3 tools/build_images.py            # process new or changed photos
    python3 tools/build_images.py --redo     # process every photo again

The links in data/products.js come from many websites: different sizes, backgrounds, borders and quality. For each
product this downloads the photo and:

  * trims empty borders and finds the product;
  * on a plain background (white, grey or any single colour), replaces the background with pure white;
  * centres the product on a 400 x 400 white square with the same margin for every product;
  * evens out dull or faded colours a little and sharpens small photos;
  * saves it as assets/products/<code>.webp.

Photos that cannot look professional are left out, and the shop shows a neat "photo coming soon" tile instead:
too small, blurry, too dark or faded, a busy background (a table, a kitchen, a hand holding it), or a product that
fills almost none of the frame. Every product and the reason is listed in data/photo-report.csv so the owner can
upload a better photo from the admin portal (Stock > photo) or fix the link in the spreadsheet.

data/products.js keeps working: a product's photo becomes "assets/products/<code>.webp?v=<hash>" (or "" when left
out). The original links are kept in data/photo-sources.json, so running build_products.py again and then this
script only downloads what changed. Needs Pillow and numpy (pip install pillow numpy).
"""
import argparse
import concurrent.futures as cf
import csv
import hashlib
import io
import json
import pathlib
import re
import sys
import urllib.request

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = pathlib.Path(__file__).resolve().parent.parent
PRODUCTS = ROOT / 'data' / 'products.js'
SOURCES = ROOT / 'data' / 'photo-sources.json'
REPORT = ROOT / 'data' / 'photo-report.csv'
OUT = ROOT / 'assets' / 'products'

SIZE = 400          # output square, px
FILL = 0.80         # the product's longest side fills this much of the square
MIN_SIDE = 150      # source photos smaller than this are too small
MIN_OBJECT = 90     # the product itself must be at least this many px across
BG_TOL = 26         # colour distance that still counts as background
PLAIN_BG = 0.80     # share of the border that must be one colour for a "plain" background
MIN_SHARP = 22.0    # Laplacian variance below this is blurry (measured at 256 px)
UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'

REASONS = {
    'small': 'Photo is too small',
    'blurry': 'Photo is blurry',
    'dark': 'Photo is too dark or faded',
    'busy': 'Busy background (table, room or hand) - needs a photo on a plain background',
    'tiny': 'Product is too small in the photo',
    'broken': 'Link does not open or is not a picture',
    'none': 'No photo',
}


class Rejected(Exception):
    def __init__(self, code):
        super().__init__(REASONS[code])
        self.code = code


# ---------------------------------------------------------------- catalogue
def read_catalog():
    text = PRODUCTS.read_text(encoding='utf8')
    m = re.search(r'window\.KRIP_CATALOG = (\{.*\});?\s*$', text, re.S)
    if not m:
        sys.exit('data/products.js is not in the expected format')
    return text[:m.start(1)], json.loads(m.group(1)), text[m.end(1):]


def write_catalog(head, catalog, tail):
    PRODUCTS.write_text(head + json.dumps(catalog, ensure_ascii=False, separators=(',', ':')) + tail, encoding='utf8')


# ---------------------------------------------------------------- image work
def load(data):
    im = Image.open(io.BytesIO(data))
    im.load()
    im = ImageOps.exif_transpose(im)
    if im.mode in ('RGBA', 'LA', 'P'):
        im = im.convert('RGBA')
        white = Image.new('RGBA', im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(white, im)
    return im.convert('RGB')


def border(a, frac=0.03):
    h, w, _ = a.shape
    b = max(2, int(min(h, w) * frac))
    return np.concatenate([a[:b].reshape(-1, 3), a[-b:].reshape(-1, 3), a[:, :b].reshape(-1, 3), a[:, -b:].reshape(-1, 3)])


def background_mask(im, bg):
    """Pixels close to the background colour AND connected to the edge of the photo (so a white label stays)."""
    a = np.asarray(im, dtype=np.int16)
    near = (np.abs(a - np.array(bg, dtype=np.int16)).max(axis=2) <= BG_TOL).astype(np.uint8) * 255
    m = Image.fromarray(near, 'L')
    framed = Image.new('L', (m.width + 2, m.height + 2), 255)
    framed.paste(m, (1, 1))
    ImageDraw.floodfill(framed, (0, 0), 128, thresh=0)
    return np.asarray(framed, dtype=np.uint8)[1:-1, 1:-1] == 128


def sharpness(gray):
    g = np.asarray(gray.resize((256, 256), Image.LANCZOS), dtype=np.float32)
    lap = g[1:-1, :-2] + g[1:-1, 2:] + g[:-2, 1:-1] + g[2:, 1:-1] - 4 * g[1:-1, 1:-1]
    return float(lap.var())


def standardise(im):
    """Return a SIZE x SIZE white-background photo, or raise Rejected."""
    if min(im.size) < MIN_SIDE:
        raise Rejected('small')
    a = np.asarray(im, dtype=np.int16)
    edge = border(a)
    bg = np.median(edge, axis=0)
    plain = float((np.abs(edge - bg).max(axis=1) <= BG_TOL).mean())
    if plain < PLAIN_BG:
        raise Rejected('busy')

    is_bg = background_mask(im, bg)
    ys, xs = np.nonzero(~is_bg)
    if len(xs) == 0:
        raise Rejected('tiny')
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    if max(x1 - x0, y1 - y0) < MIN_OBJECT or (x1 - x0) * (y1 - y0) < 0.04 * im.width * im.height:
        raise Rejected('tiny')

    # Background to white, with a soft one-pixel edge so cut-outs don't look jagged.
    alpha = Image.fromarray(np.where(is_bg, 0, 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(0.8))
    crop = im.crop((x0, y0, x1, y1))
    alpha = alpha.crop((x0, y0, x1, y1))

    obj = np.asarray(crop.convert('L'), dtype=np.float32)[np.asarray(alpha) > 128]
    if obj.size and (obj.mean() < 45 or obj.std() < 10):
        raise Rejected('dark')
    if sharpness(crop.convert('L')) < MIN_SHARP:
        raise Rejected('blurry')

    crop = ImageOps.autocontrast(crop, cutoff=0.5, preserve_tone=True)
    scale = SIZE * FILL / max(crop.size)
    size = (max(1, round(crop.width * scale)), max(1, round(crop.height * scale)))
    crop = crop.resize(size, Image.LANCZOS)
    alpha = alpha.resize(size, Image.LANCZOS)
    if scale > 1.2:
        crop = crop.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))

    out = Image.new('RGB', (SIZE, SIZE), (255, 255, 255))
    out.paste(crop, ((SIZE - size[0]) // 2, (SIZE - size[1]) // 2), alpha)
    return out


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8'})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read(8_000_000)


def process(pid, url):
    """→ (status, reason, version)"""
    try:
        im = load(fetch(url))
    except Exception:
        return 'left out', 'broken', ''
    try:
        out = standardise(im)
    except Rejected as e:
        return 'left out', e.code, ''
    buf = io.BytesIO()
    out.save(buf, 'WEBP', quality=78, method=6)
    data = buf.getvalue()
    (OUT / f'{pid}.webp').write_bytes(data)
    return 'ok', '', hashlib.sha1(data).hexdigest()[:8]


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--redo', action='store_true', help='process every photo again')
    ap.add_argument('--workers', type=int, default=16)
    ap.add_argument('--limit', type=int, default=0, help='only process this many (for a trial run)')
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    head, catalog, tail = read_catalog()
    sources = json.loads(SOURCES.read_text()) if SOURCES.exists() else {}
    old = {}
    if REPORT.exists():
        with REPORT.open(encoding='utf8') as f:
            old = {r['code']: r for r in csv.DictReader(f)}

    products = catalog['products']
    for p in products:  # a fresh build_products.py run puts links back: remember them
        if p[6].startswith('http'):
            sources[p[0]] = p[6]

    todo, results = [], {}
    for p in products:
        pid, url = p[0], sources.get(p[0], '')
        prev = old.get(pid)
        if not url:
            results[pid] = ('left out', 'none', '')
        elif not args.redo and prev and prev['source'] == url and (prev['status'] != 'ok' or (OUT / f'{pid}.webp').exists()):
            results[pid] = (prev['status'], prev['reason_code'], prev['version'])
        else:
            todo.append((pid, url))
    if args.limit:
        todo = todo[:args.limit]

    print(f'{len(todo)} photos to process, {len(results)} unchanged')
    with cf.ThreadPoolExecutor(args.workers) as pool:
        futures = {pool.submit(process, pid, url): pid for pid, url in todo}
        for n, fut in enumerate(cf.as_completed(futures), 1):
            results[futures[fut]] = fut.result()
            if n % 250 == 0:
                print(f'  {n}/{len(todo)}')

    keep = set()
    for p in products:
        status, code, version = results.get(p[0], ('left out', 'none', ''))
        if status == 'ok':
            p[6] = f'assets/products/{p[0]}.webp?v={version}'
            keep.add(f'{p[0]}.webp')
        else:
            p[6] = ''
    for f in OUT.glob('*.webp'):  # photos of products that are gone or now left out
        if f.name not in keep:
            f.unlink()

    write_catalog(head, catalog, tail)
    SOURCES.write_text(json.dumps(dict(sorted(sources.items())), indent=0, ensure_ascii=False) + '\n')
    with REPORT.open('w', newline='', encoding='utf8') as f:
        w = csv.writer(f)
        w.writerow(['code', 'name', 'status', 'reason_code', 'reason', 'version', 'source'])
        for p in products:
            status, code, version = results.get(p[0], ('left out', 'none', ''))
            w.writerow([p[0], p[1], status, code, REASONS.get(code, ''), version, sources.get(p[0], '')])

    counts = {}
    for status, code, _ in results.values():
        counts[code or 'ok'] = counts.get(code or 'ok', 0) + 1
    print('done:', ', '.join(f'{k} {v}' for k, v in sorted(counts.items(), key=lambda kv: -kv[1])))


if __name__ == '__main__':
    main()
