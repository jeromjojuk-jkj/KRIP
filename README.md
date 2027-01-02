# KRIP — Quick Commerce

A quick-commerce shop for Kripfresh in Chennai. It is three websites, each on its own link, run by one small **Node.js server** with one database:

| Website | For | What it does |
| --- | --- | --- |
| **Shop** | customers | browse, cart, checkout, online payment or cash on delivery, live tracking |
| **Admin portal** | the owner | everything: orders, stock, vendor accounts and the links to share, prices and delivery settings, delivery report |
| **Seller portal** | sellers (one-time registration fee) and the shop staff | sellers: their products and their part of each order; staff: orders (pack, send out with a rider, delivered, cash collected) and stock |

The server handles delivery charges, orders, online payment (Cashfree) and delivery tracking. The shop delivers with its own riders. See [Deploy](#deploy) for putting the three links online.

There are no npm dependencies and no build step. The storefront is green and white and follows the quick-commerce app pattern (styles in `shop.css`, on top of the shared `styles.css`):

- **Home:** delivery time and address on top, search with a Deal zone shortcut, section tabs, a poster slider (see below), a category strip with Top deals, a deals row, Explore tiles, Offers for you, Buy again, Steal deals (price stores under ₹19 to ₹199), a theme block, category picture grids and product rows, each with a full-width **See all**.
- **Products:** price pill, MRP, the saving in rupees, a heart for the wishlist, and ADD or a stepper on the photo.
- **Category pages:** a title bar with wishlist and search, a left rail of categories, and Filters / Sort / Price / 10% off chips with a filter sheet. **Search** opens a screen with recent and popular searches and categories.
- **Bottom of the screen:** "Shop for ₹X more → Unlock FREE delivery" with a progress line and the Cart button, then Home, Categories, Fresh (fruits, vegetables and fresh juice only), Deals and Help.
- **Cart:** savings, coupons, delivery time, items (move to wishlist), "You might also like", bill summary, delivery instructions, payment method and the pay bar.
- **Profile:** Your orders, Help & support (the shop's own phone, WhatsApp and email, help with the latest order, and answers to common questions), wishlist, address book (Home / Work / Other, switch or delete), edit profile, policies, and deleting your data from this device. Each page is one Back step. Light 3D motion (see [Design rules](#design-rules)) is switched off for people whose device asks for reduced motion.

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
- **Sellers:** anyone can register as a seller for a **one-time fee by store size: Small ₹1,000, Medium ₹2,500 or Large ₹5,000** (the admin can change the amounts in Delivery & charges). The admin checks the store and sets its size in Sellers; the seller then pays online. Commission is **0% by default**; the admin can set one (for example 5% on items up to ₹100 and 10% above). New sellers are **checked by the admin** before their products show, and each new or changed listing is reviewed too. Each seller gets their own account: dashboard, products, orders, earnings and payouts, shop profile. The shop has no footer; the seller link is **Sell on Kripfresh** on the customer's Profile page. The rest of the shop is a normal shop and never names the seller.
- **Price, size and stock:** sellers edit their own products; the admin edits every product. Each product can have a **stock quantity**: it goes down with each order, comes back if the order is cancelled, and at 0 the product shows as out of stock. Customers cannot order more than is left.
- **Only products with a photo are shown:** a product with no photo is left out of the shop, and one whose photo does not load in the customer's browser is hidden there too. Add or fix the photo (Admin → Products → Edit) and it shows again. To delete them for good, press **Remove products without a photo** on the Products page (admin: every product; seller: their own). It loads each photo in your browser, lists the ones that are missing or broken, and deletes them once you confirm. Photos that are only slow to load are left alone.
- **Product page:** tap a product's name or photo to see every detail before buying: photo, price, MRP and savings, pack size, stock left, key features, description, brand, shelf life, country of origin, ingredients and manufacturer (the seller is not named), plus returns help and more items from the same category. Customers can add to cart from the page. Sellers and the admin fill the details in **Product details for customers** when adding or editing a product; fields left empty are simply not shown.
- **Product cards:** an ADD button on the photo that flips into a − qty + counter, the pack size, the delivery time, and price with MRP and discount. Category and search pages show 48 products at a time, with a "Show more" button. On computers each product row has a **See all** link.
- **Tidy product names:** names from a store's billing system are cleaned up in the shop: a size at the end of the name moves to the pack size ("Saffola Active Oil 1lit" shows as "Saffola Active Oil", 1 L), "20rs" shows as "₹20", and all-lowercase names get a capital letter. Search still finds the original name.
- **Free-delivery bar:** when the owner sets a free-delivery amount, a bar above the bottom navigation counts down ("Add ₹40 more for FREE delivery"). Tapping it explains the rule.
- **Bottom navigation (phones):** Home, Order again, Categories and Offers.
- **Automatic address detection:** on the first visit, the shop asks for the customer's location and does the rest:
  - picks the nearest of 637 Chennai localities
  - looks up the street and PIN code (OpenStreetMap)
  - leaves the customer to add only their house / flat number

  Customers can also search areas by name, including alternate names such as "T Nagar".
- **Install as an app:** on Android and computers (Chrome, Edge, Samsung Internet) an **Install** bar appears; on iPhone the same button shows the Share → Add to Home Screen steps. The admin and seller portals can be installed from the browser menu too. Prices, stock and orders always load fresh; offline, the app shows a "You're offline" screen.
- **Cart:** one combined **Delivery & platform fee** line (see below), worked out by the server, plus a savings banner and a bill summary
- **Payment:** online (UPI, cards, net banking and wallets through Cashfree) or **cash on delivery**. **Cash on delivery is paused for now**: while online payment is set up, customers pay online only, whatever the admin's switch says. Set `KRIP_COD_PAUSED=0` in Vercel's environment variables (and redeploy) to let the switch decide again. A failed or cancelled online payment can be retried from the order.
- **Login:** phone number → 4-digit OTP → name (first time only), then an account menu with My Orders, Saved Address and Log Out
- **Order tracking:** order placed → packed → on the way to you → delivered, with the rider's name and a Call button once the staff send the order out
- **My Orders:** orders placed on this device, with **Track** and one-click **Reorder**
- **Out of stock:** items the shop marks out of stock show "Out of stock" instead of ADD, and orders with them are refused with a clear message
- **Delivery instructions and change for cash:** at checkout the customer can choose "Call when you arrive", "Leave at the door", "Leave with security" or "Don't ring the bell", add a short note for the rider, and (cash on delivery) say which note they will pay with. The portals show it on the order, including how much change the rider should carry.
- **Home posters:** a slider at the top of the home page. One poster at a time on phones, two side by side on computers. It moves on every 5 seconds (a green bar in the dots shows the time), waits while the pointer is over it or a finger holds it, and stays still when the phone asks for less motion. Customers can swipe, or use the arrows and dots; it loops from the last poster to the first. The order: the festival's poster (or a festival offer), the owner's banner from **Shop text**, then the shop's own posters, each shown only when its category has products: Groceries to your door, Good food. Smart shop. (with an "Up to x% off" tag when there are deals), Morning essentials (dairy), Taste the exotic, Snack time, Pooja essentials, and Own a supermarket? (opens the seller sign-up). **Shop text → Home page sections → More posters** turns the shop's own posters off. The pictures are the category photos; no other shop's name or logo is used.
- **Festival look:** around each festival the shop dresses up by itself: a festival banner with a few gentle animations; outside festivals it is the plain fresh look. See [Festival look](#festival-look).
- **Admin portal and seller portal:** separate links with separate sign-ins; see [Admin portal and seller portal](#admin-portal-and-seller-portal)
- **Phones:** a floating "View cart" button at the bottom of the screen

### Festival look

The shop changes its look by the date (India time), with no work from the owner:

| Festival | Decorated |
|---|---|
| Christmas | 1–29 December ("Season's greetings" from the 27th) |
| New Year | 30 December – 2 January |
| Pongal | two days before Bhogi to Kaanum Pongal, with the greeting for each day |
| Republic Day, Independence Day | the two days before and the day |
| Tamil New Year & Vishu, Bakrid, Vinayagar Chathurthi, Karthigai Deepam | the two days before, the day and the day after (Karthigai takes over from Christmas on its days) |
| Ramzan (Eid al-Fitr) | two days either side of Eid |
| Holi, Easter | the day before and the day |
| Onam | the four days before Thiruvonam, the day and the day after |
| Navaratri & Ayudha Pooja | the nine nights, Ayudha Pooja and Vijayadasami, each with its own greeting |
| Deepavali | the four days before, the day and the day after |

- **What changes:** the home banner (festival picture, greeting and one line about what to buy, keeping the fresh fruit and vegetables), the bottom bar's colour, and a few slow animations on the banner (swinging decorations, lamps' glow). Nothing falls down the page and there are no confetti poppers.
- **No festival, no theme:** outside these dates the shop has its normal fresh look and the owner's own banner from **Shop text**.
- **Calm by design:** the animations stop for anyone whose phone or computer asks for reduced motion, and they never cover buttons or prices.
- **Moving festivals** (Pongal, Holi, Ramzan, Navaratri, Deepavali and others) use a list of dates up to 2030. For a year that is not listed, or if a date is wrong, the owner picks the date in the admin.
- **Admin → Festivals:**
  - **Festival look:** *Automatic* (each festival at its time), *Off* (never decorate) or *Always: [festival]* (keep one look on, for example for a sale).
  - A table of every festival with its main day, the dates it is decorated, a **Show** tick box to turn one festival off, and a **Preview** link.
  - **Festival offers** (an automatic % off between two dates) are on the same page. When one is running, its name shows on the festival banner.
- **Preview:** add `?festival=deepavali` (or any festival's name: `christmas`, `new-year`, `pongal`, `onam`, `navaratri`, `karthigai`…) to the shop's address to see that look on your own screen. Customers are not affected.

## Products and sellers

Products live in the database. `data/products.js` only names the 29 categories and four home-page sections; the server adds the products when it serves that file, so the shop and the portals always show what is listed right now.

**Demo products.** On the first start the server adds the 161 products in `data/demo-products.json` (up to 6 per category), sold by Kripfresh, with pictures linked from public grocery image hosts. They are added once: edit or delete them in the admin portal, and replace the pictures with your own photos before going live. Set `KRIP_DEMO_PRODUCTS=0` to start with an empty shop instead.

**How a seller joins.** On the Profile page, **Sell on Kripfresh** opens the seller page (`/seller`): what selling on Kripfresh offers, the fee, how it works and common questions. **Register as a seller** and **Seller sign in** open the seller portal, which the shop itself carries at `/seller/portal/`, so these links work on any hosting, with or without a separate `VENDOR_HOST`.

1. **Register:** shop name, the seller's name, mobile number, email (optional), username and password, and a tick to agree to the fee.
2. **Wait for the store size, then pay the one-time registration fee** (Small ₹1,000, Medium ₹2,500, Large ₹5,000) online through Cashfree. Until the admin sets the size, the seller portal says the fee will be set soon and there is nothing to pay. Payment is by UPI, card or net banking. The account is active as soon as Cashfree confirms the payment (when the payment page closes, or by Cashfree's notification if the seller closes the page early). Until then the seller can sign in but cannot list products.
3. **Add products.** They show in the shop once Kripfresh approves the seller and each listing. Changing a product's name, photo or details sends it for review again; price and stock changes do not.

The owner sets the fee in **Settings → Sellers** (0 makes registration free). A seller who pays at the shop instead can be marked **Fee paid** (or **Waive fee**) in the admin portal.

### Many supermarkets, one list of products

Kripfresh connects nearby supermarkets. Customers see **one list of products**; each product can be sold by several stores.

- **Adding a product (seller portal):** **+ Add product** first asks for the name. If Kripfresh already lists it (typing "apple" shows Apple Shimla), the seller taps **Sell this** and enters only their price, MRP and stock: no review needed, as the listing is already approved. If it is not listed, **Not in the list? Add a new product** adds it with a photo (reviewed by Kripfresh as before). A new product with the same name as one already listed is refused and the seller is shown the existing one. On a shared listing a seller changes only their price and stock.
- **Shop location:** each store sets it in the seller portal (Account → Shop location: **Use my current location** at the shop, or the numbers from Google Maps). The owner can set or change it in Sellers → **Set location**. A store without a location delivers to every area (as before) until it sets one.
- **Delivery radius:** only the owner sets it, in **Delivery & charges → Delivery radius** (3 km to start). Distances are straight-line × 1.3 for roads.
- **Which store serves a customer:** for every product, the nearest store within the radius that has it in stock (an out-of-stock store is skipped). The customer sees that store's price. A cart with products from different stores is one order for the customer, split between the stores (each sees and sends its own part). The delivery charge uses the farthest store's distance. An area no store reaches shows "We don't deliver to … yet".
- **New-order alert:** the seller taps **Turn on order alerts** once and allows notifications. While the portal is open it checks every 20 seconds. A new order rings like a phone call: a loud two-tone ring every 3 seconds with vibration and a bar at the bottom, until the store accepts it, taps **Silence**, or 5 minutes pass. **With the portal closed**, the server sends a web push notification to the store's phones the moment an order reaches the store (a new order, a paid online order, or one moved from a store that declined or didn't accept in time): the phone's notification sound and a long vibration, repeated 4 times, 7 seconds apart, unless it's tapped or swiped away first; it stays on screen until tapped, which opens the portal. No customer details are shown. It uses standard Web Push with a key pair the server makes once and keeps in the database (`server/webpush.js`), so there is nothing to set up. Android Chrome: works with Chrome closed. iPhone: only once the portal is added to the home screen (iOS 16.4 or later). Signing out stops notifications on that phone.
- **Pause orders:** a store taps **Pause orders** on its seller portal home (closing early, too busy). While paused it gets no new orders and its products come from the next nearest store; **Start taking orders** turns it back on. The owner can pause or restart any store from Sellers.
- **Opening hours:** a store can set when it opens and closes (Account → Opening hours; a close before the open runs past midnight). Outside its hours it gets no orders, like a pause. No hours means open all day.
- **Accept timer:** a new order shows **Accept** with a countdown on the store's Orders page. A store that has not accepted (or marked ready, or sent out) within the minutes the owner sets in **Delivery & charges → New orders and delivery times** (5 to start, 0 turns it off) loses its part: each item goes to the next nearest store that has it in stock, at the price the customer already paid. **Can't take it** does the same at once. Items no other store has stay, and the admin's bell shows "Store not answering" so they can call the store. The order shows which items moved and where. The check runs when stores, riders or the admin open their order lists (at most every 20 seconds).
- **Delivery slots:** with **Delivery slots** ticked (same settings section), checkout asks "When should we deliver?": as soon as possible, or a 2-hour slot from 8 am to 8 pm today (at least an hour ahead) or tomorrow. The slot shows on the order for the customer, the store, the rider and the admin.
- **Riders:** "To pick up" shows which stores to collect from, with a map link and the distance from the rider's phone (when they allow location); the nearest pickups come first.
- **Stores map** (Sellers): every store with its delivery circle (green taking orders, orange paused, grey closed now), your shop, and the areas asking for Kripfresh (red). Stores without a location are listed under the map.
- **Minimum order:** the owner can set one (Delivery & charges → New orders and delivery times; 0 means none). Below it, checkout says how much more to add and the server refuses the order.
- **Price list (sellers):** Products → **Download price list** gives a CSV of their products (id, name, price, MRP, stock). They change prices, MRPs or stock in Excel or Google Sheets and **Upload price list**; only those three change, and an empty stock means "not tracked". Products from a billing system are left out.
- **Seller sales:** the seller portal home shows the last 7 days' sales as bars and the 5 best sellers of the last 30 days.
- **Rider pay:** the owner sets pay per delivery and per km (same settings section). Each delivery records what the rider earned; the rider sees today's and the last 7 days' pay, and the admin's riders table shows today's. Customers never see it.
- **Tell me when it's back:** an out-of-stock product page lets the customer ask for it (mobile number optional). Inventory → **Customers asking for** lists them, most asked first, with the numbers to call; each store's home page shows what customers asked for among its products.
- **Commission for one store:** Sellers → a store → **Commission** sets that store's own rate (one %, or low %, price limit, high %); type `shared` to go back to the shared rate. It applies to new orders.
- **Statements:** a store downloads its statement from Earnings (every sale, commission, payouts and balance); the owner gets the same from **Statement** on the store. Each rider's last 30 days (pay and cash) is under **Pay CSV** in Delivery riders, and riders download theirs from the Done tab.
- **Packing lists:** an order with items from more than one store gets a **Packing list** button for each store (items and quantities, no prices, with tick boxes); stores print theirs from the order card.
- **Back in stock:** when a product customers asked for is in stock again, the bell shows "Back in stock" with the numbers to call, and it moves to the top of Inventory → Customers asking for. **Called them** clears that list; new asks start a fresh one.
- **Weekly payouts:** Seller payouts → **This week's payouts** lists every store with a balance due. Until **Done for this week** is pressed (weeks start Monday), the bell reminds the owner.
- **Rider duty:** riders tap **On duty / Off duty** at the top of the rider portal. Off duty, they see no new orders and cannot take one (they keep the ones they have). Duty turns off by itself after 14 hours. The admin's Delivery riders table shows who is on duty.
- **Order again:** from My orders or a finished order's page, customers add the same items to the cart in one tap; items no longer available are skipped and named.
- **Report a problem:** for 2 days after delivery, the customer's order page has **Report a problem** (item missing, damaged, wrong item, not fresh, late, something else; which items; a note). The bell and Customers → **Problems customers reported** show it, the store sees it on its order card, and **Problem sorted** on the order records what was done; the customer sees that answer.
- **Rider cash:** cash a rider collects on delivery shows as **Cash to hand in** in the rider portal and in Delivery riders. **Cash received** records what was handed in; if it is less than due, a reason is required and kept in the rider's cash log.
- **Kripfresh wallet:** store credit for customers. The admin adds or takes back credit from the customer's page (Customers → a customer), gives a refund as wallet credit (type WALLET in the refund box) or adds credit when sorting a reported problem. At checkout the wallet is used automatically (the customer can untick it); if it covers the whole bill, no payment is needed. Cancelling an order puts the wallet amount back. The wallet is tied to the phone number, and the shop proves it with that phone's earlier orders.
- **Store quality score:** each store with 5 or more orders in the last 30 days gets a score out of 100 from cancellations, missing items, reported problems and ratings. It shows in Sellers and on the store's own home page.
- **Yesterday (seller portal):** the store's home page sums up yesterday: orders, sales, cancellations, problems, and how many products are low or out of stock.
- **Pin on a map:** in the delivery address box, **Pin the exact spot on a map** lets the customer drag a pin to their gate or door. Riders get that exact point.
- **Invite friends:** set the credit in Delivery & charges (for the new friend and for the customer who invited; 0 = off). Customers find their code under Profile → **Invite friends** and share it on WhatsApp. When a friend's first order is delivered, both get the credit in their Kripfresh wallet. A customer's own code, and anyone who has ordered before, do not count.
- **Store discounts:** in the seller portal, Products → **Discounts** → **New discount**: a store chooses how much off (5–50 %), which products (or all) and which days (up to 31). The admin approves it in **Listing review** (the bell says when one is waiting); the shop then shows and charges the lower price, with the normal price struck through. The store pays for the discount. Either side can stop it.
- **Delivery ratings:** after delivery, customers rate the delivery person separately from the order. The average shows in Delivery riders and in the rider's own portal.
- **Daily report:** the admin dashboard has a **Daily report** for any day (yesterday by default): orders, sales, new customers, payments, each store's sales, top products and deliveries, with a CSV download and a print button. From 7 am, the bell says when yesterday's report is ready.
- **Monthly accounts:** under the daily report, pick a month to see money in (online, cash, wallet, refunds), Kripfresh's share (commission and delivery charges less discounts and rider pay), what stores earned and were paid, and sales by store. CSV and print.
- **Rider pay ledger:** each rider's pay earned, paid and due shows in Delivery riders; **Record pay** saves a payment with its UPI or bank reference. Riders see what is due and what they have been paid on the Done tab.
- **What customers say:** the seller portal home shows the stars and comments from orders that contained the store's products (first names only).
- **Store stock alerts:** each store sets "warn me when stock is at or below" on its home page. The seller portal checks every minute and rings, shows a pop-up and a phone notification when a product runs low or sells out.
- **Your Kripfresh (shop profile):** orders, money spent and saved, and the products the customer buys most, with ADD buttons. Worked out only from orders placed on that phone.
- **Rider leaderboard:** under Delivery riders, today / 7 days / 30 days: deliveries, average minutes from pickup to delivery, rating, km and problems.
- **Pack several orders at once:** tick new orders (or "Select all new") in Orders and press **Mark packed**.
- **Price drops on the wishlist:** the shop remembers the price when an item is saved and shows which wishlist items are now cheaper.
- **Store performance:** each store's entry in Sellers shows its last 30 days: orders, delivered, cancelled (%), orders with items missing, typical time to get ready, and the customers' average rating.
- **If an item is not available:** at checkout the customer picks **Call me**, **Send a similar item** or **Leave it out and refund**. The store and the admin see it on the order.
- **Ratings:** after delivery the customer rates the order (1 to 5 stars and a comment) on its order page, and can change it for a week. The admin and the store see it on the order.
- **Areas asking for Kripfresh:** where no store delivers, the shop offers **Tell me when you deliver here** (mobile number optional). Sellers → **Areas asking for Kripfresh** lists those areas by how many asked, with the numbers to call: where to find the next supermarket.
- The customer's area is sent to the server in a `krip_area` cookie when they choose where to deliver, so the product list, product pages and stock come from their nearest stores.

### Madhuram Pazhamudhir Solai's products (product feed)

With `MPS_API_KEY` set (in Vercel: Settings → Environment Variables, Production), the shop lists Madhuram Pazhamudhir Solai's products from their product API, under the seller account **madhuram** ("Madhuram Pazhamudhir Solai"). The server makes that account by itself on the first sync: approved, no registration fee. Seller commission and Seller payouts apply to it like any other seller.

- **What is listed:** every product they have in stock, at their price (GST and today's offer included). If their price is ever above the MRP, the MRP is charged. Products sold by weight are sold per kg. Products without a photo are not shown until they add one.
- **No doubles:** a product Kripfresh already lists (the same barcode, or the same name) is not listed again: their offer is added to that listing (shared listing), so the customer sees one product and gets it from the nearest store.
- **Updates by itself:** all products every 15 minutes, stock and prices every 5 minutes, checked when customers open the shop. A product that sells out or leaves their list is taken off the shop. If their API fails or suddenly lists nothing, the products already listed stay.
- **Photos** are fetched from their website once and then kept by the browser and Vercel's cache (their guide asks shops not to link to their photos directly).
- **Admin:** System health shows when it last synced and how many products are listed, with a **Sync now** button. To pause the whole feed, suspend the **madhuram** seller in Sellers, or remove `MPS_API_KEY` and redeploy.
- **Their seller account:** they register on the seller portal with their own username and password, like any seller. In Sellers, approve them (and waive the fee if you like), open their account and click **Give it the Madhuram Pazhamudhir Solai products**. The products move to their account and keep updating there; the account the sync made is removed if it never sold anything. (Or, instead: open the **madhuram** account the sync made and click **Set password**.) They then manage it like any seller: orders, sending orders out (Rapido etc.), earnings, payouts and their shop profile. Products that come from their billing system show "Updates from your billing system": they change name, price and stock in their own system, not on Kripfresh, but can still **Mark out of stock** here. Products they add by hand in the seller portal work like any seller's.

**What a seller can do** (seller portal):
- **Home:** orders to prepare, orders today, sales this month, the balance due to them, products live and out of stock, a getting-started checklist, recent orders and low stock.
- **Products:** add a product with a **photo** (required), name, category, selling price, MRP, pack size and an optional **stock quantity**, or mark it as sold loose by the kg. Change any of these later, delete, or mark out of stock / back in stock. Up to 2,000 products per seller.
- **Orders:** orders that include their products, showing **only their own items**, the area and the order status, never the customer's phone or address. They pack their items and tap **Mark my items ready**.
- **Earnings:** earned (delivered orders, less any commission the admin set), on the way (not delivered yet), paid to them and balance due; every payout with its reference; sales by order.
- **Account:** shop name, contact, shop address and PIN, GSTIN and FSSAI numbers, payout details (UPI ID and/or bank account with IFSC), registration fee receipt, and changing their password.

**Photos.** The seller's photo is cleaned up in the browser before upload: a plain background becomes pure white and the product is centred on a white square with the same margin as every other product, so the shop looks like one tidy catalogue. If the background is busy, the seller is told how to take a better one. Tips are shown in the form: a full, sealed pack on a white sheet, daylight, label facing the camera, product filling most of the frame. Photos are stored in the database (up to 300 KB each, JPEG or WebP) and served by the shop.

**What the owner controls** (admin portal):
- **Products:** every product in the shop (demo, the shop's own and the sellers'), with search. **Add** products sold by Kripfresh, and **Edit** any product's photo, name, category, price, MRP, size and stock quantity, whoever listed it. Delete, or mark out of stock.
- **Sellers:** filter by fee due, pending, approved, rejected or suspended. **Approve**, **Reject** (with a reason) or **Suspend** a seller (that signs them out and hides their products). **Listing review** shows new and changed products to approve or reject. **Commission** sets the % on items up to a price limit and the % above it; each order keeps the rate of the day it was placed. Every seller with their contact and shop details, store size and registration fee status, products, orders, earned, paid out and balance due, and where to pay them (UPI or bank). **Record payout** after paying a seller (it shows in their Earnings). **Store size** (Small, Medium or Large) sets an unpaid registration fee; a fee already paid is not changed, and a payment started before the size changed no longer counts. **Mark fee paid** (once the size is set) or **Waive fee** for a seller who paid another way. **Remove** signs them out and takes all their products off the shop.
- **Stock:** search any product (by name or seller) to mark it out of stock or **Remove** it from the shop.
- **Orders:** each line shows which seller it comes from and whether they marked it ready. The shop's own staff pack, send out and deliver the whole order as before.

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

Pricing follows the Chennai bike-parcel rate card (the delivery partner's published Chennai rates) and is implemented in `pricing.js`. It runs **on the server**, so customers' browsers never receive the parts, only the total:

| Part | Rule |
|---|---|
| Fare | base **₹25** + **₹11/km** for the first 5 road km + **₹9/km** after, plus the partner's **₹1** fee per order. Distance is from the store serving the order (the farthest store of a split order) to the customer's location. |
| Time of day | **+40%** on the fare late at night (11 pm–5 am), **+20%** in busy hours (8–11 am, 5–9 pm), Chennai time |
| Rain | **+20%** on the fare while the owner has **It's raining now** switched on |
| Weight | the first **5 kg** free, then **₹5** for each kg or part above |
| Platform fee | **₹25** per order, Kripfresh's own |
| **Delivery & platform fee (what the customer sees)** | all of the above added and rounded up to whole rupees, shown as **one line**, with no breakdown. Bill: item total + delivery & platform fee = to pay. |
| Free delivery | off by default. When the item total reaches the owner's threshold, the whole fee is ₹0. |
| Delivery time | packing and pickup (**18 min** by default) + **3 min per road km**, rounded up to 5 min, and **never under 35 min** (deliveries go with a booked bike partner, whose pickup time varies). Customers see it as a 5-minute window, e.g. **35–40 mins**. The owner sets both in **Delivery & charges**. It is shown as an estimate, not a promise. |

Example: a store 2 km away at 2 pm, 3 kg cart: ₹25 + ₹22 + ₹1 = ₹48, + ₹25 platform fee = **₹73**. The same order at 9:30 am: ₹47 × 1.2 + ₹1 = ₹57.40, + ₹25 = **₹83**.

Every number is set in **Delivery & charges**. Settings saved before the rate card move onto it on their own (the free-delivery threshold is kept). The old fixed ₹/km rules (`data/Chennai_Delivery_Estimates.xlsx`) stay in `pricing.js` for the tests, which run with `KRIP_RATE_CARD=0`.

### Updating areas or prices

Edit `data/Chennai_Delivery_Estimates.xlsx`, then regenerate the app data and test fixtures (needs `pip install openpyxl`):

```bash
python3 tools/build_areas.py
```

## Running the shop

Needs Node.js 20 or later. With no settings, the server runs in **test mode**: online payments use a test gateway (no money moves).

```bash
npm start
```

It prints the three links:

| Website | Link |
| --- | --- |
| Shop | http://localhost:8080 |
| Admin portal | http://localhost:8081 (sign in as `owner`) |
| Seller portal | http://localhost:8082 (sign in as `shop` for staff). Sellers: http://localhost:8080/seller (the test payment page stands in for Cashfree) |

On the first start the server prints the `owner` and `shop` passwords, unless you set `KRIP_OWNER_PASSWORD` and `KRIP_SHOP_PASSWORD`. Change them in the admin portal. Forgot the admin password? Set `KRIP_RESET_OWNER_PASSWORD` to a new one (8+ characters) and redeploy: it replaces the old password once, signs the owner out everywhere, and is never applied again. Sign in with it, then delete the setting.

All settings are environment variables; see [.env.example](.env.example). Orders, accounts and settings are saved in `var/krip-db.json`, which git ignores. Back it up. On Vercel they are saved in Upstash Redis instead (see [Deploy on Vercel](#deploy-on-vercel)).

Each website serves only its own pages and API: the shop has no staff API, and the portals have no customer checkout. Server code, tests, spreadsheets, the full delivery data (with the store fee), `private/`, `var/` and `.env` are never served.

## Admin portal and seller portal

Two separate websites with separate sign-ins. Each portal accepts only its own accounts: the owner's password does not open the seller portal, and a seller or staff account does not open the admin portal. Each portal has its own sign-in cookie, so you can be signed in to both in one browser. (In the code and settings the seller portal is still called `vendor`: `VENDOR_HOST`, `VENDOR_PORT`, `vendor.html`.)

| Portal | Who | Can |
|---|---|---|
| **Seller portal** (green): sellers | Anyone with a shop: registers and pays the one-time fee | **Home**, **Products** (add with a photo, edit price, size and stock, delete), **Orders** (their own items, **Mark my items ready**), **Earnings** and payouts, **Account** (shop profile, payout details, password). Nothing else: no customers' details, other sellers or settings. |
| **Seller portal** (green): shop staff | The shop's packers and riders, one account each, added by the owner | **Orders:** new orders refreshed every 15 s, **Mark packed**, **Out for delivery** (with the rider's name and mobile, both optional; the customer sees them), **Mark delivered**, **Cash collected**, cancel. **Stock:** search any product and mark it out of stock or back in stock. |
| **Admin portal** (dark sidebar) | The owner | Everything, grouped in a sidebar (see below). Each order shows the delivery economics (store fee, delivery cost, margin); the seller portal never sees them. |

Online orders can only be sent out once the payment is confirmed.

## How an order flows

1. **The customer orders** from the nearest store that has the items. They pay the item prices plus one delivery & platform fee (the delivery partner's rate card by distance, time of day and weight, plus the platform fee; set in Delivery & charges). No commission is added for the customer. Online payments go to the Cashfree account.
2. **The store gets the order** in the seller portal (with an alert), taps **Accept** and packs it. When every store on the order has packed, the customer sees **Packed**.
3. **The store chooses how it goes**, per order:
   - **Our own rider**: the store's own riders (seller portal → **Riders** → add a rider) see it in the rider app at `/rider/`, take it ("Delivery partner assigned"), tap **I have picked up the order** at the store ("On the way to you") and **Delivered** at the door. Their live location shows on the customer's map.
   - **Other delivery partner** (Rapido, Porter, Uber…): the store enters who is coming (name, mobile, tracking link), which shows "Delivery partner assigned", then taps **The delivery partner picked it up** ("On the way to you") and **Mark delivered**.
4. **The customer tracks every step** on the order page: a progress bar, a map with the store, their home and the rider, the delivery partner's name with **Call** and **Track live**, and a message (and phone notification, if they turn it on) at each step. On delivery they see a "Congratulations, it's delivered!" screen.
5. **The store withdraws its money** from Earnings → **Withdraw**, 24 working hours after delivery (Sundays don't count). The admin sees the request in Seller payouts (and the bell), pays it from Cashfree or the bank, and taps **Mark paid** with the reference.
6. **Refunds, no returns.** Groceries are not taken back. Customers report damaged, missing, wrong or spoilt items, or an order that didn't reach them, from the order page within the refund window. The owner sets the window and whether refunds go to the payment method or the Kripfresh wallet (Delivery & charges → Refund window / Refunds go to).

The admin sees all of it on Orders, Seller payouts and the bell.

## Delivery person and live tracking (Rapido, Porter, own riders)

Customers see who is bringing their order on the order page: the name, a **Call** button, and a **Track live** button when there is a tracking link.

- **Sellers send their own orders.** In the seller portal → **Orders**, each open order shows where to deliver (customer name, address, **Call**, **Open map**, any cash to collect) and a **Delivery person** box: how it goes (**Rapido**, **Porter**, **Own delivery person**, **Uber**, **Other**), the person's name (optional), their mobile, and the **live tracking link**. Saving it marks the order "On the way to you". **Change** updates it, and a seller who sent the whole order taps **Mark delivered** when it arrives. If the order also has the shop's items, the seller's part is listed and the shop sends the rest. Sellers see the customer's details only on open orders, never on the dashboard or earnings.
- **Rapido has no public connection for other apps**, so the tracking link is the connection: in Rapido, open the booking (bike taxi or parcel), tap **Share** / **Share trip details**, copy the link and paste it into the box. The customer's **Track live** opens Rapido's own map of the trip. Porter and Uber share links the same way.
- **The admin and shop staff** see the delivery person on every order (Orders → open an order → **Delivery person**), can **Change delivery person or link** (including a seller's), and the **Out for delivery** form also asks how it goes and for a tracking link.
- **The shop's own riders** (rider portal) share live location from their phone while they have orders on the way (the phone asks once for location permission). The customer sees a map with the rider's position, refreshed about every 15 seconds, and **Open in Google Maps**. The location is kept only while the order is on the way and is no longer shown after it is delivered.

## Rider portal (delivery riders)

A third portal, just for the delivery riders, made for a phone. The shop carries it at **`/rider/`** (for example `https://kripfresh.com/rider/`), so it works on any hosting; `RIDER_HOST` gives it its own address if you want one. Riders can add it to their home screen like an app.

- **Riders register themselves** like on the big delivery apps: the rider portal opens on "Deliver with Kripfresh" with **Sign in** and **Join as a rider**. Joining asks for their name, mobile, the area they want to deliver in, vehicle (motorbike, scooter, electric scooter or bicycle), vehicle number and driving licence number (not needed for a bicycle), an optional UPI ID for their earnings, and a username and password. They are signed in straight away and see "We're checking your details" until approved.
- **The owner approves them** in the admin portal → **Staff & roles → Delivery riders**. New riders are listed first as **Waiting for you**, and the bell shows "Riders waiting". **Check** shows their vehicle, licence, area and UPI ID; call them and see the original licence, RC and an ID proof, then **Approve**. **Rejected** riders see your note when they sign in. The owner can also add a rider directly (approved at once).
- **Edit** changes a rider's name, mobile or password; unticking **Can sign in** switches a rider off at once, and **Remove** deletes the account. The table shows each rider's deliveries and cash for today and who is on the road with which orders.
- **Riders see three tabs:** **To pick up** (orders placed or packed, and online orders only once paid; refreshed every 30 s), **My deliveries** and **Done today** with the cash collected.
- **Take this order** puts the rider's name and phone on the order, and the customer sees "On the way to you". Two riders cannot take the same order.
- On a delivery: **Call** the customer, **Map** (Google Maps directions to the pinned location), the customer's drop-off note and change needed, then **Delivered**. For cash on delivery the rider must tick "I collected ₹… cash" first.
- **Can't deliver** (customer not answering, wrong address…) marks the order "Delivery problem" so the shop calls the customer; **Give back to shop** returns it to To pick up.
- Riders see nothing else: no prices, settings, other riders' orders, or the admin and seller portals. Their account does not open the other portals, and staff accounts do not open the rider portal.

Until you approve a rider, nobody takes orders from the rider portal; shop staff and the admin can still send orders out themselves as before.

### The admin sidebar

At the top of every page: **search** (orders, customers, products and sellers) and the **notifications** bell (new orders, failed payments, refunds to pay, stock running out, sellers and listings waiting, failed admin sign-ins; it checks every minute).

The admin portal has a dark sidebar with collapsible groups (**« Collapse** shrinks it to icons; on a phone it slides in from the ☰ button). Yellow badges count orders to pack, sellers to approve and listings to review.

| Group | Page | What it does |
|---|---|---|
| Overview | **Dashboard** | Net sales, orders, average order and customers for the last 7, 30 or 90 days, each compared with the period before (▲/▼ %); item sales, discounts, delivery charges, total collected, refunds, new and returning customers, cancellations; a sales-by-day chart; what needs attention; sales by category, payment and area; order status; latest orders; top products; and the delivery report. |
| Commerce | **Orders** | Pack, send out with a rider, deliver, collect cash, change short items, cancel, **Print invoice**, **Refund paid** (with the UPI or bank reference), and **Download CSV** of the last 30 days. |
| | **Products** | Add products and change the price, MRP, size and stock of any product. |
| | **Inventory** | Mark products out of stock or back in stock; remove a product. **Stock levels** of products with a quantity, with **Adjust** (set or add/take away, with a reason: stock arrived, stock check, damaged…), the low-stock level, and the **stock ledger**: every change with who, why and the order it came from. |
| | **CSV import** | Download the template, fill it in Excel or Google Sheets, upload the CSV, check the preview and import. A row with the same name (or id) as one of the shop's products updates it; anything else is added. Columns: name, category, price, mrp, size, stock, image (https link), brand, description, kg. |
| Marketplace | **Sellers** | Approve, reject or suspend sellers, fees, commission. |
| | **Listing review** | Approve or reject new and changed seller products. |
| | **Seller payouts** | Each seller's earnings, payouts and balance due, where to pay them, **Record payout**, and the payout history. |
| Customers | **Customers** | Everyone who ordered (from their orders): orders, amount spent, first and last order; search and **Export CSV**. Click a customer for their page: figures, addresses, every order, and private notes only the admin team sees. |
| Growth & marketing | **Coupons & discounts** | Codes customers type in the cart: % off (with a cap) or ₹ off, minimum order, total uses, once per customer, start and end dates. Codes are never shown in the shop. Click the **Used** number to see which orders used a code. |
| | **Festivals** | The **festival look**: automatic by date, off, or always one festival; turn single festivals off, fix a festival's date and preview each look. Below it, **festival offers**: an automatic % off every order between two dates, with a banner on the shop's home page. It adds up with a coupon. |
| | **Offer tiles** | Coloured tiles on the shop's home page that open a category or the offers page. |
| Storefront | **Store & footer** | An announcement strip at the top of the shop, and the tagline, phone, WhatsApp, email, hours, address and social links in the footer and Contact. |
| Storefront | **Shop text** | The words in the shop: the home banner (the owner's poster in the slider), the search chip, the bottom bar names, which home sections show, the Help & Support page (heading, tiles, Ask and Suggest texts), the FAQ and the policies. Questions and policies can be added, edited, moved and deleted; **Reset to default** puts the original words back. The defaults are in `data/shop-text.js`. |
| Finance | **Delivery & charges** | Free-delivery threshold, platform fee, the delivery rate card (base fare, ₹/km slabs, partner fee, minimum, night, busy-hour and rain charges, free weight and ₹ per extra kg), the rain switch, the delivery time shown to customers (packing minutes and minutes per km), seller fee, **Cash on delivery** on or off (off = online payment only; it stays on until online payment is set up), pickup address. |
| System | **Staff & roles** | The **admin team**: people who help run the shop from this portal, each with their own password and only the areas you tick (orders, products, inventory, sellers, customers, marketing, storefront, finance; or a preset). Also what each role can do, the links to share, shop staff accounts (add, reset password, remove), and your own password. |
| | **Security** | For every admin account: change your password, turn on **two-step sign-in** (a 6-digit code from an authenticator app such as Google Authenticator), and the sign-in history (who, when, from which device and address, and failed tries). |
| | **Audit log** | Every change made in the admin and vendor portals: who, what and when (the last 1,000). |
| | **System health** | Database, online payments, address lookup, web address and password-reset checks; hosting, version and uptime. **Download backup**: settings, products, orders, accounts (without passwords), stock ledger and audit log in one file. |
| | **Roadmap** | Your own board of plans: planned, in progress, done. |

Admin team members only see the pages for their areas, and the server refuses everything else; Staff & roles, the audit log, system health, backups and the roadmap are for the owner only.

Discounts come off the shop's share: sellers are paid on the full price of their items (less any commission).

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
   | `KRIP_TEST_MODE` | `1` while you try it out: test payments. Remove it when the keys below are in. |
   | `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` | for online payments through Cashfree (see [Payments](#payments)) |
   | `NOMINATIM_EMAIL` | the shop's email, for address lookup |

5. **Redeploy** (Deployments → ⋯ → Redeploy) so the new settings take effect.
6. Open the admin address and sign in as `owner`. Under **Sellers**, copy the seller portal link: sellers sign up there themselves (also linked from the shop's Profile page); add an account for each of your own staff.

**If the site shows "Almost there: finish setting up the shop"**, it is running but a setting is missing. The page lists each step as done, needed or recommended, and says where to click. The usual causes:

- the Upstash database is not connected, or was connected after the last deployment

After changing settings, **redeploy**: Vercel applies new settings only to new deployments.

Cashfree's payment notifications go to the shop address by themselves (`https://<shop address>/api/webhooks/cashfree`); nothing to set up in Cashfree for that. Production deployments on Vercel run in production mode: without `KRIP_TEST_MODE=1` and without Cashfree keys the shop takes cash on delivery only, so customers can never meet the test gateway by accident. If something is missing, the page says what. Preview deployments of other branches run in test mode by themselves.

The Vercel copy never includes `private/`, the spreadsheets, `.env` or the tests ([.vercelignore](.vercelignore)). Only `robots.txt` is served as a plain file; everything else goes through the server's own allowlist, so server code and delivery pricing are never downloadable.

### Your own server (VPS) with Docker

1. Point three DNS "A" records at the server, for example `shop.example.in`, `admin.example.in` and `vendor.example.in`.
2. Copy `.env.example` to `.env` and set:
   - `SHOP_HOST`, `ADMIN_HOST` and `VENDOR_HOST`
   - `KRIP_OWNER_PASSWORD` and `KRIP_SHOP_PASSWORD`
   - your Cashfree keys (`CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`)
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

Without the `*_HOST` settings, the websites are on `PORT`, `ADMIN_PORT` and `VENDOR_PORT` (8080, 8081, 8082). That suits a local network or a reverse proxy you configure yourself. Cashfree's payment notifications always go to the shop's address.

## Payments

- **Online: Cashfree.** The server creates a Cashfree order (API version 2026-01-01). The customer pays in Cashfree's pop-up (UPI, cards, net banking, wallets). The browser gets no proof of payment, so the server asks Cashfree whether the order is **PAID**, and checks the amount, before marking it paid. Cashfree also sends a signed notification to `/api/webhooks/cashfree`; the address is given with each order. The notification confirms the payment even if the customer closes the page. A forged notification, or one for a different amount, is ignored. If a bank opens a full payment page instead of the pop-up, the customer comes back to `/?paid=<order>` and the shop checks the payment. Each payment attempt is a new Cashfree order, so a failed payment can be retried. The seller registration fee works the same way.
  - **Test first:** in the Cashfree dashboard switch to **Test mode** → Developers → API keys. In Vercel → Settings → Environment Variables add `CASHFREE_APP_ID` and `CASHFREE_SECRET_KEY`, then redeploy. Test keys run Cashfree's sandbox by themselves (no real money; Cashfree's test UPI and cards work). Admin → System health shows **Cashfree is on in test mode**.
  - **Go live:** once Cashfree approves the account and your website, replace the two settings with the **live** keys and redeploy. Live keys switch to real payments by themselves; `CASHFREE_ENV=sandbox` or `production` forces a mode.
  - Never paste the keys anywhere else; they belong only in the hosting settings.
  - Razorpay is still supported (`PAYMENT_PROVIDER=razorpay` with `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`, webhook `/api/webhooks/razorpay`). With Cashfree keys set and no `PAYMENT_PROVIDER`, Cashfree is used.
- **Cash on delivery:** the rider collects the full total (items + delivery charge); the shopkeeper marks **Cash collected**. With `PAYMENT_PROVIDER=none` the shop takes cash on delivery only.
- **Refunds:** paid orders that are cancelled are marked **Refund due**. Issue the refund from the Cashfree dashboard (Transactions → the payment → Refund).

## Going live checklist

1. Set `NODE_ENV=production`. The server then refuses test payments, turns off test controls and uses secure cookies.
2. Serve all three websites over **HTTPS** (see [Deploy](#deploy)). Behind a proxy, set `TRUST_PROXY=1` so rate limits apply per customer. Share the seller portal link with sellers and staff, and keep the admin portal link to yourself.
3. Set the live Cashfree keys (or `PAYMENT_PROVIDER=none` for cash on delivery only).
4. Set the admin and vendor passwords, the shop phone and email, and the pickup address in the admin portal, and add one vendor account per staff member. Set the **₹/km** and **minimum delivery cost** to what your riders actually cost.
5. Set `NOMINATIM_EMAIL`. OpenStreetMap's free address lookup allows about one request per second; for heavy traffic, switch to a paid geocoder.
6. **Customer login is still simulated:** the OTP is shown on screen. Add an SMS provider (e.g. MSG91 or Twilio) before launch. Orders are protected by a secret per-order link stored on the customer's device.
7. Replace product images that point to other shops' websites.

## Tests

```bash
npm test
```

`npm test` needs only Node and covers:
- **Checkout:** the store fee is never sent to customers, prices are checked on the server, the owner's free-delivery setting works, and bad input is rejected.
- **Payments:** Cashfree (paid only when Cashfree says so, signed notifications, wrong amounts ignored, seller fee), Razorpay signatures and webhooks, retrying a payment, and cash on delivery.
- **Festival look:** each festival's dates and greetings (including Pongal's four days, Karthigai over Christmas and a quiet day in between), the owner's Automatic / Off / Always settings, date fixes, previews, and that only the owner can change them.
- **Admin tools:** coupons (minimum order, usage limit, once per customer, expiry), festival offers adding up with a coupon and recalculated when items change, offer tiles, store details, customers, CSV import, the audit log, the dashboard, system health and the roadmap.
- **Delivery and tracking:** staff roles, packing, sending an order out with a rider, what the customer sees, delivered, cancellation and the owner's report.
- **Live connections:** the real Cashfree, Razorpay and OpenStreetMap code, run against local fake services.
- **Security:**
  - private files
  - each website serving only its own pages and API
  - separate sign-ins and cookies for each portal
  - vendor accounts
  - refusing staff changes sent from other websites
- **Data:** the catalogue, and delivery pricing checked against all 637 localities and 200 wards in the spreadsheet.
- **Vercel:** the server API tests run twice: once with the file database and once with a local stand-in for Upstash Redis (`npm run test:redis` runs only the second). Further tests run two copies of the server on one Redis, as on Vercel, and check that orders, sign-ins, stock and sign-in limits are shared.

Browser tests run the whole journey against the server:
- address detection, a cash-on-delivery order, the shopkeeper sending it out with a rider, and tracking to the door
- online payment, including a cancelled payment paid later
- Cashfree's pop-up: paid, declined, closed and paid again, and coming back from a bank's full payment page
- the admin's announcement, festival banner and offer tile in the shop, and a coupon applied at checkout
- the home posters: autoplay, no autoplay for reduced motion, swipe, arrows and dots, the loop from last to first, a poster opening its category, and the More posters switch
- the festival look: the greeting, no lights along the top, no animation for reduced motion, a festival offer on the festival banner, the plain look when turned off, and the preview link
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

- **Colour:** green and white. The brand green `--brand` (#11873c, 4.6:1 on white) is used for actions, prices on offer and the current selection; the header is a light mint gradient with dark text. Featured tiles and deal cards use shades of the same green. Red and amber only carry meaning (errors, warnings).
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
