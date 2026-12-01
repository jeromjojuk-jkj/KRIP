"""Build the storefront catalogue from the store's product spreadsheets.

    python3 tools/build_products.py private/Madhuram_Product_with_image_1.xlsx private/Product_with_image_2.xlsx \
        --report /tmp/catalogue-report.csv

Later files win for any value they fill in (here: image links). Writes data/products.js with ONLY the fields
customers may see: code, name, department, selling price, MRP, pack size, image link and whether it is sold by kg.
Cost price, GST, barcodes, PLU and reorder levels never leave the spreadsheet.

Departments: products are sorted by keyword/brand rules on the product name (the store's own categories are too
mixed to show customers), falling back to the store category. Fix any product in data/category-overrides.csv
(columns: code,department). Needs openpyxl (pip install openpyxl).
"""
import argparse
import csv
import json
import pathlib
import re
from collections import Counter, OrderedDict
from datetime import date

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parent.parent

DEPARTMENTS = [  # id, name, short name (tabs), emoji, tile tint
    ('fresh', 'Fruits & Vegetables', 'Fresh', '🥦', '#eaf6e3'),
    ('dairy', 'Dairy, Bread & Eggs', 'Dairy & Bread', '🥛', '#fdf4dc'),
    ('staples', 'Atta, Rice, Oil & Dal', 'Staples', '🌾', '#f5eee2'),
    ('masala', 'Masala, Sauces & Dry Fruits', 'Masala & Dry Fruits', '🌶️', '#fdeae2'),
    ('snacks', 'Snacks & Biscuits', 'Snacks', '🍪', '#fde9e7'),
    ('sweets', 'Chocolates, Sweets & Ice Cream', 'Sweets', '🍫', '#f8e8f4'),
    ('tea', 'Tea, Coffee & Health Drinks', 'Tea & Coffee', '☕', '#f3ece4'),
    ('drinks', 'Cold Drinks & Juices', 'Drinks', '🥤', '#e4f0fd'),
    ('instant', 'Breakfast & Instant Food', 'Instant Food', '🍜', '#fff0e1'),
    ('personal', 'Personal Care', 'Personal Care', '🧴', '#ede9fc'),
    ('oral', 'Oral Care', 'Oral Care', '🪥', '#e6f3fb'),
    ('grooming', 'Shaving & Grooming', 'Grooming', '🪒', '#eceff3'),
    ('baby', 'Baby Care', 'Baby Care', '👶', '#fdeef4'),
    ('health', 'Health & Wellness', 'Health', '💊', '#e8f6ee'),
    ('home', 'Cleaning & Household', 'Home & Cleaning', '🧽', '#e3f5f2'),
    ('pooja', 'Pooja Needs', 'Pooja', '🪔', '#fff4d6'),
    ('stationery', 'Stationery', 'Stationery', '✏️', '#eef2fb'),
    ('other', 'More Groceries', 'More', '🛒', '#f1eef6'),
]
DEPT_IDS = [d[0] for d in DEPARTMENTS]


def words(*alternatives):
    return re.compile(r' (?:' + '|'.join(alternatives) + r') ')


