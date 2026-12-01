# KRIP — Quick Commerce

A fast, mobile-friendly quick-commerce storefront for Madhuram Super Market in Chennai, built with plain HTML, CSS and JavaScript. It has no build step and no runtime dependencies. The layout follows common quick-commerce apps: a delivery-time header, category tabs, a banner carousel, product rows and a slide-in cart.

## Features

- **Header:** delivery time and address, live search with rotating hints, account menu and cart badge
- **Home:** banner carousel, "Shop by category" tiles, a "Top deals" row and one product row per category
- **Category and search pages:** a grid you can sort by price or discount
- **Product cards:** real photos with an ADD button that turns into a − qty + counter
- **Delivery address:** a searchable list of 637 Chennai localities (also finds alternate names, e.g. "T Nagar"), or "Use my current location", plus house/street details
- **Cart:** one combined **Delivery charge** line (see below), savings banner, optional delivery-partner tip and bill summary
- **Login:** phone number → 4-digit OTP → name (first time only), then an account menu with My Orders, Saved Address and Log Out
- **Checkout:** asks you to log in and add an address, then places the order and shows animated tracking
- **My Orders:** past orders with a one-click **Reorder**
- **Phones:** a sticky "View cart" bar at the bottom of the screen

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

Pricing tests check `pricing.js` against the figures the spreadsheet calculated itself: all 637 localities, all 200 ward reference points and the Quote calculator. They need Node 20 or later and nothing else:

```bash
npm test
```

Browser checkout tests cover area search, the single delivery charge, login and placing an order. They need Playwright:

```bash
npm i -D playwright && npx playwright install chromium
```

```bash
npm run test:e2e
```

## Customize

- Products and categories are at the top of `app.js` (`PRODUCTS`, `CATEGORIES`). Each product's photo is `assets/products/<id>.jpg`. If a photo is missing, the product's emoji is shown instead.
- Colours are CSS variables at the top of `styles.css`.

## Credits

- **Product photos:** [Wikimedia Commons](https://commons.wikimedia.org/), under the licenses listed in [CREDITS.md](CREDITS.md) and under **Photo credits** in the site footer. Some licenses (CC BY, CC BY-SA) require attribution, so keep the credits. If you replace a photo, update `assets/products/credits.json` and run `python3 tools/build_credits.py`.
- **Area names and coordinates:** © OpenStreetMap contributors (ODbL 1.0). **Road distances:** OSRM. Both come via the delivery-estimates spreadsheet.
