# KRIP — Quick Commerce

A quick-commerce shop for Kripfresh in Chennai. It is three websites, each on its own link, run by one small **Node.js server** with one database:

| Website | For | What it does |
| --- | --- | --- |
| **Shop** | customers | browse, cart, checkout, online payment or cash on delivery, live tracking |
| **Admin portal** | the owner | everything: orders, stock, vendor accounts and the links to share, prices and delivery settings, delivery report |
| **Seller portal** | sellers (one-time registration fee) and the shop staff | sellers: their products and their part of each order; staff: orders (pack, dispatch with Shiprocket Quick, track, cash collected) and stock |

The server handles delivery charges, orders, online payment (Razorpay), Shiprocket Quick dispatch and tracking. See [Deploy](#deploy) for putting the three links online.

There are no npm dependencies and no build step. The storefront is green and white and follows the quick-commerce home-screen pattern: a delivery-time header, section tabs, featured tiles, picture grids for every category, product rows, a free-delivery bar and a bottom navigation bar on phones. Light 3D motion (see [Design rules](#design-rules)) is switched off for people whose device asks for reduced motion.

## Features

- **Header:** "Kripfresh in 15 minutes" with the delivery area and address, a search box with rotating hints and voice search (where the browser supports it), the account button and, on computers, the cart button. On phones the top part scrolls away and the search bar stays.
- **Section tabs:** All, Grocery, Snacks & Drinks, Beauty & Care and Household. Each one switches the whole home page to that section.
- **Home:**
  - featured tiles
  - top picks (four product photos per category)
  - a themed banner (for example "South Indian Kitchen")
  - "Deals right now", worked out from the real MRPs
  - a picture grid for every category
  - a "Top deals" row and one product row per category
- **Category pages:** a side rail with the pictures of the other categories in the same section, and a grid you can sort by price or discount. Search covers the whole shop.
- **Products:** the shop opens with **161 demo products** across the **29 categories** (each category has its own picture). The admin and sellers change them from their own portals. Loose items are sold by weight, 250 g at a time.
- **Sellers:** anyone can register as a seller for a **one-time fee of ₹1,000**, paid online, with **0% commission** on sales. Each seller gets their own account: dashboard, products, orders, earnings and payouts, shop profile. The seller links appear **only in the footer**, in the **Get to Know Us** column (About Kripfresh, Contact, Sell on Kripfresh, Seller sign in). The rest of the shop is a normal shop and never names the seller.
- **Price, size and stock:** sellers edit their own products; the admin edits every product. Each product can have a **stock quantity**: it goes down with each order, comes back if the order is cancelled, and at 0 the product shows as out of stock. Customers cannot order more than is left.
- **Only products with a photo are shown:** a product with no photo is left out of the shop, and one whose photo does not load in the customer's browser is hidden there too. Add or fix the photo (Admin → Products → Edit) and it shows again. To delete them for good, press **Remove products without a photo** on the Products page (admin: every product; seller: their own). It loads each photo in your browser, lists the ones that are missing or broken, and deletes them once you confirm. Photos that are only slow to load are left alone.
- **Product page:** tap a product's name or photo to see every detail before buying: photo, price, MRP and savings, pack size, stock left, key features, description, brand, shelf life, country of origin, ingredients, manufacturer and who sells it (with their FSSAI licence), plus returns help and more items from the same category. Customers can add to cart from the page. Sellers and the admin fill the details in **Product details for customers** when adding or editing a product; fields left empty are simply not shown.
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
- **Out of stock:** items the shop marks out of stock show "Out of stock" instead of ADD, and orders with them are refused with a clear message
- **Delivery instructions and change for cash:** at checkout the customer can choose "Call when you arrive", "Leave at the door", "Leave with security" or "Don't ring the bell", add a short note for the rider, and (cash on delivery) say which note they will pay with. The portals show it on the order, including how much change the rider should carry.
- **Admin portal and seller portal:** separate links with separate sign-ins; see [Admin portal and seller portal](#admin-portal-and-seller-portal)
- **Phones:** a floating "View cart" button at the bottom of the screen

## Products and sellers

Products live in the database. `data/products.js` only names the 29 categories and four home-page sections; the server adds the products when it serves that file, so the shop and the portals always show what is listed right now.

**Demo products.** On the first start the server adds the 161 products in `data/demo-products.json` (up to 6 per category), sold by Kripfresh, with pictures linked from public grocery image hosts. They are added once: edit or delete them in the admin portal, and replace the pictures with your own photos before going live. Set `KRIP_DEMO_PRODUCTS=0` to start with an empty shop instead.

**How a seller joins.** In the shop footer, under **Get to Know Us**: **Sell on Kripfresh** opens the seller page (`/seller`): what selling on Kripfresh offers, the fee, how it works and common questions. **Register as a seller** and **Seller sign in** open the seller portal, which the shop itself carries at `/seller/portal/`, so these links work on any hosting, with or without a separate `VENDOR_HOST`.

1. **Register:** shop name, the seller's name, mobile number, email (optional), username and password, and a tick to agree to the fee.
2. **Pay the one-time registration fee (₹1,000)** online through Razorpay: UPI, card or net banking. The account is active as soon as the payment is confirmed (by the payment page, or by Razorpay's webhook if the seller closes the page early). Until then the seller can sign in but cannot list products.
3. **Add products** and start selling. There is **no commission**: sellers earn the full price of their items.

The owner sets the fee in **Settings → Sellers** (0 makes registration free). A seller who pays at the shop instead can be marked **Fee paid** (or **Waive fee**) in the admin portal.

**What a seller can do** (seller portal):
- **Home:** orders to prepare, orders today, sales this month, the balance due to them, products live and out of stock, a getting-started checklist, recent orders and low stock.
- **Products:** add a product with a **photo** (required), name, category, selling price, MRP, pack size and an optional **stock quantity**, or mark it as sold loose by the kg. Change any of these later, delete, or mark out of stock / back in stock. Up to 2,000 products per seller.
- **Orders:** orders that include their products, showing **only their own items**, the area and the order status, never the customer's phone or address. They pack their items and tap **Mark my items ready**.
- **Earnings:** earned (delivered orders, full price, 0% commission), on the way (not delivered yet), paid to them and balance due; every payout with its reference; sales by order.
- **Account:** shop name, contact, shop address and PIN, GSTIN and FSSAI numbers, payout details (UPI ID and/or bank account with IFSC), registration fee receipt, and changing their password.

**Photos.** The seller's photo is cleaned up in the browser before upload: a plain background becomes pure white and the product is centred on a white square with the same margin as every other product, so the shop looks like one tidy catalogue. If the background is busy, the seller is told how to take a better one. Tips are shown in the form: a full, sealed pack on a white sheet, daylight, label facing the camera, product filling most of the frame. Photos are stored in the database (up to 300 KB each, JPEG or WebP) and served by the shop.

**What the owner controls** (admin portal):
- **Products:** every product in the shop (demo, the shop's own and the sellers'), with search. **Add** products sold by Kripfresh, and **Edit** any product's photo, name, category, price, MRP, size and stock quantity, whoever listed it. Delete, or mark out of stock.
- **Sellers:** every seller with their contact and shop details, registration fee status, products, orders, earned, paid out and balance due, and where to pay them (UPI or bank). **Record payout** after paying a seller (it shows in their Earnings). **Mark fee paid** or **Waive fee** for a seller who paid another way. **Remove** signs them out and takes all their products off the shop.
- **Stock:** search any product (by name or seller) to mark it out of stock or **Remove** it from the shop.
- **Orders:** each line shows which seller it comes from and whether they marked it ready. The shop's own staff pack, dispatch and deliver the whole order as before.

### Categories

There are 29 categories in four home-page sections. Each has a picture in `assets/categories/<id>.webp`:

| Section | Category ids |
| --- | --- |
| Grocery & Kitchen | `veg`, `fruits`, `exotics`, `dairy`, `staples`, `masala`, `breakfast`, `packaged` |
| Snacks & Drinks | `tea`, `icecream`, `drinks`, `freshjuice`, `munchies`, `biscuits`, `sweets` |
| Beauty & Personal Care | `bath`, `hair`, `skin`, `oral`, `fragrance`, `grooming`, `baby`, `health` |
| Household Essentials | `cleaning`, `laundry`, `fresheners`, `pooja`, `kitchen`, `kids` |

The names, short names and sections are in `data/products.js` (`groups` and `departments`). `tools/build_products.py` built the earlier spreadsheet catalogue and is no longer needed: products listed in that file are ignored by the server. Keep any store spreadsheets in `private/` (git ignores it); they contain cost prices.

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

It prints the three links:

| Website | Link |
| --- | --- |
| Shop | http://localhost:8080 |
| Admin portal | http://localhost:8081 (sign in as `owner`) |
| Seller portal | http://localhost:8082 (sign in as `shop` for staff). Sellers: http://localhost:8080/seller (the test payment page stands in for Razorpay) |

On the first start the server prints the `owner` and `shop` passwords, unless you set `KRIP_OWNER_PASSWORD` and `KRIP_SHOP_PASSWORD`. Change them in the admin portal.

All settings are environment variables; see [.env.example](.env.example). Orders, accounts and settings are saved in `var/krip-db.json`, which git ignores. Back it up. On Vercel they are saved in Upstash Redis instead (see [Deploy on Vercel](#deploy-on-vercel)).

Each website serves only its own pages and API: the shop has no staff API, and the portals have no customer checkout. Server code, tests, spreadsheets, the full delivery data (with the store fee), `private/`, `var/` and `.env` are never served.

## Admin portal and seller portal

Two separate websites with separate sign-ins. Each portal accepts only its own accounts: the owner's password does not open the seller portal, and a seller or staff account does not open the admin portal. Each portal has its own sign-in cookie, so you can be signed in to both in one browser. (In the code and settings the seller portal is still called `vendor`: `VENDOR_HOST`, `VENDOR_PORT`, `vendor.html`.)

| Portal | Who | Can |
|---|---|---|
| **Seller portal** (green): sellers | Anyone with a shop: registers and pays the one-time fee | **Home**, **Products** (add with a photo, edit price, size and stock, delete), **Orders** (their own items, **Mark my items ready**), **Earnings** and payouts, **Account** (shop profile, payout details, password). Nothing else: no customers' details, other sellers or settings. |
| **Seller portal** (green): shop staff | The shop's packers and riders, one account each, added by the owner | **Orders:** new orders refreshed every 15 s, **Mark packed**, **Dispatch with Shiprocket Quick** (choose from live rider quotes, cheapest first), refresh tracking, **Mark delivered**, **Cash collected**, cancel (which also cancels the rider booking). **Stock:** search any product and mark it out of stock or back in stock. |
| **Admin portal** (dark) | The owner | Everything the shop staff can do, plus:<br>• **Products:** add products and change the price, MRP, size and stock of any product (demo, the shop's own or a seller's)<br>• **Sellers:** every seller (remove one to take their products off the shop), the links to share, and shop staff accounts: add, reset passwords, remove (that signs them out at once)<br>• **Stock:** also **Remove** any product from the shop<br>• **Settings:** free-delivery threshold, store fee, ₹/km, courier minimum, live Shiprocket quotes at checkout, pickup address and Shiprocket pickup-location name, and your own password<br>• **Report:** sales, delivery charges, courier costs, delivery margin and cash still to collect<br>Each order shows the delivery economics (store fee, courier cost, margin); the seller portal never sees them. |

Online orders can only be dispatched once the payment is confirmed.

## Deploy

One server runs all three websites, so there is one thing to deploy and one database to back up.

### Deploy on Vercel

On Vercel the server runs as one Vercel Function ([api/index.js](api/index.js), set up by [vercel.json](vercel.json)). It answers all three web addresses, in the Mumbai region (`bom1`). Vercel keeps nothing on disk, so orders, accounts, stock and sign-ins go to an **Upstash Redis** database. You can add it from the Vercel dashboard; the free plan is enough to start.

1. **Import the project.** On vercel.com: **Add New → Project →** import the `krip` GitHub repository.
   - Framework Preset: **Other**. Leave the build settings empty; `vercel.json` sets everything.
   - Vercel builds the **production** site from your main branch. If this work is still on its own branch, merge it first, or set that branch as the Production Branch under **Settings → Git**.
2. **Add the database.** Project → **Storage → Create Database → Upstash → Redis**, region **ap-south-1 (Mumbai)**, then **Connect** it to the project. That adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `_TOKEN`), which KRIP picks up by itself.
3. **Choose the three web addresses.** Project → **Settings → Domains**, add three. Free Vercel names work, for example `kripfresh.vercel.app`, `kripfresh-admin.vercel.app` and `kripfresh-vendor.vercel.app` (pick ones that are free). Subdomains of your own domain also work: point each one at Vercel with the DNS record Vercel shows.
4. **Set the environment variables** (**Settings → Environment Variables**, for Production):

   | Name | Value |
   | --- | --- |
   | `SHOP_HOST`, `ADMIN_HOST`, `VENDOR_HOST` | the three addresses from step 3, without `https://` |
   | `KRIP_OWNER_PASSWORD`, `KRIP_SHOP_PASSWORD` | the first admin and vendor passwords (8+ characters) |
   | `KRIP_TEST_MODE` | `1` while you try it out: test payments and a test rider. Remove it when the keys below are in. |
   | `PAYMENT_PROVIDER`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | for live online payments (see [Payments](#payments)) |
   | `COURIER_PROVIDER`, `SHIPROCKET_EMAIL`, `SHIPROCKET_PASSWORD`, `SHIPROCKET_WEBHOOK_TOKEN` | for live Shiprocket Quick (see [Shiprocket Quick](#shiprocket-quick)) |
   | `NOMINATIM_EMAIL` | the shop's email, for address lookup |

5. **Redeploy** (Deployments → ⋯ → Redeploy) so the new settings take effect.
6. Open the admin address and sign in as `owner`. Under **Sellers**, copy the seller portal link: sellers sign up there themselves (also linked from the shop footer); add an account for each of your own staff.

**If the site shows "Almost there: finish setting up the shop"**, it is running but a setting is missing. The page lists each step as done, needed or recommended, and says where to click. The usual causes:

- the Upstash database is not connected, or was connected after the last deployment
- neither `KRIP_TEST_MODE=1` nor live Shiprocket settings are set

After changing settings, **redeploy**: Vercel applies new settings only to new deployments.

Webhooks go to the shop address: `https://<SHOP_HOST>/api/webhooks/razorpay` and `https://<SHOP_HOST>/api/webhooks/shiprocket`. Production deployments on Vercel run in production mode. Without `KRIP_TEST_MODE=1` the shop does not start until the real Razorpay (or cash only: `PAYMENT_PROVIDER=none`) and Shiprocket settings are in, so customers can never meet the test gateway by accident. If something is missing, the page says what. Preview deployments of other branches run in test mode by themselves.

The Vercel copy never includes `private/`, the spreadsheets, `.env` or the tests ([.vercelignore](.vercelignore)). Only `robots.txt` is served as a plain file; everything else goes through the server's own allowlist, so server code and delivery pricing are never downloadable.

### Your own server (VPS) with Docker

1. Point three DNS "A" records at the server, for example `shop.example.in`, `admin.example.in` and `vendor.example.in`.
2. Copy `.env.example` to `.env` and set:
   - `SHOP_HOST`, `ADMIN_HOST` and `VENDOR_HOST`
   - `KRIP_OWNER_PASSWORD` and `KRIP_SHOP_PASSWORD`
   - your Razorpay and Shiprocket keys
3. Start it:

   ```bash
   docker compose up -d --build
   ```

[docker-compose.yml](docker-compose.yml) runs KRIP behind [Caddy](https://caddyserver.com), which gets HTTPS certificates for the three addresses automatically ([deploy/Caddyfile](deploy/Caddyfile)). The database lives in the `krip_data` volume. Back it up:

```bash
docker compose cp krip:/app/var/krip-db.json ./krip-db-backup.json
```

The Docker image leaves out `private/`, `.env`, the spreadsheets and the tests ([.dockerignore](.dockerignore)).

### A hosting platform that gives you one port (Render, Railway, Fly.io…)

1. Deploy the repository as one Node service with start command `npm start`, or use the Dockerfile.
2. Add all three web addresses to that one service.
3. Set `SHOP_HOST`, `ADMIN_HOST` and `VENDOR_HOST` to those addresses, plus `TRUST_PROXY=1`.

The server then serves all three websites on its one port and tells them apart by address. Attach a persistent disk for `var/`, or set `KRIP_DB_FILE` to a path on one.

### Separate ports instead of addresses

Without the `*_HOST` settings, the websites are on `PORT`, `ADMIN_PORT` and `VENDOR_PORT` (8080, 8081, 8082). That suits a local network or a reverse proxy you configure yourself. Webhooks (Razorpay, Shiprocket) always go to the shop's address.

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
2. Serve all three websites over **HTTPS** (see [Deploy](#deploy)). Behind a proxy, set `TRUST_PROXY=1` so rate limits apply per customer. Share the seller portal link with sellers and staff, and keep the admin portal link to yourself.
3. Set the Razorpay keys and webhook, check Shiprocket with `npm run check:shiprocket`, and set the Shiprocket settings above.
4. Set the admin and vendor passwords, the shop phone and email, and the pickup-location name in the admin portal, and add one vendor account per staff member. Decide on the **courier minimum**: the spreadsheet's ₹10/km estimate makes very short trips cost less than a real rider.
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
- **Security:**
  - private files
  - each website serving only its own pages and API
  - separate sign-ins and cookies for each portal
  - vendor accounts
  - refusing staff changes sent from other websites
- **Data:** the catalogue, and delivery pricing checked against all 637 localities and 200 wards in the spreadsheet.
- **Vercel:** the server API tests run twice: once with the file database and once with a local stand-in for Upstash Redis (`npm run test:redis` runs only the second). Further tests run two copies of the server on one Redis, as on Vercel, and check that orders, sign-ins, stock, the test rider and sign-in limits are shared.

Browser tests run the whole journey against the server:
- address detection, a cash-on-delivery order, the shopkeeper's dispatch and tracking to the door
- online payment, including a cancelled payment paid later
- the owner's free-delivery setting reaching the cart
- the admin portal adding a vendor account, and that vendor marking stock that the shop then follows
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
- **Type:** Poppins (served from `assets/fonts`, including the ₹ sign), with tabular figures for prices.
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
- **Category pictures:** Kripfresh (`assets/categories`).
- **Typeface:** Poppins, SIL Open Font License 1.1 (`assets/fonts/OFL.txt`).