# Order matters: the first matching rule wins, so names with misleading words are handled first
# (e.g. "Tiger Balm" before Britannia Tiger biscuits, "Dairy Milk" before milk, "ice cream" before face cream).
RULES = [
    ('sweets', words(r'ice ?cream\w*', 'kulfi', 'cornetto')),
    ('baby', words(r'diapers?', r'mamy ?poko', 'mpp', 'pampers', 'pamp', 'huggies', 'libero', 'baby', 'cerelac', 'lactogen',
                   'nan pro', 'farex', 'gripe', 'feeding bottle', 'nipple')),
    ('grooming', words(r'razors?', r'blades?', r'gill?ett?e', r'7 ?o ?clock', 'laser', 'wilkinson', 'smx', r'super ?max',
                       'topaz', r'shav\w*', r'after ?shave', 'old spice', r'vi ?john', 'trimmer')),
    ('health', words(r'(?:tiger )?balm', 'amrutanjan', 'amur', 'zandu', 'iodex', 'moov', 'vicks', 'volini', 'savlon',
                     r'dettol (?:antiseptic|liquid)', 'antiseptic', r'chy\w*', 'omum', 'mint oil', r'band ?aid', 'hansaplast', 'eno', 'digene', 'crocin',
                     'dolo', 'electral', r'saniti[sz]er', r'chy[a]?wanprash', 'ointment', r'cough \w*', 'syrup', r'tablets?',
                     r'capsules?', 'pain', 'relief', 'bandage', 'thermometer', r'masks?', 'ors')),
    ('home', words('surf', 'ariel', 'tide', 'rin', 'wheel', 'ghadi', 'henko', 'nirma', 'vim', 'pril', 'exo', 'harpic', 'lizol',
                   'domex', 'colin', r'odonil\w*', 'odopic', 'aer', r'ambi ?pur', 'glade', 'hit', 'baygon', 'mortein',
                   r'all ?out', r'good ?knight', 'maxo', 'mosquito', 'coil', 'comfort', 'ujala', 'robin', 'detergent',
                   r'washing \w*', r'dish ?wash\w*', 'floor', 'toilet', 'phenyl', 'naphthalene', r'scotch ?brite',
                   r'scrub(?:ber)? pad', 'sponge', 'broom', 'mop', 'garbage', 'bin bags?', 'tissues?', 'napkins?', 'foil',
                   'bleach', 'fabric', 'stain', 'freshener', 'room spray', 'cleaner', 'cleaning', 'bucket', 'mug',
                   r'water (?:jug|bottle)', 'jug', 'lunch box', 'container', 'cockroach', 'cock', 'repellent', 'insect', 'harpi', 'mr muscle', r'dust ?pan')),
    ('oral', words(r'tooth ?paste', r'tooth ?brush', 'colgate', 'col', r'close ?up', 'clup', 'pepsodent', 'peps', 'pep',
                   'sensodyne', 'dabur red', 'red paste', 'meswak', 'babool', r'dant ?kanti', r'oral ?b', 'listerine',
                   r'mouth ?wash', 'plax', 'vajradanti', 'dr ?fresh', 'aquawhite', 'brush')),
    ('personal', words('whisper', 'whis', 'stayfree', 'sofy', 'carefree', 'sanitary', 'pads', r'soaps?', 'lux', r'life ?buoy',
                       'santoor', 'hamam', 'cinthol', 'medimix', 'pears', 'dove', 'mysore sandal', 'margo', 'liril', 'rexona',
                       'nivea', 'vivel', 'godrej no', 'fiama', r'shampoos?', 'sunsilk', r'clinic(?: plus)?', 'head shoulders',
                       'pantene', 'tresemme', 'chik', 'meera', 'indulekha', 'karthika', r'hair \w*', 'parachute', 'vvd',
                       r'almond (?:oil|drops)', 'navratna', r'kesh ?king', 'fair (?:and )?lovely', 'glow (?:and )?lovely',
                       'ponds', 'pds', 'vaseline', 'himalaya', 'garnier', 'lakme', r'face ?\w*', 'cream', 'lotion', 'talc',
                       'cuticura', 'yardley', 'dermicool', r'prickly \w*', r'deo\w*', r'body ?(?:spray|wash|lotion)',
                       'perfume', 'ks', 'kamasutra', 'fogg', 'wild stone', 'axe', 'engage', 'denver', 'set wet',
                       'park avenue', 'shower', r'hand ?wash', 'hw', r'lip\w*', 'kajal', 'eyetex', 'comb', 'henna',
                       'mehandi', 'indica', 'godrej expert', 'scrub', 'serum', r'sun ?screen', r'nail \w*', 'cotton buds', 'castor')),
    ('pooja', words(r'samb[iu]?rani', r'agarbat\w*', 'incense', 'dhoop', 'camphor', r'karp[ou]{1,2}ram', 'kar', 'ambika',
                    'cycle', r'candles?', r'dh?eepam', r'vil[al]kku', 'vizhakku', r'kum?kum\w*', 'kungumam', r'vib[h]?[uo]+thi',
                    'thiruneer', 'pooja', 'puja', 'thiri', 'wick', r'match ?box', r'match(?:es)?', r'das[a]?angam',
                    'sandal', 'chandan', 'rose water', 'lamp', 'hawan', 'kalasam', 'javathu')),
    ('dairy', words('bread', r'buns?', 'pav')),
    ('dairy', words('cheese', r'pan+eer', 'curd', 'lassi', r'butter ?milk')),
    ('sweets', words(r'chocolates?', 'choclate', 'cdm', r'dairy ?milk', 'dm', 'silk', r'5 ?star', 'five star', 'perk',
                     r'kit ?kat', 'munch', r'milky ?bar', 'bournville', 'gems', r'eclairs?', 'choclairs', 'coclairs', 'chciairs',
                     'toffee', r'cand(?:y|ies)', 'lollipop', 'lolly', 'kopiko', 'pulse', 'alpenliebe', 'mentos', r'tic ?tac',
                     'polo', r'cent(?:er|re) fresh', r'(?:chewing|bubble) gum', 'boomer', r'jell(?:y|ies)', r'ice ?cream\w*',
                     'kulfi', 'cone', 'cornetto', 'family pack', r'van+il+a', 'arun', 'ibaco', 'kwality', 'walls', 'halwa',
                     r'mysore ?pak', 'laddu', 'ladoo', 'jamun', 'rasgulla', 'barfi', 'kaju katli', 'peda', 'soan papdi',
                     'mithai', 'treat', 'snickers', 'kinder', 'kin joy', 'fox s', 'cdms', 'dms', r'chupa ?chups', r'bu[r]?fi',
                     r'tutti ?fru[i]?tti', 'falooda', 'temptations')),
    ('stationery', words(r'pencils?', r'pens?', r'note ?books?', 'eraser', 'sharpener', 'scale', r'cr[ao]yons', r'col(?:ou)?r pencils?',
                         'sketch', r'markers?', 'stapler', 'glue', 'fevicol', 'fevistick', 'tape', 'cello', r'oil pastels?',
                         r'pastels?', 'chart', 'exam pad', 'geometry', 'camlin', 'natraj', 'classmate', 'clas', 'class', 'graph', 'ink')),
    ('snacks', words(r'biscuits?', r'cookies?', r'crackers?', r'mar(?:ie|i)', 'oreo', 'bourbon', r'good ?day', 'parle', 'bri',
                     'britannia', r'sun ?feast', 'sf', 'tiger', 'bikis', 'monaco', 'krackjack', r'hide ?seek', r'jim ?jam',
                     '50 50', 'little hearts', r'nutri ?(?:choice|crunch)', 'unibic', 'mcvities', 'elbo', r'mac[a]?r[o]{1,2}ns?', 'rusk',
                     'toast', r'cakes?', 'muffins?', r'chips?', 'lays', 'kurkure', 'bingo', 'pringles', 'doritos', 'namkeen',
                     'mixture', r'muruk+u', 'thattai', 'seedai', 'pakoda', 'bhujia', 'haldiram', 'bikaji', 'sev', 'peanuts',
                     'popcorn', 'nachos', r'puffs?', r'wafers?', r'app?alam', 'papad', 'pappadam', 'fryums', 'vadagam',
                     'chikki', r'snacks?', r'th?attai', 'vathal', 'britanna', r'bour ?bon', 'elite', 'kurkaure', 'crispello', 'act ii',
                     r'vad[a]?am', 'pori', 'pani puri', 'kovilpatti', 'brit', r'milk ?bikis', 'chocobakes')),
    ('tea', words('tea', 'chai', r'cof+ee', 'bru', 'nescafe', 'leo', 'narasus', 'cothas', 'sunrise', 'chicory', 'horlicks',
                  'boost', 'complan', 'bournvita', 'milo', 'pediasure', 'protinex', 'ensure', 'maltova', '3 roses',
                  'three roses', 'red label', 'taj mahal', 'lipton', 'tetley', 'chakra', r'kan+an devan', 'dust', 'avt', 'levista', 'hor', 'complain', r'red lab[le]+', 'tata kd', 'kapi')),
    ('masala', words(r'sau[cs]e', 'ketchup', 'kechup')),  # before "Maggi" noodles: Maggi tomato sauce is a sauce
    ('instant', words(r'noodles?', 'nood', 'maggi', r'yippe+', r'ra[mn]en', 'raman', 'pasta', 'macaroni', 'vermicelli', 'vermi', 'semiya', 'seviyan',
                      r'oats?', r'corn ?flakes', r'kel+o?g+\w*', 'muesli', 'chocos', 'flakes', 'ready mix', 'instant', 'rtc',
                      'ready to (?:cook|eat)', r'soups?', 'knorr', 'nuggets', 'frozen', 'fries', 'patty', 'sausage',
                      'sweet corn', 'custard', 'pudding', 'appam', 'puttu', 'idiyappam', r'dosai?', r'idl[iy]', 'upma', 'pongal',
                      'payasam', 'burger', 'mccain', r'mc (?:french|super)', r'chap+at+hi', r'verm\w*', 'bambino')),
    ('staples', words(r'(?:table |iodi[sz]ed )?salt',
                      r'(?:groundnut|sunflower|gingelly|sesame|coconut|cooking|refined|rice bran|mustard|olive|palm) oil')),
    ('masala', words(r'mas+ala', r'spices?', 'turmeric', 'manjal', r'chill?i', 'chili', 'mirchi', 'coriander', 'dhania', 'malli',
                     'pepper', 'milagu', 'jeera', 'cumin', 'seeragam', 'mustard', 'kadugu', 'fenugreek', 'vendhayam', 'hing',
                     'asafoetida', 'perungayam', 'kayam', 'cardamom', 'elaichi', 'elakkai', 'clove', 'cinnamon', 'pattai',
                     'bay leaf', 'star anise', 'saunf', 'fennel', 'sombu', 'garam', 'sambar', 'rasam', 'biryani', r'kul[az]*h?ambu',
                     'puliyogare', 'puli', 'tamarind', r'pickles?', 'thokku', 'oorugai', 'achar', r'sau[cs]e', 'ketchup',
                     'kissan', 'jam', 'honey', r'vin[e]?gar', 'chutney', r'mayo\w*', 'spread', 'peanut butter', 'paste',
                     'ginger garlic', 'aachi', 'aa', 'sakthi', 'eastern', 'everest', 'catch', 'mdh', 'ashok', 'gits',
                     r'mother ?s', 'maiyas', 'dates', 'kimia', 'khajur', r'dry fruits?', 'cashew', 'kaju', 'almonds?',
                     'badam', 'pista', 'pistachio', r'raisins?', 'kismis', 'walnut', 'anjeer', r'figs?', 'apricot',
                     'dry mango', 'saffron', 'lion', 'ever', 'masa', 'kechup', r'ha[n]?ey', r'dabur h\w*', 'ksn', 'sil',
                     r'seeds?', r'jathi\w*', 'pathiri', 'del monte', 'kesari', 'methi', r'til+', 'schezwan', 'rushikaa',
                     r'dry ?dates', r'mag ket\w*')),
    ('drinks', words(r'juices?', r'drinks?', 'cola', 'coke', 'coca', 'pepsi', 'sprite', 'fanta', 'limca', r'thums ?up', r'7 ?up',
                     'mirinda', 'mountain dew', 'maaza', 'frooti', 'slice', 'appy', 'tropicana', 'paper boat', r'red ?bull',
                     'monster', 'sting', 'energy', 'soda', 'water', 'bisleri', 'aquafina', 'kinley', r'milk ?shake', 'shake',
                     'lime', 'lemon', r'jal ?[jg]eera', 'rasna', 'tang', r'glucon ?d', 'glucose', 'squash', 'sherbet', 'nannari',
                     'rose milk', 'badam milk', 'mint', 'tonic', 'smoothie', 'mojito', 'fruit nik', 'real', 'pulpy', r'rose ?milk\w*', 'tro', 'litchi', 'sportz')),
    ('staples', words('atta', 'aata', 'maida', r'rava\w*', 'sooji', 'suji', 'semolina', 'flour', 'besan', r'maav\w*',
                      'rice', 'arisi', 'basmati', 'ponni', 'dubar', 'india gate', 'ig', 'sona', 'masoori', 'samba', 'seeraga',
                      r'idl[iy] rice', 'boiled', 'raw rice', 'dal', 'dhal', 'daal', 'paruppu', r'gr[ae]m', r'chan+a',
                      'moong', 'mung', r'ur[ai]d', 'toor', 'thoor', 'tur', 'masoor', 'rajma', 'kabuli', 'peas', 'lobia',
                      'karamani', 'kollu', 'pulses', 'sugar', 'jaggery', 'vellam', 'sakkarai', 'karupatti', 'salt', 'uppu',
                      'oil', 'ennai', 'sunflower', 'groundnut', 'gingelly', 'sesame', 'nallennai', 'fortune', r'gold ?winner',
                      'idhayam', 'sunpure', 'saffola', 'dhara', 'freedom', 'ghee', 'vanaspati', 'dalda', r'millets?', 'ragi',
                      'kambu', 'varagu', 'samai', 'thinai', 'kuthiraivali', 'jowar', 'cholam', 'poha', 'aval', 'javarisi',
                      'sago', 'sabudana', 'pills', 'pillsbury', r'aa?shirvaa?d', 'annapoorna', 'corn flour', 'baking',
                      'yeast', 'soya', 'meal maker', 'matta', 'orid', r'dh?all?', 'wheat', r'bee?ns', 'gelatin', 'citric', r'jagg[ae]r+y', 'pagu', r'sa+mai', 'coconut')),
    ('dairy', words('milk', 'curd', 'dahi', r'yog[h]?urt', r'pan+eer', 'cheese', 'butter', 'cream', r'kh[o]?va', 'khoa',
                    'lassi', 'butter milk', 'buttermilk', 'aavin', 'arokya', 'hatsun', 'heritage', 'amul', 'milky mist',
                    'mm', 'nandini', r'eggs?')),
]

