# KRIP — Quick Commerce

A fast, mobile-friendly quick-commerce storefront for 10-minute grocery delivery, built with plain HTML, CSS and JavaScript. It has no build step and no dependencies. The layout follows common quick-commerce apps: a delivery-time header, category tabs, a banner carousel, product rows and a slide-in cart.

## Features

- **Header:** delivery time and saved address, live search with rotating hints, account menu and cart badge
- **Home:** banner carousel, "Shop by category" tiles, a "Top deals" row and one product row per category
- **Category and search pages:** a grid you can sort by price or discount
- **Product cards:** real photos with an ADD button that turns into a − qty + counter
- **Cart:** savings banner, free-delivery progress bar, delivery-partner tip and bill summary (₹4 handling fee; ₹25 delivery fee, free over ₹199)
- **Login:** phone number → 4-digit OTP → name (first time only), then an account menu with My Orders, Saved Address and Log Out
- **Checkout:** asks you to log in and add an address, then places the order and shows animated tracking
- **My Orders:** past orders with a one-click **Reorder**
- **Phones:** a sticky "View cart" bar at the bottom of the screen

## Important: this is a front-end demo

- **Login is simulated.** No SMS is sent: the OTP is shown on screen. Accounts, the cart and orders are stored only in the visitor's browser (`localStorage`). Anyone can log in as any number, so this is **not** secure.
- **No payments are taken** and no real orders are placed.

To run it as a real store you need a backend for:
- real SMS OTP login (for example Firebase Authentication or Supabase Auth with an SMS provider)
- a product, stock and order database
- a payment gateway

## Run

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

Then visit http://localhost:8000.

## Customize

- Products and categories are at the top of `app.js` (`PRODUCTS`, `CATEGORIES`). Each product's photo is `assets/products/<id>.jpg`. If a photo is missing, the product's emoji is shown instead.
- Fees are the `FREE_DELIVERY_AT`, `DELIVERY_FEE` and `HANDLING_FEE` constants in `app.js`.
- Colours are CSS variables at the top of `styles.css`.

## Photo credits

Product photos come from [Wikimedia Commons](https://commons.wikimedia.org/) under the licenses listed in [CREDITS.md](CREDITS.md). Some of these licenses (CC BY, CC BY-SA) require attribution, so keep the credits, which also appear on the site under **Photo credits** in the footer. If you replace a photo, update `assets/products/credits.json` and run `python3 tools/build_credits.py`.
