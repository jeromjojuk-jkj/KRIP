# KRIP — Quick Commerce

A fast, mobile-friendly quick-commerce storefront for Madhuram Super Market in Chennai, built with plain HTML, CSS and JavaScript. It has no build step and no runtime dependencies. The layout follows common quick-commerce apps: a delivery-time header, category tabs, a banner carousel, product rows and a slide-in cart.

## Features

- **Header:** delivery time and address, live search with rotating hints, account menu and cart badge
- **Home:** banner carousel, "Shop by category" tiles, a "Top deals" row and one product row per category
- **Category and search pages:** a grid you can sort by price or discount
- **Catalogue:** about 6,100 products from the store's own product list, sorted into 18 departments. Loose fruit and vegetables are sold by weight, 250 g at a time.
- **Product cards:** an ADD button that turns into a − qty + counter. Category and search pages show 48 products at a time, with a "Show more" button.
- **Delivery address:** a searchable list of 637 Chennai localities (also finds alternate names, e.g. "T Nagar"), or "Use my current location", plus house/street details
- **Cart:** one combined **Delivery charge** line (see below), savings banner, optional delivery-partner tip and bill summary
- **Login:** phone number → 4-digit OTP → name (first time only), then an account menu with My Orders, Saved Address and Log Out
- **Checkout:** asks you to log in and add an address, then places the order and shows animated tracking
- **My Orders:** past orders with a one-click **Reorder**
- **Phones:** a sticky "View cart" bar at the bottom of the screen

## Product catalogue

The products come from the store's spreadsheets (`Product code`, `Product name`, `Category`, `Unit`, `MRP`, `Selling price`, `Image URL`, …). `tools/build_products.py` turns them into `data/products.js`, which holds **only** what customers may see: code, name, department, selling price, MRP, pack size, image link and whether the item is sold by kg. **Cost price, GST, barcodes, PLU and reorder levels are never copied**, and a test checks this.

- **Keep the spreadsheets in `private/`.** Git ignores that folder. Never commit them or put them on a website: they contain cost prices.
- **Updating the catalogue:** export the spreadsheets again, put them in `private/`, then run the builder (needs `pip install openpyxl`). When a product appears in several files, later files win for any value they fill in, e.g. image links.

```bash
python3 tools/build_products.py private/Madhuram_Product_with_image_1.xlsx private/Product_with_image_2.xlsx --report catalogue-report.csv
```

The builder skips products with no selling price, and billing-counter lines such as "Carry Bag" and "Parcel Rs 5". The report lists those, plus:
- products priced above MRP
- products with no image
- products that went to "More Groceries"
- a second file showing which department each product was put in

### Departments

The store's own categories are too mixed to show customers ("Flour Items" contains pencils and water jugs), so products are sorted by keyword and brand rules on the product name. When no rule matches, the store category decides; anything still unsorted goes to **More Groceries**.

To move a product, add a line to `data/category-overrides.csv` and re-run the builder. Department ids: `fresh`, `dairy`, `staples`, `masala`, `snacks`, `sweets`, `tea`, `drinks`, `instant`, `personal`, `oral`, `grooming`, `baby`, `health`, `home`, `pooja`, `stationery`, `other`.

```csv
code,department
10002,personal
```

### Product images

Images are loaded from the links in the spreadsheet. Most are hosted on other shops' websites (BigBasket, Blinkit, pharmacy sites and others), which can change or block them at any time, and the store may not have the right to use them.

For a live store, use manufacturer images or your own photos and host them yourself. When an image fails to load, the department icon is shown instead.

## Delivery pricing

Pricing follows `data/Chennai_Delivery_Estimates.xlsx`, and is implemented in `pricing.js`:

| Part | Rule |
|---|---|
| Courier cost | road km from the shop × **₹10/km** (Shiprocket Quick bike rate), or a known courier minimum if higher |
| Store fee | **₹20** per paid delivery |
| **Delivery charge (what the customer sees)** | courier cost + store fee, shown as **one line**. The store fee is never shown separately. |
| Free delivery | off by default. When the owner sets a threshold and the item total reaches it (exact match counts), the delivery charge is ₹0, store fee included. |
| Delivery time | about 10 min packing + 3 min per road km, rounded up to 5 min (an assumption, not a courier promise) |

Example: Porur is 4.31 road km away, so ₹43.10 + ₹20 = **₹63.10** delivery charge.

The area distances are **planning estimates**. As the spreadsheet notes, the final charge should come from a live Shiprocket Quick quote; `pricing.js` already accepts one (`liveCourierQuote`), and that quote replaces the distance estimate.

### Updating areas or prices

Edit `data/Chennai_Delivery_Estimates.xlsx`, then regenerate the app data and test fixtures (needs `pip install openpyxl`):

```bash
python3 tools/build_areas.py
```

## Not built yet: Shiprocket Quick dispatch, owner settings, online payments

These are waiting for the integration spec (`Claude_Code_Shiprocket_Quick_Prompt.md`):

- **Owner settings:** the free-delivery threshold, store fee, ₹/km and courier minimum. The rules exist in `pricing.js`, but there's no settings screen yet.
- **Shopkeeper's "Dispatch with Shiprocket Quick" button**
- **Live quotes and tracking**
- **Online payment (UPI/cards) alongside cash on delivery**

They need a small backend, because courier and payment keys can't live in a web page.

## Important: this is still a front-end demo

- **Login is simulated.** No SMS is sent: the OTP is shown on screen. Accounts, the cart and orders are stored only in the visitor's browser (`localStorage`). Anyone can log in as any number, so this is **not** secure.
- **No payments are taken** and no real orders are placed.

## Run

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

Then visit http://localhost:8000.

## Tests

`npm test` runs two sets of checks. The catalogue tests confirm that `data/products.js` has only customer-facing fields and sellable products. The pricing tests check `pricing.js` against the figures the spreadsheet calculated itself: all 637 localities, all 200 ward reference points and the Quote calculator. They need Node 20 or later and nothing else:

```bash
npm test
```

Browser tests cover searching the real catalogue, buying vegetables by weight, area search, the single delivery charge, login and placing an order. They need Playwright:

```bash
npm i -D playwright && npx playwright install chromium
```

```bash
npm run test:e2e
```

## Customize

- **Products:** see [Product catalogue](#product-catalogue). Departments (names, icons, colours) are defined in `DEPARTMENTS` in `tools/build_products.py`.
- Colours are CSS variables at the top of `styles.css`.

## Credits

- **Banner photos:** [Wikimedia Commons](https://commons.wikimedia.org/), under the licenses listed in [CREDITS.md](CREDITS.md) and under **Photo credits** in the site footer. Some licenses (CC BY, CC BY-SA) require attribution, so keep the credits. If you replace a banner photo, update `assets/banners/credits.json` and run `python3 tools/build_credits.py`.
- **Product images:** loaded from the links in the store's product list (see [Product images](#product-images)).
- **Area names and coordinates:** © OpenStreetMap contributors (ODbL 1.0). **Road distances:** OSRM. Both come via the delivery-estimates spreadsheet.