# Used when no rule matches. The store's categories are mixed, so the vague ones go to "More Groceries".
FALLBACK = {
    'Vegetables': 'fresh', 'Cleaning Items': 'home', 'Washing Powder': 'home', 'Room Spray': 'home', 'Spray Items': 'home',
    'Glass Cleaner': 'home', 'Match Box': 'pooja', 'Medicines': 'health', 'Baby Items': 'baby', 'Biscuits': 'snacks',
    'Dates': 'masala', 'Paste Items': 'oral', 'Tooth Brush': 'oral', 'Mouth Wash': 'oral',
    'Tea Powder': 'tea', 'Coffee Powder': 'tea', 'Green Tea': 'tea', 'Horlicks': 'tea', 'Complan': 'tea', 'Boost': 'tea',
    'Blades': 'grooming', 'Razor': 'grooming', 'Shave Lotion': 'grooming', 'Shaving lotion': 'grooming',
    'Shaving Items': 'grooming', 'Shaving Cream': 'grooming', 'Shave Brush': 'grooming',
    **{c: 'personal' for c in ['Soap Items', 'Shampoo', 'Shampoo Items', 'Hair Oil', 'Face Cream', 'Face wash', 'Face Wash',
                               'Face Splash', 'Talc Powder', 'Body Spray', 'Body Wash', 'Hand Wash', 'Lip Care']},
}
TRUSTED = {'Vegetables': 'fresh'}
NOT_FOR_SALE = re.compile(r'^\s*(?:carry ?bag|parcel\b)', re.I)  # billing-counter lines, not products  # store categories clean enough to beat the keyword rules

