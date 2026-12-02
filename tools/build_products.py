"""Build the storefront catalogue from the store's product spreadsheets.

    python3 tools/build_products.py private/Madhuram_Product_with_image_1.xlsx private/Product_with_image_2.xlsx \
        --report /tmp/catalogue-report.csv

Later files win for any value they fill in (here: image links). Writes data/products.js with ONLY the fields
customers may see: code, name, category, selling price, MRP, pack size, image link and whether it is sold by kg.
Cost price, GST, barcodes, PLU and reorder levels never leave the spreadsheet.

Categories: the 29 shop categories match the category pictures in assets/categories/ (one picture each).
Products are sorted by keyword/brand rules on the product name (the store's own categories are too mixed to show
customers), falling back to the store category. Fix any product in data/category-overrides.csv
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

# Home-page sections. Each category belongs to one.
GROUPS = [
    ('grocery', 'Grocery & Kitchen'),
    ('snacks', 'Snacks & Drinks'),
    ('beauty', 'Beauty & Personal Care'),
    ('household', 'Household Essentials'),
]

# id, name, short name (tabs and narrow spaces), group. The picture is assets/categories/<id>.webp.
DEPARTMENTS = [
    ('veg', 'Fresh Vegetables', 'Vegetables', 'grocery'),
    ('fruits', 'Fresh Fruits', 'Fruits', 'grocery'),
    ('exotics', 'Exotics & Premium', 'Exotics', 'grocery'),
    ('dairy', 'Dairy, Bread & Eggs', 'Dairy & Bread', 'grocery'),
    ('staples', 'Atta, Rice, Oil & Dals', 'Atta & Rice', 'grocery'),
    ('masala', 'Masala & Dry Fruits', 'Masala', 'grocery'),
    ('breakfast', 'Breakfast & Sauces', 'Breakfast', 'grocery'),
    ('packaged', 'Packaged Food', 'Packaged Food', 'grocery'),
    ('tea', 'Tea, Coffee & Health Drinks', 'Tea & Coffee', 'snacks'),
    ('icecream', 'Ice Creams & Desserts', 'Ice Creams', 'snacks'),
    ('drinks', 'Cold Drinks & Juices', 'Cold Drinks', 'snacks'),
    ('freshjuice', 'Fresh Juice & Snacks', 'Fresh Juice', 'snacks'),
    ('munchies', 'Munchies', 'Munchies', 'snacks'),
    ('biscuits', 'Biscuits & Cakes', 'Biscuits', 'snacks'),
    ('sweets', 'Chocolates & Sweets', 'Chocolates', 'snacks'),
    ('bath', 'Bath & Body', 'Bath & Body', 'beauty'),
    ('hair', 'Hair Care', 'Hair Care', 'beauty'),
    ('skin', 'Skin & Face Care', 'Skin Care', 'beauty'),
    ('oral', 'Oral Care', 'Oral Care', 'beauty'),
    ('fragrance', 'Fragrances & Deos', 'Deos', 'beauty'),
    ('grooming', 'Shaving & Grooming', 'Grooming', 'beauty'),
    ('baby', 'Baby Care', 'Baby Care', 'beauty'),
    ('health', 'Pharma & Wellness', 'Wellness', 'beauty'),
    ('cleaning', 'Cleaning Essentials', 'Cleaning', 'household'),
    ('laundry', 'Detergents & Laundry', 'Laundry', 'household'),
    ('fresheners', 'Fresheners & Repellents', 'Fresheners', 'household'),
    ('pooja', 'Pooja Needs', 'Pooja', 'household'),
    ('kitchen', 'Kitchen & Disposables', 'Kitchenware', 'household'),
    ('kids', 'Toys, Kids & Stationery', 'Kids', 'household'),
]
DEPT_IDS = [d[0] for d in DEPARTMENTS]
UNSORTED = 'packaged'  # where products land when nothing else matches (reported for review)


def words(*alternatives):
    return re.compile(r' (?:' + '|'.join(alternatives) + r') ')


# --- Fresh produce (the store's "Vegetables" category): vegetables, fruits or exotics ---
PRODUCE_OTHER = [
    ('dairy', words(r'eggs?')), ('staples', words('rice')), ('kitchen', words(r'plates?', r'cups?')),
    ('masala', words('honey')), ('packaged', words('itc')),
]
EXOTICS = words('avocado', r'butter ?fruit', r'kiwi(?: fruit)?', r'drag[ao]n(?: fruit)?', r'strawberr(?:y|ies)', r'blueberr(?:y|ies)',
                r'brocc?oli', 'brocli', 'lettuce', 'lettisce', 'iceberg', 'zucchini', 'sukkuni', r'red cabb\w*',
                r'(?:red|yellow) capsicum', r'mushrooms?', 'baby corn', r'cherry(?: fruit)?', 'manghustan', 'mangosteen',
                r'star f\w*', r'us orange', r'usa? (?:grapes|pears|apples?)', r'washingtone? apple', r'royal ?gala(?: apple)?',
                r'fuji apple', r'golden pears?')
FRUITS = words(r'(?<!chill )(?<!chili )(?<!chille )apples?', r'(?:banana|bannana)(?! (?:flower|leaf|steem|stem))',
               r'(?<!raw )(?<!vadu )mango(?! raw)', 'banganapalli', 'neelami', 'senthuram', 'javathu mango', r'grapes',
               r'pears?', r'plums?', r'oranges?', 'guava(?: fruit)?', 'litchi', r'papp?aya', 'pineapple',
               r'pom[aeo]g?granate?\w*', r'sapp?ott?a', r'(?<!raw )jack ?fruit', r'water ?melon', r'musk ?melon', r'kirni',
               r'kiran red', r'sweet ?lime', r'naval ?pazham', r'goose ?(?:peary|berry)', r'fig fruit', r'sugar ?cane')


def classify_produce(n):
    for dept, rx in PRODUCE_OTHER:
        if rx.search(n):
            return dept
    if EXOTICS.search(n):
        return 'exotics'
    if FRUITS.search(n):
        return 'fruits'
    return 'veg'


# --- Fresh juice and snack counter: made in the shop, so the name has no size, price or brand ---
COUNTER = words(r'juices?', r'milk ?shakes?', r'shakes?', 'lassi', 'mojito', 'fresh lime', r'burgers?', r'sandwich(?:es)?',
                'falooda', r'samosas?', r'puffs?', r'omlet\w*', r'omelet+e?s?')
PACKAGED_BRANDS = {'amul', 'mm', 'cavins', 'cavin', 'real', 'tw', 'b', 'frt', 'brit', 'bri', 'cdm', 'rc', 'dm', 'veeba', 'sf',
                   'knorr', 'knoor', 'mag', 'maggi', 'nes', 'kissan', 'sunfeast', 'tropicana', 'paper', 'maaza', 'frooti',
                   'appy', 'hersheys', 'hershey', 'keventers', 'epigamia', 'milky', 'dabur', 'kv', 'corn', 'h'}


def is_counter_item(raw, n):
    return not re.search(r'\d', raw) and n.split()[0] not in PACKAGED_BRANDS and bool(COUNTER.search(n))


# Order matters: the first matching rule wins, so names with misleading words are handled first
# (e.g. "Tiger Balm" before Britannia Tiger biscuits, "Dairy Milk" before milk, "ice cream" before face cream).
RULES = [
    ('icecream', words(r'ice ?cream\w*', 'kulfi', 'cornetto', 'arun', 'arum', 'ibaco', 'kwality', 'kw', 'walls', 'havmor', 'cassata',
                       'sundae', r'falooda(?: mix)?', r'custar\w*(?<!custard apple)', r'custard(?! apple)', 'pudding', 'kheer', r'payasam mix', r'tutti ?fru[i]?tti')),
    ('baby', words(r'diapers?', r'mamy ?poko', 'mpp', 'pampers', 'pamp', 'huggies', 'libero', 'baby', 'cerelac', 'lactogen',
                   'nan pro', 'lacto', 'farex', 'gripe', 'feeding bottle', 'nipple', 'morisons', r'johnson\w*', 'himalaya baby')),
    ('grooming', words(r'razors?', r'blades?', r'gill?ett?e', 'gill', r'7 ?o ?clock', 'laser', 'wilkinson', 'smx', r'super ?max',
                       'topaz', 'venus', r'shav\w*', r'after ?shave', 'old spice', r'vi ?john', 'trimmer')),
    ('health', words(r'(?:tiger )?balm', 'amrutanjan', 'amur', 'zandu', 'iodex', 'moov', 'vicks', 'volini', 'savlon',
                     r'dettol (?:antiseptic|liquid)', 'antiseptic', r'chy\w*', 'omum', 'mint oil', r'band ?aid', 'hansaplast', 'eno',
                     'digene', 'crocin', 'dolo', 'electral', r'saniti[sz]er', r'chy[a]?wanprash', 'ointment', r'cough \w*', 'syrup',
                     r'tablets?', r'capsules?', 'pain', 'relief', 'bandage', 'thermometer', r'masks?', 'ors', r'reco ?lyte',
                     'neem oil', 'cotton roll', r'first ?aid', 'durex', 'manforce', r'kabasura\w*', 'kudineer', 'itch guard', r'condoms?', 'halls', 'strepsils', 'omwa', 'omam water')),
    ('fresheners', words(r'odonil\w*', 'odopic', 'aer', r'ambi ?pur', 'glade', 'room spray', r'room fresh\w*', r'fresheners?',
                         r'air fresh\w*', 'hit', 'baygon', 'mortein', r'all ?out', r'good ?knight', 'maxo', 'mosquito', r'coils?',
                         'cockroach', 'cock', r'repellents?', 'insect', 'naphthalene', r'nap(?:h)?th\w*', 'gk', 'gammazine', 'get out', r'mrt rat', r'la[kx]sh?man rekha', 'prm')),
    ('laundry', words('surf', 'suf', 'ariel', 'tide', 'rin', 'wheel', 'ghadi', 'henko', 'nirma', 'comfort', 'comport', 'ujala', 'robin',
                      r'detergent\w*', r'washing \w*', 'fabric', 'stain', 'safe wash', 'genteel', 'ezee', 'fena', 'sasa',
                      'mr white', 'starch', r'crisp (?:and |n )?shine', 'revive', 'bleach', 'liquid detergent')),
    ('cleaning', words('vim', 'pril', 'exo', 'harpic', 'harplc', 'lizol', 'domex', 'domax', 'colin', 'cif', r'dish ?wash\w*', 'floor',
                       'toilet', 'phenyl', r'scotch ?brite', r'scrub(?:ber)? pads?', 'scrub pan', r'scrubbers?', r'sponges?', r'brooms?', r'mops?',
                       r'cleaners?', 'cleaning', r'dust ?pan', 'mr muscle', 'harpi', r'sani ?fresh', r'gloves?', 'steel wool',
                       r'wipers?', r'dusters?', r'buckets?', r'mugs?', 'wonder fresh')),
    ('kitchen', words('garbage', r'bin ?bags?', r'tissues?', r'napkins?', 'foil', r'containers?', r'lunch ?box', r'water (?:jug|bottle)',
                      r'jugs?', r'(?:water )?pottles?', r'paper ?plates?', r'plates?', r'(?:paper|tea|plastic|disposable) cups?', r'straws', 'drinking straw', 'cling', 'j son (?:large|medium|small)', 'wrap',
                      'butter paper', r'zip ?lock', 'aluminium', 'kitchen', r'knife', 'peeler', r'lighters?', 'tumbler',
                      r'spoons?', r'forks?', r'trays?', 'storage', 'flask', 'tiffin', 'kadai', 'tawa', r'juece cups?')),
    ('oral', words(r'tooth ?paste', r'tooth ?brush', 'colgate', 'col', r'close ?up', 'clup', 'pepsodent', 'pepso', 'peps', 'pep',
                   'sensodyne', 'dabur red', 'red paste', 'red gel', 'meswak', 'babool', r'dant ?kanti', r'oral ?b', 'listerine',
                   r'mouth ?wash', 'plax', 'vajradanti', 'dr ?fresh', 'aquawhite', 'ob', 'brush', r'vicco(?! turmeric)')),
    ('packaged', words(r'noodles?', r'top ra[mn][ae]n', 'penne', 'fusilli', 'spaghetti', 'pasta', 'macaroni')),
    ('dairy', words(r'bread(?! halwa)', r'buns?', r'pav(?! bhaji)')),
    ('dairy', words('cheese', r'pan+eer', 'curd', 'lassi', r'butter ?milk', r'(?:fresh|whipping|full|dairy) cream',
                    r'milk powder', r'milk ?maide?', 'condensed', 'cooking butter')),
    ('bath', words('pads', 'sanitary', 'whisper', 'whis', 'whisp', 'stayfree', 'sofy', 'carefree')),  # before "SF" biscuits
    ('staples', words(r'(?:groundnut|sunflower|gingelly|sesame|coconut|cooking|refined|rice bran|mustard|palm|pomace) oil',
                      r'(?:ev |extra virgin |ex virgin |pure )?(?:olive|oilve|oliv) oil', r'ev olive', r'kf ev',
                      r'baking (?:soda|powder)')),
    ('breakfast', words(r'sau[cs]es?', 'ketchup', 'kechup', r'tom(?:ato)? ket\w*', r'(?<!jim )jam', r'(?<!lipton )honey(?! mittai)',
                        r'spreads?', 'peanut butter', 'nutella', r'mayo\w*', r'vin[e]?gar', r'vingar', r'pickles?', 'thokku',
                        'oorugai', 'achar', 'kissan', 'schezwan', r'tomato puree', 'puree', 'chutney', r'olives?',
                        r'mag h s', r'hot (?:and |n )?sweet')),
    ('sweets', words(r'chocolates?', 'choclate', 'cdm', r'dairy ?milk', 'dm', 'silk', r'5 ?star', 'five star', 'perk',
                     r'kit ?kat', 'munch', r'milky ?bar', 'bournville', 'gems', r'eclairs?', 'choclairs', 'coclairs', 'chciairs',
                     'toffee', r'cand(?:y|ies)', 'candyman', 'lollipop', 'lolly', 'kopiko', 'pulse', 'alpenliebe', 'mentos',
                     r'tic ?tac', 'polo', r'ce[n]?t(?:er|re) fresh', r'(?:chewing|bubble) gum', 'boomer', r'jell(?:y|ies)',
                     r'jelimals', 'jujubee', 'orbit', 'skittles', r'm m', 'galaxy', r'bar ?one', 'fuse', 'family pack', 'halwa',
                     r'mysore ?pak', r'lad+o?u', 'ladoo', 'jamun', 'rasgulla', 'barfi', 'kaju katli', 'peda', r'soan pap[a]?di',
                     'mithai', 'mittai', r'kadalai mittai', 'snickers', 'kinder', 'kin joy', 'fox s', 'cdms', 'dms',
                     r'chupa ?chups', r'bu[r]?fi', 'temptations', 'ferrero', 'cadbury', 'chikki', r'jaggery candy', 'milano', r'milk ?k[h]?ova', 'kova', r'soan\w*', 'doublemint', r'rasog[ou]l+a')),
    ('biscuits', words(r'biscuits?', r'cookies?', r'crackers?', r'mar(?:ie|i)', 'oreo', 'bourbon', r'good ?day', 'parle', 'bri',
                       'britannia', r'sun ?feast', 'sf', 'tiger', 'bikis', 'monaco', 'krackjack', r'hide ?(?:and |n )?seek',
                       r'jim ?jam', '50 50', 'little hearts', r'nutri ?(?:choice|crunch)', 'unibic', 'mcvities', 'elbo',
                       r'mac[a]?r[o]{1,2}ns?', 'rusk', 'toast', r'cakes?', r'muffins?', 'britanna', r'bour ?bon', 'brit',
                       r'milk ?bikis', 'chocobakes', 'winkies', 'dream cream', 'dark fantasy', r'mom ?s magic', 'treat', 'nice',
                       r'brownies?', r'swiss rolls?', 'nabati', 'nutriyes', r'cup ?cakes?', 'wafer', r'choco ?pie')),
    ('hair', words(r'shampoos?', r'conditioners?', r'hair \w*', 'hair', 'sunsilk', r'clinic(?: plus)?', r'head (?:and )?shoulders',
                   'pantene', 'tresemme', 'chik', 'meera', 'indulekha', 'karthika', 'parachute', 'vvd', r'almond (?:oil|drops)',
                   'navratna', r'kesh ?king', r'combs?', 'henna', 'mehandi', 'indica', 'godrej expert', 'castor', 'shikakai',
                   'dye', 'bajaj', 'dabur amla', 'vatika', r'(?<!mag )h s', 'tre', 'intense repair',
                   r'coc(?:onut)? oil')),
    ('fragrance', words(r'deo\w*', 'deodorant', r'body ?spray', r'perfumes?', 'attar', 'scent', 'fogg', 'wild stone', 'axe',
                        'engage', 'eng', 'denver', 'set wet', r'park av\w*', 'kamasutra', 'ks', 'secret temptation')),
    ('bath', words(r'soaps?', 'lux', r'life ?bu?oy', 'lifebouy', 'santoor', 'hamam', 'cinthol', 'medimix', 'pears', 'dove',
                   'mysore sandal', 'margo', 'liril', 'rexona', 'fiama', 'godrej no', 'vivel', 'whisper', 'whis', 'stayfree',
                   'sofy', 'carefree', 'sanitary', 'pads', r'body ?wash', r'shower', r'hand ?wash', 'hw', 'talc', 'cuticura',
                   'yardley', 'dermicool', r'prickly \w*', 'nycil', 'cotton buds', 'loofah', 'gokul', 'bath', 'satin care', 'dettol', 'detto', 'det',
                   r'dermi ?cool', 'spinz')),
    ('skin', words(r'fair (?:and )?lovely', r'glow (?:and )?lovely', 'f l', 'ponds', 'pds', 'vaseline', 'himalaya', 'garnier',
                   'lakme', r'face ?\w*', r'creams?', r'lotions?', 'scrub', 'serum', r'sun ?screen', r'nail \w*', r'lip(?!ton)\w*',
                   'kajal', 'eyetex', 'boroplus', 'boroline', 'nivea', 'olay', r'moisturi\w*', 'petroleum jelly', 'kumkumadi',
                   'pbb', 'vicco', 'fal', 'ey', 'niv', 'vas', 'veet', r'bleach\w*')),
    ('pooja', words(r'samb[iu]?rani', r'agarbat\w*', 'incense', 'dhoop', 'camphor', r'karp[ou]{1,2}ram', 'kar', 'ambika',
                    'cycle', r'candles?', r'dh?eepam', r'vil[al]kku', 'vizhakku', r'kum?kum\w*', 'kungumam', r'vib[h]?[uo]+thi',
                    'thiruneer', 'pooja', 'puja', 'thiri', 'wick', r'match ?box', r'match(?:es)?', r'das[a]?angam',
                    'sandal', 'chandan', 'rose water', 'lamp', 'hawan', 'kalasam', 'javathu', 'annachi poo', r'sai bhajan',
                    'sai bha', 'manjal pottu')),
    ('kids', words(r'pencils?', r'pens?', r'note ?books?', r'line note', 'eraser', 'sharpener', 'scale', r'cr[ao]yons',
                   r'col(?:ou)?r pencils?', 'sketch', r'markers?', 'stapler', 'glue', 'fevicol', 'fevistick', 'tape', 'cello',
                   r'oil pastels?', r'pastels?', 'chart', 'exam pad', 'geometry', 'camlin', 'natraj', 'classmate', 'clas', 'class',
                   'graph', 'ink', r'scr?o?ap ?book', r'toys?', r'balloons?', r'dolls?', r'puzzles?', r'kites?', 'whistle',
                   r'bubbles? (?:gun|toy)', 'water gun')),
    ('munchies', words(r'chips?', 'lays', 'kurkure', 'bingo', 'pringles', 'doritos', 'namkeen', 'mixture', r'muruk+u(?! (?:flour|maavu|mix|podi))', 'thattai',
                       'seedai', 'pakoda', 'bhujia', 'haldiram', 'bikaji', 'sev', 'peanuts', 'popcorn', 'nachos', r'puffs?',
                       r'wafers?', 'waffers', r'snacks?', r'th?attai', 'kurkaure', 'crispello', 'act ii', 'pori', 'pani puri',
                       'kovilpatti', 'boondhi', 'boondi', r'kara \w*', 'too yumm', 'crax', 'cheetos', 'uncle chips', 'balaji',
                       'yellow diamond', 'tasties', 'time pass', 'rippee', 'fried gn', r'cbv \w*', 'cbv', 'kachori',
                       'banana chips', 'peanut', 'chakli', 'ribbon pakoda', 'masala kadalai', 'kadalai', r'pani poo?ri(?! masala)')),
    ('tea', words('tea', 'chai', r'cof+ee', 'cofy', 'bru', 'nescafe', 'leo', r'narasu\w*', 'cothas', 'sunrise', 'sunrice',
                  'chicory', 'horlicks', 'hor', 'boost', 'complan', 'comp', r'bourn ?vita', 'milo', 'pediasure', 'protinex',
                  'ensure', 'ens', 'maltova', '3 roses', 'three roses', 'red label', r'red lab[le]+', 'taj mahal', 'lipton',
                  'tetley', 'tet', 'chakra', r'kan+an devan', 'dust', 'avt', 'levista', 'complain', 'tata kd', 'kapi',
                  'nestea', r'tata (?:tea|cg|gold|agni|premium)', r'health ?mix', 'sathu maavu', 'manna hm', r'manna \(?hm',
                  'davidoff', 'continental', 'filter', 'nes classic', r'nes \w+ 3 in 1', 'cocoa', 'coco powder', 'drinking chocolate',
                  'glucovita', 'bournvita')),
    ('packaged', words(r'noodles?', 'nood', 'maggi', r'yippe+', r'ra[mn]en', 'raman', 'pasta', 'macaroni', 'vermicelli', 'vermi',
                       'semiya', 'seviyan', r'soups?', 'knorr', 'knoor', 'ready mix', 'instant', 'rtc', 'ready to (?:cook|eat)',
                       'nuggets', 'frozen', 'fries', 'patty', 'sausage', 'mccain', 'mc', r'mc (?:french|super)', r'chap+at+hi',
                       'paratha', r'verm\w*', 'bambino', 'bombino', r'app?alams?', 'papad', r'pappadam', 'papadam', 'fryums',
                       'frymes', 'vadagam', r'vad[a]?am', 'vathal', r'cook ?pa?st\w*', 'baked beans', 'ching s', r'pizza \w*',
                       r'gulab jamun mix', r'(?:bajji|bonda|pakoda) (?:mix|powder|bm)', 'cup noodler')),
    ('breakfast', words(r'oats?', 'oots', r'corn ?flakes', r'kel+o?g+\w*', 'kell', 'muesli', 'chocos', 'flakes', r'cereals?',
                        'cere', 'quaker', 'quak', 'granola', 'fillows', r'batters?', 'puttu', 'idiyappam', 'appam', 'upma', r'idl[iy] mix',
                        r'dosai? mix', r'rava idl[iy]', 'pancake', 'poha mix', r'bread crumbs?')),
    ('staples', words(r'(?:table |iodi[sz]ed |rock )?salt')),
    ('masala', words(r'mas+ala', 'masla', 'masl', r'spices?', 'turmeric', 'manjal', r'chill?[iy]', 'chili', 'mirchi', 'coriander',
                     'coriadder', 'dhania', 'daniya', 'malli', 'pepper', 'milagu', 'jeera', 'cumin', 'seeragam', 'mustard', 'kadugu',
                     'fenugreek', 'vendhayam', 'hing', 'asafoetida', 'aafoetida', 'perungayam', 'kayam', 'cardamom', 'elaichi',
                     'eilachi', 'elakkai', 'clove', 'cinnamon', 'chinnamon', 'pattai', 'bay leaf', 'star anise', 'saunf', 'fennel',
                     'fennal', 'sombu', 'garam', 'sambar', 'rasam', 'biryani', 'bry', r'kul[az]*h?ambu', 'puliyogare', 'puliogare',
                     'puli', 'tamarind', 'temrind', 'ginger garlic', 'paste', 'aachi', 'aa', 'sakthi', 'eastern', 'everest',
                     'catch', 'mdh', 'mtr', 'ashok', 'gits', r'mother ?s', 'maiyas', 'dates', 'dayes', 'kimia', 'khajur',
                     r'dry fruits?', r'dry ?grapes?', 'drygrape', 'cashew', 'kaju', r'almonds?', 'badam', r'pist(?:h)?a',
                     'pistachio', r'raisins?', r'kis[h]?mis[h]?', 'walnut', 'anjeer', r'figs?', 'apricot', 'dry mango',
                     r'dry amla', 'saffron', 'saff', 'lion', 'ever', 'masa', r'ha[n]?ey', r'dabur h\w*', 'ksn', 'sil', r'seeds?',
                     r'jathi\w*', 'pathiri', 'del monte', 'kesari', 'methi', r'til+', 'rushikaa', 'rushika', r'dry ?dates',
                     'omam', 'chukku', r'kasa ?kasa', 'oregano', 'mila', r'e(?: |-)?(?:meat|fsh|fish|chicken)', 'nl', 'gulkand',
                     'gulgand', 'flax', r'(?:dry )?ginger powder', 'sukku', r'kasuri ?methi', 'sambhar', 'vallnut', 'blueberry', 'date bites', 'farmley', r'pro (?:chinnamon|cinnamon|flax)')),
    ('drinks', words(r'juices?', r'drinks?', 'cola', 'coke', 'coca', 'pepsi', 'sprite', 'fanta', 'limca', r'thums ?up', r'7 ?up',
                     'mirinda', 'mountain dew', 'maaza', 'frooti', 'slice', 'appy', 'tropicana', 'paper boat', r'red ?bull',
                     'monster', 'sting', 'energy', 'soda', 'water', 'bisleri', 'aquafina', 'kinley', r'milk ?shake', 'shake',
                     'lime', 'lemon', r'jal ?[jg]eera', 'rasna', 'tang', r'glucon ?d', 'glucose', 'glu', 'squash', 'sherbet',
                     r'sar[b]?bath', 'nannari', 'rose milk', 'badam milk', 'mint', 'tonic', 'smoothie', 'mojito', 'fruit nik',
                     'real', 'pulpy', r'rose ?milk\w*', 'tro', 'litchi', 'sportz', 'bovonto', 'gold spot', 'kalimark',
                     r'minut+e? maid', 'b natural', 'goli soda', 'frutee', 'fizz', 'campa', 'without ice', r'cavins? (?!cooking)\w*',
                     'naturo', 'nimbooz')),
    ('staples', words('atta', 'aata', 'maida', r'rava\w*', 'sooji', 'suji', 'semolina', r'flours?', 'besan', r'maav\w*',
                      'rice', 'arisi', 'basmati', 'ponni', 'dubar', 'india gate', 'ig', 'sona', 'masoori', 'samba', 'seeraga',
                      r'idl[iy] rice', 'boiled', 'raw rice', 'dal', 'dhal', 'daal', 'paruppu', r'gr[ae]m', 'garm', r'chan+a',
                      r'chen+a', 'moong', 'mung', r'ur[ai]d', 'toor', 'thoor', 'tur', 'masoor', 'rajma', 'kabuli', r'pe?ies[e]?',
                      'peas', 'lobia', 'karamani', 'kollu', 'pulses', 'sugar', 'jaggery', 'vellam', 'sakkarai', 'karupatti',
                      'karuppatti', 'kalkand', 'salt', 'uppu', 'oil', 'ennai', 'sunflower', 'groundnut', 'gingelly', 'sesame',
                      'nallennai', 'fortune', r'gold ?winner', 'gw', 'idhayam', 'sunpure', 'saffola', 'dhara', 'freedom',
                      'sundrop', 'ghee', 'gee', 'vanaspati', 'dalda', r'millets?', 'ragi', 'kambu', 'varagu', 'samai', 'thinai',
                      'kuthiraivali', 'jowar', 'cholam', 'poha', 'aval', 'javarisi', 'sago', 'sabudana', 'tapico', 'tapioca',
                      'pills', 'pillsbury', 'pilsbuly', r'aa?shirvaa?d', 'aashir', 'aash', 'annapoorna', 'corn flour', 'baking',
                      'yeast', 'soya', 'meal maker', 'matta', 'orid', r'dh?all?', 'wheat', r'bee?ns', 'gelatin', 'citric',
                      r'jagg[ae]r+y', 'pagu', r'sa+mai', 'coconut', 'nirapara', 'manna', 'daliya', 'dalia', 'nalaas', 'mantra', 'kpl', 'vvs',
                      'svs', 'thangam', 'porna', 'sunland', 'priya', 'double deer', 'unity', 'concord')),
    ('dairy', words('milk', 'curd', 'dahi', r'yog[h]?urt', r'pan+eer', 'cheese', 'butter', 'cream', r'kh[o]?va', 'khoa',
                    'lassi', 'butter milk', 'buttermilk', 'aavin', 'arokya', 'hatsun', 'heritage', 'amul', 'milky mist',
                    'mm', 'nandini', r'eggs?')),
]

# Used when no rule matches. The store's categories are mixed, so only the clear ones are used.
FALLBACK = {
    'Cleaning Items': 'cleaning', 'Washing Powder': 'laundry', 'Room Spray': 'fresheners', 'Spray Items': 'fresheners',
    'Glass Cleaner': 'cleaning', 'Match Box': 'pooja', 'Medicines': 'health', 'Baby Items': 'baby', 'Biscuits': 'biscuits',
    'Dates': 'masala', 'Paste Items': 'oral', 'Tooth Brush': 'oral', 'Mouth Wash': 'oral',
    'Tea Powder': 'tea', 'Coffee Powder': 'tea', 'Green Tea': 'tea', 'Horlicks': 'tea', 'Complan': 'tea', 'Boost': 'tea',
    'Blades': 'grooming', 'Razor': 'grooming', 'Shave Lotion': 'grooming', 'Shaving lotion': 'grooming',
    'Shaving Items': 'grooming', 'Shaving Cream': 'grooming', 'Shave Brush': 'grooming',
    'Soap Items': 'bath', 'Talc Powder': 'bath', 'Body Wash': 'bath', 'Hand Wash': 'bath', 'Body Spray': 'fragrance',
    'Shampoo': 'hair', 'Shampoo Items': 'hair', 'Hair Oil': 'hair',
    'Face Cream': 'skin', 'Face wash': 'skin', 'Face Wash': 'skin', 'Face Splash': 'skin', 'Lip Care': 'skin',
    'Flour Items': 'staples', 'Childrens Items': 'kids', 'Food Items': 'packaged',
}
PRODUCE = 'Vegetables'  # store category that is all fresh produce (plus a few eggs and plates)
MAX_MRP_RATIO = 2.5  # a bigger gap than this (over 60% off) is treated as a typo in the MRP
NOT_FOR_SALE = re.compile(r'^\s*(?:carry ?bag|parcel\b)', re.I)  # billing-counter lines, not products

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
    n = norm(name)
    if store_cat == PRODUCE:
        return classify_produce(n), 'store category'
    if is_counter_item(name, n):
        return 'freshjuice', 'name rule'
    for dept, rx in RULES:
        if rx.search(n):
            return dept, 'name rule'
    if store_cat in FALLBACK and FALLBACK[store_cat] != UNSORTED:
        return FALLBACK[store_cat], 'store category'
    return UNSORTED, 'unsorted'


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
        if mrp and mrp > price * MAX_MRP_RATIO:
            issues.append((code, name, 'MRP ignored: more than 2.5x the selling price (typo?)', f'price {price:g}, MRP {mrp:g}'))
            mrp = None
        sold_by_kg = str(r.get('unit', '')).lower() == 'kg'
        if code in overrides:
            dept, why = overrides[code], 'override'
        else:
            dept, why = classify(name, r.get('cat', ''))
        how[why] += 1
        if why == 'unsorted':
            issues.append((code, name, 'Put in "Packaged Food" (no rule matched)', f"store category: {r.get('cat', '')}"))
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

    # Order within each category: products with photos first, then by name.
    order = {d: i for i, d in enumerate(DEPT_IDS)}
    products.sort(key=lambda p: (order[p['dept']], not p['img'], p['name'].lower()))
    used = [d for d in DEPARTMENTS if any(p['dept'] == d[0] for p in products)]
    used_ix = {d[0]: i for i, d in enumerate(used)}
    for d in used:
        if not (ROOT / f'assets/categories/{d[0]}.webp').exists():
            raise SystemExit(f'Missing picture for category {d[0]}: assets/categories/{d[0]}.webp')

    catalog = {
        'generated': date.today().isoformat(),
        'source': [p.name for p in args.files],
        'groups': [{'id': g, 'name': name} for g, name in GROUPS],
        'departments': [{'id': i, 'name': name, 'short': short, 'group': group, 'img': f'assets/categories/{i}.webp'}
                        for i, name, short, group in used],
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
    print('categories:', {d: counts[d] for d in DEPT_IDS if counts[d]})
    print('issues:', dict(Counter(i[2] for i in issues)))


if __name__ == '__main__':
    main()
