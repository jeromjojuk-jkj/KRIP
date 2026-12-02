# KRIP — Quick Commerce

A quick-commerce shop for Madhuram Super Market in Chennai. It has:
- a mobile-friendly **storefront**
- a **staff dashboard** for the shopkeeper and the owner
- a small **Node.js server** behind them that handles delivery charges, orders, online payment (Razorpay), Shiprocket Quick dispatch and tracking

There are no npm dependencies and no build step. The storefront is green and white and follows the quick-commerce home-screen pattern: a delivery-time header, section tabs, featured tiles, picture grids for every category, product rows, a free-delivery bar and a bottom navigation bar on phones. Light 3D motion (see [Design rules](#design-rules)) is switched off for people whose device asks for reduced motion.

## Features

- **Header:** "Madhuram in 15 minutes" with the delivery area and address, a search box with rotating hints and voice search (where the browser supports it), the account button and, on computers, the cart button. On phones the top part scrolls away and the search bar stays.
- **Section tabs:** All, Grocery, Snacks & Drinks, Beauty & Care and Household. Each one switches the whole home page to that section.
- **Home:**
  - featured tiles
  - top picks (four product photos per category)
  - a themed banner (for example "South Indian Kitchen")
  - "Deals right now", worked out from the real MRPs
  - a picture grid for every category
  - a "Top deals" row and one product row per category
- **Category pages:** a side rail with the pictures of the other categories in the same section, and a grid you can sort by price or discount. Search covers the whole shop.
- **Catalogue:** about 6,100 products from the store's own product list, sorted into **29 categories, each with its own picture**. Loose fruit and vegetables are sold by weight, 250 g at a time.
- **Product cards:** an ADD button on the photo that flips into a − qty + counter, pack size and category chips, the delivery time, and price with MRP and discount. Category and search pages show 48 products at a time, with a "Show more" button.
- **Free-delivery bar:** when the owner sets a free-delivery amount, a bar above the bottom navigation counts down ("Add ₹40 more for FREE delivery"). Tapping it explains the rule.
- **Bottom navigation (phones):** Home, Order again, Categories and Offers.
- **Automatic address detection:** on the first visit, the shop asks for the customer's location and does the rest:
  - picks the nearest of 637 Chennai localities
  - looks up the street and PIN code (OpenStreetMap)
  - leaves the customer to add only their house / flat number

  Customers can also search areas by name, including alternate names such as "T Nagar".
- **Cart:** one combined **Delivery charge** line (see below), worked out by the server, plus a savings banner, an optional delivery-partner tip and a bill summary
- **Payment:** online (UPI, cards, net banking through Razorpay) or **cash on delivery**. A failed or cancelled online payment can be retried from the order.
- **Login:** phone number → 4-digit OTP → name (first time only), then an account menu with My Orders, Saved Address and Log Out
- **Live tracking:** order placed → packed → rider booked → rider on the way to the shop → on the way to you → delivered, with the rider's name and phone and Shiprocket's tracking link when available
- **My Orders:** orders placed on this device, with **Track** and one-click **Reorder**
- **Staff dashboard** (`/admin`): see [Staff dashboard](#staff-dashboard)
- **Phones:** a floating "View cart" button at the bottom of the screen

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
- products that no rule matched (they go to "Packaged Food")
- MRPs more than 2.5 times the selling price (treated as typos and not shown)
- a second file showing which category each product was put in

### Categories

The store's own categories are too mixed to show customers ("Flour Items" contains pencils and water jugs), so products are sorted by keyword and brand rules on the product name. When no rule matches, the store category decides; anything still unsorted goes to **Packaged Food** and is listed in the report.

There are 29 categories in four home-page sections. Each has a picture in `assets/categories/<id>.webp`:

| Section | Category ids |
| --- | --- |
| Grocery & Kitchen | `veg`, `fruits`, `exotics`, `dairy`, `staples`, `masala`, `breakfast`, `packaged` |
| Snacks & Drinks | `tea`, `icecream`, `drinks`, `freshjuice`, `munchies`, `biscuits`, `sweets` |
| Beauty & Personal Care | `bath`, `hair`, `skin`, `oral`, `fragrance`, `grooming`, `baby`, `health` |
| Household Essentials | `cleaning`, `laundry`, `fresheners`, `pooja`, `kitchen`, `kids` |

Fresh produce (the store's "Vegetables" category) is split into vegetables, fruits and exotics. Juices, shakes, burgers and sandwiches with no size or brand in their name are the shop's own counter items, so they go to **Fresh Juice & Snacks**.

To move a product, add a line to `data/category-overrides.csv` and re-run the builder.

```csv
code,department
10002,hair
```

### Product images

Images are loaded from the links in the spreadsheet. Most are hosted on other shops' websites (BigBasket, Blinkit, pharmacy sites and others), which can change or block them at any time, and the store may not have the right to use them.

For a live store, use manufacturer images or your own photos and host them yourself. When an image fails to load, a neutral placeholder is shown instead.

## Delivery pricing

Pricing follows `data/Chennai_Delivery_Estimates.xlsx`, and is implemented in `pricing.js`. It runs **on the server**, so customers' browsers never receive the store fee or courier costs:

| Part | Rule |
|---|---|
| Courier cost | road km from the shop × **₹10/km** (Shiprocket Quick bike rate), or a known courier minimum if higher |
| Store fee | **₹20** per paid delivery |
| **Delivery charge (what the customer sees)** | courier cost + store fee, shown as **one line**. The store fee is never shown separately. |
| Free delivery | off by default. The owner sets a threshold in **Settings**. When the item total reaches it (exact match counts), the delivery charge is ₹0, store fee included. |
| Delivery time | about 10 min packing + 3 min per road km, rounded up to 5 min (an assumption, not a courier promise) |

Example: Porur is 4.31 road km away, so ₹43.10 + ₹20 = **₹63.10** delivery charge.

The area distances are **planning estimates**. As the spreadsheet notes, the final charge should come from a live Shiprocket Quick quote. Switch that on in **Settings**, and the live fare replaces the distance estimate (see [Shiprocket Quick](#shiprocket-quick)).

### Updating areas or prices

Edit `data/Chennai_Delivery_Estimates.xlsx`, then regenerate the app data and test fixtures (needs `pip install openpyxl`):

```bash
python3 tools/build_areas.py
```

## Running the shop

Needs Node.js 20 or later. With no settings, the server runs in **test mode**: online payments use a test gateway (no money moves) and a simulated rider moves through the delivery stages.

```bash
npm start
```

Open http://localhost:8080 for the shop and http://localhost:8080/admin for staff. On the first start the server prints an owner and a shopkeeper password, unless you set `KRIP_OWNER_PASSWORD` and `KRIP_SHOP_PASSWORD`; change them in **Settings**.

All settings are environment variables; see [.env.example](.env.example). Orders and settings are saved in `var/krip-db.json`, which git ignores. Back it up.

The server only publishes the website files. Server code, tests, spreadsheets, the full delivery data (with the store fee), `private/`, `var/` and `.env` are never served.

## Staff dashboard

Sign in at `/admin` as **Shopkeeper** or **Owner**.

| Who | Can |
|---|---|
| Shopkeeper | See new orders (refreshed every 15 s), **Mark packed**, **Dispatch with Shiprocket Quick** (choose from live rider quotes, cheapest first), refresh tracking, **Mark delivered**, **Cash collected**, cancel (which also cancels the rider booking) |
| Owner | Everything above, plus **Settings**: free-delivery threshold, store fee, ₹/km, courier minimum, live Shiprocket quotes at checkout, pickup address and Shiprocket pickup-location name, and passwords. Also a **Report**: sales, delivery charges, courier costs, delivery margin and cash still to collect. Each order shows the delivery economics. |

Online orders can only be dispatched once the payment is confirmed.

## Shiprocket Quick

Dispatch books a bike rider through Shiprocket's API:
1. Sign in as the API user.
2. Ask for hyperlocal serviceability using the shop's and the customer's coordinates.
3. Create the order.
4. Assign the chosen rider (AWB).
5. Request pickup.

Tracking polls by AWB, and Shiprocket's webhook can push updates. All Shiprocket-specific fields live in `server/couriers.js`.

> **Before going live, verify the API details.** Shiprocket's API docs couldn't be reached while this was built, so the request and response fields follow Shiprocket's standard external API as mirrored by the open-source `shiprocket-gosdk`. The code is tested against a fake Shiprocket server built to those shapes, not against Shiprocket itself. Run the check below with your API user, then book one real test delivery.

```bash
SHIPROCKET_EMAIL=api-user@example.com SHIPROCKET_PASSWORD=... npm run check:shiprocket
```

The check signs in and lists the riders and fares for a test address. It never books anything.

Then set:
- `COURIER_PROVIDER=shiprocket`
- `SHIPROCKET_EMAIL` and `SHIPROCKET_PASSWORD`
- `SHIPROCKET_WEBHOOK_TOKEN`: set the same token on Shiprocket's webhook pointing to `/api/webhooks/shiprocket`
- the **pickup-location name** in Settings, exactly as it appears in your Shiprocket account

The customer's delivery charge uses the spreadsheet estimate unless the owner switches on **live Shiprocket fares at checkout**. The live fare then replaces the estimate; the ₹20 store fee is still added, and the free-delivery rule still applies.

## Payments

- **Online:** Razorpay. The server creates a Razorpay order, the customer pays in Razorpay Checkout, and the server checks Razorpay's signature before marking the order paid. The `/api/webhooks/razorpay` webhook (events `payment.captured` and `order.paid`) also confirms payments if the customer closes the page early. To go live, set:
  - `PAYMENT_PROVIDER=razorpay`
  - `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`
  - `RAZORPAY_WEBHOOK_SECRET`
- **Cash on delivery:** the rider collects the full total (items + delivery charge + tip); the shopkeeper marks **Cash collected**. With `PAYMENT_PROVIDER=none` the shop takes cash on delivery only.
- **Refunds:** paid orders that are cancelled are marked **Refund due**. Issue the refund from the Razorpay dashboard.

## Going live checklist

1. Set `NODE_ENV=production`. The server then refuses test payments and test couriers, turns off test controls and uses secure cookies.
2. Serve it over **HTTPS**, behind a host or reverse proxy. Behind a proxy, set `TRUST_PROXY=1` so rate limits apply per customer.
3. Set the Razorpay keys and webhook, check Shiprocket with `npm run check:shiprocket`, and set the Shiprocket settings above.
4. Set staff passwords, the shop phone and email, and the pickup-location name in **Settings**. Decide on the **courier minimum**: the spreadsheet's ₹10/km estimate makes very short trips cost less than a real rider.
5. Set `NOMINATIM_EMAIL`. OpenStreetMap's free address lookup allows about one request per second; for heavy traffic, switch to a paid geocoder.
6. **Customer login is still simulated:** the OTP is shown on screen. Add an SMS provider (e.g. MSG91 or Twilio) before launch. Orders are protected by a secret per-order link stored on the customer's device.
7. Replace product images that point to other shops' websites.

## Tests

```bash
npm test
```

`npm test` needs only Node and covers:
- **Checkout:** the store fee is never sent to customers, prices are checked on the server, the owner's free-delivery setting works, and bad input is rejected.
- **Payments:** Razorpay signatures and webhooks, retrying a payment, and cash on delivery.
- **Dispatch and tracking:** staff roles, booking a Shiprocket Quick rider, the rider's progress, Shiprocket webhooks, cancellation and the owner's report.
- **Live connections:** the real Shiprocket, Razorpay and OpenStreetMap code, run against local fake services.
- **Security:** private files and staff areas.
- **Data:** the catalogue, and delivery pricing checked against all 637 localities and 200 wards in the spreadsheet.

Browser tests run the whole journey against the server:
- address detection, a cash-on-delivery order, the shopkeeper's dispatch and tracking to the door
- online payment, including a cancelled payment paid later
- the owner's free-delivery setting reaching the cart
- area search when location is off
- the catalogue and the 29 category pictures
- the home screen: section tabs, featured tiles, the free-delivery bar and the bottom navigation
- the phone layout

They need Playwright:

```bash
npm i -D playwright && npx playwright install chromium
```

```bash
npm run test:e2e
```

## Design rules

Keep to these when changing the interface:

- **Colour:** green and white. The brand green `--brand` (#0a7f3f) is used for actions, prices on offer and the current selection; the header is a darker green gradient that keeps white text above 4.5:1. Featured tiles and deal cards use shades of the same green. Red and amber only carry meaning (errors, warnings).
- **Type:** Plus Jakarta Sans (served from `assets/fonts`, including the ₹ sign), with tabular figures for prices.
- **Icons:** one line-icon set (`icons.js`). Never use emoji as icons. Category pictures live in `assets/categories`.
- **Shape:** rounded cards (10–20px). Shadows only on things that float or lift: cards being tilted, the cart panel, dialogs, menus and the bottom bar.
- **3D motion (`motion.js`):**
  - a short opening animation, once per visit, that can be skipped with a tap or key
  - tilt toward the pointer on tiles and cards
  - a 3D carousel on phones
  - sections that swing into view as you scroll
  - the ADD button flipping into the counter, and the product's picture flying into the cart
  - a 3D tick and confetti when an order is placed

  All of it is decoration, and it is turned off when the device asks for reduced motion.
- **Content:** real data only: real products and counts, discounts worked out from the store's MRPs, plain factual copy, no invented claims (no ratings or "bestseller" labels). When a product image is missing or fails, a neutral placeholder is shown.
- **States:** visible keyboard focus, loading text, disabled and error states. Colour contrast meets WCAG AA (4.5:1).

## Customize

- **Products:** see [Product catalogue](#product-catalogue). Categories (names, short names, sections) are defined in `DEPARTMENTS` and `GROUPS` in `tools/build_products.py`; what the home page features for each section tab is in `HOME` and `THEMES` in `app.js`.
- Colours are CSS variables at the top of `styles.css`.

## Credits

- **Product images:** loaded from the links in the store's product list (see [Product images](#product-images)).
- **Area names and coordinates:** © OpenStreetMap contributors (ODbL 1.0). **Road distances:** OSRM. Both come via the delivery-estimates spreadsheet.
- **Category pictures:** Madhuram Super Market (`assets/categories`).
- **Typeface:** Plus Jakarta Sans, SIL Open Font License 1.1 (`assets/fonts/OFL.txt`).