QTY = re.compile(r' \d+(?:\.\d+)? ?(?:kgs?|g|gms?|grms?|grams?|ml|mls|l|li|lt|ltrs?|litres?|liters?|rs|n|nos|pcs?|pieces) ')
SIZE = re.compile(r'(\d+(?:\.\d+)?)\s*(kgs?|gms?|grms?|grams?|g|mls?|ltrs?|litres?|liters?|lt|li|l)(?![a-z])', re.I)
COUNT = re.compile(r'(\d+)\s*(pads|n|nos|pcs|pieces|sheets|tablets|tabs|capsules)(?![a-z])', re.I)
SIZE_UNIT = {'kg': 'kg', 'g': 'g', 'gm': 'g', 'gms': 'g', 'grm': 'g', 'grms': 'g', 'gram': 'g', 'grams': 'g',
             'ml': 'ml', 'mls': 'ml', 'l': 'L', 'li': 'L', 'lt': 'L', 'ltr': 'L', 'ltrs': 'L', 'litre': 'L', 'litres': 'L',
             'liter': 'L', 'liters': 'L', 'kgs': 'kg'}


def norm(name):
    s = name.lower()
    s = re.sub(r'(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])', ' ', s)
    s = ' ' + re.sub(r'[^a-z0-9.]+', ' ', s).replace('.', ' ').strip() + ' '
    s = re.sub(r'\s+', ' ', s)
    for _ in range(2):  # quantities like "500 gram" must not look like "gram" (dal)
        s = QTY.sub(' ', s)
    return re.sub(r'\s+', ' ', s)


def classify(name, store_cat):
    if store_cat in TRUSTED:
        return TRUSTED[store_cat], 'store category'
    n = norm(name)
    for dept, rx in RULES:
        if rx.search(n):
            return dept, 'name rule'
    if store_cat in FALLBACK:
        return FALLBACK[store_cat], 'store category'
    return 'other', 'unsorted'


def pack_size(name, sold_by_kg):
    if sold_by_kg:
        return 'Sold by weight'
    m = SIZE.search(name)
    if m:
        qty = m.group(1).rstrip('0').rstrip('.') if '.' in m.group(1) else m.group(1)
        return f'{qty} {SIZE_UNIT[m.group(2).lower()]}'
    m = COUNT.search(name)
    if m:
        unit = m.group(2).lower()
        return f"{m.group(1)} {'pcs' if unit in ('n', 'nos', 'pcs', 'pieces') else unit}"
    return ''


def clean_name(name):
    name = re.sub(r'\s+', ' ', str(name)).strip().rstrip('.')
    return name.title() if name == name.lower() else name


def clean_image(url):
    if not url:
        return ''
    url = str(url).strip().replace('%7Bwidth%7D', '600').replace('{width}', '600')
    return url if re.match(r'https://[^\s"<>]+$', url) else ''


def num(v):
    try:
        v = float(v)
        return v if v == v else None
    except (TypeError, ValueError):
        return None


def read_rows(path):
    ws = next(ws for ws in openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets
              if ws.cell(1, 1).value == 'Product code')
    head = [c.value for c in next(ws.iter_rows(min_row=1, max_row=1))]
    col = {h: i for i, h in enumerate(head)}
    for r in ws.iter_rows(min_row=2, values_only=True):
        if r[col['Product code']] is None:
            continue
        yield {
            'code': str(r[col['Product code']]).strip(), 'name': r[col['Product name']], 'cat': r[col['Category']],
            'unit': r[col['Unit']], 'mrp': r[col['MRP']], 'price': r[col['Selling price']], 'img': r[col['Image URL']],
        }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('files', nargs='+', type=pathlib.Path)
    ap.add_argument('--report', type=pathlib.Path, help='CSV of products that need attention')
    args = ap.parse_args()

    merged = OrderedDict()
    for path in args.files:
        for row in read_rows(path):
            base = merged.setdefault(row['code'], {})
            base.update({k: v for k, v in row.items() if v not in (None, '')})

    overrides = {}
    ov_path = ROOT / 'data/category-overrides.csv'
    if ov_path.exists():
        for r in csv.DictReader(ov_path.open(encoding='utf-8')):
            if r.get('code') and r.get('department') in DEPT_IDS:
                overrides[r['code'].strip()] = r['department']

    products, issues, how = [], [], Counter()
    for code, r in merged.items():
        name = clean_name(r.get('name', ''))
        price, mrp = num(r.get('price')), num(r.get('mrp'))
        if not name or price is None or price <= 0:
            issues.append((code, name, 'Skipped: no selling price', ''))
            continue
        if NOT_FOR_SALE.search(name):
            issues.append((code, name, 'Skipped: billing line, not a product', ''))
            continue
        if mrp is not None and price > mrp:
            issues.append((code, name, 'Selling price above MRP', f'price {price:g}, MRP {mrp:g}'))
        sold_by_kg = str(r.get('unit', '')).lower() == 'kg'
        if code in overrides:
            dept, why = overrides[code], 'override'
        else:
            dept, why = classify(name, r.get('cat', ''))
        how[why] += 1
        if why == 'unsorted':
            issues.append((code, name, 'Put in "More Groceries"', f"store category: {r.get('cat', '')}"))
        img = clean_image(r.get('img'))
        if not img:
            issues.append((code, name, 'No image', ''))
        products.append({
            'code': code, 'name': name, 'dept': dept, 'price': round(price, 2),
            'mrp': round(mrp, 2) if mrp and mrp > price else 0, 'size': pack_size(name, sold_by_kg),
            'img': img, 'kg': 1 if sold_by_kg else 0, 'storeCat': r.get('cat', ''), 'why': why,
        })

    # Same name under different codes (often different prices) confuses customers.
    by_name = {}
    for p in products:
        by_name.setdefault(p['name'].lower(), []).append(p)
    for same in by_name.values():
        if len(same) > 1:
            detail = '; '.join(f"code {p['code']} at {p['price']:g}" for p in same)
            issues.extend((p['code'], p['name'], 'Same name as another product', detail) for p in same)

    # Order within each department: products with photos first, then by name.
    order = {d: i for i, d in enumerate(DEPT_IDS)}
    products.sort(key=lambda p: (order[p['dept']], not p['img'], p['name'].lower()))
    used = [d for d in DEPARTMENTS if any(p['dept'] == d[0] for p in products)]
    used_ix = {d[0]: i for i, d in enumerate(used)}

    catalog = {
        'generated': date.today().isoformat(),
        'source': [p.name for p in args.files],
        'departments': [dict(zip(('id', 'name', 'short', 'emoji', 'tint'), d)) for d in used],
        'fields': ['code', 'name', 'department', 'price', 'mrp (0 = none)', 'size', 'image', 'soldByKg'],
        'products': [[p['code'], p['name'], used_ix[p['dept']], p['price'], p['mrp'], p['size'], p['img'], p['kg']]
                     for p in products],
    }
    out = ROOT / 'data/products.js'
    out.write_text('// Generated by tools/build_products.py from the store spreadsheets. Do not edit by hand.\n'
                   '// Customer-facing fields only: no cost prices, GST, barcodes or stock levels.\n'
                   'window.KRIP_CATALOG = ' + json.dumps(catalog, ensure_ascii=False, separators=(',', ':')) + ';\n',
                   encoding='utf-8')

    if args.report:
        with args.report.open('w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            w.writerow(['Product code', 'Product name', 'Issue', 'Detail'])
            w.writerows(issues)
        sample = args.report.with_name(args.report.stem + '-departments.csv')
        with sample.open('w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            w.writerow(['code', 'department', 'Product name', 'Store category', 'Sorted by'])
            for p in products:
                w.writerow([p['code'], p['dept'], p['name'], p['storeCat'], p['why']])

    counts = Counter(p['dept'] for p in products)
    print(f"{len(products)} products from {len(merged)} rows ({len(merged) - len(products)} skipped); "
          f"{sum(1 for p in products if p['img'])} with images; {out.stat().st_size / 1e6:.2f} MB")
    print('sorted by:', dict(how))
    print('departments:', {d: counts[d] for d in DEPT_IDS if counts[d]})
    print('issues:', dict(Counter(i[2] for i in issues)))


if __name__ == '__main__':
    main()
